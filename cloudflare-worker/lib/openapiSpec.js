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
  return {
    openapi: "3.1.0",
    info: {
      title: "Light Trip Plan Worker API",
      version: "0.5.1",
      description: "Cloudflare Full-Stack Multi-Tenant & Realtime Travel API (D1 Item-Row CAS + KV + R2 50MB/ch HMAC + AI Gateway/Workers AI + AI Search + Native Rate Limiters + Workflows + Version Metadata + Analytics Engine + Durable Objects TripRoomDO + Google RS256/Magic Link Auth & RBAC + Streamable HTTP MCP 13 Tools + Dual Cron + Edge Cache).",
    },
    servers: [{ url: origin }],
    components: {
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer" },
        apiKeyAuth: { type: "apiKey", in: "header", name: "X-API-Key" },
        cookieAuth: { type: "apiKey", in: "cookie", name: "ltp_session" },
      },
    },
    security: [{ bearerAuth: [] }, { apiKeyAuth: [] }, { cookieAuth: [] }],
    paths: {
      "/api/v1/health": { get: { summary: "Health check & binding status (public)", security: [] } },
      "/api/v1/whoami": { get: { summary: "Inspect current Master Token or Sub-Key permissions" } },
      "/api/v1/channels": { get: { summary: "List active sync channels, excluding _-prefixed system channels (Master Admin only)" } },
      "/api/v1/ingest": {
        get: { summary: "Read channel data (supports sinceRevision, summaryOnly, type, date, _global)" },
        post: { summary: "Append/merge items into channel (max 900KB UTF-8; supports X-Idempotency-Key, If-Match, dryRun, createSnapshot)" },
        put: { summary: "Replace full channel snapshot (max 900KB UTF-8)" },
        patch: { summary: "Partially update existing items by id" },
        delete: { summary: "Delete a single item (?type=&id=) or clear channel (requires delete permission)" },
      },
      "/api/v1/ingest/compact": { post: { summary: "Manually compact channel inbox into single snapshot" } },
      "/api/v1/export": { get: { summary: "Export channel directly as ics, gpx, csv, or json" } },
      "/api/v1/keys": {
        get: { summary: "List sub-keys (Master Admin only)" },
        post: { summary: "Issue scoped sub-key (Master Admin only)" },
        delete: { summary: "Revoke sub-key by ?id= (Master Admin only)" },
      },
      "/api/v1/media": {
        post: { summary: "Upload image/PDF/GPX to R2 (max 10MB) and return 24h HMAC signed URL" },
      },
      "/api/v1/media/sign-batch": {
        post: { summary: "Batch re-sign up to 50 R2 media IDs in 1 SQL query with channel RBAC isolation" },
      },
      "/api/v1/media/{id}": {
        get: { summary: "Stream R2 media via 24h HMAC signature or Bearer token (supports ETag / 304 Not Modified)" },
        delete: { summary: "Delete R2 media object and D1 index row (requires delete permission)" },
      },
      "/api/v1/ai/parse-receipt": {
        post: { summary: "Workers AI vision receipt parser (default 50/day D1 quota guard)" },
      },
      "/api/v1/ai/parse-booking": {
        post: { summary: "Workers AI booking/confirmation text extractor (default 50/day D1 quota guard)" },
      },
      "/api/v1/ai/extract-places": {
        post: { summary: "Workers AI batch place extractor from article text, public URL, or up to 3 compressed screenshots (Gemma 4 Vision + SSRF guard)" },
      },
      "/api/v1/ai/chat": {
        post: { summary: "Workers AI travel assistant returning structured Apply/Discard proposals (optional includeDocs RAG via AI Search)" },
      },
      "/api/v1/ai/search": {
        post: { summary: "Semantic search over channel-isolated R2 PDFs and journal docs via Cloudflare AI Search (folder=media/<ch>/)" },
      },
      "/api/v1/notify/test": {
        post: { summary: "Preview (?dryRun=true) or dispatch daily LINE + Resend digest (supports ?async=true via DailyDigestWorkflow, Master Admin only)" },
      },
      "/api/v1/workflows/digest/{id}": {
        get: { summary: "Inspect DailyDigestWorkflow execution status (Master Admin only)" },
      },
      "/api/v1/realtime/ticket": {
        post: { summary: "Issue 60s single-use WebSocket ticket for TripRoomDO" },
      },
      "/api/v1/realtime/viewer-ticket": {
        get: { summary: "Issue 60s single-use read-only viewer WebSocket ticket via ?liveToken=", security: [] },
      },
      "/api/v1/realtime": {
        get: { summary: "Upgrade to Durable Objects Hibernatable WebSocket (?ticket=wst_...)" },
      },
      "/api/v1/trips/{channel}/ops": {
        get: { summary: "Read normalized item-row trip data (supports ?sinceRevision=; lazy-migrates legacy channels)" },
        patch: { summary: "Item-level optimistic CAS upsert/delete for 20+ concurrent editors (requires owner/editor RBAC)" },
      },
      "/api/v1/trips/{channel}/live-share": {
        post: { summary: "Create or revoke read-only live-share token for a trip channel" },
      },
      "/api/v1/trips/{channel}/recap": {
        post: { summary: "Create strict-whitelist public trip recap link (Owner/Admin only; channel-scoped image/* IDOR guard)" },
      },
      "/api/v1/trips/{channel}/recap/{token}": {
        delete: { summary: "Immediately revoke a public trip recap link (subsequent GET returns 410 Gone)" },
      },
      "/api/v1/recap/{token}": {
        get: { summary: "Public read-only sanitized trip recap with dynamically re-signed whitelisted image URLs (strips all PII/PDF/finance)", security: [] },
      },
      "/api/v1/trips/{channel}/live-ops": {
        get: { summary: "Read live trip items via ?liveToken= with server-side price/budget stripping", security: [] },
      },
      "/api/v1/trips/{channel}/members": {
        get: { summary: "List trip members and RBAC roles (owner/editor/viewer)" },
        post: { summary: "Add or update a trip member role (owner/Admin only)" },
        delete: { summary: "Remove a trip member (owner/Admin only)" },
      },
      "/api/v1/auth/google": {
        post: { summary: "Verify Google RS256 ID token (+ inviteCode on first login) and set First-Party ltp_session cookie", security: [] },
      },
      "/api/v1/auth/magic-link": {
        post: { summary: "Send 15m single-use Resend magic link (Turnstile + 2 emails/15m rate limit)", security: [] },
      },
      "/api/v1/auth/magic-link/verify": {
        post: { summary: "Atomically consume single-use magic link token and set First-Party ltp_session cookie", security: [] },
      },
      "/api/v1/auth/me": {
        get: { summary: "Inspect current multi-tenant session user", security: [] },
      },
      "/api/v1/auth/logout": {
        post: { summary: "Increment users.token_version, revoke refresh family, and clear auth cookies", security: [] },
      },
      "/api/v1/auth/refresh": {
        post: { summary: "Rotate revocable D1 refresh token (15s multi-tab grace window) and issue fresh 30m Access JWT", security: [] },
      },
      "/api/v1/auth/account": {
        delete: { summary: "GDPR self-service account erasure (transfers co-owned trips, cascade-clears solo D1+R2)" },
      },
      "/api/v1/invites": {
        get: { summary: "List invite codes (Master Admin / Owner)" },
        post: { summary: "Create invite code with maxUses and expiry" },
        delete: { summary: "Revoke invite code" },
      },
      "/api/v1/trips/{channel}/invite-link": {
        post: { summary: "Generate trip-bound one-click collaboration invite link (owner/Admin)" },
      },
      "/api/v1/invites/accept": {
        post: { summary: "Redeem a trip invite code as authenticated user and join trip_members" },
      },
      "/api/v1/maps/quota": {
        get: { summary: "Read current Google Maps proxy monthly/daily Fail-Closed SKU quota usage" },
      },
      "/api/v1/maps/places/search": {
        post: { summary: "On-demand Google Places API (New) Pro text search (Edge Cache + D1 quota)" },
      },
      "/api/v1/maps/places/enrich": {
        post: { summary: "On-demand Google Places API (New) Enterprise hours & rating enrichment" },
      },
      "/api/v1/maps/routes/transit": {
        post: { summary: "On-demand Google Routes API Transit leg routing (lines, colors, fares)" },
      },
      "/api/v1/admin/quotas": {
        get: { summary: "Inspect global FinOps Maps & AI quota watermarks (Master Admin only)" },
      },
      "/api/v1/telemetry/client-error": {
        post: { summary: "Ingest PII-redacted client error telemetry into Analytics Engine", security: [] },
      },
      "/api/v1/user/global": {
        get: { summary: "Read per-user isolated global items (collections, vacayLeaves, atlasBucket)" },
        patch: { summary: "Upsert/delete per-user isolated global items (max 64KB, RBAC enforced)" },
      },
      "/mcp": {
        post: { summary: "Streamable HTTP MCP Server (JSON-RPC 2.0, 19 travel tools, rate-limited & 512KB cap)" },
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
