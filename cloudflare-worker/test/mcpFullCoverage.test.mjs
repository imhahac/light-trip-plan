// @vitest-environment node
import { describe, it, expect } from "vitest";
import worker from "../worker.js";
import { handleMcpRpc } from "../lib/mcpHandler.js";
import { findPreFlightAlertsForPayload } from "../lib/preFlightReminder.js";
import { handleAiRoutes } from "../routes/aiRoutes.js";
import { handleRecapRoutes } from "../routes/recapRoutes.js";
import { d1WriteChannel } from "../lib/d1Storage.js";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

function createSqliteD1() {
  const db = new DatabaseSync(":memory:");
  const migDir = path.resolve(process.cwd(), "cloudflare-worker/migrations");
  for (const file of fs.readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort()) {
    db.exec(fs.readFileSync(path.join(migDir, file), "utf8"));
  }
  const makeStmt = (sql, params = []) => ({
    bind: (...args) => makeStmt(sql, args),
    first: async () => db.prepare(sql).get(...params) || null,
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    run: async () => {
      const info = db.prepare(sql).run(...params);
      return { success: true, meta: { changes: Number(info.changes || 0), last_row_id: Number(info.lastInsertRowid || 0) } };
    },
  });
  return {
    prepare: (sql) => makeStmt(sql),
    batch: async (stmts) => {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
    _raw: db,
  };
}

describe("MCP Full Coverage (All 10 Previously Untested Tools + Protocol + AI/Recap/PreFlight)", () => {
  it("covers all 10 remaining MCP tools, RBAC checks, and resources/templates/list", async () => {
    const store = {
      trip: { title: "Tokyo", startDate: "2027-01-10", shoppingList: [], meetingPoints: [] },
      places: [
        { id: "p1", dayIndex: 0, orderIndex: 0, name: "淺草寺", time: "09:00", durationMin: 60 },
        { id: "p2", dayIndex: 0, orderIndex: 1, name: "晴空塔", time: "10:30", durationMin: 90, isLocked: true },
      ],
      todos: [],
      expenses: [],
    };
    const mockDb = {
      prepare(sql) {
        return {
          bind() { return this; },
          async all() {
            if (sql.includes("FROM public_templates")) {
              return { results: [{ id: "comm_1", region: "japan", days: 4, title: "社群東京雪景" }] };
            }
            return { results: [] };
          },
          async first() { return null; },
          async run() { return { success: true }; },
        };
      },
    };
    const helpers = {
      sanitizeChannel: (c) => String(c || "").trim(),
      checkKeyAuthorization: async (authObj, perm) => {
        if (authObj?.role === "subkey") {
          const perms = Array.isArray(authObj.permissions) ? authObj.permissions : [];
          if (perm !== "read" && !perms.includes(perm) && !perms.includes("admin")) {
            return { allowed: false, status: 403, error: `Missing ${perm}` };
          }
        }
        return { allowed: true };
      },
      readChannel: async () => ({ revision: 1, payload: store }),
      writeChannel: async (_ch, partial) => {
        if (partial.trip) store.trip = { ...store.trip, ...partial.trip };
        if (partial.todo) store.todos.push(partial.todo);
        if (Array.isArray(partial.places)) {
          for (const pl of partial.places) {
            const idx = store.places.findIndex((x) => x.id === pl.id);
            if (idx >= 0) store.places[idx] = { ...store.places[idx], ...pl };
            else store.places.push(pl);
          }
        }
        return { revision: 2, summary: {} };
      },
      deleteItem: async () => ({ revision: 3 }),
      listChannels: async () => ["tokyo"],
      summarizePayload: () => ({}),
      allowedItemTypes: new Set(["places", "todos"]),
    };
    const admin = { role: "admin" };
    const rwNoDel = { role: "subkey", permissions: ["read", "write"], allowedChannels: ["tokyo"] };
    const writeOnly = { role: "subkey", permissions: ["write"], allowedChannels: ["tokyo"] };
    const env = { TRIPS_DB: mockDb };

    // 1. resources/templates/list
    const tplRes = await handleMcpRpc({ jsonrpc: "2.0", id: 1, method: "resources/templates/list" }, { auth: admin, env, helpers });
    expect(tplRes.body.result.resourceTemplates.length).toBeGreaterThanOrEqual(5);

    // 2. share_meeting_point
    const mpRes = await handleMcpRpc(
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "share_meeting_point", arguments: { channel: "tokyo", label: "雷門前", lat: 35.711, lng: 139.796, ttlHours: 4 } } },
      { auth: admin, env, helpers }
    );
    expect(mpRes.status).toBe(200);
    expect(store.trip.meetingPoints).toHaveLength(1);

    // 3. add_booking_reminder + list_booking_countdowns
    const brRes = await handleMcpRpc(
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "add_booking_reminder", arguments: { channel: "tokyo", title: "SHIBUYA SKY 開賣", bookingOpensAt: "2027-01-15T00:00:00Z" } } },
      { auth: admin, env, helpers }
    );
    expect(brRes.status).toBe(200);
    const cdRes = await handleMcpRpc(
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "list_booking_countdowns", arguments: { channel: "tokyo" } } },
      { auth: admin, env, helpers }
    );
    expect(cdRes.body.result.structuredContent.count).toBe(1);

    // 4. simulate_schedule_recovery
    const recRes = await handleMcpRpc(
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "simulate_schedule_recovery", arguments: { channel: "tokyo", dayIndex: 0, delayMinutes: 45 } } },
      { auth: admin, env, helpers }
    );
    expect(recRes.body.result.structuredContent.shifted.length).toBeGreaterThan(0);

    // 5. manage_shopping_list (add / toggle / RBAC delete 403 / admin delete 200)
    await handleMcpRpc(
      { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "manage_shopping_list", arguments: { channel: "tokyo", action: "add", name: "抹茶餅乾", estimatedPrice: 1500 } } },
      { auth: admin, env, helpers }
    );
    expect(store.trip.shoppingList).toHaveLength(1);
    const shopId = store.trip.shoppingList[0].id;
    await handleMcpRpc(
      { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "manage_shopping_list", arguments: { channel: "tokyo", action: "toggle", id: shopId } } },
      { auth: admin, env, helpers }
    );
    expect(store.trip.shoppingList[0].status).toBe("bought");
    const denyShopDel = await handleMcpRpc(
      { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "manage_shopping_list", arguments: { channel: "tokyo", action: "delete", id: shopId } } },
      { auth: rwNoDel, env, helpers }
    );
    expect(denyShopDel.status).toBe(403);
    await handleMcpRpc(
      { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "manage_shopping_list", arguments: { channel: "tokyo", action: "delete", id: shopId } } },
      { auth: admin, env, helpers }
    );
    expect(store.trip.shoppingList).toHaveLength(0);

    // 6. vote_place (up / down / toggle) + add_place_comment
    await handleMcpRpc(
      { jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "vote_place", arguments: { channel: "tokyo", placeId: "p1", kind: "up", voter: "alice" } } },
      { auth: admin, env, helpers }
    );
    expect(store.places[0].reactions.up).toContain("alice");
    await handleMcpRpc(
      { jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "vote_place", arguments: { channel: "tokyo", placeId: "p1", kind: "down", voter: "alice" } } },
      { auth: admin, env, helpers }
    );
    expect(store.places[0].reactions.up).not.toContain("alice");
    expect(store.places[0].reactions.down).toContain("alice");
    await handleMcpRpc(
      { jsonrpc: "2.0", id: 12, method: "tools/call", params: { name: "add_place_comment", arguments: { channel: "tokyo", placeId: "p1", text: "記得買御守", author: "alice" } } },
      { auth: admin, env, helpers }
    );
    expect(store.places[0].comments).toHaveLength(1);

    // 7. import_text_itinerary
    const impRes = await handleMcpRpc(
      { jsonrpc: "2.0", id: 13, method: "tools/call", params: { name: "import_text_itinerary", arguments: { channel: "tokyo", startDayIndex: 1, text: "Day 1\n09:00 築地市場\n12:00 銀座午餐" } } },
      { auth: admin, env, helpers }
    );
    expect(impRes.status).toBe(200);
    expect(store.places.some((p) => p.name.includes("築地市場"))).toBe(true);

    // 8. manage_prep_tasks (add + list)
    await handleMcpRpc(
      { jsonrpc: "2.0", id: 14, method: "tools/call", params: { name: "manage_prep_tasks", arguments: { channel: "tokyo", action: "add", title: "買 eSIM", priority: "urgent" } } },
      { auth: admin, env, helpers }
    );
    const prepList = await handleMcpRpc(
      { jsonrpc: "2.0", id: 15, method: "tools/call", params: { name: "manage_prep_tasks", arguments: { channel: "tokyo", action: "list" } } },
      { auth: admin, env, helpers }
    );
    expect(prepList.body.result.structuredContent.todos.some((t) => t.title === "買 eSIM")).toBe(true);

    // 9. list_public_templates (D1 merge + write-only subkey 403)
    const denyTpl = await handleMcpRpc(
      { jsonrpc: "2.0", id: 16, method: "tools/call", params: { name: "list_public_templates", arguments: {} } },
      { auth: writeOnly, env, helpers }
    );
    expect(denyTpl.status).toBe(403);
    const tplList = await handleMcpRpc(
      { jsonrpc: "2.0", id: 17, method: "tools/call", params: { name: "list_public_templates", arguments: { region: "japan" } } },
      { auth: admin, env, helpers }
    );
    expect(tplList.body.result.structuredContent.templates.some((t) => t.isCommunity === true)).toBe(true);
  });

  it("GET/DELETE /mcp return 405 Method Not Allowed", async () => {
    const env = { API_SECRET_TOKEN: "tok" };
    const getRes = await worker.fetch(new Request("https://api.test/mcp", { method: "GET" }), env, {});
    const delRes = await worker.fetch(new Request("https://api.test/mcp", { method: "DELETE" }), env, {});
    expect(getRes.status).toBe(405);
    expect(delRes.status).toBe(405);
  });

  it("excludes cancelled flights from preFlightReminder", () => {
    const nowMs = Date.parse("2027-01-10T00:00:00Z");
    const alerts = findPreFlightAlertsForPayload(
      {
        trip: { title: "Tokyo" },
        tickets: [
          { id: "tk_cancel", status: "cancelled", outboundFlightNo: "JL96", outboundDate: "2027-01-10", outboundTime: "10:00", departAirport: "TSA", returnAirport: "HND" },
          { id: "tk_ok", outboundFlightNo: "CI220", outboundDate: "2027-01-10", outboundTime: "11:00", departAirport: "TSA", returnAirport: "HND" },
        ],
      },
      "tokyo",
      nowMs
    );
    expect(alerts.map((a) => a.flightNo)).toEqual(["CI220"]);
  });

  it("accepts >128KB screenshots on POST /api/v1/ai/extract-places without 413", async () => {
    const bigBase64 = "A".repeat(200_000);
    const env = {
      API_SECRET_TOKEN: "tok",
      AI: {
        run: async () => ({ response: JSON.stringify({ places: [{ name: "東京鐵塔", category: "attraction" }] }) }),
      },
    };
    const res = await handleAiRoutes({
      request: new Request("https://api.test/api/v1/ai/extract-places", {
        method: "POST",
        headers: { Authorization: "Bearer tok", "Content-Type": "application/json" },
        body: JSON.stringify({ channel: "tokyo", images: [`data:image/jpeg;base64,${bigBase64}`] }),
      }),
      env,
      ctx: { waitUntil: () => {} },
      url: new URL("https://api.test/api/v1/ai/extract-places"),
      json: (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "Content-Type": "application/json" } }),
    });
    expect(res.status).not.toBe(413);
  });

  it("excludes cancelled & unscheduled (dayIndex: null) places from public recap", async () => {
    const db = createSqliteD1();
    const env = { TRIPS_DB: db, API_SECRET_TOKEN: "tok" };
    await d1WriteChannel(env, {
      channel: "recap-test",
      normalizedInput: {
        trip: { title: "Recap Test", startDate: "2027-01-10", endDate: "2027-01-12" },
        places: [
          { id: "p_ok", dayIndex: 0, name: "淺草寺", lat: 35.7148, lng: 139.7967 },
          { id: "p_cancel", dayIndex: 0, name: "已取消景點", status: "cancelled", lat: 35.7, lng: 139.7 },
          { id: "p_pocket", dayIndex: null, name: "口袋備選", lat: 35.65, lng: 139.7 },
        ],
        tickets: [
          { id: "tk_c", status: "cancelled", departAirport: "TSA", returnAirport: "NRT" },
          { id: "tk_ok", departAirport: "TSA", returnAirport: "HND" },
        ],
      },
      mode: "replace",
      updatedAt: new Date().toISOString(),
      actor: "test",
    });

    const jsonFn = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "Content-Type": "application/json" } });
    const createRes = await handleRecapRoutes({
      request: new Request("https://api.test/api/v1/trips/recap-test/recap", {
        method: "POST",
        headers: { Authorization: "Bearer tok", "Content-Type": "application/json" },
        body: JSON.stringify({ title: "東京回顧", showRouteMap: true, showFlightMap: true }),
      }),
      env,
      url: new URL("https://api.test/api/v1/trips/recap-test/recap"),
      json: jsonFn,
    });
    const { token } = await createRes.json();

    const getRes = await handleRecapRoutes({
      request: new Request(`https://api.test/api/v1/recap/${token}`),
      env,
      url: new URL(`https://api.test/api/v1/recap/${token}`),
      json: jsonFn,
    });
    const body = await getRes.json();
    expect(body.recap.places.map((p) => p.id)).toEqual(["p_ok"]);
    expect(body.recap.flightRoutes).toEqual([{ from: "TSA", to: "HND" }]);
  });
});
