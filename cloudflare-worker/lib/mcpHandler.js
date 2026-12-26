/**
 * mcpHandler.js
 * T2-3：零依賴 Cloudflare Worker 輕量 MCP Server (Streamable HTTP · JSON-RPC 2.0)
 * - 嚴格沿用既有 Master / Sub-Key Bearer 認證與 checkKeyAuthorization(auth, perm, channel) 頻道隔離
 * - 提供 19 個核心 Tools，讓 Claude Desktop / Cursor / Antigravity 原生讀寫行程
 */

import { normalizeMembers, matchesMemberPerspective } from "./sharedPure.js";

export const MCP_SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
export const MCP_PROTOCOL_VERSION = MCP_SUPPORTED_PROTOCOL_VERSIONS[0];
export { normalizeMembers, matchesMemberPerspective };

const SAFE_GOOGLE_MAPS_URI_RE = /^https:\/\/(maps\.google\.com|www\.google\.com\/maps|maps\.app\.goo\.gl)\//i;
const ALLOWED_PLACE_CATEGORIES = new Set(["attraction", "food", "transport", "lodging", "shopping", "other"]);
const ALLOWED_PLACE_STATUSES = new Set(["active", "cancelled"]);
const MCP_FALLBACK_RATES_TO_TWD = {
  TWD: 1,
  JPY: 0.21,
  USD: 32.2,
  EUR: 34.8,
  KRW: 0.024,
  THB: 0.92,
  HKD: 4.12,
  SGD: 24.1,
  GBP: 41.5,
  CNY: 4.45,
  AUD: 21.3,
  CAD: 23.5,
};
const MCP_DECIMAL_CURRENCIES = new Set(["USD", "EUR", "GBP", "SGD", "AUD", "CAD", "HKD", "CNY", "THB"]);

function computeBalancedEqualShares(baseAmount, participants, baseCurrency) {
  const safeParticipants = Array.isArray(participants) && participants.filter(Boolean).length > 0
    ? participants.filter(Boolean)
    : ["我"];
  const scale = MCP_DECIMAL_CURRENCIES.has(baseCurrency) ? 100 : 1;
  const intTotal = Math.round((Number(baseAmount) || 0) * scale);
  const n = safeParticipants.length;
  const baseShare = Math.floor(intTotal / n);
  const rem = intTotal - baseShare * n;
  const shares = {};
  safeParticipants.forEach((p, idx) => {
    const val = baseShare + (idx < rem ? 1 : 0);
    shares[p] = scale === 1 ? val : val / scale;
  });
  return shares;
}

function parseStrictCoord(latVal, lngVal) {
  if (latVal === null || latVal === undefined || lngVal === null || lngVal === undefined) return null;
  if (typeof latVal === "string" && latVal.trim() === "") return null;
  if (typeof lngVal === "string" && lngVal.trim() === "") return null;
  if (typeof latVal === "boolean" || typeof lngVal === "boolean") return null;
  const lat = Number(latVal);
  const lng = Number(lngVal);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001) return null;
  return { lat, lng };
}

function sanitizeGoogleMapsUri(raw) {
  const s = String(raw || "").trim();
  if (!s || !SAFE_GOOGLE_MAPS_URI_RE.test(s)) return "";
  return s.slice(0, 300);
}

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

