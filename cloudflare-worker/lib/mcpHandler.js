/**
 * mcpHandler.js
 * T2-3：零依賴 Cloudflare Worker 輕量 MCP Server (Streamable HTTP · JSON-RPC 2.0)
 * - 嚴格沿用既有 Master / Sub-Key Bearer 認證與 checkKeyAuthorization(auth, perm, channel) 頻道隔離
 * - 提供 11 個核心 Tools，讓 Claude Desktop / Cursor / Antigravity 原生讀寫行程
 */

import { normalizeMembers, matchesMemberPerspective } from "./sharedPure.js";

export const MCP_PROTOCOL_VERSION = "2024-11-05";
export { normalizeMembers, matchesMemberPerspective };

function collectChannelMembers(payload = {}) {
  const all = [];
  const push = (arr) => {
    for (const m of normalizeMembers(arr)) all.push(m);
  };
  push(payload.trip?.members);
  for (const key of ["places", "tickets", "hotels", "activities", "reservations"]) {
    const items = Array.isArray(payload[key]) ? payload[key] : [];
    for (const item of items) {
      push(item?.members ?? item?.travellers);
    }
  }
  return normalizeMembers(all);
}

function resolveDayIndexForDate(tripStartDate, dateStr) {
  const start = String(tripStartDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const [sy, sm, sd] = start.split("-").map(Number);
  const [dy, dm, dd] = dateStr.split("-").map(Number);
  const diff = Math.round((Date.UTC(dy, dm - 1, dd) - Date.UTC(sy, sm - 1, sd)) / 86400000);
  return diff >= 0 ? diff : null;
}

export const MCP_TOOLS = [
  {
    name: "list_channels",
    description: "List active trip sync channels accessible to the current token (excludes _global).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_trip_summary",
    description: "Get trip metadata, revision, and item counts for a channel.",
    inputSchema: {
      type: "object",
      properties: { channel: { type: "string", description: "Channel name (e.g. tokyo-2026)" } },
      required: ["channel"],
    },
  },
  {
    name: "get_day_plan",
    description: "Get places, activities, hotels, and todos for a specific date (YYYY-MM-DD) in a channel. Supports optional member perspective filtering.",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        date: { type: "string", description: "Date in YYYY-MM-DD format" },
        member: { type: "string", description: "Optional member name to filter perspective (untagged shared items are always included)." },
      },
      required: ["channel", "date"],
    },
  },
  {
    name: "list_bookings",
    description: "List tickets, hotels, and reservations in a channel. Supports optional member perspective filtering.",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        member: { type: "string", description: "Optional member name to filter perspective (untagged shared bookings are always included)." },
      },
      required: ["channel"],
    },
  },
  {
    name: "get_budget_summary",
    description: "Get trip budget and expense summary for a channel.",
    inputSchema: {
      type: "object",
      properties: { channel: { type: "string" } },
      required: ["channel"],
    },
  },
  {
    name: "get_global_collections",
    description: "Read cross-trip Collections place library, Vacay leaves, and Atlas bucket from _global channel.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_weather_forecast",
    description: "Fetch 7-day Open-Meteo weather forecast for a latitude/longitude.",
    inputSchema: {
      type: "object",
      properties: {
        lat: { type: "number" },
        lng: { type: "number" },
      },
      required: ["lat", "lng"],
    },
  },
  {
    name: "add_activity",
    description: "Add or merge a new activity into a trip channel (requires write permission).",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        title: { type: "string" },
        startDate: { type: "string", description: "YYYY-MM-DD" },
        time: { type: "string", description: "HH:mm" },
        location: { type: "string" },
        notes: { type: "string" },
        members: {
          type: "array",
          items: { type: "string" },
          description: "Optional member names assigned to this activity (omit or empty = shared by all members).",
        },
      },
      required: ["channel", "title", "startDate"],
    },
  },
  {
    name: "add_hotel",
    description: "Add or merge a hotel stay into a trip channel (requires write permission).",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        name: { type: "string" },
        checkIn: { type: "string", description: "YYYY-MM-DD" },
        checkOut: { type: "string", description: "YYYY-MM-DD" },
        address: { type: "string" },
        confirmationNo: { type: "string" },
        members: {
          type: "array",
          items: { type: "string" },
          description: "Optional member names assigned to this hotel stay (omit or empty = shared by all members).",
        },
      },
      required: ["channel", "name", "checkIn", "checkOut"],
    },
  },
  {
    name: "add_todo",
    description: "Add a pre-trip todo item into a trip channel (requires write permission).",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        title: { type: "string" },
        dueDate: { type: "string" },
        priority: { type: "string", enum: ["low", "medium", "high"] },
      },
      required: ["channel", "title"],
    },
  },
  {
    name: "patch_item",
    description: "Partially update an existing item by type and id (requires write permission). Supports updating members: string[] tags on places, tickets, hotels, activities, reservations, and trips.",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        type: { type: "string", description: "e.g. places, tickets, activities, hotels, reservations, todos, expenses, trips" },
        item: { type: "object", description: "Must include id and fields to update (e.g. members: ['Alice', 'Bob'])" },
      },
      required: ["channel", "type", "item"],
    },
  },
  {
    name: "delete_item",
    description: "Delete a single item by type and id using tombstone (requires delete permission).",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        type: { type: "string" },
        id: { type: "string" },
      },
      required: ["channel", "type", "id"],
    },
  },
  {
    name: "search_trip_docs",
    description: "Semantic search over uploaded R2 PDFs, booking confirmations, and journal docs strictly scoped to a single trip channel (requires Cloudflare AI Search binding).",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string", description: "Target trip channel" },
        query: { type: "string", description: "Natural language question or keywords to search" },
      },
      required: ["channel", "query"],
    },
  },
  {
    name: "add_place",
    description: "Add a place/stop to a specific day in a trip channel (requires write permission). Supports optional member tags.",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        dayIndex: { type: "integer", description: "0-based day index (Day 1 = 0)" },
        name: { type: "string", description: "Place name" },
        time: { type: "string", description: "Optional HH:mm" },
        address: { type: "string" },
        notes: { type: "string" },
        lat: { type: "number" },
        lng: { type: "number" },
        durationMin: { type: "number" },
        members: { type: "array", items: { type: "string" }, description: "Optional member tags (empty = shared by all)" },
      },
      required: ["channel", "dayIndex", "name"],
    },
  },
  {
    name: "reorder_day_places",
    description: "Reorder places within a specific day by orderedPlaceIds while losslessly preserving all existing fields including members and alternatives (requires write permission).",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        dayIndex: { type: "integer", description: "0-based day index (Day 1 = 0)" },
        orderedPlaceIds: {
          type: "array",
          items: { type: "string" },
          description: "Ordered list of place IDs for that day; unlisted places on that day are preserved after them.",
        },
      },
      required: ["channel", "dayIndex", "orderedPlaceIds"],
    },
  },
  {
    name: "add_expense",
    description: "Add an expense record into a trip channel (requires write permission).",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        title: { type: "string" },
        amount: { type: "number" },
        currency: { type: "string", description: "3-letter ISO currency code e.g. JPY, TWD, USD" },
        category: { type: "string", enum: ["food", "transport", "lodging", "ticket", "shopping", "other"] },
        paidBy: { type: "string" },
        participants: { type: "array", items: { type: "string" }, description: "Split participants (defaults to ['我'])" },
        date: { type: "string", description: "YYYY-MM-DD" },
        notes: { type: "string" },
      },
      required: ["channel", "title", "amount"],
    },
  },
  {
    name: "get_packing_and_todos",
    description: "Get packing list items and pre-trip todos for a trip channel (optionally filtered to incomplete items only).",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        onlyIncomplete: { type: "boolean", description: "If true, returns only unpacked / uncompleted items" },
      },
      required: ["channel"],
    },
  },
];

