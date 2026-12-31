/**
 * mcpHandler.js
 * 零依賴 Cloudflare Worker 輕量 MCP Server (Streamable HTTP · JSON-RPC 2.0)
 * - 已模組化拆分 Schema (mcpSchemas.js) 與分析引擎 (mcpAnalytics.js)，本檔保留薄路由分發與完整具名匯出
 */

import {
  normalizeMembers,
  matchesMemberPerspective,
  FALLBACK_RATES_TO_TWD,
  DECIMAL_CURRENCIES,
  isCancelledItem,
  buildBalancedShares,
  parseOptionalDayIndex,
} from "./sharedPure.js";
import {
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
  MCP_PROTOCOL_VERSION,
  MCP_RAW_TOOLS,
  MCP_TOOLS,
  MCP_RESOURCE_TEMPLATES,
  MCP_PROMPTS,
  MCP_SERVER_INSTRUCTIONS,
} from "./mcpSchemas.js";
import {
  parseStrictCoord,
  sanitizeGoogleMapsUri,
  collectChannelMembers,
  resolveDayIndexForDate,
  parseHHmmMinutes,
  calcDayIndexFromTripStart,
  calcDateFromTripStart,
  insertDayPlaceChronologically,
  computeTripHealth,
  computeBudgetSummary,
} from "./mcpAnalytics.js";

export {
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
  MCP_PROTOCOL_VERSION,
  MCP_RAW_TOOLS,
  MCP_TOOLS,
  MCP_RESOURCE_TEMPLATES,
  MCP_PROMPTS,
  normalizeMembers,
  matchesMemberPerspective,
};