export const MCP_RAW_TOOLS = [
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
        lat: { type: "number", description: "Optional latitude (auto-synced to linked timeline place; (0,0) ignored)" },
        lng: { type: "number", description: "Optional longitude (auto-synced to linked timeline place; (0,0) ignored)" },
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
        lat: { type: "number", description: "Optional latitude ((0,0) ignored)" },
        lng: { type: "number", description: "Optional longitude ((0,0) ignored)" },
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
    description: "Partially update an existing item by type and id (requires write permission). For daily stops use type='places' (auto-syncs date/sourceDate/dayIndex); for trip metadata use type='trips' (id='default', sets title/startDate/endDate/budget/members); updating type='activities' automatically syncs title/time/location/notes/lat/lng to its linked timeline place.",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        type: { type: "string", description: "e.g. places, trips, activities, tickets, hotels, reservations, todos, expenses" },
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
    description: "Preferred tool to add a stop to a specific day's timeline (SSOT for daily itinerary; requires write permission). Accepts date (YYYY-MM-DD, recommended) or 0-based dayIndex; automatically inserts in chronological HH:mm order and stamps sourceDate.",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        date: { type: "string", description: "Recommended: calendar date in YYYY-MM-DD (auto-computes dayIndex & sourceDate)" },
        dayIndex: { type: "integer", description: "0-based day index (Day 1 = 0); optional when date is provided" },
        name: { type: "string", description: "Place name" },
        time: { type: "string", description: "Optional HH:mm (used for automatic chronological insertion)" },
        address: { type: "string" },
        notes: { type: "string" },
        lat: { type: "number" },
        lng: { type: "number" },
        durationMin: { type: "number" },
        category: { type: "string", enum: ["attraction", "food", "transport", "lodging", "shopping", "other"], description: "Optional category (use 'transport' for transit-only notes)" },
        status: { type: "string", enum: ["active", "cancelled"], description: "Optional status ('cancelled' skips stop in transit routing)" },
        members: { type: "array", items: { type: "string" }, description: "Optional member tags (empty = shared by all)" },
        linkedReservationIds: { type: "array", items: { type: "string" }, description: "Optional linked reservation/ticket IDs for One-Tap Ticket Drawer" },
        linkedMediaIds: { type: "array", items: { type: "string" }, description: "Optional linked R2 media IDs (QR code / PDF)" },
        googlePlaceId: { type: "string", description: "Optional Google Place ID for on-demand enrichment" },
        googleMapsUri: { type: "string", description: "Optional Google Maps URI (https://maps.google.com, www.google.com/maps, or maps.app.goo.gl only)" },
      },
      required: ["channel", "name"],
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
    description: "Add a day-to-day expense record (food, transit fare, shopping, etc.) into a trip channel (requires write permission). Do NOT duplicate priced items already stored in `tickets`, `hotels`, `activities`, or `reservations`—`get_budget_summary` automatically aggregates them.",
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
        isTaxFree: { type: "boolean", description: "Optional flag for Japan JPY Tax-Free store shopping tracker" },
        taxFreeStore: { type: "string", description: "Optional Tax-Free store name (e.g. Don Quijote Shinjuku)" },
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
  {
    name: "list_journals",
    description: "List travel journal entries (journalEntries) for a trip channel (requires read permission).",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
      },
      required: ["channel"],
    },
  },
  {
    name: "add_journal",
    description: "Create a travel journal entry (journalEntries) in a trip channel with instant WebSocket sync (requires write permission).",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        date: { type: "string", description: "YYYY-MM-DD" },
        title: { type: "string", description: "Journal entry title" },
        mood: { type: "string", enum: ["amazing", "happy", "foodie", "tired", "rainy"] },
        bodyMarkdown: { type: "string", description: "Journal body text / markdown" },
      },
      required: ["channel", "title"],
    },
  },
  {
    name: "batch_upsert_places",
    description: "Atomically insert or update up to 50 daily timeline places in a single revision (requires write permission). Auto-resolves date/dayIndex/sourceDate, strips invalid (0,0) coords and non-Google URIs, preserves existing fields on matching id, and sorts chronologically by HH:mm when orderIndex is omitted.",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        places: {
          type: "array",
          minItems: 1,
          maxItems: 50,
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              date: { type: "string", description: "YYYY-MM-DD" },
              dayIndex: { type: "integer" },
              orderIndex: { type: "integer" },
              name: { type: "string" },
              time: { type: "string" },
              address: { type: "string" },
              notes: { type: "string" },
              lat: { type: "number" },
              lng: { type: "number" },
              durationMin: { type: "number" },
              category: { type: "string", enum: ["attraction", "food", "transport", "lodging", "shopping", "other"] },
              status: { type: "string", enum: ["active", "cancelled"] },
              members: { type: "array", items: { type: "string" } },
              googlePlaceId: { type: "string" },
              googleMapsUri: { type: "string" },
            },
            required: ["name"],
          },
        },
      },
      required: ["channel", "places"],
    },
  },
  {
    name: "get_trip_health",
    description: "Read-only diagnostic health check for a trip channel. Reports missing coordinates (excluding cancelled stops), same-day HH:mm time inversions, trip nights without hotel coverage, unscheduled stops, and an overall 0-100 healthScore.",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
      },
      required: ["channel"],
    },
  },
];

