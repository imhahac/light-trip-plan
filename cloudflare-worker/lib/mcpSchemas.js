/**
 * mcpSchemas.js
 * MCP 2025-06-18 協定常數、21 項 Tools Schema + Annotations、5 Resources、4 Prompts 與系統規範
 */

export const MCP_SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
export const MCP_PROTOCOL_VERSION = MCP_SUPPORTED_PROTOCOL_VERSIONS[0];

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
    description: "Read cross-trip global items (collections, vacayLeaves, atlasBucket, journalEntries) from per-user isolated D1 user_global_items when bound, falling back to legacy _global channel.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "manage_collections",
    description: "Manage cross-trip Collections place library (list/add/update/delete) in per-user isolated D1 user_global_items when bound, falling back to legacy _global channel.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "add", "update", "delete"] },
        id: { type: "string", description: "Required for update/delete; optional for add" },
        name: { type: "string", description: "Place name (required for add)" },
        listName: { type: "string", description: "Collection list name (default '預設清單')" },
        category: { type: "string", enum: ["restaurant", "cafe", "attraction", "nature", "shopping", "hotel"] },
        status: { type: "string", enum: ["want", "visited"] },
        address: { type: "string" },
        lat: { type: "number", description: "Optional latitude ((0,0) ignored)" },
        lng: { type: "number", description: "Optional longitude ((0,0) ignored)" },
        rating: { type: "number", description: "Optional rating from 1 to 5" },
        notes: { type: "string" },
        googleMapsUri: { type: "string", description: "Optional Google Maps URI (https://maps.google.com, www.google.com/maps, or maps.app.goo.gl only)" },
        filterListName: { type: "string", description: "Optional listName filter for action='list'" },
        filterStatus: { type: "string", enum: ["want", "visited"], description: "Optional status filter for action='list'" },
      },
      required: ["action"],
    },
  },
  {
    name: "manage_vacay_leaves",
    description: "Manage cross-trip annual/comp/half-day leave records (list/add/delete) in per-user isolated D1 user_global_items when bound, falling back to legacy _global channel.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "add", "delete"] },
        id: { type: "string", description: "Required for delete; optional for add" },
        year: { type: "integer", description: "Leave year (auto-derived from startDate if omitted)" },
        title: { type: "string", description: "Leave title (e.g. '東京連假請假')" },
        startDate: { type: "string", description: "YYYY-MM-DD (required for add)" },
        endDate: { type: "string", description: "YYYY-MM-DD (defaults to startDate)" },
        daysUsed: { type: "number", description: "Days consumed (defaults to 0.5 for half, 1 otherwise)" },
        leaveType: { type: "string", enum: ["annual", "comp", "half"] },
        halfDay: { type: "string", enum: ["none", "am", "pm"] },
        linkedTripId: { type: "string", description: "Optional linked trip ID" },
        filterYear: { type: "integer", description: "Optional year filter for action='list'" },
      },
      required: ["action"],
    },
  },
  {
    name: "manage_atlas_bucket",
    description: "Manage cross-trip Atlas world footprint / bucket list countries (list/upsert/delete) in per-user isolated D1 user_global_items when bound, falling back to legacy _global channel.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "upsert", "delete"] },
        countryCode: { type: "string", description: "2-letter ISO country code e.g. JP, KR, FR (required for upsert/delete)" },
        name: { type: "string", description: "Optional display name" },
        status: { type: "string", enum: ["bucket", "visited", "excluded"] },
        filterStatus: { type: "string", enum: ["bucket", "visited", "excluded"], description: "Optional status filter for action='list'" },
      },
      required: ["action"],
    },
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
        priority: { type: "string", enum: ["low", "medium", "high", "urgent"] },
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
    description: "List travel journal entries (journalEntries) for a trip channel, per-user global store, or both (deduplicated). Requires read permission.",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string", description: "Required when scope is 'channel' or 'all'" },
        scope: { type: "string", enum: ["channel", "global", "all"], description: "Default 'channel'" },
      },
      required: [],
    },
  },
  {
    name: "add_journal",
    description: "Create a travel journal entry (journalEntries) in a trip channel with instant WebSocket sync (requires write permission). Optionally accepts photos and mirrors to per-user global store.",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        date: { type: "string", description: "YYYY-MM-DD" },
        title: { type: "string", description: "Journal entry title" },
        mood: { type: "string", enum: ["amazing", "happy", "foodie", "tired", "rainy"] },
        bodyMarkdown: { type: "string", description: "Journal body text / markdown" },
        photos: {
          type: "array",
          maxItems: 20,
          items: {
            type: "object",
            properties: {
              r2Id: { type: "string", description: "R2 media ID" },
              url: { type: "string", description: "HTTPS photo URL" },
              caption: { type: "string", description: "Optional caption" },
            },
          },
          description: "Optional photos (max 20); each item must contain r2Id or an https:// url.",
        },
        syncToGlobal: { type: "boolean", description: "If true, also mirror this journal entry to per-user D1 user_global_items (default false)." },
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
              linkedReservationIds: { type: "array", items: { type: "string" } },
              linkedMediaIds: { type: "array", items: { type: "string" } },
              isLocked: { type: "boolean" },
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
  {
    name: "share_meeting_point",
    description: "Pin a temporary meeting point (default TTL 4 hours) for group members with strict coordinate validation.",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        label: { type: "string", description: "Short meeting spot label" },
        lat: { type: "number" },
        lng: { type: "number" },
        note: { type: "string" },
        createdBy: { type: "string" },
        ttlHours: { type: "number", description: "1 to 24 hours, default 4" },
      },
      required: ["channel", "label", "lat", "lng"],
    },
  },
  {
    name: "add_booking_reminder",
    description: "Add a pre-trip ticket/reservation booking countdown reminder todo with exact ISO bookingOpensAt timestamp.",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        title: { type: "string" },
        bookingOpensAt: { type: "string", description: "ISO 8601 UTC/offset timestamp when booking opens" },
        bookingRule: { type: "string", enum: ["jr_shinkansen", "restaurant_30d", "museum_14d", "custom"] },
        bookingUrl: { type: "string" },
      },
      required: ["channel", "title", "bookingOpensAt"],
    },
  },
  {
    name: "list_booking_countdowns",
    description: "List upcoming and opened booking countdown reminders sorted by bookingOpensAt.",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
      },
      required: ["channel"],
    },
  },
  {
    name: "manage_shopping_list",
    description: "List, add, toggle bought status, or remove items in the trip shopping & proxy-buying list.",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        action: { type: "string", enum: ["list", "add", "toggle", "delete"] },
        id: { type: "string" },
        name: { type: "string" },
        estimatedPrice: { type: "number" },
        currency: { type: "string" },
        quantity: { type: "number" },
        requestedBy: { type: "string" },
        taxFreeEligible: { type: "boolean" },
      },
      required: ["channel", "action"],
    },
  },
  {
    name: "vote_place",
    description: "Toggle an upvote or downvote reaction on a place in the trip channel.",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        placeId: { type: "string" },
        voter: { type: "string" },
        kind: { type: "string", enum: ["up", "down"] },
      },
      required: ["channel", "placeId"],
    },
  },
  {
    name: "add_place_comment",
    description: "Append a plain-text comment to a place card (capped at 50 comments per place).",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        placeId: { type: "string" },
        author: { type: "string" },
        text: { type: "string" },
      },
      required: ["channel", "placeId", "text"],
    },
  },
  {
    name: "import_text_itinerary",
    description: "Parse simple multi-day itinerary text (Day 1 / HH:mm Place) and append places to the trip channel.",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        text: { type: "string" },
      },
      required: ["channel", "text"],
    },
  },
  {
    name: "manage_prep_tasks",
    description: "List or add pre-trip preparation tasks with optional assignee and category.",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        action: { type: "string", enum: ["list", "add"] },
        title: { type: "string" },
        assignee: { type: "string" },
        category: { type: "string" },
        priority: { type: "string", enum: ["low", "medium", "high", "urgent"] },
      },
      required: ["channel", "action"],
    },
  },
  {
    name: "simulate_schedule_recovery",
    description: "Read-only simulation shifting unlocked places on a given dayIndex forward by delayMinutes and reporting collisions with locked stops.",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string" },
        dayIndex: { type: "number" },
        delayMinutes: { type: "number" },
      },
      required: ["channel", "dayIndex", "delayMinutes"],
    },
  },
  {
    name: "list_public_templates",
    description: "List built-in curated Asia/Japan public trip templates filtered by optional region or maxDays.",
    inputSchema: {
      type: "object",
      properties: {
        region: { type: "string" },
        maxDays: { type: "number" },
      },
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
  manage_collections: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  manage_vacay_leaves: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  manage_atlas_bucket: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  get_weather_forecast: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  search_trip_docs: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  get_packing_and_todos: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  list_journals: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  get_trip_health: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  list_booking_countdowns: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  share_meeting_point: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  add_booking_reminder: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  manage_shopping_list: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  vote_place: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  add_place_comment: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  import_text_itinerary: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  manage_prep_tasks: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  simulate_schedule_recovery: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  list_public_templates: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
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


export const MCP_SERVER_INSTRUCTIONS = [
  "Light Trip Plan MCP Rules:",
  "1. Read first: call list_channels -> get_trip_summary -> get_day_plan before editing so you have exact IDs and trip startDate.",
  "2. Daily timeline SSOT is `places`: prefer `add_place` (pass `date: YYYY-MM-DD` and `time: HH:mm` for auto chronological sorting) or `patch_item(type: 'places')` / `reorder_day_places`.",
  "3. `activities` automatically syncs to `places` on write/update/delete; never duplicate the same stop in both `add_activity` and `add_place`.",
  "4. Never write embedded `places` inside `days`.",
  "5. For a new trip channel, prefer owner-prefixed naming `<ownerSlug>-<tripSlug>` (e.g. `imhahac-osaka-2027`) to avoid cross-user collisions, and first call `patch_item(type: 'trips', item: { id: 'default', title, startDate, endDate })` before adding stops.",
  "6. `get_budget_summary` automatically aggregates scoped `tickets`, `hotels`, `activities`, `reservations`, AND `expenses` (converted to `baseCurrency`, excluding cancelled items). Use `add_expense` ONLY for day-to-day spending not already priced in tickets/hotels/activities.",
].join("\n");