const ALLOWED_PLACE_CATEGORIES = new Set(["attraction", "food", "transport", "lodging", "shopping", "other"]);
const ALLOWED_PLACE_STATUSES = new Set(["active", "cancelled"]);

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
  const isPlainObj = Boolean(payload) && typeof payload === "object" && !Array.isArray(payload);
  return {
    content: [{ type: "text", text: typeof payload === "string" ? payload : JSON.stringify(payload, null, 2) }],
    ...(isPlainObj && !isError ? { structuredContent: payload } : {}),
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
    const requestedProto = String(params?.protocolVersion || "").trim();
    const negotiatedProto = MCP_SUPPORTED_PROTOCOL_VERSIONS.includes(requestedProto)
      ? requestedProto
      : MCP_PROTOCOL_VERSION;
    return {
      status: 200,
      protocolVersion: negotiatedProto,
      body: rpcOk(id, {
        protocolVersion: negotiatedProto,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
          prompts: { listChanged: false },
        },
        serverInfo: { name: "light-trip-plan-mcp", version: "0.5.1" },
        instructions: MCP_SERVER_INSTRUCTIONS,
      }),
    };
  }

  // Streamable HTTP: Notification without id returns 202 Accepted (empty body)
  if (method.startsWith("notifications/")) {
    if (rpcReq.id === undefined) {
      return { status: 202, body: null, isNotification: true };
    }
    return { status: 200, body: rpcOk(id, {}) };
  }

  if (method === "ping") {
    return { status: 200, body: rpcOk(id, {}) };
  }

  if (method === "tools/list") {
    return { status: 200, body: rpcOk(id, { tools: MCP_TOOLS }) };
  }

  if (method === "resources/templates/list") {
    return { status: 200, body: rpcOk(id, { resourceTemplates: MCP_RESOURCE_TEMPLATES }) };
  }

  if (method === "prompts/list") {
    return { status: 200, body: rpcOk(id, { prompts: MCP_PROMPTS }) };
  }

  if (method === "prompts/get") {
    const promptName = String(params?.name || "").trim();
    const pArgs = (params?.arguments && typeof params.arguments === "object") ? params.arguments : {};
    const ch = String(pArgs.channel || "").trim() || "<channel>";
    const dt = String(pArgs.date || "").trim() || "<YYYY-MM-DD>";
    const promptBuilders = {
      trip_health_audit: {
        description: "Audit a trip channel for scheduling and data-quality issues.",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Please call get_trip_health(channel="${ch}") and get_trip_summary(channel="${ch}"). Summarize missing coordinates, time inversions, missing hotel nights, and unscheduled stops with prioritized concrete fixes.`,
            },
          },
        ],
      },
      optimize_day_route: {
        description: "Optimize stop order for a single day.",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Please call get_day_plan(channel="${ch}", date="${dt}"). Reorder unlocked stops to minimize backtracking while keeping locked stops and timed reservations intact, then apply via reorder_day_places.`,
            },
          },
        ],
      },
      rainy_day_plan_b: {
        description: "Generate indoor rainy-day backup suggestions.",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Please call get_day_plan(channel="${ch}", date="${dt}") and check weather if coords exist. For each outdoor stop, propose a nearby indoor Plan B alternative with estimated duration and transit.`,
            },
          },
        ],
      },
      budget_review: {
        description: "Review trip budget burn rate and expense splits.",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Please call get_budget_summary(channel="${ch}") and list_bookings(channel="${ch}"). Analyze remaining budget, currency concentration risk, missing bookings, and split fairness.`,
            },
          },
        ],
      },
    };
    const foundPrompt = promptBuilders[promptName];
    if (!foundPrompt) {
      return { status: 200, body: rpcErr(id, -32602, `Unknown prompt: ${promptName}`) };
    }
    return { status: 200, body: rpcOk(id, foundPrompt) };
  }

  const {
    sanitizeChannel,
    checkKeyAuthorization,
    readChannel,
    writeChannel,
    deleteItem,
    listChannels,
    listChannelsWithMeta,
    summarizePayload,
    allowedItemTypes,
  } = helpers;

  if (method === "resources/list") {
    const perms = Array.isArray(auth.permissions) ? auth.permissions : [];
    if (auth.role === "subkey" && !perms.includes("read")) {
      return { status: 403, body: rpcErr(id, -32003, "權限不足：此子金鑰未具備 read 權限") };
    }
    const allChannels = await listChannels();
    const resources = [];
    for (const item of (Array.isArray(allChannels) ? allChannels : [])) {
      const chName = typeof item === "string" ? item : String(item?.channel || "");
      if (!chName || chName.startsWith("_")) continue;
      if (auth.role !== "admin" && auth.role !== "user") {
        const access = await checkKeyAuthorization(auth, "read", chName);
        if (!access?.allowed) continue;
      }
      resources.push({
        uri: `trip://${chName}/summary`,
        name: `${chName} — Summary`,
        description: `Trip summary and revision metadata for channel ${chName}`,
        mimeType: "application/json",
      });
    }
    return { status: 200, body: rpcOk(id, { resources }) };
  }

  if (method === "resources/read") {
    const uri = String(params?.uri || "").trim();
    const m = uri.match(/^trip:\/\/([a-zA-Z0-9_-]{1,64})\/(summary|bookings|budget|packing|day\/(\d{4}-\d{2}-\d{2}))$/);
    if (!m) {
      return { status: 200, body: rpcErr(id, -32602, "Unsupported resource URI (expected trip://{channel}/summary|bookings|budget|packing|day/{YYYY-MM-DD})") };
    }
    const ch = sanitizeChannel(m[1]);
    const access = await checkKeyAuthorization(auth, "read", ch);
    if (!access.allowed) {
      return { status: access.status || 403, body: rpcErr(id, -32003, access.error) };
    }
    const state = await readChannel(ch);
    const p = state.payload || {};
    let payload;
    if (m[2] === "summary") {
      payload = { channel: ch, revision: state.revision || 0, updatedAt: state.updatedAt || null, trip: p.trip || null, members: collectChannelMembers(p), summary: summarizePayload(p) };
    } else if (m[2] === "bookings") {
      payload = { channel: ch, tickets: p.tickets || [], hotels: p.hotels || [], reservations: p.reservations || [] };
    } else if (m[2] === "budget") {
      payload = computeBudgetSummary(ch, p);
    } else if (m[2] === "packing") {
      payload = { channel: ch, packingItems: p.packingItems || [], todos: p.todos || [] };
    } else {
      const date = m[3];
      const targetDayIndex = resolveDayIndexForDate(p.trip?.startDate, date);
      const places = (p.places || [])
        .filter((pl) => {
          const plDate = String(pl?.sourceDate || pl?.date || "").slice(0, 10);
          return plDate === date || (targetDayIndex !== null && parseOptionalDayIndex(pl?.dayIndex) === targetDayIndex);
        })
        .sort((a, b) => (Number(a?.orderIndex) || 0) - (Number(b?.orderIndex) || 0));
      payload = {
        channel: ch,
        date,
        places,
        activities: (p.activities || []).filter((a) => String(a.startDate || "").slice(0, 10) === date),
        hotels: (p.hotels || []).filter((h) => h.checkIn && h.checkOut && date >= h.checkIn && date <= h.checkOut),
        todos: (p.todos || []).filter((t) => String(t.dueDate || "").slice(0, 10) === date),
      };
    }
    return {
      status: 200,
      body: rpcOk(id, {
        contents: [{ uri, mimeType: "application/json", text: JSON.stringify(payload, null, 2) }],
      }),
    };
  }

  if (method !== "tools/call") {
    return { status: 200, body: rpcErr(id, -32601, `Method not found: ${method}`) };
  }

  const toolName = String(params?.name || "").trim();
  const args = (params?.arguments && typeof params.arguments === "object") ? params.arguments : {};

  try {
    if (toolName === "list_channels") {
      const toPublicMetaItem = (it) => ({
        channel: String(it?.channel || ""),
        title: String(it?.title || ""),
        ownerName: String(it?.ownerName || ""),
        startDate: String(it?.startDate || ""),
        endDate: String(it?.endDate || ""),
        revision: Number(it?.revision) || 0,
      });

      if (auth.role === "admin") {
        const channels = await listChannels();
        const rawMeta = typeof listChannelsWithMeta === "function" ? await listChannelsWithMeta() : [];
        const items = (Array.isArray(rawMeta) ? rawMeta : [])
          .filter((it) => it?.channel && !String(it.channel).startsWith("_"))
          .map(toPublicMetaItem);
        return { status: 200, body: rpcOk(id, toolText({ channels, ...(items.length > 0 ? { items } : {}) })) };
      }
      // 子金鑰／使用者：須具備 read 權限，且僅回傳其被授權存取之頻道（杜絕洩漏其他頻道）
      const perms = Array.isArray(auth.permissions) ? auth.permissions : [];
      if (auth.role === "subkey" && !perms.includes("read")) {
        return { status: 403, body: rpcErr(id, -32003, "權限不足：此子金鑰未具備 read 權限") };
      }
      const allChannels = await listChannels();
      const allowed = [];
      const allowedSet = new Set();
      for (const item of (Array.isArray(allChannels) ? allChannels : [])) {
        const chName = typeof item === "string" ? item : String(item?.channel || "");
        if (!chName || chName.startsWith("_")) continue;
        // 一般登入用戶清單已由 d1ListChannelsForUser 透過 SQL 嚴格篩選，略過重複 N+1 查詢
        if (auth.role === "user") {
          allowed.push(item);
          allowedSet.add(chName);
          continue;
        }
        const access = await checkKeyAuthorization(auth, "read", chName);
        if (access?.allowed) {
          allowed.push(item);
          allowedSet.add(chName);
        }
      }
      const allowedList = Array.from(allowedSet);
      const rawMeta = (allowedList.length > 0 && typeof listChannelsWithMeta === "function")
        ? await listChannelsWithMeta(allowedList)
        : [];
      const items = (Array.isArray(rawMeta) ? rawMeta : [])
        .filter((it) => it?.channel && allowedSet.has(String(it.channel)))
        .map(toPublicMetaItem);
      return { status: 200, body: rpcOk(id, toolText({ channels: allowed, ...(items.length > 0 ? { items } : {}) })) };
    }

    if (toolName === "get_weather_forecast") {
      const coords = parseStrictCoord(args.lat, args.lng);
      if (!coords) {
        return { status: 200, body: rpcErr(id, -32602, "lat 必須介於 -90~90 且 lng 必須介於 -180~180（不可為空或 (0,0)）") };
      }
      const { lat, lng } = coords;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      let res;
      try {
        res = await fetch(
          `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&daily=weathercode,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto`,
          { signal: controller.signal }
        );
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) {
        return { status: 200, body: rpcOk(id, toolText({ error: `天氣服務暫時無法回應 (HTTP ${res.status})` }, true)) };
      }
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
    if (["get_trip_summary", "get_day_plan", "list_bookings", "get_budget_summary", "get_packing_and_todos", "list_journals", "get_trip_health", "list_booking_countdowns", "simulate_schedule_recovery"].includes(toolName)) {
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
            const plDate = String(pl?.sourceDate || pl?.date || "").slice(0, 10);
            const dateMatch = plDate === date || (targetDayIndex !== null && parseOptionalDayIndex(pl?.dayIndex) === targetDayIndex);
            return dateMatch && matchesMemberPerspective(pl, memberFilter);
          })
          .sort((a, b) => (Number(a?.orderIndex) || 0) - (Number(b?.orderIndex) || 0));
        const missingCoordPlaceIds = places
          .filter((pl) => !isCancelledItem(pl) && !parseStrictCoord(pl?.lat, pl?.lng))
          .map((pl) => pl.id)
          .filter(Boolean);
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
            missingCoordCount: missingCoordPlaceIds.length,
            missingCoordPlaceIds,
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
        return {
          status: 200,
          body: rpcOk(id, toolText(computeBudgetSummary(channel, p))),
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

      if (toolName === "list_journals") {
        const journals = Array.isArray(p.journalEntries)
          ? p.journalEntries
          : (Array.isArray(p.journals) ? p.journals : []);
        return {
          status: 200,
          body: rpcOk(id, toolText({
            channel,
            count: journals.length,
            journalEntries: journals,
          })),
        };
      }

      if (toolName === "get_trip_health") {
        return {
          status: 200,
          body: rpcOk(id, toolText(computeTripHealth(channel, p))),
        };
      }

      if (toolName === "list_booking_countdowns") {
        const nowMs = Date.now();
        const countdowns = (Array.isArray(p.todos) ? p.todos : [])
          .filter((item) => item && !item.completed && item.bookingOpensAt && Number.isFinite(Date.parse(item.bookingOpensAt)))
          .map((item) => {
            const diffMs = Date.parse(item.bookingOpensAt) - nowMs;
            return {
              id: item.id,
              title: item.title,
              bookingOpensAt: item.bookingOpensAt,
              bookingRule: item.bookingRule || "custom",
              bookingUrl: item.bookingUrl || "",
              status: diffMs <= 0 ? "opened" : (diffMs <= 86400000 ? "imminent" : "upcoming"),
              hoursRemaining: diffMs > 0 ? Math.ceil(diffMs / 3600000) : 0,
            };
          })
          .sort((a, b) => Date.parse(a.bookingOpensAt) - Date.parse(b.bookingOpensAt));
        return {
          status: 200,
          body: rpcOk(id, toolText({ channel, count: countdowns.length, countdowns })),
        };
      }

      if (toolName === "simulate_schedule_recovery") {
        const targetDay = parseOptionalDayIndex(args.dayIndex);
        const delayMin = Math.max(0, Math.min(360, Math.round(Number(args.delayMinutes) || 0)));
        if (targetDay === null) {
          return { status: 200, body: rpcErr(id, -32602, "simulate_schedule_recovery 需要合法 dayIndex (>=0)") };
        }
        const dayPlaces = (Array.isArray(p.places) ? p.places : [])
          .filter((pl) => !isCancelledItem(pl) && parseOptionalDayIndex(pl.dayIndex) === targetDay)
          .sort((a, b) => (Number(a.orderIndex) || 0) - (Number(b.orderIndex) || 0));
        const shifted = [];
        const collisions = [];
        let lastEndMin = null;
        for (const pl of dayPlaces) {
          const m = String(pl.time || "").match(/^(\d{1,2}):(\d{2})/);
          const startMin = m ? Number(m[1]) * 60 + Number(m[2]) : null;
          const dur = Number(pl.durationMin) > 0 ? Number(pl.durationMin) : 60;
          if (pl.isLocked) {
            if (lastEndMin !== null && startMin !== null && lastEndMin > startMin) {
              collisions.push({ id: pl.id, name: pl.name, lockedTime: pl.time, overlapMinutes: lastEndMin - startMin });
            }
            if (startMin !== null) lastEndMin = startMin + dur;
            continue;
          }
          if (startMin !== null && delayMin > 0) {
            const nextStart = Math.max(startMin + delayMin, lastEndMin ?? 0) % 1440;
            const hh = String(Math.floor(nextStart / 60)).padStart(2, "0");
            const mm = String(nextStart % 60).padStart(2, "0");
            shifted.push({ id: pl.id, name: pl.name, from: pl.time, to: `${hh}:${mm}` });
            lastEndMin = nextStart + dur;
          }
        }
        return { status: 200, body: rpcOk(id, toolText({ channel, dayIndex: targetDay, delayMinutes: delayMin, shifted, collisions })) };
      }
    }

    if (toolName === "list_public_templates") {
      const baseCatalog = [
        { id: "tokyo-classic-5d", region: "japan", days: 5, title: "東京 5 日經典必訪" },
        { id: "tokyo-snow-5d", region: "japan", days: 5, title: "東京近郊雪景（越後湯澤＋日光）" },
        { id: "kansai-6d", region: "japan", days: 6, title: "京阪神 6 日古都與美食" },
        { id: "hokkaido-winter-5d", region: "japan", days: 5, title: "北海道札幌・小樽雪國 5 日" },
        { id: "kyushu-drive-5d", region: "japan", days: 5, title: "北九州福岡・由布院自駕 5 日" },
        { id: "okinawa-family-4d", region: "japan", days: 4, title: "沖繩親子海島慢旅 4 日" },
        { id: "fuji-hakone-3d", region: "japan", days: 3, title: "富士山河口湖＋箱根 3 日" },
        { id: "seoul-4d", region: "korea", days: 4, title: "首爾 4 日咖啡廳與時尚購物" },
        { id: "bangkok-5d", region: "sea", days: 5, title: "曼谷 5 日米其林・市集・按摩" },
        { id: "taipei-4d", region: "taiwan", days: 4, title: "台北・九份・淡水經典 4 日" },
      ];
      const reg = String(args.region || "all").toLowerCase();
      const maxD = Number(args.maxDays) || 0;
      const templates = baseCatalog.filter((tpl) => (reg === "all" || tpl.region === reg) && (maxD <= 0 || tpl.days <= maxD));
      return { status: 200, body: rpcOk(id, toolText({ count: templates.length, templates })) };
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
    if (["add_activity", "add_hotel", "add_todo", "add_place", "batch_upsert_places", "reorder_day_places", "add_expense", "add_journal", "patch_item", "share_meeting_point", "add_booking_reminder", "manage_shopping_list", "vote_place", "add_place_comment", "import_text_itinerary", "manage_prep_tasks"].includes(toolName)) {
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
        const actCoords = parseStrictCoord(args.lat, args.lng);
        const randAct = crypto.randomUUID().slice(0, 6);
        payload = {
          activity: {
            id: `act_mcp_${Date.now()}_${randAct}`,
            title: String(args.title).slice(0, 120),
            startDate: String(args.startDate).slice(0, 10),
            time: String(args.time || "").slice(0, 10),
            location: String(args.location || "").slice(0, 160),
            notes: String(args.notes || "").slice(0, 500),
            ...(actCoords ? { lat: actCoords.lat, lng: actCoords.lng } : {}),
            ...(members.length > 0 ? { members } : {}),
          },
        };
      } else if (toolName === "add_hotel") {
        if (!args.name || !args.checkIn || !args.checkOut) {
          return { status: 200, body: rpcErr(id, -32602, "缺少必要參數 name / checkIn / checkOut") };
        }
        const members = normalizeMembers(args.members);
        const hotelCoords = parseStrictCoord(args.lat, args.lng);
        const randHotel = crypto.randomUUID().slice(0, 6);
        payload = {
          hotel: {
            id: `hotel_mcp_${Date.now()}_${randHotel}`,
            name: String(args.name).slice(0, 120),
            checkIn: String(args.checkIn).slice(0, 10),
            checkOut: String(args.checkOut).slice(0, 10),
            address: String(args.address || "").slice(0, 200),
            confirmationNo: String(args.confirmationNo || "").slice(0, 80),
            ...(hotelCoords ? { lat: hotelCoords.lat, lng: hotelCoords.lng } : {}),
            ...(members.length > 0 ? { members } : {}),
          },
        };
      } else if (toolName === "add_todo") {
        if (!args.title) {
          return { status: 200, body: rpcErr(id, -32602, "缺少必要參數 title") };
        }
        const randTodo = crypto.randomUUID().slice(0, 6);
        payload = {
          todo: {
            id: `todo_mcp_${Date.now()}_${randTodo}`,
            title: String(args.title).slice(0, 160),
            dueDate: String(args.dueDate || "").slice(0, 10),
            priority: ["low", "medium", "high"].includes(args.priority) ? args.priority : "medium",
            completed: false,
          },
        };
      } else if (toolName === "share_meeting_point") {
        const coords = parseStrictCoord(args.lat, args.lng);
        if (!coords) {
          return { status: 200, body: rpcErr(id, -32602, "share_meeting_point 需要合法非 (0,0) 之 lat 與 lng") };
        }
        const label = String(args.label || "").trim().slice(0, 80);
        if (!label) {
          return { status: 200, body: rpcErr(id, -32602, "share_meeting_point 需要非空 label") };
        }
        const state = await readChannel(channel);
        const nowMs = Date.now();
        const ttlHours = Math.min(24, Math.max(0.5, Number(args.ttlHours) || 4));
        const existing = Array.isArray(state?.payload?.trip?.meetingPoints)
          ? state.payload.trip.meetingPoints.filter((mp) => mp && Date.parse(mp.expiresAt) > nowMs)
          : [];
        const newPoint = {
          id: `mp_mcp_${nowMs}_${crypto.randomUUID().slice(0, 6)}`,
          label,
          lat: Number(coords.lat.toFixed(6)),
          lng: Number(coords.lng.toFixed(6)),
          note: String(args.note || "").trim().slice(0, 200),
          createdBy: String(args.createdBy || "MCP").trim().slice(0, 40),
          createdAt: new Date(nowMs).toISOString(),
          expiresAt: new Date(nowMs + ttlHours * 3600000).toISOString(),
        };
        payload = {
          trip: {
            ...(state?.payload?.trip || {}),
            meetingPoints: [newPoint, ...existing].slice(0, 20),
          },
        };
      } else if (toolName === "add_booking_reminder") {
        const title = String(args.title || "").trim().slice(0, 160);
        const opensAt = String(args.bookingOpensAt || "").trim();
        if (!title || !Number.isFinite(Date.parse(opensAt))) {
          return { status: 200, body: rpcErr(id, -32602, "add_booking_reminder 需要非空 title 與合法 ISO bookingOpensAt") };
        }
        const safeUrl = args.bookingUrl && /^https?:\/\//i.test(String(args.bookingUrl).trim())
          ? String(args.bookingUrl).trim().slice(0, 500)
          : "";
        const bookingRule = ["jr_shinkansen", "restaurant_30d", "museum_14d", "custom"].includes(args.bookingRule)
          ? args.bookingRule
          : "custom";
        const isoOpens = new Date(Date.parse(opensAt)).toISOString();
        payload = {
          todo: {
            id: `todo_book_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
            title,
            dueDate: isoOpens.slice(0, 10),
            priority: "high",
            completed: false,
            bookingOpensAt: isoOpens,
            bookingRule,
            ...(safeUrl ? { bookingUrl: safeUrl } : {}),
          },
        };
      } else if (toolName === "manage_shopping_list") {
        const state = await readChannel(channel);
        const curList = Array.isArray(state?.payload?.trip?.shoppingList) ? state.payload.trip.shoppingList : [];
        const act = String(args.action || "list");
        if (act === "list") {
          return { status: 200, body: rpcOk(id, toolText({ channel, count: curList.length, items: curList })) };
        }
        let nextList = curList;
        if (act === "add") {
          const itemName = String(args.name || "").trim().slice(0, 120);
          if (!itemName) return { status: 200, body: rpcErr(id, -32602, "manage_shopping_list add 需要非空 name") };
          nextList = [{
            id: `shop_mcp_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
            name: itemName,
            quantity: Math.max(1, Math.round(Number(args.quantity) || 1)),
            estimatedPrice: Math.max(0, Number(args.estimatedPrice) || 0),
            currency: String(args.currency || "JPY").toUpperCase().slice(0, 3),
            requestedBy: String(args.requestedBy || "自己").slice(0, 40),
            taxFreeEligible: Boolean(args.taxFreeEligible),
            status: "wanted",
            createdAt: Date.now(),
          }, ...curList].slice(0, 200);
        } else if (act === "toggle") {
          nextList = curList.map((row) => row.id === args.id ? { ...row, status: row.status === "bought" ? "wanted" : "bought" } : row);
        } else if (act === "delete") {
          nextList = curList.filter((row) => row.id !== args.id);
        }
        payload = { trip: { ...(state?.payload?.trip || {}), shoppingList: nextList } };
      } else if (toolName === "vote_place") {
        const state = await readChannel(channel);
        const list = Array.isArray(state?.payload?.places) ? state.payload.places : [];
        const target = list.find((pl) => pl.id === args.placeId);
        if (!target) return { status: 200, body: rpcErr(id, -32602, "找不到指定 placeId") };
        const voter = String(args.voter || "mcp").slice(0, 40);
        const kind = args.kind === "down" ? "down" : "up";
        const curVotes = Array.isArray(target.reactions?.[kind]) ? target.reactions[kind] : [];
        const nextVotes = curVotes.includes(voter) ? curVotes.filter((v) => v !== voter) : [...curVotes, voter];
        payload = { places: [{ ...target, reactions: { ...(target.reactions || {}), [kind]: nextVotes } }] };
      } else if (toolName === "add_place_comment") {
        const state = await readChannel(channel);
        const list = Array.isArray(state?.payload?.places) ? state.payload.places : [];
        const target = list.find((pl) => pl.id === args.placeId);
        const text = String(args.text || "").trim().slice(0, 300);
        if (!target || !text) return { status: 200, body: rpcErr(id, -32602, "add_place_comment 需要合法 placeId 與非空 text") };
        const nextComments = [
          ...(Array.isArray(target.comments) ? target.comments : []),
          { id: `cmt_mcp_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`, author: String(args.author || "MCP").slice(0, 40), text, createdAt: new Date().toISOString() },
        ].slice(-50);
        payload = { places: [{ ...target, comments: nextComments }] };
      } else if (toolName === "import_text_itinerary") {
        const lines = String(args.text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        let curDay = 0;
        const created = [];
        for (const line of lines) {
          const dm = line.match(/^(?:day\s*(\d{1,2})|第\s*(\d{1,2})\s*天)/i);
          if (dm) { curDay = Math.max(0, Number(dm[1] || dm[2]) - 1); continue; }
          const tm = line.match(/^(?:[-*•]|\d+[.)])?\s*(\d{1,2}:\d{2})?\s*[:：\-]?\s*(.+)$/);
          if (tm && tm[2] && tm[2].trim().length >= 2) {
            created.push({
              id: `place_txt_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
              dayIndex: curDay,
              orderIndex: created.length,
              name: tm[2].trim().slice(0, 120),
              time: tm[1] ? tm[1].padStart(5, "0") : "",
            });
          }
        }
        if (created.length === 0) return { status: 200, body: rpcErr(id, -32602, "未能從文字解析出任何站點") };
        payload = { places: created };
      } else if (toolName === "manage_prep_tasks") {
        const state = await readChannel(channel);
        if (args.action === "list") {
          const todos = Array.isArray(state?.payload?.todos) ? state.payload.todos : [];
          return { status: 200, body: rpcOk(id, toolText({ channel, count: todos.length, todos })) };
        }
        const title = String(args.title || "").trim().slice(0, 160);
        if (!title) return { status: 200, body: rpcErr(id, -32602, "manage_prep_tasks add 需要非空 title") };
        payload = {
          todo: {
            id: `todo_prep_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
            title,
            assignee: String(args.assignee || "我").slice(0, 40),
            category: String(args.category || "general").slice(0, 40),
            priority: ["low", "medium", "high"].includes(args.priority) ? args.priority : "medium",
            completed: false,
          },
        };
      } else if (toolName === "add_place") {
        const cleanName = String(args.name || "").trim();
        if (!cleanName) {
          return { status: 200, body: rpcErr(id, -32602, "add_place 需要非空 name") };
        }
        const state = await readChannel(channel);
        const tripStart = String(state?.payload?.trip?.startDate || "").slice(0, 10);
        const cleanDate = String(args.date || args.sourceDate || "").slice(0, 10);
        let dayIndex = parseOptionalDayIndex(args.dayIndex);
        if (cleanDate) {
          const fromDate = calcDayIndexFromTripStart(tripStart, cleanDate);
          if (fromDate !== null) dayIndex = fromDate;
        }
        if (dayIndex === null) {
          return { status: 200, body: rpcErr(id, -32602, "add_place 需要合法 date (YYYY-MM-DD) 或 dayIndex (>=0)") };
        }
        const sourceDate = (/^\d{4}-\d{2}-\d{2}$/.test(cleanDate) ? cleanDate : "") || calcDateFromTripStart(tripStart, dayIndex);
        const members = normalizeMembers(args.members);
        const addPlaceCoords = parseStrictCoord(args.lat, args.lng);
        const lat = addPlaceCoords ? addPlaceCoords.lat : null;
        const lng = addPlaceCoords ? addPlaceCoords.lng : null;
        const safeMapsUri = sanitizeGoogleMapsUri(args.googleMapsUri);
        const cleanCategory = ALLOWED_PLACE_CATEGORIES.has(String(args.category || "").toLowerCase())
          ? String(args.category).toLowerCase()
          : "";
        const cleanStatus = ALLOWED_PLACE_STATUSES.has(String(args.status || "").toLowerCase())
          ? String(args.status).toLowerCase()
          : "";
        const durationMin = args.durationMin !== null && args.durationMin !== undefined && args.durationMin !== "" && Number.isFinite(Number(args.durationMin)) && Number(args.durationMin) > 0
          ? Math.round(Number(args.durationMin))
          : null;
        const existingDayPlaces = (Array.isArray(state?.payload?.places) ? state.payload.places : [])
          .filter((pl) => parseOptionalDayIndex(pl?.dayIndex) === dayIndex);
        const normCleanName = cleanName.toLowerCase();
        const dupExisting = existingDayPlaces.find((pl) => !isCancelledItem(pl) && String(pl?.name || "").trim().toLowerCase() === normCleanName) || null;
        const randSuffix = crypto.randomUUID().slice(0, 6);
        const newPlace = {
          ...(dupExisting || {}),
          id: dupExisting?.id || `place_mcp_${Date.now()}_${randSuffix}`,
          dayIndex,
          orderIndex: dupExisting?.orderIndex ?? existingDayPlaces.length,
          ...(sourceDate ? { sourceDate } : {}),
          name: cleanName.slice(0, 120),
          time: args.time !== undefined ? String(args.time || "").slice(0, 10) : (dupExisting?.time || ""),
          address: args.address !== undefined ? String(args.address || "").slice(0, 200) : (dupExisting?.address || ""),
          notes: args.notes !== undefined ? String(args.notes || "").slice(0, 500) : (dupExisting?.notes || ""),
          lat: lat !== null ? lat : (dupExisting?.lat ?? null),
          lng: lng !== null ? lng : (dupExisting?.lng ?? null),
          ...(durationMin ? { durationMin } : {}),
          ...(cleanCategory ? { category: cleanCategory } : {}),
          ...(cleanStatus ? { status: cleanStatus } : {}),
          ...(members.length > 0 ? { members } : {}),
          ...(Array.isArray(args.linkedReservationIds)
            ? { linkedReservationIds: args.linkedReservationIds.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 20) }
            : {}),
          ...(Array.isArray(args.linkedMediaIds)
            ? { linkedMediaIds: args.linkedMediaIds.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 20) }
            : {}),
          ...(args.googlePlaceId ? { googlePlaceId: String(args.googlePlaceId).trim().slice(0, 160) } : {}),
          ...(safeMapsUri ? { googleMapsUri: safeMapsUri } : {}),
        };
        const remainingDayPlaces = dupExisting
          ? existingDayPlaces.filter((pl) => pl.id !== dupExisting.id)
          : existingDayPlaces;
        const orderedDayPlaces = insertDayPlaceChronologically(remainingDayPlaces, newPlace);
        payload = { places: orderedDayPlaces };
      } else if (toolName === "batch_upsert_places") {
        const inputPlaces = Array.isArray(args.places) ? args.places : [];
        if (inputPlaces.length === 0 || inputPlaces.length > 50) {
          return { status: 200, body: rpcErr(id, -32602, "batch_upsert_places 需要 1 至 50 筆 places 陣列") };
        }
        const state = await readChannel(channel);
        const tripStart = String(state?.payload?.trip?.startDate || "").slice(0, 10);
        const existingAll = Array.isArray(state?.payload?.places) ? state.payload.places : [];
        const existingById = new Map(existingAll.map((pl) => [String(pl.id), pl]));
        const upsertedByDay = new Map();
        const touchedDays = new Set();

        for (const rawPl of inputPlaces) {
          if (!rawPl || typeof rawPl !== "object") continue;
          const cleanName = String(rawPl.name || "").trim();
          if (!cleanName) {
            return { status: 200, body: rpcErr(id, -32602, "batch_upsert_places 每筆 place 皆需非空 name") };
          }
          const existing = rawPl.id ? existingById.get(String(rawPl.id)) || null : null;
          const hasExplicitDate = Boolean(rawPl.date || rawPl.sourceDate);
          const explicitDayIndex = parseOptionalDayIndex(rawPl.dayIndex);
          const cleanDate = hasExplicitDate
            ? String(rawPl.date || rawPl.sourceDate || "").slice(0, 10)
            : (explicitDayIndex === null ? String(existing?.sourceDate || "").slice(0, 10) : "");
          let dayIndex = explicitDayIndex !== null ? explicitDayIndex : parseOptionalDayIndex(existing?.dayIndex);
          if (cleanDate && /^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
            const fromDate = calcDayIndexFromTripStart(tripStart, cleanDate);
            if (fromDate !== null) dayIndex = fromDate;
          }
          if (dayIndex === null) {
            return { status: 200, body: rpcErr(id, -32602, `batch_upsert_places 項目「${cleanName}」缺少合法 date 或 dayIndex`) };
          }
          const sourceDate = (/^\d{4}-\d{2}-\d{2}$/.test(cleanDate) ? cleanDate : "") || calcDateFromTripStart(tripStart, dayIndex);
          const coords = parseStrictCoord(rawPl.lat, rawPl.lng);
          const safeUri = sanitizeGoogleMapsUri(rawPl.googleMapsUri);
          const cat = ALLOWED_PLACE_CATEGORIES.has(String(rawPl.category || "").toLowerCase()) ? String(rawPl.category).toLowerCase() : "";
          const st = ALLOWED_PLACE_STATUSES.has(String(rawPl.status || "").toLowerCase()) ? String(rawPl.status).toLowerCase() : "";
          const dur = rawPl.durationMin !== undefined && rawPl.durationMin !== null && rawPl.durationMin !== "" && Number.isFinite(Number(rawPl.durationMin)) && Number(rawPl.durationMin) > 0
            ? Math.round(Number(rawPl.durationMin))
            : null;
          const itemObj = {
            ...(existing || {}),
            id: existing?.id || (rawPl.id ? String(rawPl.id).trim().slice(0, 80) : `place_mcp_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`),
            dayIndex,
            ...(rawPl.orderIndex !== undefined && Number.isInteger(Number(rawPl.orderIndex)) ? { orderIndex: Number(rawPl.orderIndex) } : {}),
            ...(sourceDate ? { sourceDate } : {}),
            name: cleanName.slice(0, 120),
            time: rawPl.time !== undefined ? String(rawPl.time || "").slice(0, 10) : (existing?.time || ""),
            address: rawPl.address !== undefined ? String(rawPl.address || "").slice(0, 200) : (existing?.address || ""),
            notes: rawPl.notes !== undefined ? String(rawPl.notes || "").slice(0, 500) : (existing?.notes || ""),
            lat: coords ? coords.lat : (existing?.lat ?? null),
            lng: coords ? coords.lng : (existing?.lng ?? null),
            ...(dur ? { durationMin: dur } : {}),
            ...(cat ? { category: cat } : {}),
            ...(st ? { status: st } : {}),
            ...(rawPl.members !== undefined ? { members: normalizeMembers(rawPl.members) } : {}),
            ...(rawPl.googlePlaceId ? { googlePlaceId: String(rawPl.googlePlaceId).trim().slice(0, 160) } : {}),
            ...(safeUri ? { googleMapsUri: safeUri } : {}),
          };
          touchedDays.add(dayIndex);
          if (!upsertedByDay.has(dayIndex)) upsertedByDay.set(dayIndex, new Map());
          upsertedByDay.get(dayIndex).set(String(itemObj.id), { item: itemObj, hasExplicitOrder: rawPl.orderIndex !== undefined && Number.isInteger(Number(rawPl.orderIndex)) });
        }

        const mergedBatch = [];
        for (const dayIndex of touchedDays) {
          const dayIncomingMap = upsertedByDay.get(dayIndex) || new Map();
          const dayIncoming = Array.from(dayIncomingMap.values());
          const incomingIds = new Set(dayIncomingMap.keys());
          const untouched = existingAll.filter((pl) => parseOptionalDayIndex(pl?.dayIndex) === dayIndex && !incomingIds.has(String(pl.id)));
          const anyExplicit = dayIncoming.some((x) => x.hasExplicitOrder);
          const combined = [...untouched, ...dayIncoming.map((x) => x.item)];
          if (anyExplicit) {
            combined.sort((a, b) => (Number(a.orderIndex) || 0) - (Number(b.orderIndex) || 0));
          } else {
            combined.sort((a, b) => {
              const am = parseHHmmMinutes(a.time);
              const bm = parseHHmmMinutes(b.time);
              if (am !== null && bm !== null) return am - bm;
              if (am !== null) return -1;
              if (bm !== null) return 1;
              return (Number(a.orderIndex) || 0) - (Number(b.orderIndex) || 0);
            });
          }
          combined.forEach((pl, idx) => mergedBatch.push({ ...pl, orderIndex: idx }));
        }
        payload = { places: mergedBatch };
      } else if (toolName === "reorder_day_places") {
        const dayIndex = parseOptionalDayIndex(args.dayIndex);
        const orderedIds = Array.isArray(args.orderedPlaceIds)
          ? args.orderedPlaceIds.map((x) => String(x || "").trim()).filter(Boolean)
          : [];
        if (dayIndex === null || orderedIds.length === 0) {
          return { status: 200, body: rpcErr(id, -32602, "reorder_day_places 需要合法 dayIndex 與非空 orderedPlaceIds") };
        }
        const state = await readChannel(channel);
        const allPlaces = Array.isArray(state?.payload?.places) ? state.payload.places : [];
        const dayPlaces = allPlaces
          .filter((pl) => parseOptionalDayIndex(pl?.dayIndex) === dayIndex)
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
        const cleanTitle = String(args.title).trim().slice(0, 120);
        const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(String(args.date || "")) ? String(args.date) : new Date().toISOString().slice(0, 10);
        const state = await readChannel(channel);
        const baseCurrency = String(state?.payload?.trip?.baseCurrency || "TWD").toUpperCase();
        const fromToTwd = FALLBACK_RATES_TO_TWD[currency] || 1;
        const baseToTwd = FALLBACK_RATES_TO_TWD[baseCurrency] || 1;
        const rateToTripBase = currency === baseCurrency ? 1 : fromToTwd / baseToTwd;
        const rawBase = amount * rateToTripBase;
        const baseAmount = DECIMAL_CURRENCIES.has(baseCurrency)
          ? Math.round(rawBase * 100) / 100
          : Math.round(rawBase);
        const shares = buildBalancedShares(baseAmount, participants, baseCurrency);
        // 冪等去重：避免外部 AI Agent 網路重試時重複寫入同一筆支出（排除已取消與不同付款人）
        const existingExpenses = Array.isArray(state?.payload?.expenses) ? state.payload.expenses : [];
        const dupExpense = existingExpenses.find((ex) =>
          ex &&
          !isCancelledItem(ex) &&
          String(ex.paidBy || "我").trim() === paidBy &&
          String(ex.title || "").trim().toLowerCase() === cleanTitle.toLowerCase() &&
          String(ex.date || "").slice(0, 10) === cleanDate &&
          Number(ex.amount) === amount &&
          String(ex.currency || "TWD").toUpperCase() === currency
        );
        const expId = dupExpense?.id || `exp_mcp_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`;
        payload = {
          expenses: [
            {
              ...(dupExpense || {}),
              id: expId,
              title: cleanTitle,
              amount,
              currency,
              rateToTripBase,
              baseCurrency,
              baseAmount,
              category,
              paidBy,
              participants,
              shares,
              splitType: "equal",
              date: cleanDate,
              notes: String(args.notes || "").slice(0, 300),
              ...(args.isTaxFree ? { isTaxFree: true } : {}),
              ...(args.taxFreeStore ? { taxFreeStore: String(args.taxFreeStore).trim().slice(0, 80) } : {}),
            },
          ],
        };
      } else if (toolName === "add_journal") {
        const cleanTitle = String(args.title || "").trim();
        if (!cleanTitle) {
          return { status: 200, body: rpcErr(id, -32602, "add_journal 需要非空 title") };
        }
        const allowedMoods = new Set(["amazing", "happy", "foodie", "tired", "rainy"]);
        const mood = allowedMoods.has(String(args.mood || "")) ? String(args.mood) : "happy";
        const jRand = crypto.randomUUID().slice(0, 6);
        payload = {
          journalEntries: [
            {
              id: `journal_mcp_${Date.now()}_${jRand}`,
              date: /^\d{4}-\d{2}-\d{2}$/.test(String(args.date || "")) ? String(args.date) : new Date().toISOString().slice(0, 10),
              title: cleanTitle.slice(0, 120),
              mood,
              bodyMarkdown: String(args.bodyMarkdown || "").slice(0, 4000),
              photos: [],
              createdAt: Date.now(),
            },
          ],
        };
      } else if (toolName === "patch_item") {
        const type = String(args.type || "").trim();
        const isTripMeta = type === "trips" || type === "trip";
        const isPlainItem = Boolean(args.item) && typeof args.item === "object" && !Array.isArray(args.item);
        if ((!allowedItemTypes.has(type) && !isTripMeta) || !isPlainItem || (!isTripMeta && !args.item.id)) {
          return { status: 200, body: rpcErr(id, -32602, "patch_item 需要合法 type 與含 id 的 item 物件") };
        }
        let normalizedItem = args.item.members !== undefined
          ? { ...args.item, members: normalizeMembers(args.item.members) }
          : { ...args.item };
        if (isTripMeta) {
          payload = { trip: normalizedItem };
        } else if (type === "places") {
          const state = await readChannel(channel);
          const tripStart = String(state?.payload?.trip?.startDate || "").slice(0, 10);
          const itemDate = String(normalizedItem.sourceDate || normalizedItem.date || "").slice(0, 10);
          if (itemDate && /^\d{4}-\d{2}-\d{2}$/.test(itemDate)) {
            const resolvedIdx = calcDayIndexFromTripStart(tripStart, itemDate);
            normalizedItem = {
              ...normalizedItem,
              sourceDate: itemDate,
              ...(resolvedIdx !== null ? { dayIndex: resolvedIdx } : {}),
            };
          } else if (normalizedItem.dayIndex !== undefined) {
            if (normalizedItem.dayIndex === null || normalizedItem.dayIndex === "") {
              normalizedItem = { ...normalizedItem, dayIndex: null };
            } else {
              const parsedDayIdx = parseOptionalDayIndex(normalizedItem.dayIndex);
              if (parsedDayIdx === null) {
                return { status: 200, body: rpcErr(id, -32602, "patch_item places 的 dayIndex 須為 0～3650 整數或 null") };
              }
              const derivedDate = calcDateFromTripStart(tripStart, parsedDayIdx);
              normalizedItem = {
                ...normalizedItem,
                dayIndex: parsedDayIdx,
                ...(derivedDate ? { sourceDate: derivedDate } : {}),
              };
            }
          }
          if (normalizedItem.lat !== undefined || normalizedItem.lng !== undefined) {
            const coords = parseStrictCoord(normalizedItem.lat, normalizedItem.lng);
            if (coords) {
              normalizedItem = { ...normalizedItem, lat: coords.lat, lng: coords.lng };
            } else if (
              normalizedItem.lat === null || normalizedItem.lat === "" ||
              normalizedItem.lng === null || normalizedItem.lng === ""
            ) {
              normalizedItem = { ...normalizedItem, lat: null, lng: null };
            } else {
              const { lat: _dropLat, lng: _dropLng, ...rest } = normalizedItem;
              normalizedItem = rest;
            }
          }
          if (normalizedItem.googleMapsUri !== undefined) {
            const safeUri = sanitizeGoogleMapsUri(normalizedItem.googleMapsUri);
            if (safeUri) {
              normalizedItem = { ...normalizedItem, googleMapsUri: safeUri };
            } else if (normalizedItem.googleMapsUri === null || normalizedItem.googleMapsUri === "") {
              normalizedItem = { ...normalizedItem, googleMapsUri: "" };
            } else {
              const { googleMapsUri: _dropUri, ...rest } = normalizedItem;
              normalizedItem = rest;
            }
          }
          if (normalizedItem.category !== undefined) {
            const cat = String(normalizedItem.category || "").toLowerCase();
            if (ALLOWED_PLACE_CATEGORIES.has(cat)) {
              normalizedItem = { ...normalizedItem, category: cat };
            } else {
              const { category: _dropCat, ...rest } = normalizedItem;
              normalizedItem = rest;
            }
          }
          if (normalizedItem.status !== undefined) {
            const st = String(normalizedItem.status || "").toLowerCase();
            if (ALLOWED_PLACE_STATUSES.has(st)) {
              normalizedItem = { ...normalizedItem, status: st };
            } else {
              const { status: _dropStatus, ...rest } = normalizedItem;
              normalizedItem = rest;
            }
          }
          payload = { places: [normalizedItem] };
        } else if (type === "activities" || type === "hotels") {
          if (normalizedItem.lat !== undefined || normalizedItem.lng !== undefined) {
            const coords = parseStrictCoord(normalizedItem.lat, normalizedItem.lng);
            if (coords) {
              normalizedItem = { ...normalizedItem, lat: coords.lat, lng: coords.lng };
            } else if (
              normalizedItem.lat === null || normalizedItem.lat === "" ||
              normalizedItem.lng === null || normalizedItem.lng === ""
            ) {
              normalizedItem = { ...normalizedItem, lat: null, lng: null };
            } else {
              const { lat: _dropLat, lng: _dropLng, ...rest } = normalizedItem;
              normalizedItem = rest;
            }
          }
          payload = { [type]: [normalizedItem] };
        } else {
          payload = { [type]: [normalizedItem] };
        }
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
