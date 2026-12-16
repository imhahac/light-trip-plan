// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { describe, it, expect, beforeEach } from "vitest";
import worker from "../worker.js";
import { d1ListChannelsForUser } from "../lib/d1Storage.js";
import { signUserJwt } from "../lib/auth.js";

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

const MASTER = "m2-master-token";
const JWT_SECRET = "m2-isolated-jwt-secret";

describe("M2 GA Data Consistency & FinOps 90%+", () => {
  let d1;
  let env;

  beforeEach(() => {
    d1 = createTestD1();
    env = {
      TRIPS_DB: d1,
      API_SECRET_TOKEN: MASTER,
      JWT_SECRET,
      ALLOW_DEBUG_MAGIC_TOKEN: "true",
    };
  });

  it("d1ListChannelsForUser returns strictly tenant-scoped channels via single SQL UNION query", async () => {
    await d1.prepare("INSERT INTO trips (id, owner_id, title, revision, created_at, updated_at) VALUES ('alice-owned', 'u_alice', 'A', 1, '2026-01-01', '2026-01-01')").run();
    await d1.prepare("INSERT INTO trips (id, owner_id, title, revision, created_at, updated_at) VALUES ('bob-owned', 'u_bob', 'B', 1, '2026-01-01', '2026-01-01')").run();
    await d1.prepare("INSERT INTO trips (id, owner_id, title, revision, created_at, updated_at) VALUES ('shared-trip', 'u_bob', 'S', 1, '2026-01-01', '2026-01-01')").run();
    await d1.prepare("INSERT INTO trip_members (trip_id, user_id, role, joined_at) VALUES ('shared-trip', 'u_alice', 'editor', '2026-01-01')").run();

    const aliceChannels = await d1ListChannelsForUser(env, "u_alice");
    expect(aliceChannels).toEqual(["alice-owned", "shared-trip"]);
    expect(aliceChannels).not.toContain("bob-owned");
  });

  it("POST /api/v1/auth/magic-link blocks unregistered users without valid inviteCode before burning Resend quota", async () => {
    // Seed 1 existing admin user so system is past initial bootstrap
    await d1.prepare("INSERT INTO users (id, email, display_name, role, created_at, last_login_at) VALUES ('u_admin', 'admin@example.com', 'Admin', 'admin', '2026-01-01', '2026-01-01')").run();

    // Unregistered user without inviteCode -> 403
    const r403 = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "stranger@example.com" }),
      }),
      env
    );
    expect(r403.status).toBe(403);

    // Unregistered user with invalid inviteCode -> 400
    const r400 = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "stranger@example.com", inviteCode: "FAKE-CODE" }),
      }),
      env
    );
    expect(r400.status).toBe(400);

    // Existing registered user without inviteCode -> 200
    const r200 = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "admin@example.com" }),
      }),
      env
    );
    expect(r200.status).toBe(200);
  });

  it("GET /api/v1/admin/quotas enforces Admin-only RBAC and returns live AI/Maps/R2 metrics", async () => {
    await d1.prepare("INSERT INTO users (id, email, display_name, role, created_at, last_login_at) VALUES ('u_norm', 'norm@example.com', 'Norm', 'user', '2026-01-01', '2026-01-01')").run();
    const userJwt = await signUserJwt(env, { sub: "u_norm", email: "norm@example.com", role: "user", ver: 1 });

    const r403 = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/admin/quotas", {
        method: "GET",
        headers: { Authorization: `Bearer ${userJwt}` },
      }),
      env
    );
    expect(r403.status).toBe(403);

    const r200 = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/admin/quotas", {
        method: "GET",
        headers: { Authorization: `Bearer ${MASTER}` },
      }),
      env
    );
    expect(r200.status).toBe(200);
    const data = await r200.json();
    expect(data.success).toBe(true);
    expect(data.ai).toBeDefined();
    expect(data.maps).toBeDefined();
    expect(data.r2).toBeDefined();
  });

  it("Google Maps Proxy enforces per-user daily quota cap for non-admin users", async () => {
    await d1.prepare("INSERT INTO users (id, email, display_name, role, created_at, last_login_at) VALUES ('u_cap', 'cap@example.com', 'Cap', 'user', '2026-01-01', '2026-01-01')").run();
    const userJwt = await signUserJwt(env, { sub: "u_cap", email: "cap@example.com", role: "user", ver: 1 });
    const mapsEnv = {
      ...env,
      GOOGLE_MAPS_SERVER_KEY: "fake-key",
      MAPS_PER_USER_DAILY_LIMIT: "1",
    };

    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({ places: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
    try {
      const r1 = await worker.fetch(
        new Request("https://api.imcloud.dev/api/v1/maps/places/search", {
          method: "POST",
          headers: { Authorization: `Bearer ${userJwt}`, "Content-Type": "application/json" },
          body: JSON.stringify({ query: "Shibuya" }),
        }),
        mapsEnv
      );
      expect(r1.status).toBe(200);

      const r2 = await worker.fetch(
        new Request("https://api.imcloud.dev/api/v1/maps/places/search", {
          method: "POST",
          headers: { Authorization: `Bearer ${userJwt}`, "Content-Type": "application/json" },
          body: JSON.stringify({ query: "Shinjuku" }),
        }),
        mapsEnv
      );
      expect(r2.status).toBe(429);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
