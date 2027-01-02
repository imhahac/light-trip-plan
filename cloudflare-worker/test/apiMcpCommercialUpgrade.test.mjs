// @vitest-environment node
import { describe, it, expect } from "vitest";
import worker from "../worker.js";
import {
  MCP_TOOLS,
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
  MCP_RESOURCE_TEMPLATES,
  MCP_PROMPTS,
  handleMcpRpc,
} from "../lib/mcpHandler.js";
import {
  resolveRequestId,
  inferErrorCode,
  buildWeakEtag,
  isEtagMatch,
  mergeIngestPayload,
} from "../lib/sharedUtils.js";
import { buildOpenApiSpec } from "../lib/openapiSpec.js";

function createMockKv(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    async get(key) { return map.has(key) ? map.get(key) : null; },
    async put(key, val) { map.set(key, String(val)); },
    async delete(key) { map.delete(key); },
    async list({ prefix = "" } = {}) {
      const keys = [];
      for (const k of map.keys()) {
        if (!prefix || k.startsWith(prefix)) keys.push({ name: k });
      }
      keys.sort((a, b) => a.name.localeCompare(b.name));
      return { keys, list_complete: true };
    },
  };
}

describe("API & MCP Commercial Upgrade (v0.5.1)", () => {
  it("validates X-Request-Id, error codes, and weak ETag matching helpers", () => {
    const reqValid = new Request("https://api.test/x", { headers: { "X-Request-Id": "trace_abc-123.ok" } });
    expect(resolveRequestId(reqValid)).toBe("trace_abc-123.ok");

    const reqInject = { headers: { get: () => "bad\nlog injection" } };
    expect(resolveRequestId(reqInject)).toMatch(/^req_[0-9a-f]{12}$/);

    expect(inferErrorCode(401)).toBe("UNAUTHORIZED");
    expect(inferErrorCode(403)).toBe("FORBIDDEN");
    expect(inferErrorCode(429)).toBe("RATE_LIMITED");
    expect(inferErrorCode(400, { code: "CUSTOM_CODE" })).toBe("CUSTOM_CODE");

    const etag = buildWeakEtag(["ingest", "tokyo-2026", "r5"]);
    expect(etag).toBe('W/"ingest:tokyo-2026:r5"');
    expect(isEtagMatch(new Request("https://api.test", { headers: { "If-None-Match": etag } }), etag)).toBe(true);
    expect(isEtagMatch(new Request("https://api.test", { headers: { "If-None-Match": '"ingest:tokyo-2026:r5"' } }), etag)).toBe(true);
    expect(isEtagMatch(new Request("https://api.test", { headers: { "If-None-Match": "*" } }), etag)).toBe(true);
    expect(isEtagMatch(new Request("https://api.test", { headers: { "If-None-Match": 'W/"other"' } }), etag)).toBe(false);
  });

  it("enforces CORS expose headers, X-Request-Id, structured error codes, /health capabilities, and OpenAPI 3.1 ETag/304", async () => {
    const env = {
      API_SECRET_TOKEN: "master_secret_tok_123",
      SHARED_TRIPS: createMockKv(),
      ALLOWED_ORIGINS: "https://trip.imcloud.dev",
    };

    // Preflight
    const optRes = await worker.fetch(new Request("https://api.test/api/v1/ingest", {
      method: "OPTIONS",
      headers: { Origin: "https://trip.imcloud.dev" },
    }), env, {});
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get("Access-Control-Allow-Headers")).toContain("If-None-Match");
    expect(optRes.headers.get("Access-Control-Allow-Headers")).toContain("MCP-Protocol-Version");
    expect(optRes.headers.get("Access-Control-Expose-Headers")).toContain("ETag");
    expect(optRes.headers.get("Access-Control-Expose-Headers")).toContain("X-Request-Id");

    // /health capability discovery
    const healthRes = await worker.fetch(new Request("https://api.test/api/v1/health", {
      headers: { "X-Request-Id": "client-health-1" },
    }), env, {});
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("X-Request-Id")).toBe("client-health-1");
    expect(healthRes.headers.get("X-API-Version")).toBe("0.5.1");
    const health = await healthRes.json();
    expect(health.mcpToolsCount).toBe(34);
    expect(health.mcpProtocolVersions).toEqual(MCP_SUPPORTED_PROTOCOL_VERSIONS);
    expect(health.mcpResourcesEnabled).toBe(true);
    expect(health.mcpPromptsEnabled).toBe(true);

    // Structured error body on 401
    const unauthRes = await worker.fetch(new Request("https://api.test/api/v1/whoami", {
      headers: { "X-Request-Id": "err-trace-9" },
    }), env, {});
    expect(unauthRes.status).toBe(401);
    const errBody = await unauthRes.json();
    expect(errBody.code).toBe("UNAUTHORIZED");
    expect(errBody.requestId).toBe("err-trace-9");

    // OpenAPI 3.1 + ETag / 304
    const specRes = await worker.fetch(new Request("https://api.test/api/v1/openapi.json"), env, {});
    expect(specRes.status).toBe(200);
    const specEtag = specRes.headers.get("ETag");
    expect(specEtag).toBeTruthy();
    const spec = await specRes.json();
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.components?.schemas?.ApiError).toBeTruthy();
    expect(spec.components?.schemas?.HealthStatus).toBeTruthy();
    expect(spec.paths?.["/mcp"]?.post?.summary).toContain("34 Tools");

    const spec304 = await worker.fetch(new Request("https://api.test/api/v1/openapi.json", {
      headers: { "If-None-Match": specEtag },
    }), env, {});
    expect(spec304.status).toBe(304);

    // GET /mcp -> 405 Method Not Allowed
    const mcpGet = await worker.fetch(new Request("https://api.test/mcp", { method: "GET" }), env, {});
    expect(mcpGet.status).toBe(405);
    expect(mcpGet.headers.get("Allow")).toContain("POST");
    const mcpGetErr = await mcpGet.json();
    expect(mcpGetErr.code).toBe("METHOD_NOT_ALLOWED");

    // buildOpenApiSpec standalone sanity check
    expect(buildOpenApiSpec("https://example.com").info.description).not.toContain("13 Tools");
  });

  it("supports ETag / 304 on GET /api/v1/ingest and GET /api/v1/export", async () => {
    const kv = createMockKv();
    const env = { API_SECRET_TOKEN: "master_secret_tok_123", SHARED_TRIPS: kv };
    const authHdr = { Authorization: "Bearer master_secret_tok_123" };

    // Write initial trip data
    const postRes = await worker.fetch(new Request("https://api.test/api/v1/ingest?channel=tokyo-etag", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHdr },
      body: JSON.stringify({ trip: { title: "Tokyo ETag" }, places: [{ id: "p1", name: "Asakusa", dayIndex: 0 }] }),
    }), env, {});
    expect(postRes.status).toBe(200);

    // GET /ingest returns ETag -> 304 on match
    const get1 = await worker.fetch(new Request("https://api.test/api/v1/ingest?channel=tokyo-etag", { headers: authHdr }), env, {});
    expect(get1.status).toBe(200);
    const etag1 = get1.headers.get("ETag");
    expect(etag1).toContain("tokyo-etag");

    const get304 = await worker.fetch(new Request("https://api.test/api/v1/ingest?channel=tokyo-etag", {
      headers: { ...authHdr, "If-None-Match": etag1 },
    }), env, {});
    expect(get304.status).toBe(304);

    // GET /export returns ETag -> 304 on match
    const exp1 = await worker.fetch(new Request("https://api.test/api/v1/export?channel=tokyo-etag&format=json", { headers: authHdr }), env, {});
    expect(exp1.status).toBe(200);
    const expEtag = exp1.headers.get("ETag");
    expect(expEtag).toContain("export");
    const exp304 = await worker.fetch(new Request("https://api.test/api/v1/export?channel=tokyo-etag&format=json", {
      headers: { ...authHdr, "If-None-Match": expEtag },
    }), env, {});
    expect(exp304.status).toBe(304);
  });

  it("supports MCP 2025-06-18 negotiation, notifications 202, Tool Annotations, structuredContent, Resources RBAC, and Prompts", async () => {
    const store = {
      trip: { title: "東京 5 日", startDate: "2026-12-23", endDate: "2026-12-26", budget: 50000, baseCurrency: "TWD" },
      places: [
        { id: "p1", dayIndex: 0, orderIndex: 0, sourceDate: "2026-12-23", name: "淺草寺", time: "14:00", lat: 35.7148, lng: 139.7967 },
        { id: "p2", dayIndex: 0, orderIndex: 1, sourceDate: "2026-12-23", name: "仲見世通", time: "11:00", lat: null, lng: null },
        { id: "p3", dayIndex: 0, orderIndex: 2, sourceDate: "2026-12-23", name: "已取消：舊站點", status: "cancelled", lat: null, lng: null },
        { id: "p4", name: "未排日期景點", lat: 35.68, lng: 139.76 },
      ],
      hotels: [
        { id: "h1", name: "東橫INN", checkIn: "2026-12-23", checkOut: "2026-12-25" },
      ],
      tickets: [],
      reservations: [],
      expenses: [{ id: "e1", title: "拉麵", amount: 1200, currency: "JPY", baseAmount: 260 }],
      packingItems: [{ id: "pk1", itemName: "護照", isPacked: false }],
      todos: [{ id: "td1", title: "Visit Japan Web", completed: false }],
    };

    let writeCalls = 0;
    const helpers = {
      sanitizeChannel: (c) => String(c || "default"),
      checkKeyAuthorization: async (auth, perm, ch) => {
        if (auth.role === "admin") return { allowed: true };
        if (auth.allowedChannels?.includes(ch) && auth.permissions?.includes(perm)) return { allowed: true };
        return { allowed: false, status: 403, error: "Forbidden channel" };
      },
      readChannel: async () => ({ revision: 3, updatedAt: "2026-12-20T00:00:00Z", payload: store }),
      writeChannel: async (_ch, patch) => {
        writeCalls += 1;
        if (Array.isArray(patch.places)) {
          const map = new Map(store.places.map((p) => [p.id, p]));
          patch.places.forEach((p) => map.set(p.id, { ...(map.get(p.id) || {}), ...p }));
          store.places = Array.from(map.values());
        }
        return { revision: 3 + writeCalls, summary: { places: store.places.length } };
      },
      deleteItem: async () => ({ revision: 99 }),
      listChannels: async () => ["tokyo", "private-other"],
      summarizePayload: (p) => ({ places: (p.places || []).length }),
      allowedItemTypes: new Set(["places", "expenses", "todos", "packingItems", "tickets", "hotels", "activities", "reservations", "trips"]),
    };

    // 1. Protocol negotiation (exact match + fallback to latest)
    const initLegacy = await handleMcpRpc(
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } },
      { auth: { role: "admin" }, env: {}, helpers }
    );
    expect(initLegacy.body.result.protocolVersion).toBe("2024-11-05");
    expect(initLegacy.body.result.capabilities.resources).toBeTruthy();
    expect(initLegacy.body.result.capabilities.prompts).toBeTruthy();

    const initLatest = await handleMcpRpc(
      { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2099-01-01" } },
      { auth: { role: "admin" }, env: {}, helpers }
    );
    expect(initLatest.body.result.protocolVersion).toBe("2025-06-18");

    // 2. Notification without id -> 202 Accepted
    const notif = await handleMcpRpc(
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { auth: { role: "admin" }, env: {}, helpers }
    );
    expect(notif.status).toBe(202);
    expect(notif.isNotification).toBe(true);
    expect(notif.body).toBeNull();

    // 3. Tool annotations on all 34 tools
    expect(MCP_TOOLS).toHaveLength(34);
    for (const tool of MCP_TOOLS) {
      expect(typeof tool.annotations?.readOnlyHint).toBe("boolean");
      expect(typeof tool.annotations?.destructiveHint).toBe("boolean");
      expect(typeof tool.annotations?.idempotentHint).toBe("boolean");
      expect(typeof tool.annotations?.openWorldHint).toBe("boolean");
    }
    const delTool = MCP_TOOLS.find((t) => t.name === "delete_item");
    expect(delTool.annotations.destructiveHint).toBe(true);

    // 4. get_trip_health + structuredContent
    const healthOut = await handleMcpRpc(
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_trip_health", arguments: { channel: "tokyo" } } },
      { auth: { role: "admin" }, env: {}, helpers }
    );
    const sc = healthOut.body.result.structuredContent;
    expect(sc).toBeTruthy();
    expect(sc.counts.missingCoords).toBe(1); // p2 only (p3 is cancelled)
    expect(sc.counts.timeInversions).toBe(1); // 14:00 -> 11:00
    expect(sc.counts.missingHotelNights).toBe(1); // 2026-12-25 night
    expect(sc.counts.unscheduledPlaces).toBe(1); // p4
    expect(sc.healthScore).toBe(67);

    // 5. batch_upsert_places writes ONCE and sanitizes coords/URI + sorts by HH:mm
    const batchOut = await handleMcpRpc(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "batch_upsert_places",
          arguments: {
            channel: "tokyo",
            places: [
              { date: "2026-12-24", name: "銀座晚餐", time: "18:30", lat: 35.6717, lng: 139.765 },
              { date: "2026-12-24", name: "築地早午餐", time: "09:00", lat: 0, lng: 0, googleMapsUri: "javascript:alert(1)" },
            ],
          },
        },
      },
      { auth: { role: "admin" }, env: {}, helpers }
    );
    expect(batchOut.status).toBe(200);
    expect(writeCalls).toBe(1);
    const day2 = store.places.filter((p) => p.dayIndex === 1).sort((a, b) => a.orderIndex - b.orderIndex);
    expect(day2.map((p) => p.name)).toEqual(["築地早午餐", "銀座晚餐"]);
    expect(day2[0].lat).toBeNull();
    expect(day2[0].googleMapsUri).toBeUndefined();

    // 6. Resources RBAC & templates
    expect(MCP_RESOURCE_TEMPLATES).toHaveLength(5);
    const subKeyAuth = { role: "subkey", permissions: ["read"], allowedChannels: ["tokyo"] };
    const resList = await handleMcpRpc(
      { jsonrpc: "2.0", id: 5, method: "resources/list" },
      { auth: subKeyAuth, env: {}, helpers }
    );
    expect(resList.body.result.resources.map((r) => r.uri)).toEqual(["trip://tokyo/summary"]);

    const resReadDenied = await handleMcpRpc(
      { jsonrpc: "2.0", id: 6, method: "resources/read", params: { uri: "trip://private-other/summary" } },
      { auth: subKeyAuth, env: {}, helpers }
    );
    expect(resReadDenied.status).toBe(403);

    const resReadOk = await handleMcpRpc(
      { jsonrpc: "2.0", id: 7, method: "resources/read", params: { uri: "trip://tokyo/day/2026-12-24" } },
      { auth: subKeyAuth, env: {}, helpers }
    );
    const dayResource = JSON.parse(resReadOk.body.result.contents[0].text);
    expect(dayResource.places).toHaveLength(2);

    // 7. Prompts list & get
    expect(MCP_PROMPTS).toHaveLength(4);
    const pList = await handleMcpRpc({ jsonrpc: "2.0", id: 8, method: "prompts/list" }, { auth: subKeyAuth, env: {}, helpers });
    expect(pList.body.result.prompts).toHaveLength(4);

    const pGet = await handleMcpRpc(
      { jsonrpc: "2.0", id: 9, method: "prompts/get", params: { name: "trip_health_audit", arguments: { channel: "tokyo" } } },
      { auth: subKeyAuth, env: {}, helpers }
    );
    expect(pGet.body.result.messages[0].content.text).toContain("get_trip_health");

    // 8. Unified get_budget_summary & trip://{channel}/budget (converts JPY, includes scoped bookings, excludes cancelled/out-of-range)
    store.tickets = [
      { id: "tk_in", airline: "CI", outboundDate: "2026-12-23", inboundDate: "2026-12-26", currency: "TWD", price: 15000, priceTWD: 15000 },
      { id: "tk_out", airline: "CI", outboundDate: "2026-10-16", inboundDate: "2026-10-22", currency: "TWD", price: 12000, priceTWD: 12000 },
    ];
    store.hotels = [
      { id: "h1", name: "東橫INN", checkIn: "2026-12-23", checkOut: "2026-12-25", currency: "JPY", priceTotal: 10000, priceTWD: 2050, confirmationNo: "CONF1" },
    ];
    store.activities = [
      { id: "a_ok", title: "SHIBUYA SKY", startDate: "2026-12-24", currency: "JPY", price: 3000, priceTWD: 630 },
      { id: "a_cancel", title: "已取消：舊活動", startDate: "2026-12-24", currency: "JPY", price: 10000, priceTWD: 2100 },
    ];
    store.expenses = [
      { id: "e1", title: "拉麵", amount: 1000, currency: "JPY" }, // no baseAmount -> 210 TWD
    ];
    store.reservations = [
      { id: "r_dup", title: "飯店重複", confirmationCode: "CONF1", startDate: "2026-12-23", currency: "JPY", cost: 10000 },
    ];

    const budgetToolRes = await handleMcpRpc(
      { jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "get_budget_summary", arguments: { channel: "tokyo" } } },
      { auth: subKeyAuth, env: {}, helpers }
    );
    const bsc = budgetToolRes.body.result.structuredContent;
    expect(bsc.manualExpenseTotal).toBe(210);
    expect(bsc.linkedBookingsTotal).toBe(17680); // 15000 + 2050 + 630
    expect(bsc.totalSpent).toBe(17890);
    expect(bsc.totalExpenseTWD).toBe(17890);
    expect(bsc.remainingBudget).toBe(32110); // 50000 - 17890
    expect(bsc.breakdown).toEqual({ expenses: 210, tickets: 15000, hotels: 2050, activities: 630, reservations: 0 });

    const budgetResRead = await handleMcpRpc(
      { jsonrpc: "2.0", id: 11, method: "resources/read", params: { uri: "trip://tokyo/budget" } },
      { auth: subKeyAuth, env: {}, helpers }
    );
    const budgetResource = JSON.parse(budgetResRead.body.result.contents[0].text);
    expect(budgetResource.totalSpent).toBe(17890);
    expect(budgetResource.linkedBookingsCount).toBe(3);
  });

  it("supports Collections (user_global_items CRUD + _global fallback) and Journey (photos + global/all scope)", async () => {
    const globalRows = new Map();
    const rowKey = (uid, type, id) => `${uid}:${type}:${id}`;
    const mockDb = {
      prepare(sql) {
        return {
          bind(...params) {
            return {
              async all() {
                if (sql.includes("FROM user_global_items WHERE user_id = ?")) {
                  const uid = params[0];
                  const results = [];
                  for (const r of globalRows.values()) {
                    if (r.user_id === uid) results.push({ ...r });
                  }
                  return { results };
                }
                return { results: [] };
              },
              async first() {
                if (sql.includes("FROM user_global_items WHERE user_id = ? AND item_type = 'collections' AND item_id = ?")) {
                  const [uid, iid] = params;
                  return globalRows.get(rowKey(uid, "collections", iid)) || null;
                }
                return null;
              },
              async run() {
                if (sql.includes("INSERT INTO user_global_items")) {
                  if (sql.includes(", '{}', 1,")) {
                    const [uid, type, iid, updatedAt] = params;
                    const k = rowKey(uid, type, iid);
                    const prev = globalRows.get(k);
                    globalRows.set(k, {
                      user_id: uid,
                      item_type: type,
                      item_id: iid,
                      version: prev ? prev.version + 1 : 1,
                      data_json: "{}",
                      deleted: 1,
                      updated_at: updatedAt,
                    });
                  } else {
                    const [uid, type, iid, dataJson, updatedAt] = params;
                    const k = rowKey(uid, type, iid);
                    const prev = globalRows.get(k);
                    globalRows.set(k, {
                      user_id: uid,
                      item_type: type,
                      item_id: iid,
                      version: prev ? prev.version + 1 : 1,
                      data_json: dataJson,
                      deleted: 0,
                      updated_at: updatedAt,
                    });
                  }
                }
                return { success: true };
              },
            };
          },
        };
      },
    };

    const legacyGlobal = {
      collections: [{ id: "legacy_c1", name: "舊口袋名單", listName: "舊清單", status: "want" }],
      vacayLeaves: [],
      atlasBucket: [],
      journalEntries: [],
    };
    const chStore = { trip: { title: "Tokyo" }, journalEntries: [] };
    const helpers = {
      sanitizeChannel: (c) => String(c || "").trim(),
      checkKeyAuthorization: async (authObj, perm, ch) => {
        if (authObj?.role === "subkey") {
          const allowed = Array.isArray(authObj.allowedChannels) ? authObj.allowedChannels : [];
          if (!allowed.includes("*") && !allowed.includes(ch)) {
            return { allowed: false, status: 403, error: `Denied ${ch}` };
          }
          const perms = Array.isArray(authObj.permissions) ? authObj.permissions : [];
          if (perm !== "read" && !perms.includes(perm) && !perms.includes("admin")) {
            return { allowed: false, status: 403, error: `Missing ${perm}` };
          }
        }
        return { allowed: true };
      },
      readChannel: async (ch) => ({ revision: 1, payload: ch === "_global" ? legacyGlobal : chStore }),
      writeChannel: async (ch, partial) => {
        if (ch !== "_global" && Array.isArray(partial.journalEntries)) {
          chStore.journalEntries.push(...partial.journalEntries);
        }
        return { revision: 2, summary: {} };
      },
      deleteItem: async () => ({ revision: 3 }),
      listChannels: async () => ["tokyo"],
      summarizePayload: () => ({}),
      allowedItemTypes: new Set(["collections", "journalEntries"]),
    };
    const env = { TRIPS_DB: mockDb };
    const userAuth = { role: "user", userId: "u_alice" };
    const readOnlySub = { role: "subkey", userId: "u_alice", permissions: ["read"], allowedChannels: ["tokyo", "_global"] };
    const channelOnlySub = { role: "subkey", userId: "u_alice", permissions: ["read", "write", "delete"], allowedChannels: ["tokyo"] };
    const writeOnlySub = { role: "subkey", userId: "u_alice", permissions: ["read", "write"], allowedChannels: ["tokyo", "_global"] };

    // 1. Brand-new role='user' with empty user_global_items gets 200 empty user_global (never 403 legacy _global)
    const emptyUserOut = await handleMcpRpc(
      { jsonrpc: "2.0", id: 20, method: "tools/call", params: { name: "get_global_collections", arguments: {} } },
      { auth: userAuth, env, helpers }
    );
    expect(emptyUserOut.status).toBe(200);
    expect(emptyUserOut.body.result.structuredContent.source).toBe("user_global");
    expect(emptyUserOut.body.result.structuredContent.collections).toHaveLength(0);

    // 1b. Admin still falls back to legacy _global when user_global_items has no rows
    const fallbackOut = await handleMcpRpc(
      { jsonrpc: "2.0", id: 201, method: "tools/call", params: { name: "get_global_collections", arguments: {} } },
      { auth: { role: "admin" }, env, helpers }
    );
    expect(fallbackOut.body.result.structuredContent.source).toBe("_global");
    expect(fallbackOut.body.result.structuredContent.collections).toHaveLength(1);

    // 1c. Channel-restricted subkey without '_global' is blocked on global tools
    const denyChannelOnlyGlobal = await handleMcpRpc(
      { jsonrpc: "2.0", id: 202, method: "tools/call", params: { name: "get_global_collections", arguments: {} } },
      { auth: channelOnlySub, env, helpers }
    );
    expect(denyChannelOnlyGlobal.status).toBe(403);
    const denyChannelOnlyCol = await handleMcpRpc(
      { jsonrpc: "2.0", id: 203, method: "tools/call", params: { name: "manage_collections", arguments: { action: "add", name: "Blocked" } } },
      { auth: channelOnlySub, env, helpers }
    );
    expect(denyChannelOnlyCol.status).toBe(403);

    // 2. RBAC blocks subkey without write/delete
    const denyAdd = await handleMcpRpc(
      { jsonrpc: "2.0", id: 21, method: "tools/call", params: { name: "manage_collections", arguments: { action: "add", name: "Denied" } } },
      { auth: readOnlySub, env, helpers }
    );
    expect(denyAdd.status).toBe(403);

    const denyDel = await handleMcpRpc(
      { jsonrpc: "2.0", id: 22, method: "tools/call", params: { name: "manage_collections", arguments: { action: "delete", id: "x" } } },
      { auth: writeOnlySub, env, helpers }
    );
    expect(denyDel.status).toBe(403);

    // 3. manage_collections add/list/update/delete on user_global_items with sanitization
    const addCol = await handleMcpRpc(
      {
        jsonrpc: "2.0",
        id: 23,
        method: "tools/call",
        params: {
          name: "manage_collections",
          arguments: {
            action: "add",
            id: "col_ramen",
            name: "銀座篝拉麵",
            listName: "東京美食",
            category: "restaurant",
            status: "want",
            lat: 0,
            lng: 0,
            rating: 5,
            googleMapsUri: "javascript:alert(1)",
          },
        },
      },
      { auth: userAuth, env, helpers }
    );
    const addedItem = addCol.body.result.structuredContent.item;
    expect(addCol.body.result.structuredContent.source).toBe("user_global");
    expect(addedItem.lat).toBeUndefined();
    expect(addedItem.googleMapsUri).toBeUndefined();
    expect(addedItem.rating).toBe(5);

    const globalNow = await handleMcpRpc(
      { jsonrpc: "2.0", id: 24, method: "tools/call", params: { name: "get_global_collections", arguments: {} } },
      { auth: userAuth, env, helpers }
    );
    expect(globalNow.body.result.structuredContent.source).toBe("user_global");
    expect(globalNow.body.result.structuredContent.collections.map((c) => c.id)).toEqual(["col_ramen"]);

    const updCol = await handleMcpRpc(
      {
        jsonrpc: "2.0",
        id: 25,
        method: "tools/call",
        params: {
          name: "manage_collections",
          arguments: {
            action: "update",
            id: "col_ramen",
            status: "visited",
            lat: 35.6712,
            lng: 139.7615,
            googleMapsUri: "https://maps.google.com/?q=35.6712,139.7615",
          },
        },
      },
      { auth: userAuth, env, helpers }
    );
    expect(updCol.body.result.structuredContent.item.status).toBe("visited");
    expect(updCol.body.result.structuredContent.item.lat).toBe(35.6712);
    expect(updCol.body.result.structuredContent.item.googleMapsUri).toBe("https://maps.google.com/?q=35.6712,139.7615");

    const listFiltered = await handleMcpRpc(
      { jsonrpc: "2.0", id: 26, method: "tools/call", params: { name: "manage_collections", arguments: { action: "list", filterListName: "東京美食", filterStatus: "visited" } } },
      { auth: readOnlySub, env, helpers }
    );
    expect(listFiltered.body.result.structuredContent.count).toBe(1);

    await handleMcpRpc(
      { jsonrpc: "2.0", id: 27, method: "tools/call", params: { name: "manage_collections", arguments: { action: "delete", id: "col_ramen" } } },
      { auth: userAuth, env, helpers }
    );
    // Still reads from user_global (deleted row prevents legacy resurrection)
    const afterDel = await handleMcpRpc(
      { jsonrpc: "2.0", id: 28, method: "tools/call", params: { name: "get_global_collections", arguments: {} } },
      { auth: userAuth, env, helpers }
    );
    expect(afterDel.body.result.structuredContent.source).toBe("user_global");
    expect(afterDel.body.result.structuredContent.collections).toHaveLength(0);

    // 4. add_journal sanitizes photos, sets bodyMarkdown & content, and mirrors when syncToGlobal=true
    await handleMcpRpc(
      {
        jsonrpc: "2.0",
        id: 29,
        method: "tools/call",
        params: {
          name: "add_journal",
          arguments: {
            channel: "tokyo",
            date: "2026-12-23",
            title: "淺草初雪",
            mood: "amazing",
            bodyMarkdown: "雷門超美！",
            photos: [
              { r2Id: "media_123", caption: "雷門" },
              { url: "https://example.com/snow.jpg" },
              { url: "javascript:alert(1)" },
            ],
            syncToGlobal: true,
          },
        },
      },
      { auth: userAuth, env, helpers }
    );
    expect(chStore.journalEntries).toHaveLength(1);
    expect(chStore.journalEntries[0].content).toBe("雷門超美！");
    expect(chStore.journalEntries[0].bodyMarkdown).toBe("雷門超美！");
    expect(chStore.journalEntries[0].photos).toHaveLength(2);
    expect(chStore.journalEntries[0].photos[0].r2Id).toBe("media_123");

    // 5. list_journals across global, channel, and all (deduplicated)
    const gList = await handleMcpRpc(
      { jsonrpc: "2.0", id: 30, method: "tools/call", params: { name: "list_journals", arguments: { scope: "global" } } },
      { auth: readOnlySub, env, helpers }
    );
    expect(gList.body.result.structuredContent.scope).toBe("global");
    expect(gList.body.result.structuredContent.count).toBe(1);

    const allList = await handleMcpRpc(
      { jsonrpc: "2.0", id: 31, method: "tools/call", params: { name: "list_journals", arguments: { channel: "tokyo", scope: "all" } } },
      { auth: readOnlySub, env, helpers }
    );
    expect(allList.body.result.structuredContent.scope).toBe("all");
    expect(allList.body.result.structuredContent.count).toBe(1); // deduplicated by id
  });

  it("extracts days[].places into top-level places on mode='replace' when incoming.places is absent", () => {
    const existing = {
      trip: { title: "Tokyo" },
      places: [{ id: "old_1", name: "Old", dayIndex: 0, orderIndex: 0 }],
    };
    const incoming = {
      trip: { title: "Tokyo" },
      days: [
        { dayIndex: 0, date: "2026-12-23", places: [{ id: "p_1", name: "淺草寺", time: "09:00" }] },
        { dayIndex: 1, date: "2026-12-24", places: [{ id: "p_2", name: "晴空塔", time: "14:00" }] },
      ],
    };
    const merged = mergeIngestPayload(existing, incoming, "replace");
    expect(merged.places).toHaveLength(2);
    expect(merged.places.map((p) => p.id)).toEqual(["p_1", "p_2"]);
    expect(merged.places[0].sourceDate).toBe("2026-12-23");
    expect(merged.places[1].dayIndex).toBe(1);
  });

  it("supports manage_vacay_leaves and manage_atlas_bucket CRUD + RBAC on user_global_items", async () => {
    const globalRows = new Map();
    const rowKey = (uid, type, id) => `${uid}:${type}:${id}`;
    const mockDb = {
      prepare(sql) {
        return {
          bind(...params) {
            return {
              async all() {
                if (sql.includes("FROM user_global_items WHERE user_id = ?")) {
                  const uid = params[0];
                  return { results: Array.from(globalRows.values()).filter((r) => r.user_id === uid).map((r) => ({ ...r })) };
                }
                return { results: [] };
              },
              async first() { return null; },
              async run() {
                if (sql.includes("INSERT INTO user_global_items")) {
                  if (sql.includes(", '{}', 1,")) {
                    const [uid, type, iid, updatedAt] = params;
                    const k = rowKey(uid, type, iid);
                    const prev = globalRows.get(k);
                    globalRows.set(k, { user_id: uid, item_type: type, item_id: iid, version: prev ? prev.version + 1 : 1, data_json: "{}", deleted: 1, updated_at: updatedAt });
                  } else {
                    const [uid, type, iid, dataJson, updatedAt] = params;
                    const k = rowKey(uid, type, iid);
                    const prev = globalRows.get(k);
                    globalRows.set(k, { user_id: uid, item_type: type, item_id: iid, version: prev ? prev.version + 1 : 1, data_json: dataJson, deleted: 0, updated_at: updatedAt });
                  }
                }
                return { success: true };
              },
            };
          },
        };
      },
    };
    const env = { TRIPS_DB: mockDb };
    const helpers = {
      sanitizeChannel: (c) => String(c || "").trim(),
      checkKeyAuthorization: async (authObj, _perm, ch) => {
        if (authObj?.role === "subkey") {
          const allowed = Array.isArray(authObj.allowedChannels) ? authObj.allowedChannels : [];
          if (!allowed.includes("*") && !allowed.includes(ch)) return { allowed: false, status: 403, error: "denied" };
        }
        return { allowed: true };
      },
      readChannel: async () => ({ revision: 0, payload: {} }),
      writeChannel: async () => ({ revision: 1, summary: {} }),
      deleteItem: async () => ({ revision: 2 }),
      listChannels: async () => [],
      summarizePayload: () => ({}),
      allowedItemTypes: new Set(),
    };
    const userAuth = { role: "user", userId: "u_bob" };
    const restrictedSub = { role: "subkey", permissions: ["read", "write", "delete"], allowedChannels: ["tokyo"] };

    // RBAC blocks channel-restricted subkey
    const denyVac = await handleMcpRpc(
      { jsonrpc: "2.0", id: 40, method: "tools/call", params: { name: "manage_vacay_leaves", arguments: { action: "add", startDate: "2027-01-04" } } },
      { auth: restrictedSub, env, helpers }
    );
    expect(denyVac.status).toBe(403);
    const denyAtl = await handleMcpRpc(
      { jsonrpc: "2.0", id: 41, method: "tools/call", params: { name: "manage_atlas_bucket", arguments: { action: "upsert", countryCode: "JP", status: "visited" } } },
      { auth: restrictedSub, env, helpers }
    );
    expect(denyAtl.status).toBe(403);

    // Vacay add/list/delete
    const addVac = await handleMcpRpc(
      { jsonrpc: "2.0", id: 42, method: "tools/call", params: { name: "manage_vacay_leaves", arguments: { action: "add", id: "vac_1", startDate: "2027-01-04", title: "元旦補休", leaveType: "half" } } },
      { auth: userAuth, env, helpers }
    );
    expect(addVac.body.result.structuredContent.item.daysUsed).toBe(0.5);
    const listVac = await handleMcpRpc(
      { jsonrpc: "2.0", id: 43, method: "tools/call", params: { name: "manage_vacay_leaves", arguments: { action: "list", filterYear: 2027 } } },
      { auth: userAuth, env, helpers }
    );
    expect(listVac.body.result.structuredContent.count).toBe(1);
    await handleMcpRpc(
      { jsonrpc: "2.0", id: 44, method: "tools/call", params: { name: "manage_vacay_leaves", arguments: { action: "delete", id: "vac_1" } } },
      { auth: userAuth, env, helpers }
    );
    const afterDelVac = await handleMcpRpc(
      { jsonrpc: "2.0", id: 45, method: "tools/call", params: { name: "manage_vacay_leaves", arguments: { action: "list" } } },
      { auth: userAuth, env, helpers }
    );
    expect(afterDelVac.body.result.structuredContent.count).toBe(0);

    // Atlas upsert/list/delete
    const upAtl = await handleMcpRpc(
      { jsonrpc: "2.0", id: 46, method: "tools/call", params: { name: "manage_atlas_bucket", arguments: { action: "upsert", countryCode: "jp", name: "日本", status: "visited" } } },
      { auth: userAuth, env, helpers }
    );
    expect(upAtl.body.result.structuredContent.item.countryCode).toBe("JP");
    const listAtl = await handleMcpRpc(
      { jsonrpc: "2.0", id: 47, method: "tools/call", params: { name: "manage_atlas_bucket", arguments: { action: "list", filterStatus: "visited" } } },
      { auth: userAuth, env, helpers }
    );
    expect(listAtl.body.result.structuredContent.count).toBe(1);
    await handleMcpRpc(
      { jsonrpc: "2.0", id: 48, method: "tools/call", params: { name: "manage_atlas_bucket", arguments: { action: "delete", countryCode: "JP" } } },
      { auth: userAuth, env, helpers }
    );
    const afterDelAtl = await handleMcpRpc(
      { jsonrpc: "2.0", id: 49, method: "tools/call", params: { name: "manage_atlas_bucket", arguments: { action: "list" } } },
      { auth: userAuth, env, helpers }
    );
    expect(afterDelAtl.body.result.structuredContent.count).toBe(0);
  });
});
