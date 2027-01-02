/**
 * openapiSpec.js
 * OpenAPI 3.0 規格定義與標準匯出格式（CSV / GPX / ICS）產生器
 */

import { escapeCsvCell, escapeXml, escapeIcs } from "./sharedUtils.js";

function buildCsvExport(payload = {}) {
  const expenses = Array.isArray(payload.expenses) ? payload.expenses : [];
  const header = ["id", "date", "title", "category", "amount", "currency", "baseAmount", "baseCurrency", "paidBy", "settled"];
  const rows = [header.map(escapeCsvCell).join(",")];
  for (const e of expenses) {
    rows.push([
      e.id, e.date || "", e.title || "", e.category || "",
      e.amount ?? "", e.currency || "", e.baseAmount ?? "", e.baseCurrency || "",
      e.paidBy || "", e.settled ? "true" : "false",
    ].map(escapeCsvCell).join(","));
  }
  return `\uFEFF${rows.join("\r\n")}`;
}

function buildGpxExport(payload = {}, channel = "default") {
  const pts = [
    ...(Array.isArray(payload.places) ? payload.places : []),
    ...(Array.isArray(payload.activities) ? payload.activities : []),
    ...(Array.isArray(payload.hotels) ? payload.hotels : []),
  ].filter((p) => {
    if (!p || p.lat === null || p.lat === undefined || p.lng === null || p.lng === undefined) return false;
    if (typeof p.lat === "string" && p.lat.trim() === "") return false;
    if (typeof p.lng === "string" && p.lng.trim() === "") return false;
    if (typeof p.lat === "boolean" || typeof p.lng === "boolean") return false;
    const lat = Number(p.lat);
    const lng = Number(p.lng);
    return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001);
  });

  const wpts = pts.map((p) =>
    `  <wpt lat="${Number(p.lat).toFixed(6)}" lon="${Number(p.lng).toFixed(6)}"><name>${escapeXml(p.name || p.title || "Waypoint")}</name></wpt>`
  ).join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="LightTripPlan-Worker">\n  <metadata><name>${escapeXml(payload.trip?.title || channel)}</name></metadata>\n${wpts}\n</gpx>`;
}

function buildIcsExport(payload = {}, channel = "default") {
  const nowStamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//LightTripPlan//Worker Export//EN",
    `X-WR-CALNAME:${escapeIcs(payload.trip?.title || channel)}`,
  ];
  const pushEvent = (uid, dateStr, summary, desc = "") => {
    if (!dateStr) return;
    const clean = String(dateStr).slice(0, 10).replace(/-/g, "");
    if (!/^\d{8}$/.test(clean)) return;
    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${escapeIcs(uid)}@light-trip-plan`);
    lines.push(`DTSTAMP:${nowStamp}`);
    lines.push(`DTSTART;VALUE=DATE:${clean}`);
    lines.push(`DTEND;VALUE=DATE:${clean}`);
    lines.push(`SUMMARY:${escapeIcs(summary)}`);
    if (desc) lines.push(`DESCRIPTION:${escapeIcs(desc)}`);
    lines.push("END:VEVENT");
  };
  (payload.activities || []).forEach((a, i) => pushEvent(`act_${a.id || i}`, a.startDate || a.date, a.title || a.name || "Activity", a.notes || ""));
  (payload.reservations || []).forEach((r, i) => pushEvent(`res_${r.id || i}`, r.startDate || r.flightDetails?.departureTime || r.accommodationDetails?.checkInDate, r.title || "Reservation", r.confirmationCode ? `Code: ${r.confirmationCode}` : ""));
  (payload.todos || []).forEach((td, i) => pushEvent(`todo_${td.id || i}`, td.dueDate, `Todo: ${td.title || ""}`, ""));
  lines.push("END:VCALENDAR");
  return lines.join("\r\n");
}

