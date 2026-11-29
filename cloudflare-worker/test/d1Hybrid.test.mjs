/**
 * Real SQLite (node:sqlite) integration test suite for Cloudflare Worker v2.2 Hybrid (D1 + KV).
 * Run with: node cloudflare-worker/test/d1Hybrid.test.mjs
 */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import worker from "../worker.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationSql = fs.readFileSync(path.resolve(__dirname, "../migrations/0001_init.sql"), "utf8");

/**
 * Faithful Cloudflare D1 adapter backed by real SQLite (node:sqlite).
 */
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
    _raw: db,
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

async function runTests() {
  const d1 = createRealSqliteD1();
  const kv = createMockKV();
  const env = {
    TRIPS_DB: d1,
    SHARED_TRIPS: kv,
    API_SECRET_TOKEN: MASTER,
    ALLOWED_ORIGINS: "https://imhahac.github.io",
  };

  const req = (urlPath, { method = "GET", headers = {}, body } = {}, customEnv = env) =>
    worker.fetch(
      new Request(`https://worker.test${urlPath}`, {
        method,
        headers,
        body: body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
      }),
      customEnv
    );

  // 1. Health check reports d1-hybrid
  const health = await (await req("/api/v1/health")).json();
  assert.equal(health.ok, true);
  assert.equal(health.version, "2.2.0");
  assert.equal(health.storageEngine, "d1-hybrid");
  assert.equal(health.d1Bound, true);
  assert.equal(health.kvBound, true);
  console.log("[PASS] 1. /api/v1/health reports v2.2.0 d1-hybrid");

  // 2. Strong consistency: POST -> immediate GET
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
  assert.equal(postRes.success, true);
  assert.equal(postRes.revision, 1);

  const getRes = await (
    await req("/api/v1/ingest?channel=tokyo-d1", { headers: { Authorization: `Bearer ${MASTER}` } })
  ).json();
  assert.equal(getRes.revision, 1);
  assert.equal(getRes.data.activities[0].title, "淺草寺");
  console.log("[PASS] 2. Strong consistency POST -> immediate GET (revision 1)");

  // 3. Idempotency key deduplication
  const dupRes = await (
    await req("/api/v1/ingest?channel=tokyo-d1&mode=merge", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${MASTER}`,
        "Content-Type": "application/json",
        "X-Idempotency-Key": "idem-tokyo-001",
      },
      body: {
        activity: { id: "act-1", title: "淺草寺", startDate: "2026-12-24", time: "09:30" },
      },
    })
  ).json();
  assert.equal(dupRes.deduplicated, true);
  assert.equal(dupRes.revision, 1);
  console.log("[PASS] 3. X-Idempotency-Key deduplication (no revision bump)");

  // 4. Optimistic concurrency control (If-Match -> 409 Conflict)
  const conflictRes = await req("/api/v1/ingest?channel=tokyo-d1&mode=merge", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${MASTER}`,
      "Content-Type": "application/json",
      "If-Match": "99",
    },
    body: { activity: { id: "act-2", title: "Should Conflict" } },
  });
  assert.equal(conflictRes.status, 409);
  console.log("[PASS] 4. Optimistic concurrency If-Match returns 409 Conflict");

  // 5. PATCH partial merge + single-item DELETE tombstone
  const patchRes = await (
    await req("/api/v1/ingest?channel=tokyo-d1", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: { activity: { id: "act-1", time: "10:15" } },
    })
  ).json();
  assert.equal(patchRes.revision, 2);

  const afterPatch = await (
    await req("/api/v1/ingest?channel=tokyo-d1", { headers: { Authorization: `Bearer ${MASTER}` } })
  ).json();
  assert.equal(afterPatch.data.activities[0].time, "10:15");
  assert.equal(afterPatch.data.activities[0].title, "淺草寺");

  const delItem = await (
    await req("/api/v1/ingest?channel=tokyo-d1&type=activities&id=act-1", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${MASTER}` },
    })
  ).json();
  assert.equal(delItem.success, true);
  assert.equal(delItem.revision, 3);

  const afterDel = await (
    await req("/api/v1/ingest?channel=tokyo-d1", { headers: { Authorization: `Bearer ${MASTER}` } })
  ).json();
  assert.equal(afterDel.data.activities.length, 0);
  assert.equal(afterDel.tombstones.length, 1);
  assert.equal(afterDel.tombstones[0].id, "act-1");
  console.log("[PASS] 5. PATCH partial merge + single-item DELETE tombstone");

  // 6. Export ICS/GPX + /api/v1/channels + /api/v1/ingest/compact
  await req("/api/v1/ingest?channel=tokyo-d1&mode=merge", {
    method: "POST",
    headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
    body: { activity: { id: "act-skytree", title: "晴空塔", startDate: "2026-12-24", lat: 35.7101, lng: 139.8107 } },
  });
  const ics = await (
    await req("/api/v1/export?channel=tokyo-d1&format=ics", { headers: { Authorization: `Bearer ${MASTER}` } })
  ).text();
  assert.match(ics, /BEGIN:VCALENDAR/);
  assert.match(ics, /晴空塔/);

  const chList = await (
    await req("/api/v1/channels", { headers: { Authorization: `Bearer ${MASTER}` } })
  ).json();
  assert.ok(chList.channels.includes("tokyo-d1"));

  const compactRes = await (
    await req("/api/v1/ingest/compact?channel=tokyo-d1", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}` },
    })
  ).json();
  assert.equal(compactRes.success, true);
  console.log("[PASS] 6. /api/v1/export(ics) + /api/v1/channels + /api/v1/ingest/compact");

  // 7. Sub-Key lifecycle in D1 (create -> scoped access -> 403 -> immediate revoke -> 401)
  const skCreated = await (
    await req("/api/v1/keys", {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
      body: { label: "Companion", permissions: ["read"], allowedChannels: ["tokyo-d1"], expiresInDays: 7 },
    })
  ).json();
  assert.equal(skCreated.success, true);
  const skToken = skCreated.key.token;

  assert.equal((await req("/api/v1/ingest?channel=tokyo-d1", { headers: { Authorization: `Bearer ${skToken}` } })).status, 200);
  assert.equal((await req("/api/v1/ingest?channel=other-ch", { headers: { Authorization: `Bearer ${skToken}` } })).status, 403);
  assert.equal(
    (
      await req("/api/v1/ingest?channel=tokyo-d1", {
        method: "POST",
        headers: { Authorization: `Bearer ${skToken}`, "Content-Type": "application/json" },
        body: { activity: { id: "x", title: "denied" } },
      })
    ).status,
    403
  );

  const revokeRes = await (
    await req(`/api/v1/keys?id=${skCreated.key.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${MASTER}` },
    })
  ).json();
  assert.equal(revokeRes.success, true);
  assert.equal((await req("/api/v1/ingest?channel=tokyo-d1", { headers: { Authorization: `Bearer ${skToken}` } })).status, 401);
  console.log("[PASS] 7. D1 Sub-Key create, RBAC 403 enforcement, and instant revocation 401");

  // 8. Zero-downtime Lazy Migration from KV -> D1 (preserves existing tokyo-2026 channel!)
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
  assert.equal(migratedGet.revision, 7);
  assert.equal(migratedGet.data.activities[0].title, "GALA 湯澤");

  // Confirm row is now persisted inside SQLite D1 channels table
  const d1Row = await d1.prepare("SELECT channel, revision FROM channels WHERE channel = ?").bind("tokyo-2026").first();
  assert.equal(d1Row.revision, 7);
  console.log("[PASS] 8. Zero-downtime KV -> D1 lazy migration verified (tokyo-2026 revision 7 preserved)");

  // 9. /share stays on KV (Hybrid split)
  const sharePost = await (
    await req("/share", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: { trip: { title: "Public Snapshot" } },
    })
  ).json();
  assert.ok(sharePost.id);
  assert.ok(kv.store.has(sharePost.id), "/share snapshot must be stored in KV");
  const shareGet = await (await req(`/share/${sharePost.id}`)).json();
  assert.equal(shareGet.trip.title, "Public Snapshot");
  console.log("[PASS] 9. Hybrid split: /share POST & GET handled by KV");

  // 10. Graceful fallback to KV when TRIPS_DB is NOT bound
  const kvOnlyEnv = { SHARED_TRIPS: kv, API_SECRET_TOKEN: MASTER };
  const kvHealth = await (await req("/api/v1/health", {}, kvOnlyEnv)).json();
  assert.equal(kvHealth.storageEngine, "kv");
  assert.equal(kvHealth.d1Bound, false);
  assert.equal(kvHealth.kvBound, true);
  console.log("[PASS] 10. Graceful fallback to KV when TRIPS_DB is unbound");

  console.log("=== ALL 10 REAL SQLITE (node:sqlite) D1 HYBRID TESTS PASSED ===");
}

runTests().catch((err) => {
  console.error("[FAIL]", err);
  process.exit(1);
});