const TOOL_ANNOTATIONS = {
  list_channels: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  get_trip_summary: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  get_day_plan: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  list_bookings: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  get_budget_summary: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  get_global_collections: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  get_weather_forecast: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  search_trip_docs: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  get_packing_and_todos: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  list_journals: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  get_trip_health: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  add_activity: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  add_hotel: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  add_todo: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  add_place: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  add_expense: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  add_journal: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  patch_item: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  reorder_day_places: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  batch_upsert_places: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  delete_item: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
};

export const MCP_TOOLS = MCP_RAW_TOOLS.map((tool) => ({
  ...tool,
  annotations: TOOL_ANNOTATIONS[tool.name] || { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
}));

export const MCP_RESOURCE_TEMPLATES = [
  {
    uriTemplate: "trip://{channel}/summary",
    name: "Trip Summary",
    description: "Trip metadata, members roster, revision, and item counts.",
    mimeType: "application/json",
  },
  {
    uriTemplate: "trip://{channel}/day/{date}",
    name: "Day Plan",
    description: "Stops, activities, hotels, and todos for a specific YYYY-MM-DD date.",
    mimeType: "application/json",
  },
  {
    uriTemplate: "trip://{channel}/bookings",
    name: "Trip Bookings",
    description: "Tickets, hotels, and reservations for a trip channel.",
    mimeType: "application/json",
  },
  {
    uriTemplate: "trip://{channel}/budget",
    name: "Trip Budget Summary",
    description: "Budget ceiling, base currency, and expense totals.",
    mimeType: "application/json",
  },
  {
    uriTemplate: "trip://{channel}/packing",
    name: "Packing & Todos",
    description: "Packing checklist and pre-trip todos.",
    mimeType: "application/json",
  },
];

export const MCP_PROMPTS = [
  {
    name: "trip_health_audit",
    description: "Audit a trip channel for missing coordinates, time inversions, missing hotel nights, and unscheduled stops.",
    arguments: [{ name: "channel", description: "Trip sync channel name", required: true }],
  },
  {
    name: "optimize_day_route",
    description: "Suggest and apply an optimal stop order for a single day while preserving locked stops.",
    arguments: [
      { name: "channel", description: "Trip sync channel name", required: true },
      { name: "date", description: "Target date (YYYY-MM-DD)", required: true },
    ],
  },
  {
    name: "rainy_day_plan_b",
    description: "Generate indoor rainy-day backup plans for outdoor stops on a target date.",
    arguments: [
      { name: "channel", description: "Trip sync channel name", required: true },
      { name: "date", description: "Target date (YYYY-MM-DD)", required: true },
    ],
  },
  {
    name: "budget_review",
    description: "Review trip budget burn rate, currency exposure, and split fairness.",
    arguments: [{ name: "channel", description: "Trip sync channel name", required: true }],
  },
];

function computeTripHealth(channel, p = {}) {
  const places = Array.isArray(p.places) ? p.places : [];
  const hotels = Array.isArray(p.hotels) ? p.hotels : [];
  const tripStart = String(p.trip?.startDate || "").slice(0, 10);
  const tripEnd = String(p.trip?.endDate || "").slice(0, 10);

  const isCancelledPlace = (pl) =>
    String(pl?.status || "").toLowerCase() === "cancelled" ||
    /^(已取消|取消|\[已取消\]|cancelled\b)/i.test(String(pl?.name || "").trim());

  const missingCoordPlaces = places
    .filter((pl) => !isCancelledPlace(pl) && !parseStrictCoord(pl?.lat, pl?.lng))
    .map((pl) => ({ id: pl.id, name: pl.name || "", dayIndex: pl.dayIndex ?? null, sourceDate: pl.sourceDate || null }));

  const unscheduledPlaces = places
    .filter((pl) => !isCancelledPlace(pl) && (pl.dayIndex === undefined || pl.dayIndex === null || pl.dayIndex === "") && !pl.sourceDate)
    .map((pl) => ({ id: pl.id, name: pl.name || "" }));

  const byDay = new Map();
  for (const pl of places) {
    if (isCancelledPlace(pl)) continue;
    const key = pl.dayIndex !== undefined && pl.dayIndex !== null && pl.dayIndex !== ""
      ? `d:${Number(pl.dayIndex)}`
      : (pl.sourceDate ? `s:${String(pl.sourceDate).slice(0, 10)}` : null);
    if (!key) continue;
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(pl);
  }
  const timeInversions = [];
  for (const [dayKey, dayList] of byDay.entries()) {
    const sorted = [...dayList].sort((a, b) => (Number(a.orderIndex) || 0) - (Number(b.orderIndex) || 0));
    let prev = null;
    let prevMin = null;
    for (const cur of sorted) {
      const curMin = parseHHmmMinutes(cur.time);
      if (curMin !== null) {
        if (prevMin !== null && curMin < prevMin) {
          timeInversions.push({
            dayKey,
            prevId: prev.id,
            prevName: prev.name || "",
            prevTime: prev.time,
            currId: cur.id,
            currName: cur.name || "",
            currTime: cur.time,
          });
        }
        prev = cur;
        prevMin = curMin;
      }
    }
  }

  const missingHotelNights = [];
  if (/^\d{4}-\d{2}-\d{2}$/.test(tripStart) && /^\d{4}-\d{2}-\d{2}$/.test(tripEnd) && tripEnd > tripStart) {
    const startDt = new Date(`${tripStart}T00:00:00Z`);
    const endDt = new Date(`${tripEnd}T00:00:00Z`);
    const maxNights = Math.min(60, Math.round((endDt - startDt) / 86400000));
    for (let i = 0; i < maxNights; i++) {
      const nightStr = new Date(startDt.getTime() + i * 86400000).toISOString().slice(0, 10);
      const covered = hotels.some((h) => h?.checkIn && h?.checkOut && nightStr >= String(h.checkIn).slice(0, 10) && nightStr < String(h.checkOut).slice(0, 10));
      if (!covered) missingHotelNights.push(nightStr);
    }
  }

  const penalty =
    missingCoordPlaces.length * 8 +
    timeInversions.length * 10 +
    missingHotelNights.length * 10 +
    unscheduledPlaces.length * 5;
  const healthScore = Math.max(0, Math.min(100, 100 - penalty));

  return {
    channel,
    healthScore,
    counts: {
      totalPlaces: places.length,
      missingCoords: missingCoordPlaces.length,
      timeInversions: timeInversions.length,
      missingHotelNights: missingHotelNights.length,
      unscheduledPlaces: unscheduledPlaces.length,
    },
    missingCoordPlaces,
    timeInversions,
    missingHotelNights,
    unscheduledPlaces,
  };
}

function computeBudgetSummary(channel, p = {}) {
  const trip = p.trip || {};
  const tripId = trip.id || "";
  const tripStart = String(trip.startDate || "").slice(0, 10);
  const tripEnd = String(trip.endDate || tripStart || "").slice(0, 10);
  const baseCur = String(trip.baseCurrency || "TWD").toUpperCase();
  const baseToTwd = MCP_FALLBACK_RATES_TO_TWD[baseCur] || 1;
  const isDecimal = MCP_DECIMAL_CURRENCIES.has(baseCur);
  const roundBase = (val) => (isDecimal ? Math.round((Number(val) || 0) * 100) / 100 : Math.round(Number(val) || 0));
  const convertTwdToBase = (twdVal) => roundBase(baseCur === "TWD" ? twdVal : twdVal / baseToTwd);

  const isCancelled = (item) => {
    if (!item || typeof item !== "object") return true;
    if (item.cancelled === true) return true;
    const st = String(item.status || "").toLowerCase();
    if (st === "cancelled" || st === "canceled") return true;
    const label = String(item.title || item.name || "").trim();
    return /^(\[已取消\]|已取消[：:])/.test(label);
  };

  const overlapsTrip = (startStr, endStr) => {
    if (!tripStart || !startStr) return false;
    const s1 = String(startStr).slice(0, 10);
    const e1 = String(endStr || startStr).slice(0, 10);
    const ds = new Date(`${tripStart}T00:00:00Z`);
    const de = new Date(`${(tripEnd || tripStart)}T00:00:00Z`);
    if (Number.isNaN(ds.getTime()) || Number.isNaN(de.getTime())) return s1 <= tripEnd && e1 >= tripStart;
    ds.setUTCDate(ds.getUTCDate() - 1);
    de.setUTCDate(de.getUTCDate() + 1);
    const bufStart = ds.toISOString().slice(0, 10);
    const bufEnd = de.toISOString().slice(0, 10);
    return s1 <= bufEnd && e1 >= bufStart;
  };

  const inTripScope = (item, startStr, endStr) => {
    if (item.tripId && tripId) return item.tripId === tripId;
    if (!tripStart) return true;
    return overlapsTrip(startStr, endStr);
  };

  const ticketInTripScope = (ticket) => {
    if (ticket.tripId && tripId) return ticket.tripId === tripId;
    if (!tripStart) return true;
    const legDates = [];
    if (Array.isArray(ticket.segments) && ticket.segments.length > 0) {
      ticket.segments.forEach((s) => {
        const d = String(s?.date || "").slice(0, 10);
        if (d) legDates.push(d);
      });
    } else {
      const out = String(ticket.outboundDate || "").slice(0, 10);
      const ret = String(ticket.inboundDate || ticket.returnDate || "").slice(0, 10);
      if (out) legDates.push(out);
      if (ret) legDates.push(ret);
    }
    return legDates.some((d) => overlapsTrip(d, d));
  };

  const resolveTwd = (item, rawAmt, rawCur) => {
    const cur = String(rawCur || "TWD").toUpperCase();
    const fallback = MCP_FALLBACK_RATES_TO_TWD[cur] || 1;
    const rawNum = Number(rawAmt) || 0;
    const explicitTwd = Number(item?.priceTWD);
    const explicitRate = Number(item?.exchangeRate ?? item?.rateToTripBase);
    const isForeignDiff = cur !== "TWD" && Math.abs(fallback - 1) > 0.15;
    if (Number.isFinite(explicitTwd) && explicitTwd > 0) {
      const isCorrupt = isForeignDiff && rawNum > 0 && Math.abs(explicitTwd - rawNum) < 0.01 && (!explicitRate || Math.abs(explicitRate - 1) < 0.0001) && item?.rateSource !== "custom";
      return isCorrupt ? rawNum * fallback : explicitTwd;
    }
    if (rawNum > 0) {
      const rate = Number.isFinite(explicitRate) && explicitRate > 0 && !(isForeignDiff && Math.abs(explicitRate - 1) < 0.0001 && item?.rateSource !== "custom")
        ? explicitRate
        : fallback;
      return rawNum * rate;
    }
    return 0;
  };

  const seenIds = new Set();
  const seenResIds = new Set();
  const seenCodes = new Set();
  const seenTitleDates = new Set();
  const trackKey = (code, title, date) => {
    const c = String(code || "").trim().toUpperCase();
    if (c) seenCodes.add(c);
    const t = String(title || "").trim().toLowerCase();
    if (t) seenTitleDates.add(`${t}|${String(date || "").slice(0, 10)}`);
  };

  const expenses = (Array.isArray(p.expenses) ? p.expenses : []).filter((e) => !isCancelled(e));
  let expensesTotal = 0;
  expenses.forEach((e) => {
    if (e.id) seenIds.add(e.id);
    if (e.reservationId) seenResIds.add(e.reservationId);
    const amt = Number(e.amount) || 0;
    const cur = String(e.currency || baseCur).toUpperCase();
    const curToTwd = MCP_FALLBACK_RATES_TO_TWD[cur] || 1;
    const fallbackRate = cur === baseCur ? 1 : curToTwd / baseToTwd;
    const rawRate = Number(e.rateToTripBase);
    const explicitBase = e.baseAmount !== null && e.baseAmount !== undefined && e.baseAmount !== "" ? Number(e.baseAmount) : NaN;
    const isForeignDiff = cur !== baseCur && Math.abs(fallbackRate - 1) > 0.15;
    const isCorrupt = Number.isFinite(explicitBase) && isForeignDiff && amt > 0 && Math.abs(explicitBase - amt) < 0.01 && (!rawRate || Math.abs(rawRate - 1) < 0.0001) && e.rateSource !== "custom";
    let baseVal = explicitBase;
    if (!Number.isFinite(baseVal) || isCorrupt) {
      const rate = Number.isFinite(rawRate) && rawRate > 0 && !(isForeignDiff && Math.abs(rawRate - 1) < 0.0001 && e.rateSource !== "custom") ? rawRate : fallbackRate;
      baseVal = amt * rate;
    }
    expensesTotal += roundBase(baseVal);
    trackKey(e.confirmationCode || e.confirmationNo, e.title, e.date);
  });

  let ticketsTotal = 0;
  let ticketsCount = 0;
  (Array.isArray(p.tickets) ? p.tickets : []).forEach((tk) => {
    if (isCancelled(tk) || !ticketInTripScope(tk) || seenIds.has(`ticket_${tk.id}`)) return;
    const twd = resolveTwd(tk, tk.price, tk.currency);
    if (twd <= 0) return;
    ticketsTotal += convertTwdToBase(twd);
    ticketsCount += 1;
    trackKey(tk.confirmationCode || tk.bookingRef || tk.outboundFlightNo, tk.airline, tk.outboundDate);
  });

  let hotelsTotal = 0;
  let hotelsCount = 0;
  (Array.isArray(p.hotels) ? p.hotels : []).forEach((ht) => {
    if (isCancelled(ht) || !inTripScope(ht, ht.checkIn || ht.checkOut, ht.checkOut || ht.checkIn) || seenIds.has(`hotel_${ht.id}`)) return;
    const twd = resolveTwd(ht, ht.priceTotal ?? ht.price, ht.currency);
    if (twd <= 0) return;
    hotelsTotal += convertTwdToBase(twd);
    hotelsCount += 1;
    trackKey(ht.confirmationNo || ht.confirmationCode || ht.bookingRef, ht.name, ht.checkIn);
  });

  let activitiesTotal = 0;
  let activitiesCount = 0;
  (Array.isArray(p.activities) ? p.activities : []).forEach((act) => {
    if (isCancelled(act) || !inTripScope(act, act.startDate || act.date, act.endDate || act.startDate || act.date) || seenIds.has(`act_${act.id}`)) return;
    const twd = resolveTwd(act, act.price ?? act.cost, act.currency);
    if (twd <= 0) return;
    activitiesTotal += convertTwdToBase(twd);
    activitiesCount += 1;
    trackKey(act.confirmationNo || act.confirmationCode || act.bookingRef, act.title, act.startDate || act.date);
  });

  let reservationsTotal = 0;
  let reservationsCount = 0;
  (Array.isArray(p.reservations) ? p.reservations : []).forEach((res) => {
    if (!res || res.source || isCancelled(res)) return;
    if (res.tripId && tripId && res.tripId !== tripId) return;
    const rid = `res_${res.id}`;
    if (seenIds.has(rid) || seenIds.has(`exp_${rid}`) || seenResIds.has(res.id)) return;
    const resDate = String(res.startDate || res.flightDetails?.departureTime || res.accommodationDetails?.checkInDate || res.activityDetails?.date || "").slice(0, 10);
    const rCode = String(res.confirmationCode || res.confirmationNo || "").trim().toUpperCase();
    if (rCode && seenCodes.has(rCode)) return;
    const tKey = String(res.title || "").trim().toLowerCase();
    if (tKey && seenTitleDates.has(`${tKey}|${resDate}`)) return;
    const cost = Number(res.cost) || 0;
    if (cost <= 0) return;
    const rCur = String(res.currency || "TWD").toUpperCase();
    const fallbackRate = (MCP_FALLBACK_RATES_TO_TWD[rCur] || 1) / baseToTwd;
    const explicitRate = Number(res.rateToTripBase);
    const isForeignDiff = rCur !== baseCur && Math.abs(fallbackRate - 1) > 0.15;
    const rate = rCur === baseCur
      ? 1
      : (explicitRate > 0 && baseCur === "TWD" && !(isForeignDiff && Math.abs(explicitRate - 1) < 0.0001 && res.rateSource !== "custom") ? explicitRate : fallbackRate);
    reservationsTotal += roundBase(cost * rate);
    reservationsCount += 1;
    trackKey(rCode, res.title, resDate);
  });

  const budget = Number(trip.budget) || 0;
  const manualExpenseTotal = roundBase(expensesTotal);
  const linkedBookingsTotal = roundBase(ticketsTotal + hotelsTotal + activitiesTotal + reservationsTotal);
  const linkedBookingsCount = ticketsCount + hotelsCount + activitiesCount + reservationsCount;
  const totalSpent = roundBase(manualExpenseTotal + linkedBookingsTotal);

  return {
    channel,
    budget,
    baseCurrency: baseCur,
    expenseCount: expenses.length,
    linkedBookingsCount,
    totalItemCount: expenses.length + linkedBookingsCount,
    manualExpenseTotal,
    linkedBookingsTotal,
    totalSpent,
    totalExpenseTWD: totalSpent,
    remainingBudget: budget > 0 ? roundBase(budget - totalSpent) : null,
    breakdown: {
      expenses: manualExpenseTotal,
      tickets: roundBase(ticketsTotal),
      hotels: roundBase(hotelsTotal),
      activities: roundBase(activitiesTotal),
      reservations: roundBase(reservationsTotal),
    },
    note: "Includes manual expenses + scoped tickets/hotels/activities/reservations (cancelled excluded). Do not duplicate bookings via add_expense.",
  };
}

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
const MCP_SERVER_INSTRUCTIONS = [
  "Light Trip Plan MCP Rules:",
  "1. Read first: call list_channels -> get_trip_summary -> get_day_plan before editing so you have exact IDs and trip startDate.",
  "2. Daily timeline SSOT is `places`: prefer `add_place` (pass `date: YYYY-MM-DD` and `time: HH:mm` for auto chronological sorting) or `patch_item(type: 'places')` / `reorder_day_places`.",
  "3. `activities` automatically syncs to `places` on write/update/delete; never duplicate the same stop in both `add_activity` and `add_place`.",
  "4. Never write embedded `places` inside `days`.",
  "5. For a new trip channel, prefer owner-prefixed naming `<ownerSlug>-<tripSlug>` (e.g. `imhahac-osaka-2027`) to avoid cross-user collisions, and first call `patch_item(type: 'trips', item: { id: 'default', title, startDate, endDate })` before adding stops.",
  "6. `get_budget_summary` automatically aggregates scoped `tickets`, `hotels`, `activities`, `reservations`, AND `expenses` (converted to `baseCurrency`, excluding cancelled items). Use `add_expense` ONLY for day-to-day spending not already priced in tickets/hotels/activities.",
].join("\n");

function parseHHmmMinutes(timeStr) {
  const m = String(timeStr || "").trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

function calcDayIndexFromTripStart(tripStart, dateStr) {
  const s = String(tripStart || "").slice(0, 10);
  const d = String(dateStr || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const d1 = new Date(`${s}T00:00:00Z`);
  const d2 = new Date(`${d}T00:00:00Z`);
  if (Number.isNaN(d1.getTime()) || Number.isNaN(d2.getTime())) return null;
  const diff = Math.round((d2 - d1) / 86400000);
  return diff >= 0 ? diff : null;
}

function calcDateFromTripStart(tripStart, dayIndex) {
  const s = String(tripStart || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !Number.isInteger(dayIndex) || dayIndex < 0) return "";
  const dt = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return "";
  dt.setUTCDate(dt.getUTCDate() + dayIndex);
  return dt.toISOString().slice(0, 10);
}

function insertDayPlaceChronologically(existingDayPlaces, newPlace) {
  const sorted = [...(existingDayPlaces || [])].sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));
  const newMin = parseHHmmMinutes(newPlace?.time);
  if (newMin === null) {
    return [...sorted, newPlace].map((pl, idx) => ({ ...pl, orderIndex: idx }));
  }
  let insertAt = sorted.length;
  for (let i = 0; i < sorted.length; i++) {
    const curMin = parseHHmmMinutes(sorted[i]?.time);
    if (curMin !== null && newMin < curMin) {
      insertAt = i;
      break;
    }
  }
  const next = [...sorted.slice(0, insertAt), newPlace, ...sorted.slice(insertAt)];
  return next.map((pl, idx) => ({ ...pl, orderIndex: idx }));
}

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
          return plDate === date || (targetDayIndex !== null && Number(pl?.dayIndex) === targetDayIndex);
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
    if (["get_trip_summary", "get_day_plan", "list_bookings", "get_budget_summary", "get_packing_and_todos", "list_journals", "get_trip_health"].includes(toolName)) {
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
            const dateMatch = plDate === date || (targetDayIndex !== null && Number(pl?.dayIndex) === targetDayIndex);
            return dateMatch && matchesMemberPerspective(pl, memberFilter);
          })
          .sort((a, b) => (Number(a?.orderIndex) || 0) - (Number(b?.orderIndex) || 0));
        const missingCoordPlaceIds = places
          .filter((pl) => String(pl?.status || "").toLowerCase() !== "cancelled" && !/^(已取消|取消|\[已取消\]|cancelled\b)/i.test(String(pl?.name || "").trim()) && !parseStrictCoord(pl?.lat, pl?.lng))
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
    if (["add_activity", "add_hotel", "add_todo", "add_place", "batch_upsert_places", "reorder_day_places", "add_expense", "add_journal", "patch_item"].includes(toolName)) {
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
      } else if (toolName === "add_place") {
        const cleanName = String(args.name || "").trim();
        if (!cleanName) {
          return { status: 200, body: rpcErr(id, -32602, "add_place 需要非空 name") };
        }
        const state = await readChannel(channel);
        const tripStart = String(state?.payload?.trip?.startDate || "").slice(0, 10);
        const cleanDate = String(args.date || args.sourceDate || "").slice(0, 10);
        let dayIndex = Number.isInteger(Number(args.dayIndex)) && args.dayIndex !== undefined && args.dayIndex !== null && args.dayIndex !== ""
          ? Number(args.dayIndex)
          : null;
        if (cleanDate) {
          const fromDate = calcDayIndexFromTripStart(tripStart, cleanDate);
          if (fromDate !== null) dayIndex = fromDate;
        }
        if (!Number.isInteger(dayIndex) || dayIndex < 0) {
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
          .filter((pl) => Number(pl?.dayIndex) === dayIndex);
        const normCleanName = cleanName.toLowerCase();
        const dupExisting = existingDayPlaces.find((pl) => String(pl?.name || "").trim().toLowerCase() === normCleanName) || null;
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
          const cleanDate = String(rawPl.date || rawPl.sourceDate || existing?.sourceDate || "").slice(0, 10);
          let dayIndex = rawPl.dayIndex !== undefined && rawPl.dayIndex !== null && rawPl.dayIndex !== "" && Number.isInteger(Number(rawPl.dayIndex))
            ? Number(rawPl.dayIndex)
            : (existing?.dayIndex !== undefined ? Number(existing.dayIndex) : null);
          if (cleanDate && /^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
            const fromDate = calcDayIndexFromTripStart(tripStart, cleanDate);
            if (fromDate !== null) dayIndex = fromDate;
          }
          if (!Number.isInteger(dayIndex) || dayIndex < 0) {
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
          if (!upsertedByDay.has(dayIndex)) upsertedByDay.set(dayIndex, []);
          upsertedByDay.get(dayIndex).push({ item: itemObj, hasExplicitOrder: rawPl.orderIndex !== undefined && Number.isInteger(Number(rawPl.orderIndex)) });
        }

        const mergedBatch = [];
        for (const dayIndex of touchedDays) {
          const dayIncoming = upsertedByDay.get(dayIndex) || [];
          const incomingIds = new Set(dayIncoming.map((x) => String(x.item.id)));
          const untouched = existingAll.filter((pl) => Number(pl?.dayIndex) === dayIndex && !incomingIds.has(String(pl.id)));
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
        const state = await readChannel(channel);
        const baseCurrency = String(state?.payload?.trip?.baseCurrency || "TWD").toUpperCase();
        const fromToTwd = MCP_FALLBACK_RATES_TO_TWD[currency] || 1;
        const baseToTwd = MCP_FALLBACK_RATES_TO_TWD[baseCurrency] || 1;
        const rateToTripBase = currency === baseCurrency ? 1 : fromToTwd / baseToTwd;
        const rawBase = amount * rateToTripBase;
        const baseAmount = MCP_DECIMAL_CURRENCIES.has(baseCurrency)
          ? Math.round(rawBase * 100) / 100
          : Math.round(rawBase);
        const shares = computeBalancedEqualShares(baseAmount, participants, baseCurrency);
        const expRand = crypto.randomUUID().slice(0, 6);
        payload = {
          expenses: [
            {
              id: `exp_mcp_${Date.now()}_${expRand}`,
              title: String(args.title).trim().slice(0, 120),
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
              date: /^\d{4}-\d{2}-\d{2}$/.test(String(args.date || "")) ? String(args.date) : new Date().toISOString().slice(0, 10),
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
          } else if (
            normalizedItem.dayIndex !== undefined &&
            normalizedItem.dayIndex !== null &&
            normalizedItem.dayIndex !== "" &&
            Number.isInteger(Number(normalizedItem.dayIndex))
          ) {
            const derivedDate = calcDateFromTripStart(tripStart, Number(normalizedItem.dayIndex));
            if (derivedDate) {
              normalizedItem = { ...normalizedItem, sourceDate: derivedDate };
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
