// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import { handleMcpRpc, MCP_TOOLS } from "../lib/mcpHandler.js";

function createTestHarness(initialPayload = {}) {
  const writes = [];
  const helpers = {
    sanitizeChannel: (ch) => String(ch || "default").trim(),
    checkKeyAuthorization: vi.fn(async () => ({ allowed: true })),
    readChannel: vi.fn(async () => ({
      revision: 7,
      updatedAt: "2026-12-20T00:00:00Z",
      payload: initialPayload,
    })),
    writeChannel: vi.fn(async (channel, payload) => {
      writes.push({ channel, payload });
      return { revision: 8, summary: { ok: true } };
    }),
    deleteItem: vi.fn(async () => ({ revision: 8 })),
    listChannels: vi.fn(async () => ["tokyo-2026"]),
    summarizePayload: vi.fn(() => ({ places: (initialPayload.places || []).length })),
    allowedItemTypes: new Set([
      "places",
      "tickets",
      "hotels",
      "activities",
      "reservations",
      "todos",
      "expenses",
      "trips",
    ]),
  };

  const auth = { role: "admin", permissions: ["read", "write", "delete"] };
  const callTool = async (name, args = {}) => {
    const res = await handleMcpRpc(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
      { auth, env: {}, helpers }
    );
    const text = res.body?.result?.content?.[0]?.text;
    return { res, data: text ? JSON.parse(text) : null };
  };

  return { helpers, writes, auth, callTool };
}

describe("MCP Server v0.5.0 Member Tags & Perspective Filter", () => {
  it("reports v0.5.0 in initialize and exposes member/members in tool schemas", async () => {
    const { helpers, auth } = createTestHarness();
    const initRes = await handleMcpRpc(
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      { auth, env: {}, helpers }
    );
    expect(initRes.status).toBe(200);
    expect(initRes.body.result.serverInfo.version).toBe("0.5.0");

    const byName = Object.fromEntries(MCP_TOOLS.map((t) => [t.name, t]));
    expect(byName.get_day_plan.inputSchema.properties.member).toBeDefined();
    expect(byName.list_bookings.inputSchema.properties.member).toBeDefined();
    expect(byName.add_activity.inputSchema.properties.members).toBeDefined();
    expect(byName.add_hotel.inputSchema.properties.members).toBeDefined();
  });

  it("collects unique members across trip and items in get_trip_summary", async () => {
    const { callTool } = createTestHarness({
      trip: { id: "t1", title: "東京行", startDate: "2026-12-24", members: ["小明", "小美"] },
      places: [{ id: "p1", dayIndex: 0, name: "秋葉原", members: ["小明", "阿華"] }],
      tickets: [{ id: "tk1", airline: "BR", members: ["小美"] }],
    });

    const { data } = await callTool("get_trip_summary", { channel: "tokyo-2026" });
    expect(data.members).toEqual(["小明", "小美", "阿華"]);
  });

  it("returns places/activities/hotels/todos in get_day_plan and filters by member perspective", async () => {
    const { callTool } = createTestHarness({
      trip: { id: "t1", startDate: "2026-12-24", endDate: "2026-12-26" },
      places: [
        { id: "p_shared", dayIndex: 0, orderIndex: 0, name: "成田機場集合" },
        { id: "p_ming", dayIndex: 0, orderIndex: 1, name: "秋葉原", members: ["小明"] },
        { id: "p_mei", dayIndex: 0, orderIndex: 2, name: "原宿竹下通", members: ["小美"] },
        { id: "p_day2", dayIndex: 1, orderIndex: 0, name: "箱根" },
      ],
      activities: [
        { id: "a_shared", startDate: "2026-12-24", title: "晚餐敘敘苑" },
        { id: "a_ming", startDate: "2026-12-24", title: "鋼彈咖啡", members: ["小明"] },
        { id: "a_mei", startDate: "2026-12-24", title: "美術館", members: ["小美"] },
      ],
      hotels: [
        { id: "h_shared", name: "新宿飯店", checkIn: "2026-12-24", checkOut: "2026-12-26" },
        { id: "h_mei", name: "銀座飯店", checkIn: "2026-12-24", checkOut: "2026-12-26", members: ["小美"] },
      ],
      todos: [
        { id: "td_1", dueDate: "2026-12-24", title: "領取西瓜卡" },
      ],
    });

    const allRes = await callTool("get_day_plan", { channel: "tokyo-2026", date: "2026-12-24" });
    expect(allRes.data.places.map((p) => p.id)).toEqual(["p_shared", "p_ming", "p_mei"]);
    expect(allRes.data.activities.map((a) => a.id)).toEqual(["a_shared", "a_ming", "a_mei"]);

    const mingRes = await callTool("get_day_plan", { channel: "tokyo-2026", date: "2026-12-24", member: "小明" });
    expect(mingRes.data.member).toBe("小明");
    expect(mingRes.data.places.map((p) => p.id)).toEqual(["p_shared", "p_ming"]);
    expect(mingRes.data.activities.map((a) => a.id)).toEqual(["a_shared", "a_ming"]);
    expect(mingRes.data.hotels.map((h) => h.id)).toEqual(["h_shared"]);
    expect(mingRes.data.todos.map((t) => t.id)).toEqual(["td_1"]);
  });

  it("filters tickets, hotels, and reservations in list_bookings by member perspective", async () => {
    const { callTool } = createTestHarness({
      tickets: [
        { id: "tk_shared", outboundFlightNo: "BR198" },
        { id: "tk_ming", outboundFlightNo: "JL802", members: ["小明"] },
        { id: "tk_mei", outboundFlightNo: "NH824", members: ["小美"] },
      ],
      hotels: [
        { id: "h_shared", name: "共同飯店" },
        { id: "h_mei", name: "小美單獨飯店", members: ["小美"] },
      ],
      reservations: [
        { id: "r_ming", title: "小明租車", members: ["小明"] },
      ],
    });

    const meiRes = await callTool("list_bookings", { channel: "tokyo-2026", member: "小美" });
    expect(meiRes.data.tickets.map((t) => t.id)).toEqual(["tk_shared", "tk_mei"]);
    expect(meiRes.data.hotels.map((h) => h.id)).toEqual(["h_shared", "h_mei"]);
    expect(meiRes.data.reservations).toEqual([]);
  });

  it("normalizes members in add_activity, add_hotel, and patch_item", async () => {
    const { callTool, writes } = createTestHarness();

    await callTool("add_activity", {
      channel: "tokyo-2026",
      title: "秋葉原購物",
      startDate: "2026-12-24",
      members: [" 小明 ", "小明", "全體", "阿華"],
    });
    expect(writes[0].payload.activity.members).toEqual(["小明", "阿華"]);

    await callTool("add_hotel", {
      channel: "tokyo-2026",
      name: "銀座飯店",
      checkIn: "2026-12-24",
      checkOut: "2026-12-26",
      members: ["小美"],
    });
    expect(writes[1].payload.hotel.members).toEqual(["小美"]);

    await callTool("patch_item", {
      channel: "tokyo-2026",
      type: "places",
      item: { id: "p1", members: "小明, 小美, all" },
    });
    expect(writes[2].payload.places[0].members).toEqual(["小明", "小美"]);
  });
});
