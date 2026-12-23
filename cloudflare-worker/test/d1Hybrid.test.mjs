// @vitest-environment node
/**
 * Real SQLite (node:sqlite) Vitest integration suite for Cloudflare Worker v2.2 Hybrid (D1 + KV).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { describe, it, expect, beforeEach } from "vitest";
import worker, { TripRoomDO, DailyDigestWorkflow } from "../worker.js";
import { parseRawEmail, resolveEmailTargetChannel } from "../lib/mimeParser.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationSql = [
  fs.readFileSync(path.resolve(__dirname, "../migrations/0001_init.sql"), "utf8"),
  fs.readFileSync(path.resolve(__dirname, "../migrations/0002_ops_and_media.sql"), "utf8"),
  fs.readFileSync(path.resolve(__dirname, "../migrations/0003_phase1_quotas.sql"), "utf8"),
  fs.readFileSync(path.resolve(__dirname, "../migrations/0004_item_rows_v4.sql"), "utf8"),
  fs.readFileSync(path.resolve(__dirname, "../migrations/0005_multi_tenant_auth.sql"), "utf8"),
  fs.readFileSync(path.resolve(__dirname, "../migrations/0005_recap_links.sql"), "utf8"),
  fs.readFileSync(path.resolve(__dirname, "../migrations/0006_invite_trip_binding.sql"), "utf8"),
  fs.readFileSync(path.resolve(__dirname, "../migrations/0007_maps_quota_usage.sql"), "utf8"),
  fs.readFileSync(path.resolve(__dirname, "../migrations/0008_refresh_tokens.sql"), "utf8"),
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
      ALLOW_DEBUG_MAGIC_TOKEN: "true",
    };
  });

  it("reports v0.4.2 d1-hybrid on /api/v1/health and falls back to kv when unbound", async () => {
    const health = await (await req("/api/v1/health")).json();
    expect(health.ok).toBe(true);
    expect(health.version).toBe("0.5.1");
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

    const d1Row = await d1.prepare("SELECT id AS channel, revision FROM trips WHERE id = ?").bind("tokyo-2026").first();
    expect(d1Row.revision).toBe(7);

    const sharePost = await (
      await req("/share", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${MASTER}` },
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
      async run(model, payload) {
        const isMultimodalReceipt =
          Array.isArray(payload?.messages?.[0]?.content) &&
          payload.messages[0].content.some((part) => part?.type === "image_url");
        if (model.includes("vision") || isMultimodalReceipt) {
          return {
            choices: [
              {
                message: {
                  content: '{"title":"一蘭拉麵","amount":1480,"currency":"JPY","date":"2026-12-24","category":"food","notes":"天然豚骨拉麵×1、替玉×1"}',
                },
              },
            ],
          };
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
    expect(recRes.model).toBe("@cf/google/gemma-4-26b-a4b-it");
    expect(recRes.receipt.title).toBe("一蘭拉麵");
    expect(recRes.receipt.amount).toBe(1480);
    expect(recRes.receipt.notes).toContain("天然豚骨拉麵");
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

    // 7. U2: PNG Magic Bytes -> data:image/png;base64,... & fallback to legacy vision model when Gemma 4 throws
    const calls = [];
    const fallbackAi = {
      async run(model, payload) {
        calls.push({ model, payload });
        if (model.includes("gemma-4")) {
          throw new Error("gemma-4 temporarily overloaded");
        }
        return {
          response: '{"title":"藥妝免稅店","amount":5500,"currency":"JPY","date":"2026-12-25","category":"shopping","notes":"合利他命、眼藥水（免稅）"}',
        };
      },
    };
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const pngBase64WithPrefix = `data:image/jpeg;base64,${Buffer.from(pngBytes).toString("base64")}`;
    const fbEnv = { ...env, AI: fallbackAi, AI_DAILY_LIMIT: "10" };
    const fbRes = await (
      await req("/api/v1/ai/parse-receipt?channel=tokyo-2026", {
        method: "POST",
        headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
        body: { imageBase64: pngBase64WithPrefix },
      }, fbEnv)
    ).json();
    expect(fbRes.success).toBe(true);
    expect(fbRes.model).toBe("@cf/meta/llama-3.2-11b-vision-instruct");
    expect(fbRes.receipt.title).toBe("藥妝免稅店");
    expect(fbRes.receipt.notes).toContain("免稅");
    expect(calls[0].model).toBe("@cf/google/gemma-4-26b-a4b-it");
    expect(calls[0].payload.messages[0].content[1].image_url.url.startsWith("data:image/png;base64,")).toBe(true);
    expect(calls[1].model).toBe("@cf/meta/llama-3.2-11b-vision-instruct");
    expect(Array.isArray(calls[1].payload.image)).toBe(true);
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
    expect(triedModels[0]).toBe("@cf/google/gemma-4-26b-a4b-it");
    expect(triedModels[1]).toBe("@cf/qwen/qwen3-30b-a3b-fp8");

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

  it("v4.0 Phase 1: AI Gateway + R-09 direct fallback, Analytics Engine (1 index), per-subject AI quota, CORS credentials (R-08), and R2 channel quota", async () => {
    const metrics = [];
    const aiCalls = [];
    const mockAnalytics = {
      writeDataPoint(pt) {
        metrics.push(pt);
      },
    };
    const r2Store = new Map();
    const mockR2 = {
      async put(k, v) { r2Store.set(k, v); },
      async get(k) { return r2Store.has(k) ? { body: r2Store.get(k), httpMetadata: { contentType: "image/png" }, size: r2Store.get(k).byteLength } : null; },
      async delete(k) { r2Store.delete(k); },
    };

    const p1Env = {
      ...env,
      ALLOWED_ORIGINS: "https://trip.imcloud.dev",
      AI_DAILY_LIMIT: "10",
      AI_PER_USER_DAILY_LIMIT: "1",
      MEDIA_QUOTA_BYTES: String(1024 * 1024), // 1 MB
      ANALYTICS: mockAnalytics,
      TRIP_MEDIA: mockR2,
      AI: {
        async run(model, payload, options) {
          aiCalls.push({ model, options });
          // 模擬首次透過 AI Gateway 觸發 7003 錯誤，驗證 R-09 自動同模型降級直連
          if (aiCalls.length === 1 && options?.gateway?.id === "default") {
            throw new Error("7003: AI Gateway temporary unavailable");
          }
          return { response: JSON.stringify({ reply: "Phase 1 OK", proposals: [] }) };
        },
      },
    };

    // 1. Health check reports aiGatewayId + analyticsBound, and CORS Allow-Credentials ONLY for whitelisted origin (R-08)
    const healthWhitelisted = await req("/api/v1/health", {
      headers: { Origin: "https://trip.imcloud.dev" },
    }, p1Env);
    expect(healthWhitelisted.headers.get("Access-Control-Allow-Origin")).toBe("https://trip.imcloud.dev");
    expect(healthWhitelisted.headers.get("Access-Control-Allow-Credentials")).toBe("true");
    const healthJson = await healthWhitelisted.json();
    expect(healthJson.aiGatewayId).toBe("default");
    expect(healthJson.analyticsBound).toBe(true);

    const healthUnmatched = await req("/api/v1/health", {
      headers: { Origin: "https://evil.example" },
    }, p1Env);
    expect(healthUnmatched.headers.get("Access-Control-Allow-Origin")).toBe("null");
    expect(healthUnmatched.headers.get("Access-Control-Allow-Credentials")).toBeNull();

    // 2. Create two sub-keys (A and B) to verify per-subject AI quota isolation
    const keyARes = await req("/api/v1/keys", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: { label: "UserA", permissions: ["read", "write"], allowedChannels: ["tokyo"] },
    }, p1Env);
    const tokenA = (await keyARes.json()).key.token;

    const keyBRes = await req("/api/v1/keys", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: { label: "UserB", permissions: ["read", "write"], allowedChannels: ["tokyo"] },
    }, p1Env);
    const tokenB = (await keyBRes.json()).key.token;

    // User A call #1: hits Gateway 7003 -> R-09 falls back direct -> succeeds!
    const chatA1 = await req("/api/v1/ai/chat?channel=tokyo", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenA}`, "Content-Type": "application/json" },
      body: { message: "hello" },
    }, p1Env);
    expect(chatA1.status).toBe(200);
    const bodyA1 = await chatA1.json();
    expect(bodyA1.viaGateway).toBe(false);
    expect(aiCalls[0].options?.gateway?.id).toBe("default");
    expect(aiCalls[1].options).toBeUndefined();

    // User A call #2: hits per-user limit (1/1) -> 429
    const chatA2 = await req("/api/v1/ai/chat?channel=tokyo", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenA}`, "Content-Type": "application/json" },
      body: { message: "second" },
    }, p1Env);
    expect(chatA2.status).toBe(429);

    // User B call #1: NOT blocked by User A -> succeeds via Gateway!
    const chatB1 = await req("/api/v1/ai/chat?channel=tokyo", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenB}`, "Content-Type": "application/json" },
      body: { message: "hi from B" },
    }, p1Env);
    expect(chatB1.status).toBe(200);
    expect((await chatB1.json()).viaGateway).toBe(true);

    // 3. Analytics Engine strictly adheres to 1 index <= 96 bytes (R-06)
    expect(metrics.length).toBeGreaterThanOrEqual(3);
    for (const pt of metrics) {
      expect(Array.isArray(pt.indexes)).toBe(true);
      expect(pt.indexes.length).toBe(1);
      expect(pt.indexes[0].length).toBeLessThanOrEqual(96);
    }

    // 4. R2 channel media quota guard (413 when existing + new > 1MB)
    await d1.prepare(
      `INSERT INTO media_files (id, channel, r2_key, content_type, size_bytes, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind("med_existing", "tokyo", "media/tokyo/med_existing.png", "image/png", 1024 * 1024 - 10, new Date().toISOString()).run();

    const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const uploadBlocked = await req("/api/v1/media?channel=tokyo", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "image/png" },
      body: pngHeader,
    }, p1Env);
    expect(uploadBlocked.status).toBe(413);
  });

  it("v4.0 Phase 2: lazy-migrates legacy channels to trip_items, handles 20 concurrent writers with 0 409s, detects same-item CAS 409, delta pull, and >900KB trips", async () => {
    // 1. Seed legacy channel via existing POST /api/v1/ingest
    const seedRes = await req("/api/v1/ingest?channel=tokyo-2026&mode=merge", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: {
        ticket: { id: "tk-1", airline: "JX", flightNo: "JX800" },
        hotel: { id: "ht-1", name: "Shinjuku Prince" },
        activity: { id: "act-1", title: "Senso-ji" },
      },
    });
    expect(seedRes.status).toBe(200);

    // 2. First GET /api/v1/trips/tokyo-2026/ops reads directly from SSOT trips/trip_items
    const firstOpsRes = await req("/api/v1/trips/tokyo-2026/ops", {
      headers: { Authorization: `Bearer ${MASTER}` },
    });
    expect(firstOpsRes.status).toBe(200);
    const firstOps = await firstOpsRes.json();
    expect(firstOps.items.length).toBeGreaterThanOrEqual(3);
    expect(firstOps.items.some((i) => i.type === "tickets" && i.id === "tk-1")).toBe(true);
    expect(firstOps.items.some((i) => i.type === "hotels" && i.id === "ht-1")).toBe(true);
    expect(firstOps.items.some((i) => i.type === "activities" && i.id === "act-1")).toBe(true);

    // 3. 20 concurrent writers updating 20 DIFFERENT places simultaneously -> ALL 20 succeed (ZERO 409!)
    const concurrentReqs = Array.from({ length: 20 }, (_, idx) =>
      req("/api/v1/trips/tokyo-2026/ops", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
        body: {
          ops: [{
            op: "upsert",
            type: "places",
            id: `p-concurrent-${idx}`,
            baseVersion: 0,
            data: { name: `Spot #${idx}`, dayIndex: idx % 5 },
          }],
        },
      })
    );
    const concurrentResults = await Promise.all(concurrentReqs);
    for (const r of concurrentResults) {
      expect(r.status).toBe(200);
    }
    const lastRev = (await concurrentResults[19].json()).revision;
    expect(lastRev).toBeGreaterThanOrEqual(21);

    // 4. Same-item optimistic lock conflict (stale baseVersion = 0 on p-concurrent-0 which is now v1) -> 409
    const staleRes = await req("/api/v1/trips/tokyo-2026/ops", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: {
        ops: [{
          op: "upsert",
          type: "places",
          id: "p-concurrent-0",
          baseVersion: 0,
          data: { name: "Stale Overwrite" },
        }],
      },
    });
    expect(staleRes.status).toBe(409);
    const staleBody = await staleRes.json();
    expect(staleBody.conflict.currentVersion).toBe(1);
    expect(staleBody.conflict.currentData.name).toBe("Spot #0");

    // 5. Soft delete + incremental delta pull (sinceRevision = lastRev) returns ONLY the new delete
    const delRes = await req("/api/v1/trips/tokyo-2026/ops", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: {
        ops: [{ op: "delete", type: "places", id: "p-concurrent-1", baseVersion: 1 }],
      },
    });
    expect(delRes.status).toBe(200);

    const deltaRes = await req(`/api/v1/trips/tokyo-2026/ops?sinceRevision=${lastRev}`, {
      headers: { Authorization: `Bearer ${MASTER}` },
    });
    const delta = await deltaRes.json();
    expect(delta.incremental).toBe(true);
    expect(delta.items).toHaveLength(0);
    expect(delta.deletedItems).toHaveLength(1);
    expect(delta.deletedItems[0].id).toBe("p-concurrent-1");

    // 6. >900KB total trip across 20 items x 50KB = 1MB succeeds with ZERO single-row 900KB ceiling
    const bigText = "A".repeat(50 * 1024);
    for (let i = 0; i < 20; i++) {
      const r = await req("/api/v1/trips/huge-trip/ops", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
        body: {
          ops: [{ op: "upsert", type: "journals", id: `j-${i}`, data: { body: bigText } }],
        },
      });
      expect(r.status).toBe(200);
    }
    const hugeRead = await (await req("/api/v1/trips/huge-trip/ops", {
      headers: { Authorization: `Bearer ${MASTER}` },
    })).json();
    expect(hugeRead.items).toHaveLength(20);
  });

  it("v4.0 Phase 3: TripRoomDO member presence & soft-lock, live read-only share token, and server-side viewer price filtering", async () => {
    // 1. Seed a trip with both a place (with price) and an expense
    await req("/api/v1/trips/live-tokyo/ops", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: {
        ops: [
          { op: "upsert", type: "places", id: "p1", data: { name: "Skytree", price: 3500 } },
          { op: "upsert", type: "expenses", id: "e1", data: { title: "Ramen", amount: 1200, priceTWD: 260 } },
        ],
      },
    });

    // 2. Enable Live Read-Only Share with includeCosts = false
    const shareRes = await req("/api/v1/trips/live-tokyo/live-share", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: { enabled: true, includeCosts: false },
    });
    expect(shareRes.status).toBe(200);
    const { liveShareToken } = await shareRes.json();
    expect(liveShareToken).toMatch(/^live_/);

    // 3. Public GET /api/v1/trips/live-tokyo/live-ops strips expenses and price fields!
    const liveOpsRes = await req(`/api/v1/trips/live-tokyo/live-ops?token=${liveShareToken}`);
    expect(liveOpsRes.status).toBe(200);
    const liveOps = await liveOpsRes.json();
    expect(liveOps.items).toHaveLength(1);
    expect(liveOps.items[0].id).toBe("p1");
    expect(liveOps.items[0].data.price).toBeUndefined();

    // 4. Public GET /api/v1/realtime/viewer-ticket issues a viewer ticket (rejects wrong token)
    const badTicket = await req("/api/v1/realtime/viewer-ticket?channel=live-tokyo&token=live_wrongtoken123456", {}, {
      ...env,
      TRIP_ROOMS: { idFromName: (n) => n, get: () => ({ fetch: async () => new Response("ok") }) },
    });
    expect(badTicket.status).toBe(403);

    const goodTicket = await req(`/api/v1/realtime/viewer-ticket?channel=live-tokyo&token=${liveShareToken}&name=Alice`, {}, {
      ...env,
      TRIP_ROOMS: { idFromName: (n) => n, get: () => ({ fetch: async () => new Response("ok") }) },
    });
    expect(goodTicket.status).toBe(200);
    const ticketJson = await goodTicket.json();
    expect(ticketJson.role).toBe("viewer");
    expect(ticketJson.includeCosts).toBe(false);

    // 5. TripRoomDO presence + soft-lock + viewer op_applied price stripping
    const sockets = [];
    const editorMsgs = [];
    const viewerMsgs = [];
    const makeWs = (bucket, initMeta) => {
      let meta = initMeta;
      return {
        send(m) { bucket.push(JSON.parse(m)); },
        serializeAttachment(v) { meta = v; },
        deserializeAttachment() { return meta; },
      };
    };
    const editorWs = makeWs(editorMsgs, { channel: "live-tokyo", label: "Owner", role: "editor", includeCosts: true });
    const viewerWs = makeWs(viewerMsgs, { channel: "live-tokyo", label: "Alice", role: "viewer", includeCosts: false });
    sockets.push(editorWs, viewerWs);

    const room = new TripRoomDO({ getWebSockets: () => [...sockets] }, {});
    // Editor sends focus (soft-lock)
    room.webSocketMessage(editorWs, JSON.stringify({ type: "focus", activeDay: 2, editingKey: "places:p1" }));
    const presenceMsg = viewerMsgs.find((m) => m.type === "presence");
    expect(presenceMsg.count).toBe(2);
    expect(presenceMsg.members.find((m) => m.label === "Owner").editingKey).toBe("places:p1");

    // Viewer attempts soft-lock -> ignored (editingKey forced null)
    room.webSocketMessage(viewerWs, JSON.stringify({ type: "focus", activeDay: 1, editingKey: "places:p1" }));
    const lastPresence = editorMsgs[editorMsgs.length - 1];
    expect(lastPresence.members.find((m) => m.label === "Alice").editingKey).toBeNull();

    // Broadcast op_applied with both place (price) + expense -> Editor gets all, Viewer gets filtered without prices!
    await room.fetch(new Request("https://trip-room.internal/broadcast", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "op_applied",
        channel: "live-tokyo",
        revision: 2,
        ops: [
          { op: "upsert", type: "places", id: "p2", data: { name: "Sushi", price: 5000 } },
          { op: "upsert", type: "expenses", id: "e2", data: { title: "Taxi", cost: 900 } },
        ],
      }),
    }));
    const editorOp = editorMsgs.find((m) => m.type === "op_applied");
    const viewerOp = viewerMsgs.find((m) => m.type === "op_applied");
    expect(editorOp.ops).toHaveLength(2);
    expect(viewerOp.ops).toHaveLength(1);
    expect(viewerOp.ops[0].id).toBe("p2");
    expect(viewerOp.ops[0].data.price).toBeUndefined();
  });

  it("v4.0 Phase 4: invite-gated Magic Link registration, First-Party Cookie JWT, tampered JWT rejection, cross-tenant /user/global isolation, and trip_members RBAC", async () => {
    // 1. Admin creates an invite code with maxUses = 2
    const invRes = await req("/api/v1/invites", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: { code: "FRIENDS-2026", maxUses: 2 },
    });
    expect(invRes.status).toBe(201);

    // Helper: Magic Link request + verify
    const loginViaMagicLink = async (email, inviteCode) => {
      const reqRes = await req("/api/v1/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: { email, inviteCode },
      });
      expect(reqRes.status).toBe(200);
      const { debugToken } = await reqRes.json();
      const verRes = await req("/api/v1/auth/magic-link/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: { token: debugToken },
      });
      return { debugToken, verRes };
    };

    // 2. Alice registers with FRIENDS-2026 (1/2) -> receives HttpOnly Secure SameSite=Lax Cookie + JWT
    const alice = await loginViaMagicLink("alice@example.com", "FRIENDS-2026");
    expect(alice.verRes.status).toBe(200);
    const setCookie = alice.verRes.headers.get("Set-Cookie") || "";
    expect(setCookie).toContain("ltp_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=Lax");
    const aliceData = await alice.verRes.json();
    const aliceJwt = aliceData.accessToken;

    // Replay of same single-use Magic Link -> 401
    const replayRes = await req("/api/v1/auth/magic-link/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: { token: alice.debugToken },
    });
    expect(replayRes.status).toBe(401);

    // 3. Bob registers with FRIENDS-2026 (2/2) -> 200
    const bob = await loginViaMagicLink("bob@example.com", "FRIENDS-2026");
    expect(bob.verRes.status).toBe(200);
    const bobJwt = (await bob.verRes.json()).accessToken;

    // 4. Charlie tries exhausted FRIENDS-2026 (3rd user) -> blocked immediately at /magic-link (400) before burning Resend quota
    const charlieReq = await req("/api/v1/auth/magic-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: { email: "charlie@example.com", inviteCode: "FRIENDS-2026" },
    });
    expect(charlieReq.status).toBe(400);

    // 5. Cookie-based auth (/api/v1/auth/me) works & tampered JWT is rejected
    const meRes = await req("/api/v1/auth/me", {
      headers: { Cookie: `ltp_session=${encodeURIComponent(aliceJwt)}` },
    });
    const meBody = await meRes.json();
    expect(meBody.authenticated).toBe(true);
    expect(meBody.user.email).toBe("alice@example.com");

    const tamperedJwt = `${aliceJwt.slice(0, -4)}AAAA`;
    const tamperedMe = await (await req("/api/v1/auth/me", {
      headers: { Authorization: `Bearer ${tamperedJwt}` },
    })).json();
    expect(tamperedMe.authenticated).toBe(false);

    // 6. Strict /api/v1/user/global cross-tenant isolation
    const aliceGlobalWrite = await req("/api/v1/user/global", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${aliceJwt}`, "Content-Type": "application/json" },
      body: { ops: [{ op: "upsert", type: "collections", id: "col-1", data: { name: "Alice Secret Cafe" } }] },
    });
    expect(aliceGlobalWrite.status).toBe(200);

    const bobGlobalRead = await (await req("/api/v1/user/global", {
      headers: { Authorization: `Bearer ${bobJwt}` },
    })).json();
    expect(bobGlobalRead.data.collections).toHaveLength(0);

    // 7. Cross-tenant trip RBAC: Alice creates private trip -> Bob gets 403 -> viewer (GET ok, PATCH 403) -> editor (PATCH 200)
    const aliceCreate = await req("/api/v1/trips/alice-kyoto/ops", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${aliceJwt}`, "Content-Type": "application/json" },
      body: { ops: [{ op: "upsert", type: "places", id: "k1", data: { name: "Kiyomizu-dera" } }] },
    });
    expect(aliceCreate.status).toBe(200);

    const bobDenied = await req("/api/v1/trips/alice-kyoto/ops", {
      headers: { Authorization: `Bearer ${bobJwt}` },
    });
    expect(bobDenied.status).toBe(403);

    // Alice invites Bob as viewer
    const addViewer = await req("/api/v1/trips/alice-kyoto/members", {
      method: "POST",
      headers: { Authorization: `Bearer ${aliceJwt}`, "Content-Type": "application/json" },
      body: { email: "bob@example.com", role: "viewer" },
    });
    expect(addViewer.status).toBe(200);

    const bobReadOk = await req("/api/v1/trips/alice-kyoto/ops", {
      headers: { Authorization: `Bearer ${bobJwt}` },
    });
    expect(bobReadOk.status).toBe(200);

    const bobWriteDenied = await req("/api/v1/trips/alice-kyoto/ops", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${bobJwt}`, "Content-Type": "application/json" },
      body: { ops: [{ op: "upsert", type: "places", id: "k2", data: { name: "Gion" } }] },
    });
    expect(bobWriteDenied.status).toBe(403);

    // Alice upgrades Bob to editor -> Bob can PATCH
    await req("/api/v1/trips/alice-kyoto/members", {
      method: "POST",
      headers: { Authorization: `Bearer ${aliceJwt}`, "Content-Type": "application/json" },
      body: { email: "bob@example.com", role: "editor" },
    });
    const bobWriteOk = await req("/api/v1/trips/alice-kyoto/ops", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${bobJwt}`, "Content-Type": "application/json" },
      body: { ops: [{ op: "upsert", type: "places", id: "k2", data: { name: "Gion" } }] },
    });
    expect(bobWriteOk.status).toBe(200);
  });

  it("v0.4.2: exposes Version Metadata, enforces Native Rate Limiters (exempting /auth/me), runs DailyDigestWorkflow in batches of 5, and locks AI Search to folder=media/<ch>/", async () => {
    const capturedSearchArgs = [];
    const createdWorkflows = [];
    let authRlAllowed = true;

    const v41Env = {
      ...env,
      CF_VERSION_METADATA: { id: "ver-410-abcdef12", tag: "v0.4.2", timestamp: "2026-12-02T05:50:00Z" },
      AUTH_RATE_LIMITER: {
        limit: async () => ({ success: authRlAllowed }),
      },
      API_RATE_LIMITER: {
        limit: async ({ key }) => ({ success: !String(key).includes("throttled") }),
      },
      TRIP_SEARCH: {
        search: async (args) => {
          capturedSearchArgs.push(args);
          return {
            data: [
              { filename: "media/tokyo2026/hotel-conf.pdf", score: 0.92, content: [{ text: "Check-out is 11:00 AM with free breakfast." }] },
            ],
          };
        },
      },
      AI: {
        run: async () => ({ response: "Check-out is at 11:00 AM and breakfast is included." }),
      },
      DIGEST_WORKFLOW: {
        create: async ({ id, params }) => {
          if (createdWorkflows.some((w) => w.id === id)) {
            const err = new Error("Workflow instance already exists");
            err.code = 10405;
            throw err;
          }
          createdWorkflows.push({ id, params });
          return { id };
        },
        get: async (id) => ({
          status: async () => ({ status: "complete", output: { id, batches: 2 } }),
        }),
      },
    };

    // 1. Version Metadata & Binding flags on /api/v1/health
    const hRes = await req("/api/v1/health", {}, v41Env);
    const hBody = await hRes.json();
    expect(hBody.version).toBe("0.5.1");
    expect(hBody.workerDeployment.id).toBe("ver-410-abcdef12");
    expect(hBody.rateLimiterBound).toBe(true);
    expect(hBody.workflowBound).toBe(true);
    expect(hBody.aiSearchBound).toBe(true);

    // 2. AUTH_RATE_LIMITER blocks POST /auth/magic-link with 429, while GET /auth/me stays 200
    authRlAllowed = false;
    const blockedMagic = await req("/api/v1/auth/magic-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: { email: "test@example.com" },
    }, v41Env);
    expect(blockedMagic.status).toBe(429);
    expect(blockedMagic.headers.get("Retry-After")).toBe("60");

    const meStillOk = await req("/api/v1/auth/me", {}, v41Env);
    expect(meStillOk.status).toBe(200);
    authRlAllowed = true;

    // 3. AI Search strictly enforces folder = "media/<channel>/" (trailing slash!) and works via MCP 13th tool
    const searchRes = await req("/api/v1/ai/search", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: { channel: "tokyo2026", query: "What time is check-out?", filters: { folder: "media/other/" } },
    }, v41Env);
    expect(searchRes.status).toBe(200);
    const searchJson = await searchRes.json();
    expect(searchJson.folder).toBe("media/tokyo2026/");
    expect(searchJson.sources).toHaveLength(1);
    expect(capturedSearchArgs[0].filters).toEqual({
      type: "eq",
      key: "folder",
      value: "media/tokyo2026/",
    });

    const mcpList = await req("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    }, v41Env);
    const mcpListJson = await mcpList.json();
    expect(mcpListJson.result.tools.some((t) => t.name === "search_trip_docs")).toBe(true);

    // 4. DailyDigestWorkflow batches 7 channels into 2 unique steps (5 + 2) & scheduled() swallows 10405 duplicate ID
    const wf = new DailyDigestWorkflow({}, v41Env);
    const stepNames = [];
    const mockStep = {
      do: async (name, optsOrFn, maybeFn) => {
        stepNames.push(name);
        const fn = typeof optsOrFn === "function" ? optsOrFn : maybeFn;
        return await fn();
      },
    };
    const wfOut = await wf.run({
      payload: {
        targetDate: "2026-12-24",
        dryRun: true,
        channels: ["c1", "c2", "c3", "c4", "c5", "c6", "c7"],
      },
    }, mockStep);
    expect(wfOut.totalChannels).toBe(7);
    expect(wfOut.batches).toBe(2);
    expect(stepNames).toEqual(["collect-channels", "dispatch-batch-0", "dispatch-batch-1"]);

    // Cron scheduled() twice on same day -> second 10405 duplicate is safely swallowed
    await worker.scheduled({ cron: "15 0 * * *" }, v41Env, null);
    await worker.scheduled({ cron: "15 0 * * *" }, v41Env, null);
    expect(createdWorkflows).toHaveLength(1);

    // Admin status endpoint
    const stRes = await req(`/api/v1/workflows/digest/${createdWorkflows[0].id}`, {
      headers: { Authorization: `Bearer ${MASTER}` },
    }, v41Env);
    expect(stRes.status).toBe(200);
    const stJson = await stRes.json();
    expect(stJson.status.status).toBe("complete");
  });

  it("v0.4.2: /api/v1/channels?meta=true returns lightweight metadata and enforces Sub-Key RBAC & MCP list_channels scoping", async () => {
    // 1. Seed two trip channels via /api/v1/ingest + one _global channel
    await req("/api/v1/ingest?channel=tokyo-2026&mode=replace", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        trip: { title: "2026 Tokyo 聖誕跨年", startDate: "2026-12-23", endDate: "2027-01-03" },
        activities: [{ id: "a1", title: "淺草寺", startDate: "2026-12-24" }],
      }),
    });
    await req("/api/v1/ingest?channel=osaka-2027&mode=replace", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        trip: { title: "2027 大阪賞櫻", startDate: "2027-04-01", endDate: "2027-04-06" },
        activities: [{ id: "a2", title: "大阪城", startDate: "2027-04-02" }],
      }),
    });
    await req("/api/v1/ingest?channel=_global&mode=replace", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({ collections: [{ id: "c1", name: "口袋咖啡" }] }),
    });

    // 2. Master Admin ?meta=true sees both trip channels with extracted title/dates and excludes _global
    const adminRes = await req("/api/v1/channels?meta=true", {
      headers: { Authorization: `Bearer ${MASTER}` },
    });
    expect(adminRes.status).toBe(200);
    const adminData = await adminRes.json();
    expect(adminData.channels).toEqual(["osaka-2027", "tokyo-2026"]);
    const tokyoMeta = adminData.items.find((i) => i.channel === "tokyo-2026");
    expect(tokyoMeta.title).toBe("2026 Tokyo 聖誕跨年");
    expect(tokyoMeta.startDate).toBe("2026-12-23");
    expect(tokyoMeta.revision).toBeGreaterThanOrEqual(1);

    // 3. Scoped read+write Sub-Key (only tokyo-2026 + _global) sees ONLY tokyo-2026
    const keyRes = await req("/api/v1/keys", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({ label: "TokyoOnly", permissions: ["read", "write"], allowedChannels: ["tokyo-2026", "_global"] }),
    });
    const scopedToken = (await keyRes.json()).key.token;

    const subRes = await req("/api/v1/channels?meta=true", {
      headers: { Authorization: `Bearer ${scopedToken}` },
    });
    expect(subRes.status).toBe(200);
    const subData = await subRes.json();
    expect(subData.channels).toEqual(["tokyo-2026"]);
    expect(subData.items).toHaveLength(1);

    // 4. MCP list_channels with scoped Sub-Key also returns ONLY tokyo-2026
    const mcpRes = await req("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${scopedToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "list_channels", arguments: {} } }),
    });
    expect(mcpRes.status).toBe(200);
    const mcpPayload = JSON.parse((await mcpRes.json()).result.content[0].text);
    expect(mcpPayload.channels).toEqual(["tokyo-2026"]);

    // 5. write-only Sub-Key is rejected with 403 on /api/v1/channels
    const woRes = await req("/api/v1/keys", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({ label: "WriteOnly", permissions: ["write"], allowedChannels: ["*"] }),
    });
    const woToken = (await woRes.json()).key.token;
    const woChRes = await req("/api/v1/channels?meta=true", {
      headers: { Authorization: `Bearer ${woToken}` },
    });
    expect(woChRes.status).toBe(403);
  });

  it("v0.5.0 POST /api/v1/ai/extract-places: enforces auth, blocks SSRF payloads & redirects, and extracts places from text", async () => {
    const aiEnv = {
      ...env,
      AI: {
        run: async () => ({
          response: JSON.stringify({
            places: [
              { name: "築地場外市場", city: "Tokyo", category: "restaurant", suggestedDurationMin: 90, note: "海鮮丼早午餐" },
              { name: "麻布台之丘", city: "Tokyo", category: "attraction", suggestedDurationMin: 90, note: "東京鐵塔夜景" },
            ],
          }),
        }),
      },
    };

    // 1. Unauthenticated -> 401
    const unauth = await req("/api/v1/ai/extract-places", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "東京攻略" }),
    }, aiEnv);
    expect(unauth.status).toBe(401);

    // 2. SSRF payloads -> 400
    const ssrfUrls = [
      "http://127.0.0.1/admin",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::ffff:127.0.0.1]/",
      "http://0x7f000001/",
      "file:///etc/passwd",
      "http://localhost:8787/",
    ];
    for (const badUrl of ssrfUrls) {
      const ssrfRes = await req("/api/v1/ai/extract-places", {
        method: "POST",
        headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
        body: JSON.stringify({ url: badUrl }),
      }, aiEnv);
      expect([400, 403]).toContain(ssrfRes.status);
    }

    // 3. 302 redirect to internal metadata IP -> 400 (R-05)
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = async () => new Response(null, {
        status: 302,
        headers: { Location: "http://169.254.169.254/latest/meta-data" },
      });
      const redirRes = await req("/api/v1/ai/extract-places", {
        method: "POST",
        headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
        body: JSON.stringify({ url: "https://public-blog.example.com/tokyo" }),
      }, aiEnv);
      expect([400, 403]).toContain(redirRes.status);
    } finally {
      globalThis.fetch = origFetch;
    }

    // 4. Valid text extraction with read-only Sub-Key (R-05) -> 200
    const roKeyRes = await req("/api/v1/keys", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({ label: "ReadOnlyAI", permissions: ["read"], allowedChannels: ["*"] }),
    }, aiEnv);
    const roToken = (await roKeyRes.json()).key.token;

    const okRes = await req("/api/v1/ai/extract-places", {
      method: "POST",
      headers: { Authorization: `Bearer ${roToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text: "早上逛築地場外市場，傍晚去麻布台之丘看夜景。" }),
    }, aiEnv);
    expect(okRes.status).toBe(200);
    const okData = await okRes.json();
    expect(okData.success).toBe(true);
    expect(okData.places).toHaveLength(2);
    expect(okData.places[0].name).toBe("築地場外市場");
  });

  it("F-01/F-02/F-03 Audit Regression: blocks cross-tenant IDOR across all legacy routes & MCP, blocks legacy channel hijack, and enforces atomic concurrent CAS 409", async () => {
    // 1. 建立邀請碼並註冊 User A 與 User B
    const invRes = await req("/api/v1/invites", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: { code: "AUDIT2026", maxUses: 5 },
    });
    expect(invRes.status).toBe(201);

    const registerUser = async (email) => {
      const mlRes = await req("/api/v1/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: { email, inviteCode: "AUDIT2026" },
      });
      expect(mlRes.status).toBe(200);
      const { debugToken } = await mlRes.json();
      const vRes = await req("/api/v1/auth/magic-link/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: { token: debugToken },
      });
      expect(vRes.status).toBe(200);
      const { accessToken } = await vRes.json();
      return accessToken;
    };

    const tokenA = await registerUser("usera@example.com");
    const tokenB = await registerUser("userb@example.com");

    // 2. User B 建立自己的私有頻道 trip-b 並寫入一筆景點
    const createB = await req("/api/v1/trips/trip-b/ops", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokenB}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        ops: [{ op: "upsert", type: "places", id: "p-b1", data: { id: "p-b1", name: "User B Secret Spot" } }],
      }),
    });
    expect(createB.status).toBe(200);

    // 3. F-01：User A 嘗試透過所有舊路由與 MCP 越權存取 trip-b，全數必須回 403 Forbidden
    const idorChecks = [
      req("/api/v1/ingest?channel=trip-b", { method: "GET", headers: { Authorization: `Bearer ${tokenA}` } }),
      req("/api/v1/ingest?channel=trip-b", {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenA}`, "Content-Type": "application/json" },
        body: JSON.stringify({ activities: [{ id: "hack", title: "Pwned" }] }),
      }),
      req("/api/v1/ingest?channel=trip-b", { method: "DELETE", headers: { Authorization: `Bearer ${tokenA}` } }),
      req("/api/v1/export?channel=trip-b&format=json", { method: "GET", headers: { Authorization: `Bearer ${tokenA}` } }),
      req(
        "/api/v1/realtime/ticket?channel=trip-b",
        { method: "POST", headers: { Authorization: `Bearer ${tokenA}` } },
        { ...env, TRIP_ROOMS: { idFromName: () => "room", get: () => ({ fetch: async () => new Response("ok") }) } }
      ),
      req("/mcp", {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenA}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 99,
          method: "tools/call",
          params: { name: "get_trip_summary", arguments: { channel: "trip-b" } },
        }),
      }),
    ];
    const idorResults = await Promise.all(idorChecks);
    for (const res of idorResults) {
      expect(res.status).toBe(403);
    }

    // 4. F-02：在舊 channels 表建立尚未遷移的歷史頻道 legacy-vip，User A 嘗試寫入搶佔必須回 403
    await env.TRIPS_DB.prepare(
      "INSERT INTO channels (channel, revision, payload_json, updated_at) VALUES (?, 1, ?, ?)"
    ).bind("legacy-vip", JSON.stringify({ activities: [] }), new Date().toISOString()).run();

    const hijackRes = await req("/api/v1/trips/legacy-vip/ops", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokenA}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        ops: [{ op: "upsert", type: "places", id: "hijack-1", data: { id: "hijack-1", name: "Hijack" } }],
      }),
    });
    expect(hijackRes.status).toBe(403);

    // 5. F-03：雙人同毫秒併發以相同 baseVersion: 1 寫入同一筆 p-b1，必須 1 筆 200、1 筆 409 Conflict
    const [r1, r2] = await Promise.all([
      req("/api/v1/trips/trip-b/ops", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${tokenB}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          ops: [{ op: "upsert", type: "places", id: "p-b1", baseVersion: 1, data: { id: "p-b1", name: "Edit 1" } }],
        }),
      }),
      req("/api/v1/trips/trip-b/ops", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${tokenB}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          ops: [{ op: "upsert", type: "places", id: "p-b1", baseVersion: 1, data: { id: "p-b1", name: "Edit 2" } }],
        }),
      }),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
  });

  it("Dual-table sync & self-heal: mirrors /api/v1/ingest PATCH writes & DELETE tombstones into initialized trip_items and catches up lagging trips", async () => {
    // 1. 先透過 /ingest 寫入初始活動並初始化 trips/trip_items
    const seedRes = await req("/api/v1/ingest?channel=dual-sync&mode=merge", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: {
        activities: [
          { id: "act-1224-05", title: "丸之內點燈", startDate: "2026-12-24", time: "20:15", notes: "舊版備註" },
        ],
      },
    });
    expect(seedRes.status).toBe(200);

    const initOps = await (await req("/api/v1/trips/dual-sync/ops", {
      headers: { Authorization: `Bearer ${MASTER}` },
    })).json();
    expect(initOps.revision).toBe(1);
    expect(initOps.items.find((i) => i.id === "act-1224-05")?.data?.notes).toBe("舊版備註");

    // 2. 模擬外部 AI / MCP 透過 PATCH /api/v1/ingest 更新該活動
    const patchRes = await req("/api/v1/ingest?channel=dual-sync", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: {
        activities: [
          { id: "act-1224-05", time: "20:00", notes: "新版備註：21:00–22:00 收攤" },
        ],
      },
    });
    expect(patchRes.status).toBe(200);

    // 3. 驗證 /api/v1/trips/dual-sync/ops 立即看到最新備註與 revision = 2
    const afterOps = await (await req("/api/v1/trips/dual-sync/ops", {
      headers: { Authorization: `Bearer ${MASTER}` },
    })).json();
    expect(afterOps.revision).toBe(2);
    const syncedItem = afterOps.items.find((i) => i.id === "act-1224-05");
    expect(syncedItem?.data?.time).toBe("20:00");
    expect(syncedItem?.data?.notes).toBe("新版備註：21:00–22:00 收攤");

    // 4. 模擬舊版殘留情境：人為插入領先版本的舊 channels 列（Rev 10），驗證讀取 ops 自動自癒追平
    await env.TRIPS_DB.prepare(
      "INSERT OR REPLACE INTO channels (channel, revision, payload_json, updated_at) VALUES (?, 10, ?, ?)"
    ).bind(
      "dual-sync",
      JSON.stringify({
        activities: [
          { id: "act-1224-05", title: "丸之內點燈", startDate: "2026-12-24", time: "19:45", notes: "自癒後最新備註" },
        ],
      }),
      new Date().toISOString()
    ).run();

    const healedOps = await (await req("/api/v1/trips/dual-sync/ops", {
      headers: { Authorization: `Bearer ${MASTER}` },
    })).json();
    expect(healedOps.revision).toBe(10);
    expect(healedOps.items.find((i) => i.id === "act-1224-05")?.data?.notes).toBe("自癒後最新備註");

    // 5. 反向雙表同步：透過 PATCH /ops 編輯項目後，GET /api/v1/ingest 也應立即讀到最新內容
    const opsPatchRes = await req("/api/v1/trips/dual-sync/ops", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        ops: [
          {
            op: "upsert",
            type: "activities",
            id: "act-1224-05",
            data: { id: "act-1224-05", title: "丸之內點燈", startDate: "2026-12-24", time: "19:30", notes: "由前端 /ops 編輯回寫" },
          },
        ],
      }),
    });
    expect(opsPatchRes.status).toBe(200);
    const ingestAfterOps = await (await req("/api/v1/ingest?channel=dual-sync", {
      headers: { Authorization: `Bearer ${MASTER}` },
    })).json();
    expect(ingestAfterOps.revision).toBe(11);
    expect(ingestAfterOps.data?.activities?.find((a) => a.id === "act-1224-05")?.notes).toBe("由前端 /ops 編輯回寫");

    // 6. 同批多筆 CAS 衝突 (409) 回滾時，必須無損還原前一筆之原始 data_json（不可清空為 {}）
    const curOps = await (await req("/api/v1/trips/dual-sync/ops", {
      headers: { Authorization: `Bearer ${MASTER}` },
    })).json();
    const actVer = curOps.items.find((i) => i.id === "act-1224-05")?.version;
    const conflictRes = await req("/api/v1/trips/dual-sync/ops", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        ops: [
          {
            op: "upsert",
            type: "activities",
            id: "act-1224-05",
            baseVersion: actVer,
            data: { id: "act-1224-05", title: "不應留存的暫態更新" },
          },
          {
            op: "upsert",
            type: "activities",
            id: "nonexistent-item",
            baseVersion: 99,
            data: { id: "nonexistent-item", title: "觸發 409" },
          },
        ],
      }),
    });
    expect(conflictRes.status).toBe(409);
    const afterRollback = await (await req("/api/v1/trips/dual-sync/ops", {
      headers: { Authorization: `Bearer ${MASTER}` },
    })).json();
    const rolledBackItem = afterRollback.items.find((i) => i.id === "act-1224-05");
    expect(rolledBackItem?.version).toBe(actVer);
    expect(rolledBackItem?.data?.notes).toBe("由前端 /ops 編輯回寫");

    // 7. DELETE /api/v1/ingest?channel=dual-sync 清空頻道時，trips 與 trip_items 也必須同步清除
    const clearRes = await req("/api/v1/ingest?channel=dual-sync", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${MASTER}` },
    });
    expect(clearRes.status).toBe(200);
    const tripRowAfterClear = await env.TRIPS_DB.prepare("SELECT id FROM trips WHERE id = ?").bind("dual-sync").first();
    const itemCountAfterClear = await env.TRIPS_DB.prepare("SELECT COUNT(*) AS cnt FROM trip_items WHERE trip_id = ?").bind("dual-sync").first();
    expect(tripRowAfterClear).toBeNull();
    expect(Number(itemCountAfterClear?.cnt || 0)).toBe(0);
  });

  it("blocks Magic Link open redirect, enforces GOOGLE_CLIENT_ID Fail-Closed, blocks KV channel squatting, and reverse self-heals d1ReadChannel", async () => {
    const sentEmails = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const target = typeof input === "string" ? input : input?.url || "";
      if (target.includes("api.resend.com/emails")) {
        sentEmails.push(JSON.parse(init?.body || "{}"));
        return new Response(JSON.stringify({ id: "email_mock_1" }), { status: 200 });
      }
      return origFetch(input, init);
    };

    try {
      const secEnv = {
        ...env,
        RESEND_API_KEY: "re_test_key",
        RESEND_FROM_EMAIL: "noreply@trip.imcloud.dev",
        ALLOWED_ORIGINS: "https://trip.imcloud.dev,http://localhost:5173",
      };
      const secReq = (path, init = {}) =>
        worker.fetch(new Request(`https://worker.test${path}`, init), secEnv, { waitUntil: () => {} });

      // 1. Magic Link 惡意 redirectOrigin 不可被注入驗證連結
      const mlRes = await secReq("/api/v1/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "victim@example.com",
          redirectOrigin: "https://evil.attacker.com",
        }),
      });
      expect(mlRes.status).toBe(200);
      expect(sentEmails.length).toBe(1);
      expect(sentEmails[0].html).toContain("https://trip.imcloud.dev/?magicToken=");
      expect(sentEmails[0].html).not.toContain("evil.attacker.com");

      // 2. 未配置 GOOGLE_CLIENT_ID 時，/api/v1/auth/google 必須 Fail-Closed 拒絕
      const fakeHeader = btoa(JSON.stringify({ alg: "RS256", kid: "k1" })).replace(/=+$/, "");
      const fakePayload = btoa(JSON.stringify({
        iss: "https://accounts.google.com",
        aud: "third-party-app.apps.googleusercontent.com",
        email: "attacker@example.com",
        email_verified: true,
        exp: Math.floor(Date.now() / 1000) + 3600,
      })).replace(/=+$/, "");
      const googleRes = await secReq("/api/v1/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken: `${fakeHeader}.${fakePayload}.fakesig` }),
      });
      expect(googleRes.status).toBe(401);
      const googleErr = await googleRes.json();
      expect(googleErr.error).toContain("GOOGLE_CLIENT_ID");
    } finally {
      globalThis.fetch = origFetch;
    }

    // 3. 反向自癒：當 trips.revision 領先 channels.revision 時，GET /api/v1/ingest 自動從 trip_items 重組最新狀態
    const nowIso = new Date().toISOString();
    await env.TRIPS_DB.prepare(
      "INSERT OR REPLACE INTO channels (channel, revision, payload_json, updated_at) VALUES (?, ?, ?, ?)"
    ).bind("rev-heal", 1, JSON.stringify({ activities: [{ id: "a1", title: "舊標題" }] }), nowIso).run();
    await env.TRIPS_DB.prepare(
      "INSERT OR REPLACE INTO trips (id, legacy_channel, title, revision, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, 'master', ?, ?)"
    ).bind("rev-heal", "rev-heal", "Rev Heal Trip", 5, nowIso, nowIso).run();
    await env.TRIPS_DB.prepare(
      "INSERT OR REPLACE INTO trip_items (trip_id, item_type, item_id, version, trip_revision, data_json, deleted, updated_by, updated_at) VALUES (?, 'activities', 'a1', 3, 5, ?, 0, 'ops', ?)"
    ).bind("rev-heal", JSON.stringify({ id: "a1", title: "由 trip_items 反向自癒的最新標題" }), nowIso).run();

    const healedIngest = await (await req("/api/v1/ingest?channel=rev-heal", {
      headers: { Authorization: `Bearer ${MASTER}` },
    })).json();
    expect(healedIngest.revision).toBe(5);
    expect(healedIngest.data?.activities?.[0]?.title).toBe("由 trip_items 反向自癒的最新標題");
  });

  it("SSOT & MCP WebSocket: MCP patch_item writes directly to trips/trip_items (zero channels writes) and broadcasts op_applied to TripRoomDO", async () => {
    const broadcasts = [];
    const mockTripRooms = {
      idFromName: (name) => name,
      get: () => ({
        fetch: async (doReq) => {
          const body = await doReq.json().catch(() => null);
          if (body) broadcasts.push(body);
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        },
      }),
    };
    const ssotEnv = { ...env, TRIP_ROOMS: mockTripRooms };
    const ssotReq = async (path, init = {}) => {
      const pending = [];
      const res = await worker.fetch(new Request(`https://worker.test${path}`, init), ssotEnv, {
        waitUntil: (p) => pending.push(p),
      });
      await Promise.all(pending);
      return res;
    };

    // 1. 先透過 /ingest 寫入一筆活動（含 days 與 activities）
    const seed = await ssotReq("/api/v1/ingest?channel=ssot-live", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        trip: { title: "SSOT Tokyo", startDate: "2026-12-23", endDate: "2027-01-03" },
        activities: [
          { id: "act-live-1", title: "丸之內點燈", startDate: "2026-12-24", time: "20:15", notes: "舊版" },
        ],
      }),
    });
    expect(seed.status).toBe(200);

    // 2. 驗證 channels 表未被雙寫（SSOT 唯一主庫為 trips / trip_items）
    const legacyChRow = await env.TRIPS_DB.prepare("SELECT channel FROM channels WHERE channel = ?").bind("ssot-live").first();
    expect(legacyChRow).toBeNull();

    // 3. 透過 MCP patch_item 局部更新 notes（不傳 title/startDate/time），驗證淺合併保留原欄位且發送 op_applied 廣播
    broadcasts.length = 0;
    const mcpRes = await ssotReq("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 42,
        method: "tools/call",
        params: {
          name: "patch_item",
          arguments: {
            channel: "ssot-live",
            type: "activities",
            item: { id: "act-live-1", notes: "MCP 即時更新：21:00 收攤" },
          },
        },
      }),
    });
    expect(mcpRes.status).toBe(200);

    // 驗證 TripRoomDO 收到精準 op_applied（而非僅 revision_bumped）
    expect(broadcasts.length).toBeGreaterThanOrEqual(1);
    const opBroadcast = broadcasts.find((b) => b.type === "op_applied");
    expect(opBroadcast).toBeTruthy();
    expect(opBroadcast.revision).toBe(2);
    const actOp = opBroadcast.ops.find((o) => o.type === "activities" && o.id === "act-live-1");
    expect(actOp?.data?.title).toBe("丸之內點燈");
    expect(actOp?.data?.time).toBe("20:15");
    expect(actOp?.data?.notes).toBe("MCP 即時更新：21:00 收攤");

    // 驗證 /api/v1/channels?meta=true 從 trip_items 正確讀出 startDate / endDate
    const chMetaRes = await (await ssotReq("/api/v1/channels?meta=true", {
      headers: { Authorization: `Bearer ${MASTER}` },
    })).json();
    const metaItem = chMetaRes.items.find((i) => i.channel === "ssot-live");
    expect(metaItem?.title).toBe("SSOT Tokyo");
    expect(metaItem?.startDate).toBe("2026-12-23");
    expect(metaItem?.endDate).toBe("2027-01-03");

    // TD-08：驗證每週 Cron 清理會刪除超過 1 小時且無 D1 media_files 紀錄的 R2 孤兒檔，保留合法與剛上傳檔案
    const deletedR2Keys = [];
    const oldDate = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const freshDate = new Date().toISOString();
    await env.TRIPS_DB.prepare(
      "INSERT OR REPLACE INTO media_files (id, channel, r2_key, content_type, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).bind("med_valid", "ssot-live", "media/ssot-live/med_valid.jpg", "image/jpeg", 1024, oldDate).run();
    const r2Mock = {
      list: async () => ({
        objects: [
          { key: "media/ssot-live/med_valid.jpg", uploaded: oldDate },
          { key: "media/ssot-live/med_orphan_old.jpg", uploaded: oldDate },
          { key: "media/ssot-live/med_inflight.jpg", uploaded: freshDate },
        ],
      }),
      delete: async (k) => { deletedR2Keys.push(k); },
    };
    const pendingCron = [];
    await worker.scheduled(
      { cron: "0 3 * * SUN" },
      { ...env, TRIP_MEDIA: r2Mock },
      { waitUntil: (p) => pendingCron.push(p) }
    );
    await Promise.all(pendingCron);
    expect(deletedR2Keys).toEqual(["media/ssot-live/med_orphan_old.jpg"]);
  });

  it("一鍵協作邀請連結 (0006)：行程擁有者可建邀請碼、新用戶註冊自動入團、已登入用戶 accept 入團且絕不降級 owner", async () => {
    const req = (pathname, opts = {}) =>
      worker.fetch(new Request(`https://worker.test${pathname}`, opts), env, { waitUntil: () => {} });

    // 1. Admin 建立初始邀請碼，註冊 owner 與 existingFriend 兩位用戶
    const baseInv = await (await req("/api/v1/invites", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({ code: "BASE-INIT", maxUses: 5 }),
    })).json();
    expect(baseInv.success).toBe(true);

    const registerByMagic = async (email, inviteCode) => {
      const ml = await (await req("/api/v1/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, inviteCode }),
      })).json();
      expect(ml.debugToken).toBeTruthy();
      return (await req("/api/v1/auth/magic-link/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: ml.debugToken }),
      })).json();
    };

    const ownerAuth = await registerByMagic("owner@trip.test", "BASE-INIT");
    expect(ownerAuth.success).toBe(true);
    const existingAuth = await registerByMagic("friend@trip.test", "BASE-INIT");
    expect(existingAuth.success).toBe(true);

    // 2. 先建立 tokyo-collab 行程並將 owner 設為該行程 owner
    const seedTripRes = await req("/api/v1/ingest?channel=tokyo-collab", {
      method: "POST",
      headers: { Authorization: `Bearer ${ownerAuth.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ trip: { title: "Tokyo Collab", startDate: "2026-12-23", endDate: "2026-12-28" } }),
    });
    expect(seedTripRes.status).toBe(200);

    // 3. 非成員嘗試建立邀請連結 -> 403
    const deniedRes = await req("/api/v1/trips/tokyo-collab/invite-link", {
      method: "POST",
      headers: { Authorization: `Bearer ${existingAuth.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ role: "editor" }),
    });
    expect(deniedRes.status).toBe(403);

    // 4. Owner 一鍵建立綁定 tokyo-collab 的 editor 邀請連結碼 -> 201
    const linkRes = await req("/api/v1/trips/tokyo-collab/invite-link", {
      method: "POST",
      headers: { Authorization: `Bearer ${ownerAuth.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ role: "editor", maxUses: 5, expiresInDays: 7 }),
    });
    expect(linkRes.status).toBe(201);
    const linkJson = await linkRes.json();
    expect(linkJson.invite.channel).toBe("tokyo-collab");
    expect(linkJson.invite.role).toBe("editor");
    const collabCode = linkJson.invite.code;

    // 5. 全新用戶透過該邀請碼註冊 -> 自動入團並回傳 joinedTrip
    const newbieAuth = await registerByMagic("newbie@trip.test", collabCode);
    expect(newbieAuth.success).toBe(true);
    expect(newbieAuth.isNew).toBe(true);
    expect(newbieAuth.joinedTrip).toMatchObject({ channel: "tokyo-collab", role: "editor" });

    // 6. 已註冊舊用戶呼叫 POST /api/v1/invites/accept -> 自動取得 editor 權限
    const acceptRes = await req("/api/v1/invites/accept", {
      method: "POST",
      headers: { Authorization: `Bearer ${existingAuth.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ inviteCode: collabCode }),
    });
    expect(acceptRes.status).toBe(200);
    const acceptJson = await acceptRes.json();
    expect(acceptJson).toMatchObject({ success: true, channel: "tokyo-collab", role: "editor", alreadyMember: false });

    // 7. Owner 自己兌換 viewer 邀請碼 -> 絕不降級 owner
    const viewerLinkJson = await (await req("/api/v1/trips/tokyo-collab/invite-link", {
      method: "POST",
      headers: { Authorization: `Bearer ${ownerAuth.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ role: "viewer" }),
    })).json();
    const ownerAccept = await (await req("/api/v1/invites/accept", {
      method: "POST",
      headers: { Authorization: `Bearer ${ownerAuth.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ inviteCode: viewerLinkJson.invite.code }),
    })).json();
    expect(ownerAccept).toMatchObject({ success: true, channel: "tokyo-collab", role: "owner", alreadyMember: true });

    // 8. 未同步至雲端的頻道嘗試建邀請連結 -> 404 明確提示
    const unsyncedRes = await req("/api/v1/trips/never-synced-ch/invite-link", {
      method: "POST",
      headers: { Authorization: `Bearer ${ownerAuth.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ role: "editor" }),
    });
    expect(unsyncedRes.status).toBe(404);

    // 9. Owner 可檢視自己建立的邀請碼（不含 Admin 建立的 BASE-INIT）並可撤銷；其他成員嘗試撤銷 -> 403
    const ownerInvList = await (await req("/api/v1/invites", {
      headers: { Authorization: `Bearer ${ownerAuth.accessToken}` },
    })).json();
    expect(ownerInvList.success).toBe(true);
    expect(ownerInvList.invites.some((i) => i.code === collabCode)).toBe(true);
    expect(ownerInvList.invites.some((i) => i.code === "BASE-INIT")).toBe(false);

    const friendRevokeDenied = await req(`/api/v1/invites/${encodeURIComponent(collabCode)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${existingAuth.accessToken}` },
    });
    expect(friendRevokeDenied.status).toBe(403);

    const ownerRevokeOk = await req(`/api/v1/invites/${encodeURIComponent(collabCode)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${ownerAuth.accessToken}` },
    });
    expect(ownerRevokeOk.status).toBe(200);

    // 10. /api/v1/invites/accept 受 AUTH_RATE_LIMITER 保護 -> 429
    const rlDeniedRes = await worker.fetch(
      new Request("https://worker.test/api/v1/invites/accept", {
        method: "POST",
        headers: { Authorization: `Bearer ${existingAuth.accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ inviteCode: collabCode }),
      }),
      { ...env, AUTH_RATE_LIMITER: { limit: async () => ({ success: false }) } },
      { waitUntil: () => {} }
    );
    expect(rlDeniedRes.status).toBe(429);

    // 11. Live Share 預設沿用既有 liveShareToken（不作廢舊連結）、rotate=true 換新、enabled=false 停用、live-ops 具限流保護
    const live1 = await (await req("/api/v1/trips/tokyo-collab/live-share", {
      method: "POST",
      headers: { Authorization: `Bearer ${ownerAuth.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true, includeCosts: false }),
    })).json();
    expect(live1.liveShareToken).toMatch(/^live_/);

    const live2 = await (await req("/api/v1/trips/tokyo-collab/live-share", {
      method: "POST",
      headers: { Authorization: `Bearer ${ownerAuth.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true, includeCosts: true }),
    })).json();
    expect(live2.liveShareToken).toBe(live1.liveShareToken);
    expect(live2.includeCosts).toBe(true);

    const liveRotated = await (await req("/api/v1/trips/tokyo-collab/live-share", {
      method: "POST",
      headers: { Authorization: `Bearer ${ownerAuth.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true, rotate: true }),
    })).json();
    expect(liveRotated.liveShareToken).not.toBe(live1.liveShareToken);

    const liveOpsRl = await worker.fetch(
      new Request(`https://worker.test/api/v1/trips/tokyo-collab/live-ops?token=${liveRotated.liveShareToken}`),
      { ...env, API_RATE_LIMITER: { limit: async () => ({ success: false }) } },
      { waitUntil: () => {} }
    );
    expect(liveOpsRl.status).toBe(429);

    const liveDisabled = await (await req("/api/v1/trips/tokyo-collab/live-share", {
      method: "POST",
      headers: { Authorization: `Bearer ${ownerAuth.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    })).json();
    expect(liveDisabled.enabled).toBe(false);
    expect(liveDisabled.liveShareToken).toBeNull();

    // 12. 禁止移除行程擁有者 (400)，移除 editor 時觸發 TripRoomDO /revoke-member 並立即撤銷存取 (403)
    const removeOwnerRes = await req("/api/v1/trips/tokyo-collab/members", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${ownerAuth.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ email: "owner@trip.test" }),
    });
    expect(removeOwnerRes.status).toBe(400);

    // 驗證 TripRoomDO /revoke-member 僅踢出目標 userId，不影響同房其他連線
    const kickedMsgs = [];
    let kickedCloseCode = null;
    const stayMsgs = [];
    let stayClosed = false;
    const mockSockets = [
      {
        deserializeAttachment: () => ({ keyId: existingAuth.user.id, label: "Friend", role: "editor" }),
        send: (m) => kickedMsgs.push(JSON.parse(m)),
        close: (code) => { kickedCloseCode = code; },
      },
      {
        deserializeAttachment: () => ({ keyId: ownerAuth.user.id, label: "Owner", role: "owner" }),
        send: (m) => stayMsgs.push(JSON.parse(m)),
        close: () => { stayClosed = true; },
      },
    ];
    const roomDo = new TripRoomDO({ getWebSockets: () => mockSockets }, {});
    const doRevokeResp = await roomDo.fetch(new Request("https://trip-room.internal/revoke-member", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channel: "tokyo-collab", revokedUserId: existingAuth.user.id }),
    }));
    expect(doRevokeResp.status).toBe(200);
    expect((await doRevokeResp.json()).kicked).toBe(1);
    expect(kickedMsgs[0]).toMatchObject({ type: "member_revoked", channel: "tokyo-collab", revokedUserId: existingAuth.user.id });
    expect(kickedCloseCode).toBe(4003);
    expect(stayClosed).toBe(false);
    expect(stayMsgs[0]).toMatchObject({ type: "presence", count: 1 });

    // 移除 editor 後，該用戶 /channels 不再包含 tokyo-collab 且 /ingest 回傳 403
    const removeFriendRes = await req("/api/v1/trips/tokyo-collab/members", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${ownerAuth.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ email: "friend@trip.test" }),
    });
    expect(removeFriendRes.status).toBe(200);
    const friendChannels = await (await req("/api/v1/channels?meta=true", {
      headers: { Authorization: `Bearer ${existingAuth.accessToken}` },
    })).json();
    expect((friendChannels.items || []).some((i) => i.channel === "tokyo-collab")).toBe(false);
    const friendIngestDenied = await req("/api/v1/ingest?channel=tokyo-collab", {
      headers: { Authorization: `Bearer ${existingAuth.accessToken}` },
    });
    expect(friendIngestDenied.status).toBe(403);

    // 13. GET /api/v1/media?channel=...：授權成員可列出 R2 附件清單（含 signedUrl），被移除成員 403
    await env.TRIPS_DB.prepare(
      "INSERT OR REPLACE INTO media_files (id, channel, r2_key, content_type, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).bind("med_list_1", "tokyo-collab", "media/tokyo-collab/med_list_1.pdf", "application/pdf", 2048, new Date().toISOString()).run();

    const mediaListOk = await (await req("/api/v1/media?channel=tokyo-collab", {
      headers: { Authorization: `Bearer ${ownerAuth.accessToken}` },
    })).json();
    expect(mediaListOk.success).toBe(true);
    expect(mediaListOk.items.some((m) => m.id === "med_list_1" && m.signedUrl)).toBe(true);

    const mediaListDenied = await req("/api/v1/media?channel=tokyo-collab", {
      headers: { Authorization: `Bearer ${existingAuth.accessToken}` },
    });
    expect(mediaListDenied.status).toBe(403);

    // 14. /api/v1/channels?meta=true 回傳 authRole，且即使無 trip_members 紀錄仍納入 trips.owner_id 擁有之歷史行程
    await env.TRIPS_DB.prepare(
      `INSERT OR REPLACE INTO trips (id, owner_id, title, legacy_channel, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)`
    ).bind("past-osaka-2025", ownerAuth.user.id, "2025 Osaka 歷史旅程", "past-osaka-2025", new Date().toISOString(), new Date().toISOString()).run();

    const ownerChRes = await (await req("/api/v1/channels?meta=true", {
      headers: { Authorization: `Bearer ${ownerAuth.accessToken}` },
    })).json();
    expect(ownerChRes.authRole).toBe("user");
    expect((ownerChRes.items || []).some((i) => i.channel === "past-osaka-2025")).toBe(true);

    const adminChRes = await (await req("/api/v1/channels?meta=true", {
      headers: { Authorization: `Bearer ${MASTER}` },
    })).json();
    expect(adminChRes.authRole).toBe("admin");
    expect((adminChRes.items || []).some((i) => i.channel === "past-osaka-2025")).toBe(true);

    // 15. authGuard 支援以 legacy_channel 查詢 trips（當 id 與 legacy_channel 不同時仍可正常授權）
    await env.TRIPS_DB.prepare(
      `INSERT OR REPLACE INTO trips (id, owner_id, title, legacy_channel, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)`
    ).bind("trip_uuid_legacy_1", ownerAuth.user.id, "2024 Kyoto Legacy", "kyoto-2024", new Date().toISOString(), new Date().toISOString()).run();
    const legacyCheckRes = await req("/api/v1/ingest?channel=kyoto-2024", {
      headers: { Authorization: `Bearer ${ownerAuth.accessToken}` },
    });
    expect(legacyCheckRes.status).toBe(200);

    // 16. MCP add_activity 自動補建 place_act_mcp_* 且 day_plans 不冗餘保存舊 places 快照
    await req("/api/v1/ingest?channel=mcp-sync-check&mode=replace", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        trip: { title: "MCP Sync Test", startDate: "2026-12-23", endDate: "2026-12-30" },
        days: [{ dayIndex: 5, date: "2026-12-28", places: [{ id: "p_orig", name: "GALA" }] }],
        places: [{ id: "p_orig", dayIndex: 5, name: "GALA" }],
      }),
    });
    const mcpAddAct = await req("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 101,
        method: "tools/call",
        params: {
          name: "add_activity",
          arguments: { channel: "mcp-sync-check", title: "越後湯澤晚餐", startDate: "2026-12-28", time: "18:00" },
        },
      }),
    });
    expect(mcpAddAct.status).toBe(200);
    const pulled = await (await req("/api/v1/ingest?channel=mcp-sync-check", {
      headers: { Authorization: `Bearer ${MASTER}` },
    })).json();
    expect((pulled.data?.days?.[0]?.places)).toBeUndefined();
    expect((pulled.data?.places || []).some((p) => p.name === "越後湯澤晚餐" && p.dayIndex === 5)).toBe(true);

    // 17. MCP add_place 自動帶入 sourceDate；刪除活動連動刪除自訂 id 之 activityId 景點；刪除最後景點不復活舊 days[].places
    await req("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 102,
        method: "tools/call",
        params: {
          name: "add_place",
          arguments: { channel: "mcp-sync-check", dayIndex: 2, name: "橫濱紅磚倉庫", time: "15:00" },
        },
      }),
    });
    const afterAddPlace = await (await req("/api/v1/ingest?channel=mcp-sync-check", {
      headers: { Authorization: `Bearer ${MASTER}` },
    })).json();
    const addedPlace = (afterAddPlace.data?.places || []).find((p) => p.name === "橫濱紅磚倉庫");
    expect(addedPlace?.sourceDate).toBe("2026-12-25");

    // 驗證刪除活動可連動刪除自訂 ID 但帶 activityId 的景點
    await req("/api/v1/ingest?channel=mcp-del-check&mode=replace", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        trip: { title: "Del Test", startDate: "2026-12-23", endDate: "2026-12-25" },
        activities: [{ id: "act_custom_1", title: "淺草寺", startDate: "2026-12-23" }],
        places: [{ id: "place_random_xyz", activityId: "act_custom_1", dayIndex: 0, name: "淺草寺" }],
      }),
    });
    await req("/api/v1/ingest?channel=mcp-del-check&type=activities&id=act_custom_1", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${MASTER}` },
    });
    const afterDelAct = await (await req("/api/v1/ingest?channel=mcp-del-check", {
      headers: { Authorization: `Bearer ${MASTER}` },
    })).json();
    expect(afterDelAct.data?.places || []).toHaveLength(0);

    // 18. MCP patch_item(activities) 新增自訂 ID 活動（非 act_mcp_*，如 act-1228-04）亦須自動建立對應 place 並即時廣播
    const mcpPatchNewAct = await req("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 103,
        method: "tools/call",
        params: {
          name: "patch_item",
          arguments: {
            channel: "mcp-sync-check",
            type: "activities",
            item: { id: "act-1228-04", title: "湯澤溫泉雪上樂園", startDate: "2026-12-28", time: "13:00" },
          },
        },
      }),
    });
    expect(mcpPatchNewAct.status).toBe(200);
    const afterPatchAct = await (await req("/api/v1/ingest?channel=mcp-sync-check", {
      headers: { Authorization: `Bearer ${MASTER}` },
    })).json();
    expect((afterPatchAct.data?.places || []).some((p) => p.id === "place_act-1228-04" && p.dayIndex === 5 && p.sourceDate === "2026-12-28")).toBe(true);

    // 18b. MCP patch_item(activities) 補齊座標時須自動同步至關聯 place_<actId>，且 (0,0) 不可覆寫有效座標
    const mcpPatchActCoord = await req("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1031,
        method: "tools/call",
        params: {
          name: "patch_item",
          arguments: {
            channel: "mcp-sync-check",
            type: "activities",
            item: { id: "act-1228-04", lat: 36.9358, lng: 138.8091 },
          },
        },
      }),
    });
    expect(mcpPatchActCoord.status).toBe(200);
    await req("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1032,
        method: "tools/call",
        params: {
          name: "patch_item",
          arguments: {
            channel: "mcp-sync-check",
            type: "activities",
            item: { id: "act-1228-04", lat: 0, lng: 0 },
          },
        },
      }),
    });
    const afterActCoord = await (await req("/api/v1/ingest?channel=mcp-sync-check", {
      headers: { Authorization: `Bearer ${MASTER}` },
    })).json();
    const syncedPlace = (afterActCoord.data?.places || []).find((p) => p.id === "place_act-1228-04");
    expect(syncedPlace?.lat).toBeCloseTo(36.9358, 4);
    expect(syncedPlace?.lng).toBeCloseTo(138.8091, 4);

    // 18c. MCP add_activity 帶入 lat/lng 須自動連動建立含座標之 place_<actId>
    const mcpAddActCoord = await req("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1033,
        method: "tools/call",
        params: {
          name: "add_activity",
          arguments: {
            channel: "mcp-sync-check",
            title: "越後湯澤站足湯",
            startDate: "2026-12-28",
            time: "15:00",
            lat: 36.9362,
            lng: 138.8099,
          },
        },
      }),
    });
    expect(mcpAddActCoord.status).toBe(200);
    const afterAddActCoord = await (await req("/api/v1/ingest?channel=mcp-sync-check", {
      headers: { Authorization: `Bearer ${MASTER}` },
    })).json();
    expect((afterAddActCoord.data?.places || []).some((p) => p.name === "越後湯澤站足湯" && Math.abs(p.lat - 36.9362) < 0.0001 && Math.abs(p.lng - 138.8099) < 0.0001)).toBe(true);

    // 19. MCP 統一新規則：initialize 含 instructions、add_place 支援 date 且依 HH:mm 時間順序插入、patch_item(trips) 正確更新旅程元資料
    const initRpc = await (await req("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 104, method: "initialize" }),
    })).json();
    expect(String(initRpc?.result?.instructions || "")).toContain("places");

    await req("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 105,
        method: "tools/call",
        params: {
          name: "add_place",
          arguments: { channel: "mcp-sync-check", date: "2026-12-28", name: "越後湯澤溫泉街午餐", time: "11:30" },
        },
      }),
    });
    const afterChrono = await (await req("/api/v1/ingest?channel=mcp-sync-check", {
      headers: { Authorization: `Bearer ${MASTER}` },
    })).json();
    const day5Ordered = (afterChrono.data?.places || [])
      .filter((p) => p.dayIndex === 5)
      .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));
    const idxLunch = day5Ordered.findIndex((p) => p.name === "越後湯澤溫泉街午餐");
    const idxSnow = day5Ordered.findIndex((p) => p.name === "湯澤溫泉雪上樂園");
    const idxDinner = day5Ordered.findIndex((p) => p.name === "越後湯澤晚餐");
    expect(idxLunch).toBeGreaterThanOrEqual(0);
    expect(idxLunch).toBeLessThan(idxSnow);
    expect(idxSnow).toBeLessThan(idxDinner);

    await req("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 106,
        method: "tools/call",
        params: {
          name: "patch_item",
          arguments: {
            channel: "osaka-2027-mcp",
            type: "trips",
            item: { id: "default", title: "2027 大阪賞櫻", startDate: "2027-04-01", endDate: "2027-04-06", budget: 50000 },
          },
        },
      }),
    });
    const osakaTrip = await (await req("/api/v1/ingest?channel=osaka-2027-mcp", {
      headers: { Authorization: `Bearer ${MASTER}` },
    })).json();
    expect(osakaTrip.data?.trip?.title).toBe("2027 大阪賞櫻");
    expect(osakaTrip.data?.trip?.startDate).toBe("2027-04-01");

    // 20. 擁有者命名與歸屬升級：Master Token + ltp_session Cookie 自動歸屬 owner_id / trip_members、/channels?meta=true 回傳 ownerName/myRole、MCP list_channels 附帶經 RBAC 過濾之 items
    const masterCookieIngest = await req("/api/v1/ingest?channel=owner-kyoto-2027&mode=replace", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${MASTER}`,
        Cookie: `ltp_session=${ownerAuth.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        trip: { title: "2027 京都紅葉", startDate: "2027-11-15", endDate: "2027-11-20" },
      }),
    });
    expect(masterCookieIngest.status).toBe(200);

    // 驗證 Master Token + 過期/無效 Cookie 不影響 Master 認證
    const masterBadCookie = await req("/api/v1/channels?meta=true", {
      headers: {
        Authorization: `Bearer ${MASTER}`,
        Cookie: "ltp_session=invalid.jwt.token",
      },
    });
    expect(masterBadCookie.status).toBe(200);

    // 驗證 owner 使用一般 Session 即可看到剛由 Master+Cookie 建立的頻道，且含 ownerName / myRole（絕不回傳 ownerEmail）
    const ownerMetaAfterMaster = await (await req("/api/v1/channels?meta=true", {
      headers: { Authorization: `Bearer ${ownerAuth.accessToken}` },
    })).json();
    const kyotoMeta = (ownerMetaAfterMaster.items || []).find((i) => i.channel === "owner-kyoto-2027");
    expect(kyotoMeta).toBeTruthy();
    expect(kyotoMeta.ownerId).toBe(ownerAuth.user.id);
    expect(kyotoMeta.ownerName).toBe(ownerAuth.user.displayName);
    expect(kyotoMeta.myRole).toBe("owner");
    expect(kyotoMeta.ownerEmail).toBeUndefined();

    // 驗證 MCP list_channels 同時保留 channels: string[] 並回傳經 RBAC 過濾之 items
    const mcpListOwner = await (await req("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${ownerAuth.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 107, method: "tools/call", params: { name: "list_channels", arguments: {} } }),
    })).json();
    const mcpListOwnerParsed = JSON.parse(mcpListOwner?.result?.content?.[0]?.text || "{}");
    expect(Array.isArray(mcpListOwnerParsed.channels)).toBe(true);
    expect(mcpListOwnerParsed.channels).toContain("owner-kyoto-2027");
    const mcpKyotoItem = (mcpListOwnerParsed.items || []).find((i) => i.channel === "owner-kyoto-2027");
    expect(mcpKyotoItem?.ownerName).toBe(ownerAuth.user.displayName);
    expect(mcpKyotoItem?.ownerEmail).toBeUndefined();

    // 未授權用戶透過 MCP list_channels 不可看到 owner-kyoto-2027
    const mcpListOther = await (await req("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${existingAuth.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 108, method: "tools/call", params: { name: "list_channels", arguments: {} } }),
    })).json();
    const mcpListOtherParsed = JSON.parse(mcpListOther?.result?.content?.[0]?.text || "{}");
    expect(mcpListOtherParsed.channels || []).not.toContain("owner-kyoto-2027");
    expect((mcpListOtherParsed.items || []).some((i) => i.channel === "owner-kyoto-2027")).toBe(false);

    // 驗證 Master Admin + Cookie 檢視他人建立的頻道時，myRole 不誤標為 owner（顯示為 editor + 他人 ownerName）
    const otherCreate = await req("/api/v1/ingest?channel=other-sapporo-2027&mode=replace", {
      method: "POST",
      headers: { Authorization: `Bearer ${existingAuth.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ trip: { title: "2027 札幌雪祭", startDate: "2027-02-04", endDate: "2027-02-09" } }),
    });
    expect(otherCreate.status).toBe(200);
    const adminWithCookieMeta = await (await req("/api/v1/channels?meta=true", {
      headers: {
        Authorization: `Bearer ${MASTER}`,
        Cookie: `ltp_session=${ownerAuth.accessToken}`,
      },
    })).json();
    const adminOwnItem = (adminWithCookieMeta.items || []).find((i) => i.channel === "owner-kyoto-2027");
    const adminOtherItem = (adminWithCookieMeta.items || []).find((i) => i.channel === "other-sapporo-2027");
    expect(adminOwnItem?.myRole).toBe("owner");
    expect(adminOtherItem?.ownerName).toBe(existingAuth.user.displayName);
    expect(adminOtherItem?.myRole).toBe("editor");
  });

  it("CR-P0-2: rejects >90KB single item with HTTP 413 without wiping prior items or bumping revision", async () => {
    const seedRes = await req("/api/v1/ingest?channel=oversize-guard&mode=replace", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        trip: { title: "Oversize Guard Test" },
        journalEntries: [{ id: "j_ok", title: "Original Journal", bodyMarkdown: "safe content" }],
      }),
    });
    expect(seedRes.status).toBe(200);
    const seedJson = await seedRes.json();
    expect(seedJson.revision).toBe(1);

    const hugeBody = "A".repeat(95 * 1024);
    const oversizedRes = await req("/api/v1/ingest?channel=oversize-guard&mode=replace", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        trip: { title: "Oversize Guard Test" },
        journalEntries: [{ id: "j_huge", title: "Huge", bodyMarkdown: hugeBody }],
      }),
    });
    expect(oversizedRes.status).toBe(413);

    const afterRes = await (await req("/api/v1/ingest?channel=oversize-guard", {
      headers: { Authorization: `Bearer ${MASTER}` },
    })).json();
    expect(afterRes.revision).toBe(1);
    expect(afterRes.data?.journalEntries).toHaveLength(1);
    expect(afterRes.data?.journalEntries[0]?.id).toBe("j_ok");
  });

  it("Wave 4A/4B: large >85-item d1WriteChannel CAS conflict does not mutate trip_items, and invite DELETE is case-insensitive", async () => {
    const places = Array.from({ length: 85 }, (_, i) => ({
      id: `p_${i}`,
      dayIndex: 0,
      name: `Stop ${i}`,
    }));
    const seed = await req("/api/v1/ingest?channel=big-cas&mode=replace", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({ trip: { title: "Big CAS" }, places: [{ id: "keep_me", dayIndex: 0, name: "Original" }] }),
    });
    expect(seed.status).toBe(200);
    const seedJson = await seed.json();
    expect(seedJson.revision).toBe(1);

    const stale = await req("/api/v1/ingest?channel=big-cas&mode=replace", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${MASTER}`,
        "Content-Type": "application/json",
        "If-Match": '"99"',
      },
      body: JSON.stringify({ trip: { title: "Stale Big CAS" }, places }),
    });
    expect(stale.status).toBe(409);

    const after = await (await req("/api/v1/ingest?channel=big-cas", {
      headers: { Authorization: `Bearer ${MASTER}` },
    })).json();
    expect(after.revision).toBe(1);
    expect(after.data?.places?.map((p) => p.id)).toEqual(["keep_me"]);

    // Case-insensitive invite revocation + 404 on missing invite
    const invCreate = await (await req("/api/v1/invites", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: JSON.stringify({ maxUses: 5, expiresInDays: 7 }),
    })).json();
    expect(invCreate.invite?.code?.length).toBeGreaterThanOrEqual(20);
    const revLower = await req(`/api/v1/invites/${invCreate.invite.code.toLowerCase()}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${MASTER}` },
    });
    expect(revLower.status).toBe(200);
    const revMissing = await req("/api/v1/invites/NO-SUCH-CODE", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${MASTER}` },
    });
    expect(revMissing.status).toBe(404);
  });
});
