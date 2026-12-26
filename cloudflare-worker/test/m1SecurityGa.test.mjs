// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { describe, it, expect, beforeEach } from "vitest";
import worker from "../worker.js";
import {
  USER_SESSION_TTL_SEC,
  getJwtSecret,
  issueRefreshToken,
  rotateRefreshToken,
} from "../lib/auth.js";
import { resolveAllowedCorsOrigin } from "../lib/sharedUtils.js";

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

const MASTER = "m1-master-token";
const JWT_SECRET = "m1-isolated-jwt-secret";

describe("M1 GA Security 90%+: 30m JWT, Refresh Rotation, Live Revocation, CSRF & Prod Isolation", () => {
  let d1;
  let env;

  beforeEach(() => {
    d1 = createTestD1();
    env = {
      TRIPS_DB: d1,
      API_SECRET_TOKEN: MASTER,
      JWT_SECRET,
      MEDIA_SIGNING_SECRET: "m1-isolated-media-secret",
      ALLOW_DEBUG_MAGIC_TOKEN: "true",
      ALLOWED_ORIGINS: "https://trip.imcloud.dev,https://imhahac.github.io",
    };
  });

  it("enforces 30-minute Access JWT TTL and strict secret/CORS isolation in production", () => {
    expect(USER_SESSION_TTL_SEC).toBe(1800);
    expect(getJwtSecret({ ENVIRONMENT: "production", API_SECRET_TOKEN: MASTER })).toBe("");
    expect(getJwtSecret({ ENVIRONMENT: "production", JWT_SECRET })).toBe(JWT_SECRET);
    expect(resolveAllowedCorsOrigin("http://localhost:5173", { ENVIRONMENT: "production" })).toBe("null");
    expect(resolveAllowedCorsOrigin("https://trip.imcloud.dev", { ENVIRONMENT: "production" })).toBe("https://trip.imcloud.dev");
  });

  it("issues refresh cookie on login, rotates via /auth/refresh, honors 15s grace window, and revokes family on replay", async () => {
    // Create invite & register user via magic link
    await d1.prepare(
      "INSERT INTO invite_codes (code, created_by, max_uses, used_count, expires_at, revoked, created_at) VALUES ('M1INV', 'master', 5, 0, '2099-01-01', 0, '2026-01-01')"
    ).run();

    const mlRes = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://trip.imcloud.dev" },
        body: JSON.stringify({ email: "m1@example.com", inviteCode: "M1INV" }),
      }),
      env
    );
    const { debugToken } = await mlRes.json();
    const verRes = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/auth/magic-link/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://trip.imcloud.dev" },
        body: JSON.stringify({ token: debugToken }),
      }),
      env
    );
    expect(verRes.status).toBe(200);
    const setCookies = verRes.headers.getSetCookie ? verRes.headers.getSetCookie() : [verRes.headers.get("Set-Cookie") || ""];
    const refreshCookie = setCookies.find((c) => c.startsWith("ltp_refresh="));
    expect(refreshCookie).toBeTruthy();
    const rawRefresh1 = decodeURIComponent(refreshCookie.split(";")[0].split("=")[1]);

    // 1. Rotate refresh token -> succeeds and issues new refresh token
    const r1 = await rotateRefreshToken(env, rawRefresh1);
    expect(r1.ok).toBe(true);
    expect(r1.graceReuse).toBe(false);
    expect(r1.newRawToken).toMatch(/^rtk_/);

    // 2. Concurrent multi-tab reuse within 15s grace window -> allowed without revoking family
    const rGrace = await rotateRefreshToken(env, rawRefresh1);
    expect(rGrace.ok).toBe(true);
    expect(rGrace.graceReuse).toBe(true);

    // 3. Simulate replay AFTER 15s grace window -> revokes entire family & bumps token_version
    d1.raw.prepare("UPDATE refresh_tokens SET rotated_at = ?").run(Date.now() - 30000);
    const rReplay = await rotateRefreshToken(env, rawRefresh1);
    expect(rReplay.ok).toBe(false);
    expect(rReplay.replayDetected).toBe(true);

    // New token in same family is now also revoked!
    const rAfterRevoke = await rotateRefreshToken(env, r1.newRawToken);
    expect(rAfterRevoke.ok).toBe(false);
  });

  it("immediately invalidates existing JWT on /api/v1/auth/logout via token_version and blocks cross-origin Cookie CSRF", async () => {
    await d1.prepare(
      "INSERT INTO invite_codes (code, created_by, max_uses, used_count, expires_at, revoked, created_at) VALUES ('M1LOG', 'master', 5, 0, '2099-01-01', 0, '2026-01-01')"
    ).run();
    const mlRes = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "logout@example.com", inviteCode: "M1LOG" }),
      }),
      env
    );
    const { debugToken } = await mlRes.json();
    const verRes = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/auth/magic-link/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: debugToken }),
      }),
      env
    );
    const { accessToken, user } = await verRes.json();
    await issueRefreshToken(env, user.id);

    // Cross-origin Cookie-authenticated mutation -> 403 CSRF rejected
    const csrfRes = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/user/global", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://evil-attacker.example",
          Cookie: `ltp_session=${encodeURIComponent(accessToken)}`,
        },
        body: JSON.stringify({ ops: [{ op: "upsert", type: "collections", id: "c1", data: { name: "x" } }] }),
      }),
      env
    );
    expect(csrfRes.status).toBe(403);

    // Logout -> bumps token_version
    const logoutRes = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/auth/logout", {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}` },
      }),
      env
    );
    expect(logoutRes.status).toBe(200);

    // Old JWT is immediately rejected (401)
    const afterLogout = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/user/global", {
        method: "GET",
        headers: { Authorization: `Bearer ${accessToken}` },
      }),
      env
    );
    expect(afterLogout.status).toBe(401);
  });

  it("blocks Email Worker cross-tenant injection when sender lacks write access to targetChannel", async () => {
    await d1.prepare(
      "INSERT INTO users (id, email, display_name, role, created_at, last_login_at) VALUES ('u_alice', 'alice@example.com', 'Alice', 'user', '2026-01-01', '2026-01-01')"
    ).run();
    await d1.prepare(
      "INSERT INTO users (id, email, display_name, role, created_at, last_login_at) VALUES ('u_bob', 'bob@example.com', 'Bob', 'user', '2026-01-01', '2026-01-01')"
    ).run();
    await d1.prepare(
      "INSERT INTO trips (id, owner_id, title, revision, created_at, updated_at) VALUES ('bob-private-trip', 'u_bob', 'Bob Trip', 1, '2026-01-01', '2026-01-01')"
    ).run();
    await d1.prepare(
      "INSERT INTO trip_members (trip_id, user_id, role, joined_at) VALUES ('bob-private-trip', 'u_bob', 'owner', '2026-01-01')"
    ).run();

    let rejectedReason = "";
    const fakeEmail = {
      from: "alice@example.com",
      to: "trip+bob-private-trip@trip-in.imcloud.dev",
      headers: new Headers({ "authentication-results": "dkim=pass header.d=example.com" }),
      raw: new Response("Subject: Flight [bob-private-trip]\r\n\r\nJL802").body,
      setReject(reason) { rejectedReason = reason; },
    };
    await worker.email(fakeEmail, { ...env, ALLOWED_EMAIL_SENDERS: "alice@example.com" }, {});
    expect(rejectedReason).toContain("write permission");
  });

  it("QA-P1-2 + CR-P1-2 + CR-P1-3: exercises HTTP /api/v1/auth/refresh rotation/replay/CSRF, /logout CSRF, and deleted-user JWT 401", async () => {
    await d1.prepare(
      "INSERT INTO invite_codes (code, created_by, max_uses, used_count, expires_at, revoked, created_at) VALUES ('M1HTTP', 'master', 5, 0, '2099-01-01', 0, '2026-01-01')"
    ).run();
    const mlRes = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://imhahac.github.io" },
        body: JSON.stringify({
          email: "http@example.com",
          inviteCode: "m1http", // CR-P1-7 lowercase invite code test
          redirectOrigin: "https://imhahac.github.io/light-trip-plan/",
        }),
      }),
      env
    );
    expect(mlRes.status).toBe(200);
    const { debugToken } = await mlRes.json();
    const verRes = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/auth/magic-link/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://imhahac.github.io" },
        body: JSON.stringify({ token: debugToken }),
      }),
      env
    );
    expect(verRes.status).toBe(200);
    const verJson = await verRes.json();
    const setCookies = verRes.headers.getSetCookie ? verRes.headers.getSetCookie() : [verRes.headers.get("Set-Cookie") || ""];
    const refreshCookie = setCookies.find((c) => c.startsWith("ltp_refresh="));
    const rawRefresh1 = decodeURIComponent(refreshCookie.split(";")[0].split("=")[1]);

    // 1. Cross-origin CSRF blocked on both /auth/refresh and /auth/logout
    const csrfRefresh = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://evil.example", Cookie: `ltp_refresh=${rawRefresh1}` },
        body: "{}",
      }),
      env
    );
    expect(csrfRefresh.status).toBe(403);

    const csrfLogout = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/auth/logout", {
        method: "POST",
        headers: { Origin: "https://evil.example", Cookie: `ltp_refresh=${rawRefresh1}` },
      }),
      env
    );
    expect(csrfLogout.status).toBe(403);

    // 2. Valid HTTP refresh rotates cookie
    const okRefresh = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://trip.imcloud.dev", Cookie: `ltp_refresh=${rawRefresh1}` },
        body: "{}",
      }),
      env
    );
    expect(okRefresh.status).toBe(200);
    const okJson = await okRefresh.json();
    expect(okJson.accessToken).toBeTruthy();

    // 3. Replay after 15s grace returns 401 with replayDetected + cleared cookies
    d1.raw.prepare("UPDATE refresh_tokens SET rotated_at = ?").run(Date.now() - 30000);
    const replayRes = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://trip.imcloud.dev", Cookie: `ltp_refresh=${rawRefresh1}` },
        body: "{}",
      }),
      env
    );
    expect(replayRes.status).toBe(401);
    const replayJson = await replayRes.json();
    expect(replayJson.replayDetected).toBe(true);
    const replayCookies = replayRes.headers.getSetCookie ? replayRes.headers.getSetCookie().join(";") : (replayRes.headers.get("Set-Cookie") || "");
    expect(replayCookies).toContain("Max-Age=0");

    // 4. CR-P1-2: deleted user JWT rejected immediately with 401
    d1.raw.prepare("DELETE FROM users WHERE id = ?").run(verJson.user.id);
    const afterDelete = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/user/global", {
        method: "GET",
        headers: { Authorization: `Bearer ${okJson.accessToken}` },
      }),
      env
    );
    expect(afterDelete.status).toBe(401);
  });
});