function buildOpenApiSpec(origin) {
  const errRef = { $ref: "#/components/schemas/ApiError" };
  const stdErrors = {
    400: { description: "Bad Request", content: { "application/json": { schema: errRef } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: errRef } } },
    403: { description: "Forbidden", content: { "application/json": { schema: errRef } } },
    429: {
      description: "Rate Limited",
      headers: { "Retry-After": { $ref: "#/components/headers/Retry-After" } },
      content: { "application/json": { schema: errRef } },
    },
  };

  return {
    openapi: "3.1.0",
    info: {
      title: "Light Trip Plan Worker API",
      version: "0.5.1",
      description: "Cloudflare Full-Stack Multi-Tenant & Realtime Travel API (D1 Item-Row CAS + KV + R2 50MB/ch HMAC + AI Gateway/Workers AI + AI Search + Native Rate Limiters + Workflows + Analytics Engine + Durable Objects TripRoomDO + Google RS256/Magic Link Auth & RBAC + Streamable HTTP MCP 2025-06-18: 21 Tools w/ Annotations, Resources & Prompts + X-Request-Id & ETag/304).",
    },
    servers: [{ url: origin }],
    tags: [
      { name: "System", description: "Health, diagnostics, OpenAPI specification & telemetry" },
      { name: "Trips & Sync", description: "Channel ingestion, delta ops, compaction & exports" },
      { name: "MCP", description: "Model Context Protocol Streamable HTTP server (2025-06-18)" },
      { name: "Auth & RBAC", description: "Multi-tenant authentication, invites, sub-keys & members" },
      { name: "AI & Maps", description: "Workers AI assistants, R2 RAG search & Google Maps proxy" },
      { name: "Media & Realtime", description: "R2 signed media & Durable Objects WebSocket sync" },
      { name: "Sharing", description: "Live read-only sharing & public trip recap links" },
    ],
    components: {
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer" },
        apiKeyAuth: { type: "apiKey", in: "header", name: "X-API-Key" },
        cookieAuth: { type: "apiKey", in: "cookie", name: "ltp_session" },
      },
      headers: {
        "X-Request-Id": {
          description: "Correlation ID echoed from request or auto-generated (req_<hex>).",
          schema: { type: "string" },
        },
        ETag: {
          description: "Weak ETag representing the current channel/format revision for conditional GET.",
          schema: { type: "string" },
        },
        "Retry-After": {
          description: "Seconds to wait before retrying after HTTP 429.",
          schema: { type: "integer" },
        },
        "MCP-Protocol-Version": {
          description: "Negotiated MCP protocol version (2025-06-18, 2025-03-26, or 2024-11-05).",
          schema: { type: "string" },
        },
      },
      schemas: {
        ApiError: {
          type: "object",
          required: ["error", "code", "requestId"],
          properties: {
            error: { type: "string", description: "Human-readable error message" },
            code: { type: "string", description: "Machine-readable error code (e.g. UNAUTHORIZED, RATE_LIMITED)" },
            requestId: { type: "string", description: "Request correlation ID" },
          },
        },
        HealthStatus: {
          type: "object",
          properties: {
            ok: { type: "boolean" },
            service: { type: "string" },
            version: { type: "string" },
            storageEngine: { type: "string", enum: ["d1-hybrid", "kv"] },
            mcpEnabled: { type: "boolean" },
            mcpProtocolVersions: { type: "array", items: { type: "string" } },
            mcpToolsCount: { type: "integer" },
            mcpResourcesEnabled: { type: "boolean" },
            mcpPromptsEnabled: { type: "boolean" },
            openapiUrl: { type: "string" },
            ts: { type: "string", format: "date-time" },
          },
        },
        SubKeySummary: {
          type: "object",
          properties: {
            id: { type: "string" },
            label: { type: "string" },
            tokenMask: { type: "string" },
            permissions: { type: "array", items: { type: "string", enum: ["read", "write", "delete"] } },
            allowedChannels: { type: "array", items: { type: "string" } },
            createdAt: { type: "string", format: "date-time" },
            expiresAt: { type: ["string", "null"], format: "date-time" },
            isExpired: { type: "boolean" },
          },
        },
        PlaceItem: {
          type: "object",
          required: ["id", "name"],
          properties: {
            id: { type: "string" },
            name: { type: "string" },
            dayIndex: { type: "integer", minimum: 0 },
            orderIndex: { type: "integer", minimum: 0 },
            sourceDate: { type: "string", format: "date" },
            time: { type: "string", example: "09:30" },
            durationMin: { type: "integer" },
            address: { type: "string" },
            lat: { type: ["number", "null"] },
            lng: { type: ["number", "null"] },
            category: { type: "string", enum: ["attraction", "food", "transport", "lodging", "shopping", "other"] },
            status: { type: "string", enum: ["active", "cancelled"] },
            members: { type: "array", items: { type: "string" } },
            googleMapsUri: { type: "string", format: "uri" },
          },
        },
        ExpenseItem: {
          type: "object",
          required: ["id", "title", "amount"],
          properties: {
            id: { type: "string" },
            title: { type: "string" },
            amount: { type: "number" },
            currency: { type: "string", example: "JPY" },
            baseAmount: { type: "number" },
            baseCurrency: { type: "string", example: "TWD" },
            category: { type: "string", enum: ["food", "transport", "lodging", "ticket", "shopping", "other"] },
            paidBy: { type: "string" },
            participants: { type: "array", items: { type: "string" } },
            date: { type: "string", format: "date" },
            settled: { type: "boolean" },
          },
        },
        IngestReadResponse: {
          type: "object",
          properties: {
            success: { type: "boolean" },
            channel: { type: "string" },
            revision: { type: "integer" },
            updatedAt: { type: ["string", "null"], format: "date-time" },
            hasUpdate: { type: "boolean" },
            data: { type: ["object", "null"] },
            tombstones: { type: "array", items: { type: "object" } },
          },
        },
        McpRpcRequest: {
          type: "object",
          required: ["jsonrpc", "method"],
          properties: {
            jsonrpc: { type: "string", const: "2.0" },
            id: { type: ["string", "integer", "null"] },
            method: { type: "string", example: "tools/list" },
            params: { type: "object" },
          },
        },
        McpRpcResponse: {
          type: "object",
          required: ["jsonrpc"],
          properties: {
            jsonrpc: { type: "string", const: "2.0" },
            id: { type: ["string", "integer", "null"] },
            result: { type: "object" },
            error: { type: "object" },
          },
        },
      },
    },
    security: [{ bearerAuth: [] }, { apiKeyAuth: [] }, { cookieAuth: [] }],
    paths: {
      "/api/v1/health": {
        get: {
          tags: ["System"],
          summary: "Health check, binding status & MCP capability discovery (public)",
          security: [],
          responses: {
            200: { description: "OK", content: { "application/json": { schema: { $ref: "#/components/schemas/HealthStatus" } } } },
          },
        },
      },
      "/api/v1/openapi.json": {
        get: {
          tags: ["System"],
          summary: "OpenAPI 3.1 specification (supports ETag / 304)",
          security: [],
          responses: {
            200: { description: "OpenAPI JSON", headers: { ETag: { $ref: "#/components/headers/ETag" } } },
            304: { description: "Not Modified" },
          },
        },
      },
      "/api/v1/whoami": {
        get: {
          tags: ["Auth & RBAC"],
          summary: "Inspect current Master Token or Sub-Key permissions",
          responses: { 200: { description: "Current identity" }, 401: stdErrors[401] },
        },
      },
      "/api/v1/channels": {
        get: {
          tags: ["Trips & Sync"],
          summary: "List active sync channels accessible to caller, excluding _-prefixed system channels",
          responses: { 200: { description: "Channels list" }, 401: stdErrors[401], 403: stdErrors[403] },
        },
      },
      "/api/v1/ingest": {
        get: {
          tags: ["Trips & Sync"],
          summary: "Read channel data (supports sinceRevision, summaryOnly, type, date, _global, ETag / 304)",
          parameters: [
            { name: "channel", in: "query", schema: { type: "string" } },
            { name: "sinceRevision", in: "query", schema: { type: "integer" } },
            { name: "summaryOnly", in: "query", schema: { type: "boolean" } },
            { name: "type", in: "query", schema: { type: "string" } },
            { name: "date", in: "query", schema: { type: "string", format: "date" } },
            { name: "If-None-Match", in: "header", schema: { type: "string" } },
          ],
          responses: {
            200: {
              description: "Channel payload",
              headers: { ETag: { $ref: "#/components/headers/ETag" }, "X-Request-Id": { $ref: "#/components/headers/X-Request-Id" } },
              content: { "application/json": { schema: { $ref: "#/components/schemas/IngestReadResponse" } } },
            },
            304: { description: "Not Modified" },
            ...stdErrors,
          },
        },
        post: {
          tags: ["Trips & Sync"],
          summary: "Append/merge items into channel (max 900KB UTF-8; supports X-Idempotency-Key, If-Match, dryRun, createSnapshot)",
          responses: { 200: { description: "Write result" }, 409: { description: "Revision Conflict", content: { "application/json": { schema: errRef } } }, ...stdErrors },
        },
        put: { tags: ["Trips & Sync"], summary: "Replace full channel snapshot (max 900KB UTF-8)", responses: { 200: { description: "Replaced" }, ...stdErrors } },
        patch: { tags: ["Trips & Sync"], summary: "Partially update existing items by id", responses: { 200: { description: "Patched" }, ...stdErrors } },
        delete: { tags: ["Trips & Sync"], summary: "Delete a single item (?type=&id=) or clear channel (requires delete permission)", responses: { 200: { description: "Deleted" }, ...stdErrors } },
      },
      "/api/v1/ingest/compact": { post: { tags: ["Trips & Sync"], summary: "Manually compact channel inbox into single snapshot" } },
      "/api/v1/export": {
        get: {
          tags: ["Trips & Sync"],
          summary: "Export channel directly as ics, gpx, csv, or json (supports ETag / 304)",
          parameters: [
            { name: "channel", in: "query", schema: { type: "string" } },
            { name: "format", in: "query", schema: { type: "string", enum: ["json", "csv", "gpx", "ics"] } },
          ],
          responses: {
            200: { description: "Exported file", headers: { ETag: { $ref: "#/components/headers/ETag" } } },
            304: { description: "Not Modified" },
            ...stdErrors,
          },
        },
      },
      "/api/v1/keys": {
        get: { tags: ["Auth & RBAC"], summary: "List sub-keys (Master Admin only)", responses: { 200: { description: "Sub-keys", content: { "application/json": { schema: { type: "object", properties: { success: { type: "boolean" }, keys: { type: "array", items: { $ref: "#/components/schemas/SubKeySummary" } } } } } } }, ...stdErrors } },
        post: { tags: ["Auth & RBAC"], summary: "Issue scoped sub-key (Master Admin only)" },
        delete: { tags: ["Auth & RBAC"], summary: "Revoke sub-key by ?id= (Master Admin only)" },
      },
      "/api/v1/media": {
        post: { tags: ["Media & Realtime"], summary: "Upload image/PDF/GPX to R2 (max 10MB) and return 24h HMAC signed URL" },
      },
      "/api/v1/media/sign-batch": {
        post: { tags: ["Media & Realtime"], summary: "Batch re-sign up to 50 R2 media IDs in 1 SQL query with channel RBAC isolation" },
      },
      "/api/v1/media/{id}": {
        get: { tags: ["Media & Realtime"], summary: "Stream R2 media via 24h HMAC signature or Bearer token (supports ETag / 304 Not Modified)" },
        delete: { tags: ["Media & Realtime"], summary: "Delete R2 media object and D1 index row (requires delete permission)" },
      },
      "/api/v1/ai/parse-receipt": {
        post: { tags: ["AI & Maps"], summary: "Workers AI vision receipt parser (default 50/day D1 quota guard)" },
      },
      "/api/v1/ai/parse-booking": {
        post: { tags: ["AI & Maps"], summary: "Workers AI booking/confirmation text extractor (default 50/day D1 quota guard)" },
      },
      "/api/v1/ai/extract-places": {
        post: { tags: ["AI & Maps"], summary: "Workers AI batch place extractor from article text, public URL, or up to 3 compressed screenshots (Gemma 4 Vision + SSRF guard)" },
      },
      "/api/v1/ai/chat": {
        post: { tags: ["AI & Maps"], summary: "Workers AI travel assistant returning structured Apply/Discard proposals (optional includeDocs RAG via AI Search)" },
      },
      "/api/v1/ai/search": {
        post: { tags: ["AI & Maps"], summary: "Semantic search over channel-isolated R2 PDFs and journal docs via Cloudflare AI Search (folder=media/<ch>/)" },
      },
      "/api/v1/notify/test": {
        post: { tags: ["System"], summary: "Preview (?dryRun=true) or dispatch daily LINE + Resend digest (supports ?async=true via DailyDigestWorkflow, Master Admin only)" },
      },
      "/api/v1/workflows/digest/{id}": {
        get: { tags: ["System"], summary: "Inspect DailyDigestWorkflow execution status (Master Admin only)" },
      },
      "/api/v1/realtime/ticket": {
        post: { tags: ["Media & Realtime"], summary: "Issue 60s single-use WebSocket ticket for TripRoomDO" },
      },
      "/api/v1/realtime/viewer-ticket": {
        get: { tags: ["Media & Realtime"], summary: "Issue 60s single-use read-only viewer WebSocket ticket via ?liveToken=", security: [] },
      },
      "/api/v1/realtime": {
        get: { tags: ["Media & Realtime"], summary: "Upgrade to Durable Objects Hibernatable WebSocket (?ticket=wst_...)" },
      },
      "/api/v1/trips/{channel}/ops": {
        get: {
          tags: ["Trips & Sync"],
          summary: "Read normalized item-row trip data (supports ?sinceRevision= and ETag / 304; lazy-migrates legacy channels)",
          responses: {
            200: { description: "Item ops list", headers: { ETag: { $ref: "#/components/headers/ETag" } } },
            304: { description: "Not Modified" },
            ...stdErrors,
          },
        },
        patch: { tags: ["Trips & Sync"], summary: "Item-level optimistic CAS upsert/delete for 20+ concurrent editors (requires owner/editor RBAC)" },
      },
      "/api/v1/trips/{channel}/live-share": {
        post: { tags: ["Sharing"], summary: "Create or revoke read-only live-share token for a trip channel" },
      },
      "/api/v1/trips/{channel}/recap": {
        post: { tags: ["Sharing"], summary: "Create strict-whitelist public trip recap link (Owner/Admin only; channel-scoped image/* IDOR guard)" },
      },
      "/api/v1/trips/{channel}/recap/{token}": {
        delete: { tags: ["Sharing"], summary: "Immediately revoke a public trip recap link (subsequent GET returns 410 Gone)" },
      },
      "/api/v1/recap/{token}": {
        get: { tags: ["Sharing"], summary: "Public read-only sanitized trip recap with dynamically re-signed whitelisted image URLs (strips all PII/PDF/finance)", security: [] },
      },
      "/api/v1/trips/{channel}/live-ops": {
        get: { tags: ["Sharing"], summary: "Read live trip items via ?liveToken= with server-side price/budget stripping", security: [] },
      },
      "/api/v1/trips/{channel}/members": {
        get: { tags: ["Auth & RBAC"], summary: "List trip members and RBAC roles (owner/editor/viewer)" },
        post: { tags: ["Auth & RBAC"], summary: "Add or update a trip member role (owner/Admin only)" },
        delete: { tags: ["Auth & RBAC"], summary: "Remove a trip member (owner/Admin only)" },
      },
      "/api/v1/auth/google": {
        post: { tags: ["Auth & RBAC"], summary: "Verify Google RS256 ID token (+ inviteCode on first login) and set First-Party ltp_session cookie", security: [] },
      },
      "/api/v1/auth/magic-link": {
        post: { tags: ["Auth & RBAC"], summary: "Send 15m single-use Resend magic link (Turnstile + 2 emails/15m rate limit)", security: [] },
      },
      "/api/v1/auth/magic-link/verify": {
        post: { tags: ["Auth & RBAC"], summary: "Atomically consume single-use magic link token and set First-Party ltp_session cookie", security: [] },
      },
      "/api/v1/auth/me": {
        get: { tags: ["Auth & RBAC"], summary: "Inspect current multi-tenant session user", security: [] },
      },
      "/api/v1/auth/logout": {
        post: { tags: ["Auth & RBAC"], summary: "Increment users.token_version, revoke refresh family, and clear auth cookies", security: [] },
      },
      "/api/v1/auth/refresh": {
        post: { tags: ["Auth & RBAC"], summary: "Rotate revocable D1 refresh token (15s multi-tab grace window) and issue fresh 30m Access JWT", security: [] },
      },
      "/api/v1/auth/account": {
        delete: { tags: ["Auth & RBAC"], summary: "GDPR self-service account erasure (transfers co-owned trips, cascade-clears solo D1+R2)" },
      },
      "/api/v1/invites": {
        get: { tags: ["Auth & RBAC"], summary: "List invite codes (Master Admin / Owner)" },
        post: { tags: ["Auth & RBAC"], summary: "Create invite code with maxUses and expiry" },
        delete: { tags: ["Auth & RBAC"], summary: "Revoke invite code" },
      },
      "/api/v1/trips/{channel}/invite-link": {
        post: { tags: ["Auth & RBAC"], summary: "Generate trip-bound one-click collaboration invite link (owner/Admin)" },
      },
      "/api/v1/invites/accept": {
        post: { tags: ["Auth & RBAC"], summary: "Redeem a trip invite code as authenticated user and join trip_members" },
      },
      "/api/v1/maps/quota": {
        get: { tags: ["AI & Maps"], summary: "Read current Google Maps proxy monthly/daily Fail-Closed SKU quota usage" },
      },
      "/api/v1/maps/places/search": {
        post: { tags: ["AI & Maps"], summary: "On-demand Google Places API (New) Pro text search (Edge Cache + D1 quota)" },
      },
      "/api/v1/maps/places/enrich": {
        post: { tags: ["AI & Maps"], summary: "On-demand Google Places API (New) Enterprise hours & rating enrichment" },
      },
      "/api/v1/maps/routes/transit": {
        post: { tags: ["AI & Maps"], summary: "On-demand Google Routes API Transit leg routing (lines, colors, fares)" },
      },
      "/api/v1/admin/quotas": {
        get: { tags: ["System"], summary: "Inspect global FinOps Maps & AI quota watermarks (Master Admin only)" },
      },
      "/api/v1/telemetry/client-error": {
        post: { tags: ["System"], summary: "Ingest PII-redacted client error telemetry into Analytics Engine", security: [] },
      },
      "/api/v1/templates": {
        get: { tags: ["Community"], summary: "List public anonymized route templates (official + D1 community)", security: [] },
        post: { tags: ["Community"], summary: "Publish an anonymized public route template to D1 (auth required)" },
      },
      "/api/v1/templates/{id}": {
        delete: { tags: ["Community"], summary: "Soft-delete a public template (author/admin only)" },
      },
      "/api/v1/templates/{id}/clone": {
        post: { tags: ["Community"], summary: "Increment clone_count for an active public community template", security: [] },
      },
      "/api/v1/trips/{channel}/webhooks": {
        get: { tags: ["Webhooks"], summary: "List channel outbound webhooks & unified LINE Messaging API targets (owner/admin only, secrets masked)" },
        post: { tags: ["Webhooks"], summary: "Register unified LINE Messaging API target (line://default or line://<U|C|R id>) or HTTPS Discord/JSON webhook with SSRF guard & HMAC-SHA256 (max 3/channel)" },
      },
      "/api/v1/trips/{channel}/webhooks/{id}": {
        delete: { tags: ["Webhooks"], summary: "Delete a channel outbound webhook (owner/admin only)" },
      },
      "/api/v1/trips/{channel}/webhooks/{id}/test": {
        post: { tags: ["Webhooks"], summary: "Send a signed test ping to a webhook endpoint (manual redirect guard)" },
      },
      "/api/v1/ai/parse-itinerary": {
        post: { tags: ["AI & Maps"], summary: "Parse multi-day text itinerary into structured JSON via Workers AI" },
      },
      "/api/v1/user/global": {
        get: { tags: ["Trips & Sync"], summary: "Read per-user isolated global items (collections, vacayLeaves, atlasBucket, journalEntries) + deletedItems" },
        patch: { tags: ["Trips & Sync"], summary: "Upsert/delete per-user isolated global items (max 64KB/item, max 80 ops, RBAC enforced)" },
      },
      "/mcp": {
        post: {
          tags: ["MCP"],
          summary: "Streamable HTTP MCP Server (2025-06-18 / 2025-03-26 / 2024-11-05 · 34 Tools w/ Annotations + Resources + Prompts)",
          requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/McpRpcRequest" } } } },
          responses: {
            200: {
              description: "JSON-RPC 2.0 response",
              headers: { "MCP-Protocol-Version": { $ref: "#/components/headers/MCP-Protocol-Version" } },
              content: { "application/json": { schema: { $ref: "#/components/schemas/McpRpcResponse" } } },
            },
            202: { description: "Notification accepted (no id)" },
            ...stdErrors,
          },
        },
        get: { tags: ["MCP"], summary: "Not allowed (use POST Streamable HTTP)", responses: { 405: { description: "Method Not Allowed" } } },
      },
    },
  };
}

/**
 * 讀取並依時序重播 Append-Only Inbox 事件（消除 KV 併發讀寫 Lost Update，支援 Tombstone 與手動 Compaction）
 */

export {
  buildCsvExport,
  buildGpxExport,
  buildIcsExport,
  buildOpenApiSpec,
};
