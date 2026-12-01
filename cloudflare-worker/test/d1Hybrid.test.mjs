// @vitest-environment node
/**
 * Real SQLite (node:sqlite) Vitest integration suite for Cloudflare Worker v2.2 Hybrid (D1 + KV).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { describe, it, expect, beforeEach } from "vitest";
import worker, { TripRoomDO } from "../worker.js";
import { parseRawEmail, resolveEmailTargetChannel } from "../lib/mimeParser.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationSql = [
  fs.readFileSync(path.resolve(__dirname, "../migrations/0001_init.sql"), "utf8"),
  fs.readFileSync(path.resolve(__dirname, "../migrations/0002_ops_and_media.sql"), "utf8"),
].join("\n");

function createRealSqliteD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(migrationSql);

  const makeStmt = (sql, params = []) => ({
    _sql: sql,
    _params: params,
    bind(...args) {
      return makeStmt(sql, args);
    },
    async first() {
      const row = db.prepare(sql).get(...params);
      return row ? { ...row } : null;
    },
    async all() {
      const rows = db.prepare(sql).all(...params).map((r) => ({ ...r }));
      return { success: true, results: rows, meta: {} };
    },
    async run() {
      const info = db.prepare(sql).run(...params);
      return { success: true, results: [], meta: { changes: Number(info.changes || 0) } };
    },
  });

  return {
    prepare(sql) {
      return makeStmt(sql);
    },
    async batch(stmts) {
      db.exec("BEGIN");
      try {
        const results = [];
        for (const s of stmts) {
          const info = db.prepare(s._sql).run(...s._params);
          results.push({ success: true, results: [], meta: { changes: Number(info.changes || 0) } });
        }
        db.exec("COMMIT");
        return results;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
}

function createMockKV() {
  const store = new Map();
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      store.set(key, String(value));
    },
    async delete(key) {
      store.delete(key);
    },
    async list({ prefix = "" } = {}) {
      const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name }));
      return { keys, list_complete: true };
    },
  };
}

const MASTER = "test-master-d1-v22";

describe("Cloudflare Worker v2.2 Hybrid (D1 + KV)", () => {
  let d1;
  let kv;
  let env;

  const req = (urlPath, { method = "GET", headers = {}, body } = {}, customEnv = env) => {
    const isRawBody =
      typeof body === "string" ||
      body instanceof FormData ||
      body instanceof Blob ||
      body instanceof Uint8Array ||
      body instanceof ArrayBuffer;
    return worker.fetch(
      new Request(`https://worker.test${urlPath}`, {
        method,
        headers,
        body: body !== undefined ? (isRawBody ? body : JSON.stringify(body)) : undefined,
      }),
      customEnv
    );
  };

  beforeEach(() => {
    d1 = createRealSqliteD1();
    kv = createMockKV();
    env = {
      TRIPS_DB: d1,
      SHARED_TRIPS: kv,
      API_SECRET_TOKEN: MASTER,
      ALLOWED_ORIGINS: "https://imhahac.github.io",
    };
  });

  it("reports v2.5.0 d1-hybrid on /api/v1/health and falls back to kv when unbound", async () => {
    const health = await (await req("/api/v1/health")).json();
    expect(health.ok).toBe(true);
    expect(health.version).toBe("2.5.0");
    expect(health.storageEngine).toBe("d1-hybrid");
    expect(health.d1Bound).toBe(true);
    expect(health.kvBound).toBe(true);
    expect(health.cronEnabled).toBe(true);

    const kvOnlyHealth = await (await req("/api/v1/health", {}, { SHARED_TRIPS: kv, API_SECRET_TOKEN: MASTER })).json();
    expect(kvOnlyHealth.storageEngine).toBe("kv");
    expect(kvOnlyHealth.d1Bound).toBe(false);
    expect(kvOnlyHealth.kvBound).toBe(true);
  });

  it("provides strongly consistent POST -> immediate GET, idempotency deduplication, and If-Match 409", async () => {
    const postRes = await (
      await req("/api/v1/ingest?channel=tokyo-d1&mode=merge", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${MASTER}`,
          "Content-Type": "application/json",
          "X-Idempotency-Key": "idem-tokyo-001",
        },
        body: {
          trip: { title: "2026 Tokyo D1 Test" },
          activity: { id: "act-1", title: "淺草寺", startDate: "2026-12-24", time: "09:30", lat: 35.7148, lng: 139.7967 },
        },
      })
    ).json();
    expect(postRes.success).toBe(true);
    expect(postRes.revision).toBe(1);

    const getRes = await (
      await req("/api/v1/ingest?channel=tokyo-d1", { headers: { Authorization: `Bearer ${MASTER}` } })
    ).json();
    expect(getRes.revision).toBe(1);
    expect(getRes.data.activities[0].title).toBe("淺草寺");

    const dupRes = await (
      await req("/api/v1/ingest?channel=tokyo-d1&mode=merge", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${MASTER}`,
          "Content-Type": "application/json",
          "X-Idempotency-Key": "idem-tokyo-001",
        },
        body: { activity: { id: "act-1", title: "淺草寺" } },
      })
    ).json();
    expect(dupRes.deduplicated).toBe(true);
    expect(dupRes.revision).toBe(1);

    const conflictRes = await req("/api/v1/ingest?channel=tokyo-d1&mode=merge", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${MASTER}`,
        "Content-Type": "application/json",
        "If-Match": "99",
      },
      body: { activity: { id: "act-2", title: "Conflict" } },
    });
    expect(conflictRes.status).toBe(409);
  });

  it("supports PATCH partial merge, single-item DELETE tombstone, export ICS, channels, and compact", async () => {
    await req("/api/v1/ingest?channel=tokyo-d1&mode=merge", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: { activity: { id: "act-1", title: "淺草寺", startDate: "2026-12-24", time: "09:30" } },
    });

    const patchRes = await (
      await req("/api/v1/ingest?channel=tokyo-d1", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
        body: { activity: { id: "act-1", time: "10:15" } },
      })
    ).json();
    expect(patchRes.revision).toBe(2);

    const afterPatch = await (
      await req("/api/v1/ingest?channel=tokyo-d1", { headers: { Authorization: `Bearer ${MASTER}` } })
    ).json();
    expect(afterPatch.data.activities[0].time).toBe("10:15");
    expect(afterPatch.data.activities[0].title).toBe("淺草寺");

    const delItem = await (
      await req("/api/v1/ingest?channel=tokyo-d1&type=activities&id=act-1", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${MASTER}` },
      })
    ).json();
    expect(delItem.success).toBe(true);
    expect(delItem.revision).toBe(3);

    const afterDel = await (
      await req("/api/v1/ingest?channel=tokyo-d1", { headers: { Authorization: `Bearer ${MASTER}` } })
    ).json();
    expect(afterDel.data.activities).toHaveLength(0);
    expect(afterDel.tombstones[0].id).toBe("act-1");

    await req("/api/v1/ingest?channel=tokyo-d1&mode=merge", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: { activity: { id: "act-skytree", title: "晴空塔", startDate: "2026-12-24", lat: 35.7101, lng: 139.8107 } },
    });
    const ics = await (
      await req("/api/v1/export?channel=tokyo-d1&format=ics", { headers: { Authorization: `Bearer ${MASTER}` } })
    ).text();
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("晴空塔");

    const chList = await (await req("/api/v1/channels", { headers: { Authorization: `Bearer ${MASTER}` } })).json();
    expect(chList.channels).toContain("tokyo-d1");

    const compactRes = await (
      await req("/api/v1/ingest/compact?channel=tokyo-d1", {
        method: "POST",
        headers: { Authorization: `Bearer ${MASTER}` },
      })
    ).json();
    expect(compactRes.success).toBe(true);
  });

  it("enforces D1 sub-key RBAC and instant revocation", async () => {
    const skCreated = await (
      await req("/api/v1/keys", {
        method: "POST",
        headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
        body: { label: "Companion", permissions: ["read"], allowedChannels: ["tokyo-d1"], expiresInDays: 7 },
      })
    ).json();
    expect(skCreated.success).toBe(true);
    const skToken = skCreated.key.token;

    expect((await req("/api/v1/ingest?channel=tokyo-d1", { headers: { Authorization: `Bearer ${skToken}` } })).status).toBe(200);
    expect((await req("/api/v1/ingest?channel=other-ch", { headers: { Authorization: `Bearer ${skToken}` } })).status).toBe(403);
    expect(
      (
        await req("/api/v1/ingest?channel=tokyo-d1", {
          method: "POST",
          headers: { Authorization: `Bearer ${skToken}`, "Content-Type": "application/json" },
          body: { activity: { id: "x", title: "denied" } },
        })
      ).status
    ).toBe(403);

    const revokeRes = await (
      await req(`/api/v1/keys?id=${skCreated.key.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${MASTER}` },
      })
    ).json();
    expect(revokeRes.success).toBe(true);
    expect((await req("/api/v1/ingest?channel=tokyo-d1", { headers: { Authorization: `Bearer ${skToken}` } })).status).toBe(401);
  });

  it("lazily migrates existing KV channel to D1 and keeps /share snapshots on KV", async () => {
    await kv.put(
      "api_sync:tokyo-2026",
      JSON.stringify({
        revision: 7,
        updatedAt: "2026-11-28T03:28:42.090Z",
        payload: { trip: { title: "2026 Tokyo 聖誕跨年" }, activities: [{ id: "act-legacy", title: "GALA 湯澤" }] },
        tombstones: [],
      })
    );

    const migratedGet = await (
      await req("/api/v1/ingest?channel=tokyo-2026", { headers: { Authorization: `Bearer ${MASTER}` } })
    ).json();
    expect(migratedGet.revision).toBe(7);
    expect(migratedGet.data.activities[0].title).toBe("GALA 湯澤");

    const d1Row = await d1.prepare("SELECT channel, revision FROM channels WHERE channel = ?").bind("tokyo-2026").first();
    expect(d1Row.revision).toBe(7);

    const sharePost = await (
      await req("/share", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: { trip: { title: "Public Snapshot" } },
      })
    ).json();
    expect(sharePost.id).toBeTruthy();
    expect(kv.store.has(sharePost.id)).toBe(true);
    const shareGet = await (await req(`/share/${sharePost.id}`)).json();
    expect(shareGet.trip.title).toBe("Public Snapshot");
  });

  it("Phase CF-1: builds daily digest, dispatches LINE + Resend, and deduplicates via D1 cron_runs", async () => {
    await req("/api/v1/ingest?channel=tokyo-2026&mode=replace", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: {
        trip: { title: "2026 Tokyo 聖誕跨年" },
        hotels: [
          { id: "h1", name: "東橫INN 稅務署前", checkIn: "2026-12-24", checkOut: "2026-12-30", confirmationNo: "5431565" },
          { id: "h2", name: "東橫INN 馬喰町", checkIn: "2026-12-30", checkOut: "2027-01-03", confirmationNo: "6395345" },
        ],
        activities: [
          { id: "a1", title: "Spacia 日光 1 號", startDate: "2026-12-30", time: "09:34" },
        ],
        todos: [
          { id: "t1", title: "領取實體車票", dueDate: "2026-12-30", completed: false },
        ],
      },
    });

    // 1. Dry-run preview (zero external calls, zero cron_runs writes)
    const dry = await (
      await req("/api/v1/notify/test?channel=tokyo-2026&date=2026-12-30&dryRun=true", {
        method: "POST",
        headers: { Authorization: `Bearer ${MASTER}` },
      })
    ).json();
    expect(dry.success).toBe(true);
    expect(dry.dryRun).toBe(true);
    expect(dry.digest.plainText).toContain("今日換宿");
    expect(dry.digest.plainText).toContain("Spacia 日光 1 號");
    expect(dry.digest.html).toContain("#6395345");

    // 2. Real dispatch with mocked LINE + Resend fetch
    const calls = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ id: "msg_123" }), { status: 200 });
    };

    try {
      const notifyEnv = {
        ...env,
        LINE_CHANNEL_ACCESS_TOKEN: "line-tok",
        LINE_USER_ID: "U12345",
        RESEND_API_KEY: "re_test_123",
        RESEND_FROM_EMAIL: "noreply@trip-mail.example.com",
        NOTIFY_EMAIL_TO: "traveler@example.com",
        CRON_NOTIFY_CHANNELS: "tokyo-2026",
      };

      const sent = await (
        await req("/api/v1/notify/test?channel=tokyo-2026&date=2026-12-30", {
          method: "POST",
          headers: { Authorization: `Bearer ${MASTER}` },
        }, notifyEnv)
      ).json();
      expect(sent.delivered).toEqual(["line", "resend"]);
      expect(calls).toHaveLength(2);
      expect(calls.some((c) => c.url.includes("api.line.me"))).toBe(true);
      expect(calls.some((c) => c.url.includes("api.resend.com"))).toBe(true);

      // 3. Second call on same date without force=true is deduplicated by D1 cron_runs!
      const dup = await (
        await req("/api/v1/notify/test?channel=tokyo-2026&date=2026-12-30", {
          method: "POST",
          headers: { Authorization: `Bearer ${MASTER}` },
        }, notifyEnv)
      ).json();
      expect(dup.deduplicated).toBe(true);
      expect(calls).toHaveLength(2);

      // 4. scheduled() handler runs cleanly
      await worker.scheduled({}, notifyEnv);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("Phase CF-2: R2 HMAC signed media upload/get/tamper/delete and Workers AI receipt/booking quota guard", async () => {
    const r2Store = new Map();
    const mockR2 = {
      async put(key, val, opts) {
        r2Store.set(key, { body: val, httpMetadata: opts?.httpMetadata || {} });
      },
      async get(key) {
        return r2Store.has(key) ? r2Store.get(key) : null;
      },
      async delete(key) {
        r2Store.delete(key);
      },
    };
    const mockAI = {
      async run(model) {
        if (model.includes("vision")) {
          return { response: '{"title":"一蘭拉麵","amount":1480,"currency":"JPY","date":"2026-12-24","category":"food"}' };
        }
        return { response: '{"hotels":[{"name":"東橫INN 馬喰町","checkIn":"2026-12-23","checkOut":"2026-12-24","confirmationNo":"6461161"}]}' };
      },
    };
    const cf2Env = { ...env, TRIP_MEDIA: mockR2, AI: mockAI, AI_DAILY_LIMIT: "2" };

    // 1. Health reports r2Bound & aiBound
    const h = await (await req("/api/v1/health", {}, cf2Env)).json();
    expect(h.r2Bound).toBe(true);
    expect(h.aiBound).toBe(true);

    // 2. Reject disallowed MIME (415)
    const badMime = await req("/api/v1/media?channel=tokyo-2026", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/x-msdownload" },
      body: "evil",
    }, cf2Env);
    expect(badMime.status).toBe(415);

    // 3. Upload valid JPEG (with real JPEG magic bytes) -> get HMAC signedUrl -> GET with signedUrl (no Bearer needed!)
    const validJpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const up = await (
      await req("/api/v1/media?channel=tokyo-2026", {
        method: "POST",
        headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "image/jpeg" },
        body: validJpegBytes,
      }, cf2Env)
    ).json();
    expect(up.success).toBe(true);
    expect(up.signedUrl).toContain("sig=");

    const signedPath = new URL(up.signedUrl).pathname + new URL(up.signedUrl).search;
    const imgOk = await req(signedPath, {}, cf2Env);
    expect(imgOk.status).toBe(200);
    expect(imgOk.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect(new Uint8Array(await imgOk.arrayBuffer())).toEqual(validJpegBytes);

    // 3b. F-03: Spoofed JPEG bytes rejected (415) & malicious XHTML XML rejected (415)
    const spoofed = await req("/api/v1/media?channel=tokyo-2026", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "image/jpeg" },
      body: "not-a-real-jpeg",
    }, cf2Env);
    expect(spoofed.status).toBe(415);

    const xssXml = await req("/api/v1/media?channel=tokyo-2026", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "text/xml" },
      body: '<?xml version="1.0"?><gpx><script xmlns="http://www.w3.org/1999/xhtml">alert(1)</script></gpx>',
    }, cf2Env);
    expect(xssXml.status).toBe(415);

    const validGpxRes = await req("/api/v1/media?channel=tokyo-2026", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/gpx+xml" },
      body: '<?xml version="1.0"?><gpx version="1.1"><trk><name>Mt Fuji</name></trk></gpx>',
    }, cf2Env);
    expect(validGpxRes.status).toBe(200);
    const validGpx = await validGpxRes.json();
    const gpxGet = await req(new URL(validGpx.signedUrl).pathname + new URL(validGpx.signedUrl).search, {}, cf2Env);
    expect(gpxGet.status).toBe(200);
    expect(gpxGet.headers.get("Content-Disposition")).toContain("attachment");
    expect(gpxGet.headers.get("Content-Security-Policy")).toContain("sandbox");
    // Clean up GPX test upload so step 5 verifies empty r2Store
    await req(`/api/v1/media/${validGpx.id}`, { method: "DELETE", headers: { Authorization: `Bearer ${MASTER}` } }, cf2Env);

    // 4. Tampered signature rejected (403)
    const imgTampered = await req(`${signedPath.slice(0, -4)}0000`, {}, cf2Env);
    expect(imgTampered.status).toBe(403);

    // 5. Delete media removes from R2 & D1
    const delMedia = await (
      await req(`/api/v1/media/${up.id}`, { method: "DELETE", headers: { Authorization: `Bearer ${MASTER}` } }, cf2Env)
    ).json();
    expect(delMedia.success).toBe(true);
    expect(r2Store.size).toBe(0);

    // 6. Workers AI parse-receipt (call 1/2) & parse-booking (call 2/2) -> 3rd call hits 429 quota guard
    const recRes = await (
      await req("/api/v1/ai/parse-receipt?channel=tokyo-2026", {
        method: "POST",
        headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
        body: { imageBase64: btoa("fake-receipt") },
      }, cf2Env)
    ).json();
    expect(recRes.success).toBe(true);
    expect(recRes.receipt.title).toBe("一蘭拉麵");
    expect(recRes.receipt.amount).toBe(1480);
    expect(recRes.remainingToday).toBe(1);

    const bookRes = await (
      await req("/api/v1/ai/parse-booking?channel=tokyo-2026", {
        method: "POST",
        headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
        body: { text: "東橫INN 確認號 6461161 12/23-12/24" },
      }, cf2Env)
    ).json();
    expect(bookRes.success).toBe(true);
    expect(bookRes.parsed.hotels[0].confirmationNo).toBe("6461161");

    const quotaHit = await req("/api/v1/ai/parse-booking?channel=tokyo-2026", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: { text: "3rd call exceeds limit" },
    }, cf2Env);
    expect(quotaHit.status).toBe(429);
  });

  it("Phase CF-3: parses UTF-8 MIME emails, blocks spoofed senders/DKIM failures, and ingests verified booking email into D1 + Resend reply", async () => {
    // 1. MIME parser UTF-8 Base64 subject + sub-address channel routing
    const b64Subject = `=?UTF-8?B?${Buffer.from("東橫INN 訂房確認 [tokyo-2026]", "utf8").toString("base64")}?=`;
    const sampleRaw = [
      `From: owner@example.com`,
      `To: import+tokyo-2026@trip-in.example.com`,
      `Subject: ${b64Subject}`,
      `Authentication-Results: mx.cloudflare.net; dkim=pass header.d=example.com; spf=pass`,
      `Content-Type: text/plain; charset=utf-8`,
      ``,
      `飯店：東橫INN 東京日本橋馬喰町 確認號 6461161 12/23-12/24`,
    ].join("\r\n");

    const parsed = parseRawEmail(sampleRaw);
    expect(parsed.subject).toBe("東橫INN 訂房確認 [tokyo-2026]");
    expect(parsed.dkimPass).toBe(true);
    expect(resolveEmailTargetChannel("import+tokyo-2026@trip-in.example.com", parsed.subject)).toBe("tokyo-2026");

    const mockAI = {
      async run() {
        return {
          response: JSON.stringify({
            hotels: [{ id: "h-mail-1", name: "東橫INN 東京日本橋馬喰町", checkIn: "2026-12-23", checkOut: "2026-12-24", confirmationNo: "6461161" }],
          }),
        };
      },
    };
    const cf3Env = {
      ...env,
      AI: mockAI,
      ALLOWED_EMAIL_SENDERS: "owner@example.com",
      RESEND_API_KEY: "re_test_123",
      RESEND_FROM_EMAIL: "noreply@trip-mail.example.com",
    };

    // 2. Spoofed unknown sender rejected
    let rejectedReason = null;
    await worker.email({
      from: "attacker@evil.test",
      to: "import+tokyo-2026@trip-in.example.com",
      raw: sampleRaw,
      setReject(r) { rejectedReason = r; },
    }, cf3Env);
    expect(rejectedReason).toContain("not authorized");

    // 3. Forged From without DKIM/SPF pass rejected
    rejectedReason = null;
    const noAuthRaw = sampleRaw.replace("dkim=pass", "dkim=fail").replace("spf=pass", "spf=fail");
    await worker.email({
      from: "owner@example.com",
      to: "import+tokyo-2026@trip-in.example.com",
      raw: noAuthRaw,
      setReject(r) { rejectedReason = r; },
    }, cf3Env);
    expect(rejectedReason).toContain("DKIM/SPF");

    // 4. Valid GWS-forwarded email ingests into D1 and sends Resend confirmation reply
    const resendCalls = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      resendCalls.push({ url: String(url), body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ id: "re_reply_1" }), { status: 200 });
    };
    try {
      await worker.email({
        from: "owner@example.com",
        to: "import+tokyo-2026@trip-in.example.com",
        raw: sampleRaw,
        setReject(r) { rejectedReason = r; },
      }, cf3Env);

      const stored = await (
        await req("/api/v1/ingest?channel=tokyo-2026", { headers: { Authorization: `Bearer ${MASTER}` } }, cf3Env)
      ).json();
      expect(stored.revision).toBe(1);
      expect(stored.data.hotels[0].confirmationNo).toBe("6461161");
      expect(resendCalls).toHaveLength(1);
      expect(resendCalls[0].url).toContain("api.resend.com");
      expect(resendCalls[0].body.to).toEqual(["owner@example.com"]);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("Phase CF-4: Durable Objects TripRoomDO (single-use ticket + Hibernatable WS broadcast) & Turnstile /share guard", async () => {
    // 1. 建立 Mock Durable Objects Namespace (串接真實 TripRoomDO)
    const sockets = [];
    const mockDoCtx = {
      acceptWebSocket(ws) {
        sockets.push(ws);
      },
      getWebSockets() {
        return [...sockets];
      },
    };
    const roomDo = new TripRoomDO(mockDoCtx, {});

    const received1 = [];
    const received2 = [];
    const makeMockWs = (bucket, meta) => ({
      _meta: meta,
      send(msg) { bucket.push(JSON.parse(msg)); },
      close() {},
      serializeAttachment(m) { this._meta = m; },
      deserializeAttachment() { return this._meta; },
    });

    // 模擬 2 條連線進入 Hibernatable WebSockets 房間
    const ws1 = makeMockWs(received1, { channel: "tokyo-2026", label: "Alice" });
    const ws2 = makeMockWs(received2, { channel: "tokyo-2026", label: "Bob" });
    mockDoCtx.acceptWebSocket(ws1);
    mockDoCtx.acceptWebSocket(ws2);

    const presenceRes = await roomDo.fetch(new Request("https://trip-room.internal/presence"));
    expect((await presenceRes.json()).count).toBe(2);

    // 2. 廣播 revision_bumped 驗證兩位旅伴都收到
    const bcRes = await roomDo.fetch(new Request("https://trip-room.internal/broadcast", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "revision_bumped", channel: "tokyo-2026", revision: 9 }),
    }));
    expect((await bcRes.json()).delivered).toBe(2);
    expect(received1[0]).toMatchObject({ type: "revision_bumped", channel: "tokyo-2026", revision: 9 });
    expect(received2[0]).toMatchObject({ type: "revision_bumped", channel: "tokyo-2026", revision: 9 });

    // 模擬 ws2 離線，廣播在線人數降為 1
    roomDo.webSocketClose(ws2);
    expect(received1.some((m) => m.type === "presence" && m.count === 1)).toBe(true);

    // 3. 驗證一次性 WS Ticket：第一次消費成功、第二次重放回 401、過期票券回 401
    let upgradedUrl = null;
    const mockDoNamespace = {
      idFromName(name) { return `do_${name}`; },
      get() {
        return {
          async fetch(doReq) {
            upgradedUrl = doReq.url;
            if (doReq.url.includes("/broadcast")) {
              return roomDo.fetch(doReq);
            }
            return new Response(JSON.stringify({ upgraded: true }), { status: 200 });
          },
        };
      },
    };
    const cf4Env = {
      ...env,
      TRIP_ROOMS: mockDoNamespace,
      TURNSTILE_SECRET_KEY: "ts-secret-key",
    };

    const ticketRes = await req("/api/v1/realtime/ticket?channel=tokyo-2026", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}` },
    }, cf4Env);
    expect(ticketRes.status).toBe(200);
    const { ticket } = await ticketRes.json();
    expect(ticket).toMatch(/^wst_/);

    // 第一次消費成功
    const firstUse = await req(`/api/v1/realtime?ticket=${ticket}`, {
      headers: { Upgrade: "websocket" },
    }, cf4Env);
    expect(firstUse.status).toBe(200);
    expect(upgradedUrl).toContain("channel=tokyo-2026");

    // 第二次重放同一張 Ticket 必遭 401 拒絕
    const replayUse = await req(`/api/v1/realtime?ticket=${ticket}`, {
      headers: { Upgrade: "websocket" },
    }, cf4Env);
    expect(replayUse.status).toBe(401);

    // 過期 Ticket 必遭 401 拒絕
    await cf4Env.TRIPS_DB.prepare(
      "INSERT INTO ws_tickets (ticket, channel, key_id, label, expires_at) VALUES (?, ?, ?, ?, ?)"
    ).bind("wst_1234567890abcdef1234567890abcdef", "tokyo-2026", "master", "expired", Date.now() - 5000).run();
    const expiredUse = await req("/api/v1/realtime?ticket=wst_1234567890abcdef1234567890abcdef", {
      headers: { Upgrade: "websocket" },
    }, cf4Env);
    expect(expiredUse.status).toBe(401);

    // 4. 驗證 POST /share 的 Turnstile 防護：缺 Token 403、驗證失敗 403、驗證成功 200、帶 Bearer Token 繞過 200
    const noTokenShare = await req("/share", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trip: { title: "Tokyo" } }),
    }, cf4Env);
    expect(noTokenShare.status).toBe(403);

    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = async () => new Response(JSON.stringify({ success: false, "error-codes": ["invalid-input-response"] }), { status: 200 });
      const badTsShare = await req("/share", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Turnstile-Response": "bad-token" },
        body: JSON.stringify({ trip: { title: "Tokyo" } }),
      }, cf4Env);
      expect(badTsShare.status).toBe(403);

      globalThis.fetch = async () => new Response(JSON.stringify({ success: true }), { status: 200 });
      const okTsShare = await req("/share", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Turnstile-Response": "good-token" },
        body: JSON.stringify({ trip: { title: "Tokyo" } }),
      }, cf4Env);
      expect(okTsShare.status).toBe(200);
      expect((await okTsShare.json()).id).toBeTruthy();

      // 帶有效 Bearer Token 可免 Turnstile 直接建立分享快照
      const bearerShare = await req("/share", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${MASTER}` },
        body: JSON.stringify({ trip: { title: "Tokyo Auth" } }),
      }, cf4Env);
      expect(bearerShare.status).toBe(200);
      expect((await bearerShare.json()).id).toBeTruthy();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("T1: supports _global channel (collections/vacayLeaves/atlasBucket/journalEntries) and excludes _-prefixed channels from /channels list", async () => {
    const wRes = await req("/api/v1/ingest?channel=_global&mode=merge", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        collection: { id: "col_ramen_1", name: "銀座 篝 拉麵", listName: "東京必吃", status: "want", rating: 5 },
        vacayLeave: { id: "vac_1", year: 2026, title: "聖誕連假特休", startDate: "2026-12-24", endDate: "2026-12-25", daysUsed: 2 },
        atlasEntry: { id: "JP", countryCode: "JP", status: "visited" },
      }),
    });
    expect(wRes.status).toBe(200);
    const wBody = await wRes.json();
    expect(wBody.summary.collections).toBe(1);
    expect(wBody.summary.vacayLeaves).toBe(1);
    expect(wBody.summary.atlasBucket).toBe(1);

    const rRes = await req("/api/v1/ingest?channel=_global", {
      headers: { Authorization: `Bearer ${MASTER}` },
    });
    const rBody = await rRes.json();
    expect(rBody.data.collections[0].name).toBe("銀座 篝 拉麵");

    // _global MUST be excluded from /api/v1/channels (and Cron daily notify scan)
    const chRes = await req("/api/v1/channels", {
      headers: { Authorization: `Bearer ${MASTER}` },
    });
    const chBody = await chRes.json();
    expect(chBody.channels).not.toContain("_global");
  });

  it("T2: Worker POST /mcp (JSON-RPC 2.0 + Sub-Key isolation) & POST /api/v1/ai/chat structured proposals", async () => {
    // 1. Issue a read-only Sub-Key for tokyo-2026
    const kRes = await req("/api/v1/keys", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({ label: "MCP-RO", permissions: ["read"], allowedChannels: ["tokyo-2026"] }),
    });
    const roToken = (await kRes.json()).key.token;

    // 2. MCP initialize & tools/list
    const initRes = await req("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    expect(initRes.status).toBe(200);
    expect((await initRes.json()).result.serverInfo.name).toBe("light-trip-plan-mcp");

    const listRes = await req("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect((await listRes.json()).result.tools.length).toBeGreaterThanOrEqual(11);

    // 3. Master writes activity via MCP add_activity
    const addRes = await req("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "add_activity", arguments: { channel: "tokyo-2026", title: "MCP 晴空塔", startDate: "2026-12-26", time: "18:00" } },
      }),
    });
    expect(addRes.status).toBe(200);
    expect((await addRes.json()).result.content[0].text).toContain('"revision": 1');

    // 4. Read-only Sub-Key can read tokyo-2026, CANNOT write (403), CANNOT read other channel (403)
    const roRead = await req("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${roToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "get_trip_summary", arguments: { channel: "tokyo-2026" } } }),
    });
    expect(roRead.status).toBe(200);

    const roWrite = await req("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${roToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "add_todo", arguments: { channel: "tokyo-2026", title: "hack" } } }),
    });
    expect(roWrite.status).toBe(403);

    const roCross = await req("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${roToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "get_trip_summary", arguments: { channel: "osaka-2026" } } }),
    });
    expect(roCross.status).toBe(403);

    // 5. POST /api/v1/ai/chat returns structured reply + proposals
    const aiEnv = {
      ...env,
      AI: {
        async run() {
          return {
            response: JSON.stringify({
              reply: "已為您準備 Day 2 拉麵提案！",
              proposals: [{ id: "p1", action: "add_place", summary: "Day 2 加入銀座篝拉麵", payload: { dayIndex: 1, name: "銀座篝拉麵" } }],
            }),
          };
        },
      },
    };
    const chatRes = await req("/api/v1/ai/chat?channel=tokyo-2026", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({ message: "幫我在 Day 2 加一家拉麵", tripContext: "Day 2: 銀座" }),
    }, aiEnv);
    expect(chatRes.status).toBe(200);
    const chatBody = await chatRes.json();
    expect(chatBody.reply).toContain("拉麵");
    expect(chatBody.proposals).toHaveLength(1);
  });

  it("T3: POST /api/v1/media/sign-batch re-signs authorized R2 media IDs and blocks cross-channel Sub-Keys", async () => {
    const r2Store = new Map();
    const r2Env = {
      ...env,
      TRIP_MEDIA: {
        async put(k, body, opts) { r2Store.set(k, { body, httpMetadata: opts?.httpMetadata }); },
        async get(k) { return r2Store.get(k) ?? null; },
        async delete(k) { r2Store.delete(k); },
      },
    };

    // Upload 1 valid PNG image to tokyo-2026 and 1 to osaka-2026
    const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const f1 = new FormData();
    f1.append("file", new Blob([pngHeader], { type: "image/png" }), "t1.png");
    const u1Res = await req("/api/v1/media?channel=tokyo-2026", { method: "POST", headers: { Authorization: `Bearer ${MASTER}` }, body: f1 }, r2Env);
    expect(u1Res.status).toBe(200);
    const u1 = await u1Res.json();
    expect(u1.id).toBeTruthy();

    const f2 = new FormData();
    f2.append("file", new Blob([pngHeader], { type: "image/png" }), "o1.png");
    const u2Res = await req("/api/v1/media?channel=osaka-2026", { method: "POST", headers: { Authorization: `Bearer ${MASTER}` }, body: f2 }, r2Env);
    expect(u2Res.status).toBe(200);
    const u2 = await u2Res.json();
    expect(u2.id).toBeTruthy();

    // Issue Sub-Key limited ONLY to tokyo-2026
    const kRes = await req("/api/v1/keys", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({ label: "TokyoOnly", permissions: ["read"], allowedChannels: ["tokyo-2026"] }),
    }, r2Env);
    const tokyoToken = (await kRes.json()).key.token;

    // Batch sign with TokyoOnly Sub-Key MUST return ONLY u1.id and omit u2.id
    const bRes = await req("/api/v1/media/sign-batch", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokyoToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [u1.id, u2.id] }),
    }, r2Env);
    expect(bRes.status).toBe(200);
    const bBody = await bRes.json();
    expect(bBody.count).toBe(1);
    expect(bBody.urls[u1.id]?.signedUrl).toContain("sig=");
    expect(bBody.urls[u2.id]).toBeUndefined();

    // Verify ETag + 304 Not Modified on GET /api/v1/media/:id
    const signedPath = new URL(bBody.urls[u1.id].signedUrl).pathname + new URL(bBody.urls[u1.id].signedUrl).search;
    const g1 = await req(signedPath, { method: "GET" }, r2Env);
    expect(g1.status).toBe(200);
    const etag = g1.headers.get("ETag");
    expect(etag).toBeTruthy();
    const g2 = await req(signedPath, { method: "GET", headers: { "If-None-Match": etag } }, r2Env);
    expect(g2.status).toBe(304);
  });

  it("Workers Free optimizations: weekly cleanup Cron purges expired D1 rows & default AI quota is 50", async () => {
    // Seed expired rows in D1
    const oldMs = Date.now() - 10 * 86400000;
    await env.TRIPS_DB.prepare("INSERT INTO idempotency_keys (channel, idem_key, revision, response_json, created_at) VALUES (?, ?, ?, ?, ?)").bind("tokyo", "old-idem", 1, "{}", oldMs).run();
    await env.TRIPS_DB.prepare("INSERT INTO ws_tickets (ticket, channel, key_id, label, expires_at) VALUES (?, ?, ?, ?, ?)").bind("old-wst", "tokyo", "master", "m", oldMs).run();
    await env.TRIPS_DB.prepare("INSERT INTO ai_daily_usage (usage_date, count) VALUES (?, ?)").bind("2020-01-01", 12).run();
    await env.TRIPS_DB.prepare("INSERT INTO cron_runs (run_date, channel, sent_at, channels_sent) VALUES (?, ?, ?, ?)").bind("2020-01-01", "tokyo", "2020-01-01T00:15:00Z", "line").run();

    // Trigger weekly cleanup Cron ("0 3 * * SUN")
    await worker.scheduled({ cron: "0 3 * * SUN" }, env, null);

    const idemLeft = await env.TRIPS_DB.prepare("SELECT COUNT(*) as c FROM idempotency_keys").first();
    const wsLeft = await env.TRIPS_DB.prepare("SELECT COUNT(*) as c FROM ws_tickets").first();
    const aiLeft = await env.TRIPS_DB.prepare("SELECT COUNT(*) as c FROM ai_daily_usage WHERE usage_date = '2020-01-01'").first();
    const cronLeft = await env.TRIPS_DB.prepare("SELECT COUNT(*) as c FROM cron_runs WHERE run_date = '2020-01-01'").first();
    expect(idemLeft.c).toBe(0);
    expect(wsLeft.c).toBe(0);
    expect(aiLeft.c).toBe(0);
    expect(cronLeft.c).toBe(0);

    // Verify default AI_DAILY_LIMIT is 50 & automatic fallback when primary model throws 5028 deprecated
    const triedModels = [];
    const aiEnv = {
      ...env,
      AI: {
        async run(model) {
          triedModels.push(model);
          if (triedModels.length === 1) {
            throw new Error("5028: model deprecated");
          }
          return { response: JSON.stringify({ reply: "OK via fallback", proposals: [] }) };
        },
      },
    };
    const chatRes = await req("/api/v1/ai/chat?channel=tokyo", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: { message: "hi" },
    }, aiEnv);
    expect(chatRes.status).toBe(200);
    const chatBody = await chatRes.json();
    expect(chatBody.remainingToday).toBe(49);
    expect(chatBody.reply).toBe("OK via fallback");
    expect(triedModels[0]).toBe("@cf/meta/llama-3.1-8b-instruct-fast");
    expect(triedModels[1]).toBe("@cf/meta/llama-4-scout-17b-16e-instruct");

    // F-06: Sub-Key with delete permission can delete single item, but CANNOT clear entire channel (403)
    const delKeyRes = await req("/api/v1/keys", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: { label: "DelCompanion", permissions: ["read", "write", "delete"], allowedChannels: ["tokyo"] },
    });
    const delToken = (await delKeyRes.json()).key.token;
    await req("/api/v1/ingest?channel=tokyo&mode=merge", {
      method: "POST",
      headers: { Authorization: `Bearer ${delToken}`, "Content-Type": "application/json" },
      body: { activity: { id: "a-del-1", title: "Temp" } },
    });
    const clearDenied = await req("/api/v1/ingest?channel=tokyo", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${delToken}` },
    });
    expect(clearDenied.status).toBe(403);
    const singleOk = await req("/api/v1/ingest?channel=tokyo&type=activities&id=a-del-1", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${delToken}` },
    });
    expect(singleOk.status).toBe(200);
  });
});
