// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { describe, it, expect } from "vitest";
import worker from "../worker.js";
import { signUserJwt } from "../lib/auth.js";
import { verifyD1BackupSql } from "../../scripts/verify-d1-backup.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationSql = [
  "0001_init.sql",
  "0002_ops_and_media.sql",
  "0003_phase1_quotas.sql",
  "0004_item_rows_v4.sql",
  "0005_multi_tenant_auth.sql",
  "0005_recap_links.sql",
  "0006_invite_trip_binding.sql",
  "0007_maps_quota_usage.sql",
  "0008_refresh_tokens.sql",
]
  .map((f) => fs.readFileSync(path.resolve(__dirname, "../migrations", f), "utf8"))
  .join("\n");

function createTestD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(migrationSql);
  const makeStmt = (sql, params = []) => ({
    bind(...args) { return makeStmt(sql, args); },
    async first() {
      const r = db.prepare(sql).get(...params);
      return r ? { ...r } : null;
    },
    async all() {
      return { success: true, results: db.prepare(sql).all(...params).map((r) => ({ ...r })) };
    },
    async run() {
      const info = db.prepare(sql).run(...params);
      return { success: true, results: [], meta: { changes: Number(info.changes || 0) } };
    },
  });
  return {
    raw: db,
    prepare(sql) { return makeStmt(sql); },
    async batch(stmts) {
      db.exec("BEGIN");
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

describe("M3 SRE Backup Verification & GDPR Owned-Channel Deletion", () => {
  it("verifyD1BackupSql validates full SQL dump into clean SQLite and counts tables", () => {
    const sampleDump = `${migrationSql}\nINSERT INTO users (id, email, display_name, role, created_at, last_login_at) VALUES ('u1', 'a@b.com', 'A', 'user', '2026-01-01', '2026-01-01');`;
    const res = verifyD1BackupSql(sampleDump);
    expect(res.ok).toBe(true);
    expect(res.tableCount).toBeGreaterThanOrEqual(8);
    expect(res.counts.users).toBe(1);
  });

  it("DELETE /api/v1/auth/account transfers shared owned trip to co-owner and cascade-deletes solo owned trip + R2", async () => {
    const d1 = createTestD1();
    const deletedR2Keys = [];
    const mockR2 = {
      async list({ prefix }) {
        if (prefix === "media/solo-trip/") {
          return { objects: [{ key: "media/solo-trip/img1.jpg" }], truncated: false };
        }
        return { objects: [], truncated: false };
      },
      async delete(keys) {
        deletedR2Keys.push(...(Array.isArray(keys) ? keys : [keys]));
      },
    };
    const env = {
      TRIPS_DB: d1,
      TRIP_MEDIA: mockR2,
      API_SECRET_TOKEN: "m3-master",
      JWT_SECRET: "m3-jwt-secret",
    };

    await d1.prepare("INSERT INTO users (id, email, display_name, role, created_at, last_login_at) VALUES ('u_alice', 'alice@example.com', 'Alice', 'user', '2026-01-01', '2026-01-01')").run();
    await d1.prepare("INSERT INTO users (id, email, display_name, role, created_at, last_login_at) VALUES ('u_bob', 'bob@example.com', 'Bob', 'user', '2026-01-01', '2026-01-01')").run();
    // 1. Shared trip with co-owner Bob -> should transfer ownership to u_bob
    await d1.prepare("INSERT INTO trips (id, owner_id, title, revision, created_at, updated_at) VALUES ('shared-trip', 'u_alice', 'Shared', 1, '2026-01-01', '2026-01-01')").run();
    await d1.prepare("INSERT INTO trip_members (trip_id, user_id, role, joined_at) VALUES ('shared-trip', 'u_alice', 'owner', '2026-01-01')").run();
    await d1.prepare("INSERT INTO trip_members (trip_id, user_id, role, joined_at) VALUES ('shared-trip', 'u_bob', 'owner', '2026-01-01')").run();
    // 2. Solo trip -> should cascade-clear D1 + R2
    await d1.prepare("INSERT INTO trips (id, owner_id, title, revision, created_at, updated_at) VALUES ('solo-trip', 'u_alice', 'Solo', 1, '2026-01-01', '2026-01-01')").run();
    await d1.prepare("INSERT INTO trip_members (trip_id, user_id, role, joined_at) VALUES ('solo-trip', 'u_alice', 'owner', '2026-01-01')").run();

    const aliceJwt = await signUserJwt(env, { sub: "u_alice", email: "alice@example.com", role: "user", ver: 1 });
    const res = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/auth/account", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${aliceJwt}`, "Content-Type": "application/json" },
        body: JSON.stringify({ confirmEmail: "alice@example.com" }),
      }),
      env
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.transferredChannels).toEqual(["shared-trip"]);
    expect(body.clearedChannels).toEqual(["solo-trip"]);
    expect(deletedR2Keys).toEqual(["media/solo-trip/img1.jpg"]);

    const sharedRow = await d1.prepare("SELECT owner_id FROM trips WHERE id = 'shared-trip'").first();
    expect(sharedRow.owner_id).toBe("u_bob");
    const soloRow = await d1.prepare("SELECT id FROM trips WHERE id = 'solo-trip'").first();
    expect(soloRow).toBeNull();
    expect(res.headers.get("Set-Cookie")).toContain("Max-Age=0");

    // Negative guards: wrong confirmEmail -> 400, sub-key -> 403
    const bobJwt = await signUserJwt(env, { sub: "u_bob", email: "bob@example.com", role: "user", ver: 1 });
    const wrongEmailRes = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/auth/account", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${bobJwt}`, "Content-Type": "application/json" },
        body: JSON.stringify({ confirmEmail: "not-bob@example.com" }),
      }),
      env
    );
    expect(wrongEmailRes.status).toBe(400);

    const noAuthRes = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/auth/account", {
        method: "DELETE",
        headers: { Authorization: "Bearer m3-master", "Content-Type": "application/json" },
        body: JSON.stringify({ confirmEmail: "bob@example.com" }),
      }),
      env
    );
    expect(noAuthRes.status).toBe(403);
  });
});
