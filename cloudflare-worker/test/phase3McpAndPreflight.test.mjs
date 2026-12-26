// @vitest-environment node
import { describe, it, expect } from "vitest";
import { MCP_TOOLS, handleMcpRpc } from "../lib/mcpHandler.js";
import {
  parseFlightDepartureUtcMs,
  findPreFlightAlertsForPayload,
  dispatchPreFlightReminders,
} from "../lib/preFlightReminder.js";

describe("Phase 3: F4 MCP 21 tools (R7 lossless member preservation) & F5 Pre-Flight Reminders", () => {
  it("F4: exposes 21 MCP tools and preserves members/alternatives during reorder_day_places (R7)", async () => {
    expect(MCP_TOOLS.length).toBe(21);
    const names = MCP_TOOLS.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "add_place",
        "batch_upsert_places",
        "reorder_day_places",
        "add_expense",
        "get_packing_and_todos",
        "list_journals",
        "add_journal",
        "get_trip_health",
      ])
    );

    const store = {
      trip: { title: "東京自由行" },
      places: [
        { id: "p1", dayIndex: 0, orderIndex: 0, name: "淺草寺", members: ["小明"], alternatives: [{ id: "a1", name: "美術館" }] },
        { id: "p2", dayIndex: 0, orderIndex: 1, name: "晴空塔", members: ["小明"] },
        { id: "p3", dayIndex: 0, orderIndex: 2, name: "銀座百貨", members: ["媽媽"] },
      ],
      expenses: [],
      packingItems: [
        { id: "pk1", itemName: "護照", isPacked: true },
        { id: "pk2", itemName: "行動電源", isPacked: false },
      ],
      todos: [
        { id: "td1", title: "換日幣", completed: false },
        { id: "td2", title: "訂機票", completed: true },
      ],
    };

    const helpers = {
      sanitizeChannel: (c) => String(c || "default"),
      checkKeyAuthorization: async () => ({ allowed: true }),
      readChannel: async () => ({ revision: 1, payload: store }),
      writeChannel: async (_ch, patch) => {
        if (Array.isArray(patch.places)) {
          const map = new Map(store.places.map((p) => [p.id, p]));
          patch.places.forEach((p) => map.set(p.id, { ...(map.get(p.id) || {}), ...p }));
          store.places = Array.from(map.values());
        }
        if (Array.isArray(patch.expenses)) {
          store.expenses.push(...patch.expenses);
        }
        return { revision: 2, summary: { places: store.places.length, expenses: store.expenses.length } };
      },
      deleteItem: async () => ({ revision: 3 }),
      listChannels: async () => ["tokyo"],
      allowedItemTypes: new Set(["places", "expenses", "todos", "packingItems", "tickets", "hotels", "activities", "reservations", "trips"]),
    };

    // 1. reorder_day_places reorders [p2, p1] while preserving unlisted p3 (媽媽) AND p1's members & alternatives!
    const reorderRes = await handleMcpRpc(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "reorder_day_places",
          arguments: { channel: "tokyo", dayIndex: 0, orderedPlaceIds: ["p2", "p1"] },
        },
      },
      { auth: { role: "admin" }, env: {}, helpers }
    );
    expect(reorderRes.status).toBe(200);
    const byId = new Map(store.places.map((p) => [p.id, p]));
    expect(byId.get("p2").orderIndex).toBe(0);
    expect(byId.get("p1").orderIndex).toBe(1);
    expect(byId.get("p1").members).toEqual(["小明"]);
    expect(byId.get("p1").alternatives).toHaveLength(1);
    expect(byId.get("p3").orderIndex).toBe(2);
    expect(byId.get("p3").members).toEqual(["媽媽"]);

    // 2. add_place & add_expense
    const addPlaceRes = await handleMcpRpc(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "add_place",
          arguments: { channel: "tokyo", dayIndex: 1, name: "東京鐵塔", members: ["小明", "媽媽"] },
        },
      },
      { auth: { role: "admin" }, env: {}, helpers }
    );
    expect(addPlaceRes.status).toBe(200);
    expect(store.places.some((p) => p.name === "東京鐵塔" && p.members?.includes("媽媽"))).toBe(true);

    const addExpRes = await handleMcpRpc(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "add_expense",
          arguments: { channel: "tokyo", title: "一蘭拉麵", amount: 1480, currency: "JPY", category: "food", paidBy: "小明" },
        },
      },
      { auth: { role: "admin" }, env: {}, helpers }
    );
    expect(addExpRes.status).toBe(200);
    expect(store.expenses[0].participants).toEqual(["小明"]);

    // 3. get_packing_and_todos with onlyIncomplete=true
    const packRes = await handleMcpRpc(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "get_packing_and_todos",
          arguments: { channel: "tokyo", onlyIncomplete: true },
        },
      },
      { auth: { role: "admin" }, env: {}, helpers }
    );
    const parsedPack = JSON.parse(packRes.body.result.content[0].text);
    expect(parsedPack.packingCount).toBe(1);
    expect(parsedPack.todoCount).toBe(1);
  });

  it("F5: converts IATA local departure time to UTC accurately and triggers 24h & 3h alerts with D1 dedup", async () => {
    // NRT is UTC+9 -> 2026-12-23 15:00 NRT == 2026-12-23T06:00:00Z
    const nrtUtc = parseFlightDepartureUtcMs("2026-12-23", "15:00", "NRT");
    expect(nrtUtc).toBe(Date.UTC(2026, 11, 23, 6, 0, 0));

    // TPE is UTC+8 -> 2026-12-23 10:00 TPE == 2026-12-23T02:00:00Z
    const tpeUtc = parseFlightDepartureUtcMs("2026-12-23", "10:00", "TPE");
    expect(tpeUtc).toBe(Date.UTC(2026, 11, 23, 2, 0, 0));

    const payload = {
      trip: { title: "東京跨年" },
      tickets: [
        {
          id: "tk_1",
          outboundFlightNo: "JX800",
          departAirport: "TPE",
          returnAirport: "NRT",
          outboundDate: "2026-12-23",
          outboundTime: "10:00",
          bookingCode: "ABC123",
        },
      ],
    };

    // Exactly 24h before TPE 10:00 -> 2026-12-22T02:00:00Z
    const alerts24h = findPreFlightAlertsForPayload(payload, "tokyo-2026", Date.UTC(2026, 11, 22, 2, 0, 0));
    expect(alerts24h).toHaveLength(1);
    expect(alerts24h[0].windowType).toBe("24h");

    // Exactly 3h before TPE 10:00 -> 2026-12-22T23:00:00Z
    const alerts3h = findPreFlightAlertsForPayload(payload, "tokyo-2026", Date.UTC(2026, 11, 22, 23, 0, 0));
    expect(alerts3h).toHaveLength(1);
    expect(alerts3h[0].windowType).toBe("3h");

    // Wave 4B: Tokyo (NRT) resolves Asia/Tokyo (UTC+9), 9:30 AM parses cleanly, and space-separated reservation time works
    expect(parseFlightDepartureUtcMs("2026-12-23", "9:30 AM", "Tokyo (NRT)")).toBe(Date.UTC(2026, 11, 23, 0, 30, 0));
    const spaceResAlerts = findPreFlightAlertsForPayload({
      trip: { title: "Space Time" },
      reservations: [{
        id: "r_space",
        type: "flight",
        flightDetails: { from: "Tokyo (NRT)", to: "TPE", departureTime: "2026-12-23 15:00" },
      }],
    }, "tokyo-2026", Date.UTC(2026, 11, 22, 6, 0, 0));
    expect(spaceResAlerts).toHaveLength(1);
    expect(spaceResAlerts[0].from).toBe("NRT");
    expect(spaceResAlerts[0].depTime).toBe("15:00");

    // 10h before -> neither window
    expect(findPreFlightAlertsForPayload(payload, "tokyo-2026", Date.UTC(2026, 11, 22, 16, 0, 0))).toHaveLength(0);

    // Mock D1 to verify deduplication on second hourly cron run
    const cronRuns = new Set();
    const mockDb = {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              async first() {
                if (sql.includes("FROM cron_runs")) {
                  return cronRuns.has(`${args[0]}|${args[1]}`) ? { run_date: args[0] } : null;
                }
                if (sql.includes("FROM channels")) {
                  return { channel: "tokyo-2026", payload_json: JSON.stringify(payload), revision: 1 };
                }
                return null;
              },
              async all() {
                if (sql.includes("FROM channels")) {
                  return { results: [{ channel: "tokyo-2026", updated_at: "2026-12-22T00:00:00Z", revision: 1 }] };
                }
                return { results: [] };
              },
              async run() {
                if (sql.includes("INSERT OR REPLACE INTO cron_runs")) {
                  cronRuns.add(`${args[0]}|${args[1]}`);
                }
                return { success: true };
              },
            };
          },
          async all() {
            if (sql.includes("FROM channels")) {
              return { results: [{ channel: "tokyo-2026", updated_at: "2026-12-22T00:00:00Z", revision: 1 }] };
            }
            return { results: [] };
          },
        };
      },
    };

    const deps = {
      listChannels: async () => [{ channel: "tokyo-2026" }],
      readChannel: async () => ({ payload, revision: 1 }),
    };

    const run1 = await dispatchPreFlightReminders({ TRIPS_DB: mockDb }, Date.UTC(2026, 11, 22, 2, 0, 0), deps);
    expect(run1.alertsSent).toBe(1);
    expect(run1.deduplicated).toBe(0);

    // Second run 30 min later (still inside 23h-25h window) -> deduplicated!
    const run2 = await dispatchPreFlightReminders({ TRIPS_DB: mockDb }, Date.UTC(2026, 11, 22, 2, 30, 0), deps);
    expect(run2.alertsSent).toBe(0);
    expect(run2.deduplicated).toBe(1);

    // Regression: explicit Z / +09:00 ISO timestamps are parsed directly without double-shifting
    expect(parseFlightDepartureUtcMs("2026-12-23", "02:00", "TPE", "2026-12-23T02:00:00Z")).toBe(
      Date.UTC(2026, 11, 23, 2, 0, 0)
    );
    expect(parseFlightDepartureUtcMs("2026-12-23", "15:00", "NRT", "2026-12-23T15:00:00+09:00")).toBe(
      Date.UTC(2026, 11, 23, 6, 0, 0)
    );

    // P2 DST verification: LAX is PDT (UTC-7) in July and PST (UTC-8) in December
    expect(parseFlightDepartureUtcMs("2026-07-15", "10:00", "LAX")).toBe(
      Date.UTC(2026, 6, 15, 17, 0, 0)
    );
    expect(parseFlightDepartureUtcMs("2026-12-15", "10:00", "LAX")).toBe(
      Date.UTC(2026, 11, 15, 18, 0, 0)
    );

    // Regression: if a notifier is configured and fails, cron_runs is NOT written so next hour can retry
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response("upstream 503", { status: 503 });
    try {
      const retryCronRuns = new Set();
      const retryDb = {
        prepare(sql) {
          return {
            bind(...args) {
              return {
                async first() {
                  if (sql.includes("FROM cron_runs")) {
                    return retryCronRuns.has(`${args[0]}|${args[1]}`) ? { run_date: args[0] } : null;
                  }
                  return null;
                },
                async run() {
                  if (sql.includes("INSERT OR REPLACE INTO cron_runs")) {
                    retryCronRuns.add(`${args[0]}|${args[1]}`);
                  }
                  return { success: true };
                },
              };
            },
          };
        },
      };
      const failRun = await dispatchPreFlightReminders(
        { TRIPS_DB: retryDb, LINE_CHANNEL_ACCESS_TOKEN: "tok", LINE_USER_ID: "U123" },
        Date.UTC(2026, 11, 22, 2, 0, 0),
        deps
      );
      expect(failRun.alertsSent).toBe(0);
      expect(retryCronRuns.size).toBe(0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("Code review hardening: strict coord/URI validation, sourceDate & missingCoordPlaceIds in MCP API", async () => {
    const store = {
      trip: { title: "東京自由行" },
      places: [
        { id: "p_src", sourceDate: "2026-12-25", name: "重慶飯店", lat: null, lng: null },
        { id: "p_cancel", sourceDate: "2026-12-25", name: "已取消：JR Pass", status: "cancelled", lat: null, lng: null },
        { id: "p_ok", sourceDate: "2026-12-25", name: "橫濱中華街", lat: 35.4437, lng: 139.6380 },
      ],
      hotels: [],
    };
    const helpers = {
      sanitizeChannel: (c) => String(c || "default"),
      checkKeyAuthorization: async () => ({ allowed: true }),
      readChannel: async () => ({ revision: 1, payload: store }),
      writeChannel: async (_ch, patch) => {
        if (Array.isArray(patch.places)) {
          const map = new Map(store.places.map((p) => [p.id, p]));
          patch.places.forEach((p) => map.set(p.id, { ...(map.get(p.id) || {}), ...p }));
          store.places = Array.from(map.values());
        }
        if (patch.hotel) {
          store.hotels.push(patch.hotel);
        }
        return { revision: 2, summary: { places: store.places.length } };
      },
      deleteItem: async () => ({ revision: 3 }),
      listChannels: async () => ["tokyo"],
      allowedItemTypes: new Set(["places", "expenses", "todos", "packingItems", "tickets", "hotels", "activities", "reservations", "trips"]),
    };

    // 1. get_weather_forecast rejects null/empty/zero coords instead of coercing Number(null)===0
    const badWeather = await handleMcpRpc(
      { jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "get_weather_forecast", arguments: { lat: null, lng: null } } },
      { auth: { role: "admin" }, env: {}, helpers }
    );
    expect(badWeather.body.error?.code).toBe(-32602);

    // 2. get_day_plan matches sourceDate even without trip.startDate & reports missingCoordPlaceIds (excluding cancelled)
    const dayPlanRes = await handleMcpRpc(
      { jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "get_day_plan", arguments: { channel: "tokyo", date: "2026-12-25" } } },
      { auth: { role: "admin" }, env: {}, helpers }
    );
    const dayData = JSON.parse(dayPlanRes.body.result.content[0].text);
    expect(dayData.places.map((p) => p.id)).toEqual(["p_src", "p_cancel", "p_ok"]);
    expect(dayData.missingCoordPlaceIds).toEqual(["p_src"]);
    expect(dayData.missingCoordCount).toBe(1);

    // 3. patch_item(places) drops (0,0) coords and non-Google/javascript URIs while preserving valid fields
    await handleMcpRpc(
      {
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: {
          name: "patch_item",
          arguments: {
            channel: "tokyo",
            type: "places",
            item: { id: "p_ok", lat: 0, lng: 0, googleMapsUri: "javascript:alert(1)", status: "active" },
          },
        },
      },
      { auth: { role: "admin" }, env: {}, helpers }
    );
    const okPlace = store.places.find((p) => p.id === "p_ok");
    expect(okPlace.lat).toBe(35.4437);
    expect(okPlace.lng).toBe(139.6380);
    expect(okPlace.googleMapsUri).toBeUndefined();
    expect(okPlace.status).toBe("active");

    // 4. add_place supports category/status and strips non-Google URIs
    await handleMcpRpc(
      {
        jsonrpc: "2.0",
        id: 13,
        method: "tools/call",
        params: {
          name: "add_place",
          arguments: {
            channel: "tokyo",
            date: "2026-12-25",
            dayIndex: 0,
            name: "移動備註",
            category: "transport",
            status: "cancelled",
            googleMapsUri: "https://evil.example.com/phish",
          },
        },
      },
      { auth: { role: "admin" }, env: {}, helpers }
    );
    const addedNote = store.places.find((p) => p.name === "移動備註");
    expect(addedNote.category).toBe("transport");
    expect(addedNote.status).toBe("cancelled");
    expect(addedNote.googleMapsUri).toBeUndefined();

    // 5. add_hotel stores valid lat/lng and ignores (0,0)
    await handleMcpRpc(
      {
        jsonrpc: "2.0",
        id: 14,
        method: "tools/call",
        params: { name: "add_hotel", arguments: { channel: "tokyo", name: "東橫INN", checkIn: "2026-12-23", checkOut: "2026-12-26", lat: 35.6915, lng: 139.7848 } },
      },
      { auth: { role: "admin" }, env: {}, helpers }
    );
    await handleMcpRpc(
      {
        jsonrpc: "2.0",
        id: 15,
        method: "tools/call",
        params: { name: "add_hotel", arguments: { channel: "tokyo", name: "零座標飯店", checkIn: "2026-12-23", checkOut: "2026-12-26", lat: 0, lng: 0 } },
      },
      { auth: { role: "admin" }, env: {}, helpers }
    );
    expect(store.hotels.find((h) => h.name === "東橫INN").lat).toBe(35.6915);
    expect(store.hotels.find((h) => h.name === "零座標飯店").lat).toBeUndefined();
  });
});
