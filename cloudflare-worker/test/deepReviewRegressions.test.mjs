// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { describe, it, expect, beforeEach } from "vitest";
import worker from "../worker.js";
import { d1WriteChannel, d1ReadChannel, d1ListChannelsWithMeta } from "../lib/d1Storage.js";
import { extractCookie, issueRefreshToken, rotateRefreshToken } from "../lib/auth.js";
import { validateSafePublicUrl, sha256Hex } from "../lib/sharedUtils.js";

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
  .map((f) => fs.readFileSync(path.resolve(__dirname, `../migrations/${f}`), "utf8"))
  .join("\n");

function createD1Mock() {
  const db = new DatabaseSync(":memory:");
  db.exec(migrationSql);
  let onBeforeUpdateRefresh = null;

  const makeStmt = (sql, params = []) => ({
    sql,
    params,
    bind(...args) {
      return makeStmt(sql, args);
    },
    async first() {
      const stmt = db.prepare(sql);
      return stmt.get(...params) || null;
    },
    async all() {
      const stmt = db.prepare(sql);
      return { results: stmt.all(...params) };
    },
    async run() {
      if (onBeforeUpdateRefresh && sql.includes("UPDATE refresh_tokens SET replaced_by_hash")) {
        const fn = onBeforeUpdateRefresh;
        onBeforeUpdateRefresh = null;
        fn(db);
      }
      const stmt = db.prepare(sql);
      const info = stmt.run(...params);
      return { meta: { changes: Number(info.changes || 0) } };
    },
  });

  return {
    raw: db,
    setBeforeUpdateRefresh(fn) {
      onBeforeUpdateRefresh = fn;
    },
    prepare(sql) {
      return makeStmt(sql);
    },
    async batch(stmts) {
      const out = [];
      db.exec("BEGIN");
      try {
        for (const s of stmts) {
          out.push(await s.run());
        }
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
      return out;
    },
  };
}

const MASTER = "deep-review-master-secret";
const JWT_SECRET = "deep-review-jwt-secret";

describe("Deep Project Code Review — Backend Regression Suite", () => {
  let d1;
  let env;

  beforeEach(() => {
    d1 = createD1Mock();
    env = {
      TRIPS_DB: d1,
      API_SECRET_TOKEN: MASTER,
      JWT_SECRET,
      MEDIA_SIGNING_SECRET: "deep-review-media-secret",
    };
  });

  it("P0-1: <=79-item d1WriteChannel CAS conflict mutates 0 trip_items rows (no wipe or overwrite)", async () => {
    const initial = await d1WriteChannel(env, {
      channel: "cas-atomic",
      normalizedInput: {
        trip: { title: "Tokyo Atomic" },
        places: [
          { id: "p1", name: "Senso-ji" },
          { id: "p2", name: "Shibuya Sky" },
        ],
      },
      mode: "replace",
      idempotencyKey: null,
      snapshotId: null,
      updatedAt: "2026-12-26T00:00:00.000Z",
      baseRevision: null,
      actor: "writer-a",
    });
    expect(initial.conflict).toBe(false);
    expect(initial.nextRevision).toBe(1);

    // 另一寫入者已推進至 rev 2
    d1.raw.prepare("UPDATE trips SET revision = 2 WHERE id = ?").run("cas-atomic");

    // 過期寫入者帶 baseRevision = 1 嘗試 mode="replace"（<=79 句單批原子交易）
    const conflictRes = await d1WriteChannel(env, {
      channel: "cas-atomic",
      normalizedInput: {
        trip: { title: "Stale Wipe" },
        places: [{ id: "p_stale", name: "Should Not Persist" }],
      },
      mode: "replace",
      idempotencyKey: null,
      snapshotId: null,
      updatedAt: "2026-12-26T00:01:00.000Z",
      baseRevision: 1,
      actor: "writer-b",
    });
    expect(conflictRes.conflict).toBe(true);

    // 既有兩筆景點必須完好無損，絕不可被 UPDATE deleted=1 抹除或插入 p_stale
    const after = await d1ReadChannel(env, "cas-atomic");
    expect(after.payload?.trip?.title).toBe("Tokyo Atomic");
    const ids = (after.payload?.places || []).map((p) => p.id).sort();
    expect(ids).toEqual(["p1", "p2"]);
  });

  it("P0-2: rotateRefreshToken returns 401 when logout revokes token concurrently (no session resurrection)", async () => {
    d1.raw
      .prepare(
        "INSERT INTO users (id, email, display_name, role, created_at, last_login_at) VALUES ('u_race', 'race@example.com', 'Race', 'user', '2026-01-01', '2026-01-01')"
      )
      .run();
    const issued = await issueRefreshToken(env, "u_race");
    expect(issued?.rawToken).toBeTruthy();

    // 模擬 SELECT 後、UPDATE 前登出請求撤銷整個 refresh token 家族
    d1.setBeforeUpdateRefresh((db) => {
      db.prepare("UPDATE refresh_tokens SET revoked = 1 WHERE family_id = ?").run(issued.familyId);
      db.prepare("UPDATE users SET token_version = COALESCE(token_version, 1) + 1 WHERE id = ?").run("u_race");
    });

    const res = await rotateRefreshToken(env, issued.rawToken);
    expect(res.ok).toBe(false);
    expect(res.status).toBe(401);
  });

  it("P1-5: d1ListChannelsWithMeta handles >50 channels without hitting D1 100-param limit", async () => {
    const names = [];
    for (let i = 1; i <= 60; i++) {
      const ch = `trip-${String(i).padStart(2, "0")}`;
      names.push(ch);
      d1.raw
        .prepare("INSERT INTO trips (id, legacy_channel, title, revision, owner_id, created_at, updated_at) VALUES (?, ?, ?, 1, 'u_many', '2026-01-01', '2026-01-01')")
        .run(ch, ch, `Trip ${i}`);
    }
    const meta = await d1ListChannelsWithMeta(env, names);
    expect(meta.length).toBe(60);
  });

  it("P1-7: write-only sub-key is blocked (403) from deleting items via PATCH /ops and PATCH /user/global", async () => {
    const subToken = "ltp_writeonly_subkey_token_123456";
    const subHash = await sha256Hex(subToken);
    d1.raw
      .prepare(
        "INSERT INTO sub_keys (id, token_hash, token_preview, label, permissions_json, allowed_channels_json, created_at, revoked) VALUES (?, ?, ?, ?, ?, ?, ?, 0)"
      )
      .run("sk_w", subHash, "ltp_writ...", "Write Only", JSON.stringify(["read", "write"]), JSON.stringify(["*"]), "2026-01-01");

    const opsDelRes = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/trips/subkey-del-test/ops", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${subToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ops: [{ op: "delete", type: "places", id: "p1" }] }),
      }),
      env
    );
    expect(opsDelRes.status).toBe(403);

    const globalDelRes = await worker.fetch(
      new Request("https://api.imcloud.dev/api/v1/user/global", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${subToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ops: [{ op: "delete", type: "collections", id: "c1" }] }),
      }),
      env
    );
    expect(globalDelRes.status).toBe(403);
  });

  it("P1-10: validateSafePublicUrl blocks trailing-dot FQDNs, IPv6-mapped/NAT64, and non-80/443 ports", () => {
    expect(validateSafePublicUrl("http://localhost./secret").safe).toBe(false);
    expect(validateSafePublicUrl("http://metadata.google.internal./computeMetadata").safe).toBe(false);
    expect(validateSafePublicUrl("http://[::7f00:1]/").safe).toBe(false);
    expect(validateSafePublicUrl("http://[64:ff9b::127.0.0.1]/").safe).toBe(false);
    expect(validateSafePublicUrl("http://[2002:7f00:0001::]/").safe).toBe(false);
    expect(validateSafePublicUrl("https://example.com:8443/path").safe).toBe(false);
    expect(validateSafePublicUrl("https://example.com/path").safe).toBe(true);
  });

  it("P1-11: extractCookie handles malformed percent-encoding without throwing URIError", () => {
    const req = new Request("https://api.imcloud.dev/api/v1/auth/me", {
      headers: { Cookie: "ltp_session=%E0%A4%A; other=ok" },
    });
    expect(extractCookie(req, "ltp_session")).toBe("");
    expect(extractCookie(req, "other")).toBe("ok");
  });

  it("P1-4: Email ingestion rejects forged lower Authentication-Results when topmost header fails", async () => {
    let rejectedReason = "";
    const rawMime = [
      "From: alice@example.com",
      "To: trip+my-trip@trip-in.imcloud.dev",
      "Authentication-Results: mx.cloudflare.net; spf=fail; dkim=fail; dmarc=fail",
      "Authentication-Results: spoofed.sender.tld; dkim=pass header.d=example.com; spf=pass",
      "Subject: Flight [my-trip]",
      "",
      "JL802",
    ].join("\r\n");
    const fakeEmail = {
      from: "alice@example.com",
      to: "trip+my-trip@trip-in.imcloud.dev",
      headers: new Headers({
        "authentication-results": "mx.cloudflare.net; spf=fail; dkim=fail; dmarc=fail",
      }),
      raw: rawMime,
      setReject(reason) {
        rejectedReason = reason;
      },
    };
    await worker.email(fakeEmail, { ...env, ALLOWED_EMAIL_SENDERS: "alice@example.com" }, {});
    expect(rejectedReason).toContain("DKIM/SPF");
  });

  it("P1-14: POST /api/v1/maps/places/enrich rejects invalid googlePlaceId without name and does not poison pid:<invalid> cache", async () => {
    const cacheMap = new Map();
    const origCaches = globalThis.caches;
    const origFetch = globalThis.fetch;
    globalThis.caches = {
      default: {
        async match(req) {
          return cacheMap.get(req.url) || null;
        },
        async put(req, res) {
          cacheMap.set(req.url, res.clone());
        },
      },
    };
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          places: [
            {
              id: "ChIJValidPlaceId123",
              displayName: { text: "Senso-ji" },
              formattedAddress: "Asakusa, Tokyo",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );

    try {
      const envWithKey = { ...env, GOOGLE_MAPS_SERVER_KEY: "test-gmaps-key" };
      // Invalid googlePlaceId + empty name -> 400
      const badRes = await worker.fetch(
        new Request("https://api.imcloud.dev/api/v1/maps/places/enrich", {
          method: "POST",
          headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
          body: JSON.stringify({ googlePlaceId: "bad" }),
        }),
        envWithKey
      );
      expect(badRes.status).toBe(400);

      // Invalid googlePlaceId + valid name -> falls back to text query, must NOT cache under pid:bad
      const okRes = await worker.fetch(
        new Request("https://api.imcloud.dev/api/v1/maps/places/enrich", {
          method: "POST",
          headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
          body: JSON.stringify({ googlePlaceId: "bad", name: "Senso-ji" }),
        }),
        envWithKey
      );
      expect(okRes.status).toBe(200);
      const keys = Array.from(cacheMap.keys());
      expect(keys.some((k) => k.includes("pid%3Abad") || k.includes("pid:bad"))).toBe(false);
    } finally {
      globalThis.caches = origCaches;
      globalThis.fetch = origFetch;
    }
  });
});
