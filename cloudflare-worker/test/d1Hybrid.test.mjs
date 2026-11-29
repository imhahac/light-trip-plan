// @vitest-environment node
/**
 * Real SQLite (node:sqlite) Vitest integration suite for Cloudflare Worker v2.2 Hybrid (D1 + KV).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { describe, it, expect, beforeEach } from "vitest";
import worker from "../worker.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationSql = fs.readFileSync(path.resolve(__dirname, "../migrations/0001_init.sql"), "utf8");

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

  it("reports v2.2.0 d1-hybrid on /api/v1/health and falls back to kv when unbound", async () => {
    const health = await (await req("/api/v1/health")).json();
    expect(health.ok).toBe(true);
    expect(health.version).toBe("2.2.0");
    expect(health.storageEngine).toBe("d1-hybrid");
    expect(health.d1Bound).toBe(true);
    expect(health.kvBound).toBe(true);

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
});
