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

  const req = (urlPath, { method = "GET", headers = {}, body } = {}, customEnv = env) =>
    worker.fetch(
      new Request(`https://worker.test${urlPath}`, {
        method,
        headers,
        body: body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
      }),
      customEnv
    );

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

  it("reports v2.4.0 d1-hybrid on /api/v1/health and falls back to kv when unbound", async () => {
    const health = await (await req("/api/v1/health")).json();
    expect(health.ok).toBe(true);
    expect(health.version).toBe("2.4.0");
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

    // 3. Upload valid JPEG -> get HMAC signedUrl -> GET with signedUrl (no Bearer needed!)
    const up = await (
      await req("/api/v1/media?channel=tokyo-2026", {
        method: "POST",
        headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "image/jpeg" },
        body: "fake-jpeg-bytes",
      }, cf2Env)
    ).json();
    expect(up.success).toBe(true);
    expect(up.signedUrl).toContain("sig=");

    const signedPath = new URL(up.signedUrl).pathname + new URL(up.signedUrl).search;
    const imgOk = await req(signedPath, {}, cf2Env);
    expect(imgOk.status).toBe(200);
    expect(await imgOk.text()).toBe("fake-jpeg-bytes");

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
});