function rpcOk(id, result) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function rpcErr(id, code, message, data = undefined) {
  return {
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code, message, ...(data !== undefined ? { data } : {}) },
  };
}

function toolText(payload, isError = false) {
  return {
    content: [{ type: "text", text: typeof payload === "string" ? payload : JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

/**
 * 處理單筆 MCP JSON-RPC 2.0 請求
 */
export async function handleMcpRpc(rpcReq, { auth, env, helpers }) {
  if (!rpcReq || rpcReq.jsonrpc !== "2.0" || typeof rpcReq.method !== "string") {
    return { status: 400, body: rpcErr(rpcReq?.id, -32600, "Invalid JSON-RPC 2.0 request") };
  }

  const { id, method, params = {} } = rpcReq;

  if (method === "initialize") {
    return {
      status: 200,
      body: rpcOk(id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "light-trip-plan-mcp", version: "0.5.1" },
      }),
    };
  }

  if (method === "notifications/initialized" || method === "ping") {
    return { status: 200, body: rpcOk(id, {}) };
  }

  if (method === "tools/list") {
    return { status: 200, body: rpcOk(id, { tools: MCP_TOOLS }) };
  }

  if (method !== "tools/call") {
    return { status: 200, body: rpcErr(id, -32601, `Method not found: ${method}`) };
  }

  const toolName = String(params?.name || "").trim();
  const args = (params?.arguments && typeof params.arguments === "object") ? params.arguments : {};
  const {
    sanitizeChannel,
    checkKeyAuthorization,
    readChannel,
    writeChannel,
    deleteItem,
    listChannels,
    summarizePayload,
    allowedItemTypes,
  } = helpers;

  try {
    if (toolName === "list_channels") {
      if (auth.role === "admin") {
        const channels = await listChannels();
        return { status: 200, body: rpcOk(id, toolText({ channels })) };
      }
      // 子金鑰／使用者：須具備 read 權限，且僅回傳其被授權存取之頻道（杜絕洩漏其他頻道）
      const perms = Array.isArray(auth.permissions) ? auth.permissions : [];
      if (auth.role === "subkey" && !perms.includes("read")) {
        return { status: 403, body: rpcErr(id, -32003, "權限不足：此子金鑰未具備 read 權限") };
      }
      const allChannels = await listChannels();
      const allowed = [];
      for (const item of (Array.isArray(allChannels) ? allChannels : [])) {
        const chName = typeof item === "string" ? item : String(item?.channel || "");
        if (!chName || chName.startsWith("_")) continue;
        const access = await checkKeyAuthorization(auth, "read", chName);
        if (access?.allowed) allowed.push(item);
      }
      return { status: 200, body: rpcOk(id, toolText({ channels: allowed })) };
    }

    if (toolName === "get_weather_forecast") {
      const lat = Number(args.lat);
      const lng = Number(args.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        return { status: 200, body: rpcErr(id, -32602, "lat 與 lng 必須為有效數字") };
      }
      const res = await fetch(
        `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&daily=weathercode,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto`
      );
      const data = await res.json();
      return { status: 200, body: rpcOk(id, toolText(data.daily || data)) };
    }

    if (toolName === "get_global_collections") {
      const access = await checkKeyAuthorization(auth, "read", "_global");
      if (!access.allowed) {
        return { status: access.status || 403, body: rpcErr(id, -32003, access.error) };
      }
      const state = await readChannel("_global");
      return {
        status: 200,
        body: rpcOk(id, toolText({
          channel: "_global",
          revision: state.revision || 0,
          collections: state.payload?.collections || [],
          vacayLeaves: state.payload?.vacayLeaves || [],
          atlasBucket: state.payload?.atlasBucket || [],
        })),
      };
    }

    const channel = sanitizeChannel(args.channel);

    // ── Read tools ──
    if (["get_trip_summary", "get_day_plan", "list_bookings", "get_budget_summary", "get_packing_and_todos"].includes(toolName)) {
      const access = await checkKeyAuthorization(auth, "read", channel);
      if (!access.allowed) {
        return { status: access.status || 403, body: rpcErr(id, -32003, access.error) };
      }
      const state = await readChannel(channel);
      const p = state.payload || {};

      if (toolName === "get_trip_summary") {
        return {
          status: 200,
          body: rpcOk(id, toolText({
            channel,
            revision: state.revision || 0,
            updatedAt: state.updatedAt || null,
            trip: p.trip || null,
            members: collectChannelMembers(p),
            summary: summarizePayload(p),
          })),
        };
      }

      if (toolName === "get_day_plan") {
        const date = String(args.date || "").slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          return { status: 200, body: rpcErr(id, -32602, "date 須為 YYYY-MM-DD 格式") };
        }
        const memberFilter = String(args.member || "").trim();
        const targetDayIndex = resolveDayIndexForDate(p.trip?.startDate, date);
        const places = (p.places || [])
          .filter((pl) => {
            const plDate = String(pl?.date || "").slice(0, 10);
            const dateMatch = plDate === date || (targetDayIndex !== null && Number(pl?.dayIndex) === targetDayIndex);
            return dateMatch && matchesMemberPerspective(pl, memberFilter);
          })
          .sort((a, b) => (Number(a?.orderIndex) || 0) - (Number(b?.orderIndex) || 0));
        const activities = (p.activities || []).filter(
          (a) => String(a.startDate || "").slice(0, 10) === date && matchesMemberPerspective(a, memberFilter)
        );
        const hotels = (p.hotels || []).filter(
          (h) => h.checkIn && h.checkOut && date >= h.checkIn && date <= h.checkOut && matchesMemberPerspective(h, memberFilter)
        );
        const todos = (p.todos || []).filter(
          (t) => String(t.dueDate || "").slice(0, 10) === date && matchesMemberPerspective(t, memberFilter)
        );
        return {
          status: 200,
          body: rpcOk(id, toolText({
            channel,
            date,
            ...(memberFilter ? { member: memberFilter } : {}),
            places,
            activities,
            hotels,
            todos,
          })),
        };
      }

      if (toolName === "list_bookings") {
        const memberFilter = String(args.member || "").trim();
        return {
          status: 200,
          body: rpcOk(id, toolText({
            channel,
            ...(memberFilter ? { member: memberFilter } : {}),
            tickets: (p.tickets || []).filter((t) => matchesMemberPerspective(t, memberFilter)),
            hotels: (p.hotels || []).filter((h) => matchesMemberPerspective(h, memberFilter)),
            reservations: (p.reservations || []).filter((r) => matchesMemberPerspective(r, memberFilter)),
          })),
        };
      }

      if (toolName === "get_budget_summary") {
        const expenses = p.expenses || [];
        const totalExpenseTWD = expenses.reduce((sum, e) => sum + (Number(e.baseAmount ?? e.amountTWD ?? e.amount) || 0), 0);
        return {
          status: 200,
          body: rpcOk(id, toolText({
            channel,
            budget: p.trip?.budget || 0,
            baseCurrency: p.trip?.baseCurrency || "TWD",
            expenseCount: expenses.length,
            totalExpenseTWD,
          })),
        };
      }

      if (toolName === "get_packing_and_todos") {
        const onlyIncomplete = Boolean(args.onlyIncomplete);
        const rawPacking = Array.isArray(p.packingItems) ? p.packingItems : [];
        const rawTodos = Array.isArray(p.todos) ? p.todos : [];
        const packingItems = onlyIncomplete ? rawPacking.filter((item) => !item?.isPacked) : rawPacking;
        const todos = onlyIncomplete ? rawTodos.filter((item) => !item?.completed && !item?.isDone) : rawTodos;
        return {
          status: 200,
          body: rpcOk(id, toolText({
            channel,
            onlyIncomplete,
            packingCount: packingItems.length,
            todoCount: todos.length,
            packingItems,
            todos,
          })),
        };
      }
    }

    // ── AI Search R2 Docs tool (strict single-channel folder isolation) ──
    if (toolName === "search_trip_docs") {
      const channel = sanitizeChannel(args.channel);
      const access = await checkKeyAuthorization(auth, "read", channel);
      if (!access.allowed) {
        return { status: access.status || 403, body: rpcErr(id, -32003, access.error) };
      }
      const query = String(args.query || "").trim();
      if (!query) {
        return { status: 200, body: rpcErr(id, -32602, "query 不可為空") };
      }
      if (typeof helpers?.searchChannelDocs !== "function") {
        return { status: 200, body: rpcOk(id, toolText({ channel, available: false, results: [], message: "AI Search 尚未啟用" })) };
      }
      const searchRes = await helpers.searchChannelDocs(channel, query, 5);
      return { status: 200, body: rpcOk(id, toolText({ channel, ...searchRes })) };
    }

    // ── Write tools ──
    if (["add_activity", "add_hotel", "add_todo", "add_place", "reorder_day_places", "add_expense", "patch_item"].includes(toolName)) {
      const access = await checkKeyAuthorization(auth, "write", channel);
      if (!access.allowed) {
        return { status: access.status || 403, body: rpcErr(id, -32003, access.error) };
      }

      let payload = null;
      if (toolName === "add_activity") {
        if (!args.title || !args.startDate) {
          return { status: 200, body: rpcErr(id, -32602, "缺少必要參數 title 或 startDate") };
        }
        const members = normalizeMembers(args.members);
        payload = {
          activity: {
            id: `act_mcp_${Date.now()}`,
            title: String(args.title).slice(0, 120),
            startDate: String(args.startDate).slice(0, 10),
            time: String(args.time || "").slice(0, 10),
            location: String(args.location || "").slice(0, 160),
            notes: String(args.notes || "").slice(0, 500),
            ...(members.length > 0 ? { members } : {}),
          },
        };
      } else if (toolName === "add_hotel") {
        if (!args.name || !args.checkIn || !args.checkOut) {
          return { status: 200, body: rpcErr(id, -32602, "缺少必要參數 name / checkIn / checkOut") };
        }
        const members = normalizeMembers(args.members);
        payload = {
          hotel: {
            id: `hotel_mcp_${Date.now()}`,
            name: String(args.name).slice(0, 120),
            checkIn: String(args.checkIn).slice(0, 10),
            checkOut: String(args.checkOut).slice(0, 10),
            address: String(args.address || "").slice(0, 200),
            confirmationNo: String(args.confirmationNo || "").slice(0, 80),
            ...(members.length > 0 ? { members } : {}),
          },
        };
      } else if (toolName === "add_todo") {
        if (!args.title) {
          return { status: 200, body: rpcErr(id, -32602, "缺少必要參數 title") };
        }
        payload = {
          todo: {
            id: `todo_mcp_${Date.now()}`,
            title: String(args.title).slice(0, 160),
            dueDate: String(args.dueDate || "").slice(0, 10),
            priority: ["low", "medium", "high"].includes(args.priority) ? args.priority : "medium",
            completed: false,
          },
        };
      } else if (toolName === "add_place") {
        const dayIndex = Number(args.dayIndex);
        if (!Number.isInteger(dayIndex) || dayIndex < 0 || !String(args.name || "").trim()) {
          return { status: 200, body: rpcErr(id, -32602, "add_place 需要合法 dayIndex (>=0) 與 name") };
        }
        const members = normalizeMembers(args.members);
        const lat = Number.isFinite(Number(args.lat)) ? Number(args.lat) : null;
        const lng = Number.isFinite(Number(args.lng)) ? Number(args.lng) : null;
        const durationMin = Number.isFinite(Number(args.durationMin)) && Number(args.durationMin) > 0
          ? Math.round(Number(args.durationMin))
          : null;
        const state = await readChannel(channel);
        const existingDayCount = (Array.isArray(state?.payload?.places) ? state.payload.places : [])
          .filter((pl) => Number(pl?.dayIndex) === dayIndex).length;
        const tripStart = String(state?.payload?.trip?.startDate || "").slice(0, 10);
        let sourceDate = "";
        if (/^\d{4}-\d{2}-\d{2}$/.test(tripStart)) {
          const baseDt = new Date(`${tripStart}T00:00:00Z`);
          if (!Number.isNaN(baseDt.getTime())) {
            baseDt.setUTCDate(baseDt.getUTCDate() + dayIndex);
            sourceDate = baseDt.toISOString().slice(0, 10);
          }
        }
        const randSuffix = crypto.randomUUID().slice(0, 6);
        payload = {
          places: [
            {
              id: `place_mcp_${Date.now()}_${randSuffix}`,
              dayIndex,
              orderIndex: existingDayCount,
              ...(sourceDate ? { sourceDate } : {}),
              name: String(args.name).trim().slice(0, 120),
              time: String(args.time || "").slice(0, 10),
              address: String(args.address || "").slice(0, 200),
              notes: String(args.notes || "").slice(0, 500),
              lat,
              lng,
              ...(durationMin ? { durationMin } : {}),
              ...(members.length > 0 ? { members } : {}),
            },
          ],
        };
      } else if (toolName === "reorder_day_places") {
        const dayIndex = Number(args.dayIndex);
        const orderedIds = Array.isArray(args.orderedPlaceIds)
          ? args.orderedPlaceIds.map((x) => String(x || "").trim()).filter(Boolean)
          : [];
        if (!Number.isInteger(dayIndex) || dayIndex < 0 || orderedIds.length === 0) {
          return { status: 200, body: rpcErr(id, -32602, "reorder_day_places 需要合法 dayIndex 與非空 orderedPlaceIds") };
        }
        const state = await readChannel(channel);
        const allPlaces = Array.isArray(state?.payload?.places) ? state.payload.places : [];
        const dayPlaces = allPlaces
          .filter((pl) => Number(pl?.dayIndex) === dayIndex)
          .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));
        const byId = new Map(dayPlaces.map((pl) => [String(pl.id), pl]));
        const reordered = [];
        const seen = new Set();
        for (const pid of orderedIds) {
          if (byId.has(pid) && !seen.has(pid)) {
            seen.add(pid);
            reordered.push(byId.get(pid));
          }
        }
        // R7 無損保留該日未列於 orderedPlaceIds 的其他成員景點，並完整保留原欄位 (members / alternatives / notes)
        for (const pl of dayPlaces) {
          if (!seen.has(String(pl.id))) {
            reordered.push(pl);
          }
        }
        payload = {
          places: reordered.map((pl, idx) => ({ ...pl, orderIndex: idx })),
        };
      } else if (toolName === "add_expense") {
        const amount = Number(args.amount);
        if (!String(args.title || "").trim() || !Number.isFinite(amount) || amount <= 0) {
          return { status: 200, body: rpcErr(id, -32602, "add_expense 需要 title 與大於 0 的 amount") };
        }
        const currency = /^[A-Z]{3}$/.test(String(args.currency || "").toUpperCase())
          ? String(args.currency).toUpperCase()
          : "TWD";
        const allowedCats = ["food", "transport", "lodging", "ticket", "shopping", "other"];
        const category = allowedCats.includes(String(args.category || "").toLowerCase())
          ? String(args.category).toLowerCase()
          : "other";
        const paidBy = String(args.paidBy || "我").trim().slice(0, 24) || "我";
        const parsedParticipants = normalizeMembers(args.participants);
        const participants = parsedParticipants.length > 0 ? parsedParticipants : [paidBy];
        const expRand = crypto.randomUUID().slice(0, 6);
        payload = {
          expenses: [
            {
              id: `exp_mcp_${Date.now()}_${expRand}`,
              title: String(args.title).trim().slice(0, 120),
              amount,
              currency,
              category,
              paidBy,
              participants,
              date: /^\d{4}-\d{2}-\d{2}$/.test(String(args.date || "")) ? String(args.date) : new Date().toISOString().slice(0, 10),
              notes: String(args.notes || "").slice(0, 300),
            },
          ],
        };
      } else if (toolName === "patch_item") {
        const type = String(args.type || "").trim();
        if (!allowedItemTypes.has(type) || !args.item || !args.item.id) {
          return { status: 200, body: rpcErr(id, -32602, "patch_item 需要合法 type 與含 id 的 item 物件") };
        }
        const normalizedItem = args.item.members !== undefined
          ? { ...args.item, members: normalizeMembers(args.item.members) }
          : args.item;
        payload = { [type]: [normalizedItem] };
      }

      const writeRes = await writeChannel(channel, payload);
      return { status: 200, body: rpcOk(id, toolText({ success: true, channel, revision: writeRes.revision, summary: writeRes.summary })) };
    }

    // ── Delete tool ──
    if (toolName === "delete_item") {
      const access = await checkKeyAuthorization(auth, "delete", channel);
      if (!access.allowed) {
        return { status: access.status || 403, body: rpcErr(id, -32003, access.error) };
      }
      const type = String(args.type || "").trim();
      const targetId = String(args.id || "").trim();
      if (!allowedItemTypes.has(type) || !targetId) {
        return { status: 200, body: rpcErr(id, -32602, "delete_item 需要合法 type 與 id") };
      }
      const delRes = await deleteItem(channel, type, targetId);
      return { status: 200, body: rpcOk(id, toolText({ success: true, channel, deleted: { type, id: targetId }, revision: delRes.revision })) };
    }

    return { status: 200, body: rpcErr(id, -32601, `Unknown tool: ${toolName}`) };
  } catch (err) {
    return { status: 200, body: rpcOk(id, toolText({ error: err?.message || String(err) }, true)) };
  }
}
