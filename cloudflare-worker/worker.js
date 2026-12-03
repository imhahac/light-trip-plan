import { WorkflowEntrypoint } from "cloudflare:workers";
import { parseRawEmail, resolveEmailTargetChannel } from "./lib/mimeParser.js";
import { handleMcpRpc } from "./lib/mcpHandler.js";

/**
 * Cloudflare Worker for Reverse Ticket Manager (RTM)
 *
 * ── 功能一：航班 API 代理 (HTTPS + 參數安全編碼) ────────────────────────────
 * GET /?api=aviationstack&flight=CI101
 * GET /?api=airlabs&flight=CI101
 *
 * ── 功能二：受保護的行程快照分享 (KV) ─────────────────────────────────────────
 * POST /share        Body: JSON 行程快照 (上限 512KB，可選 Token 授權) → 回傳 { id: UUID }
 * GET  /share/:id   → 回傳之前存入的行程快照 JSON
 *
 * ── 功能三：具備認證機制的外部寫入與雲端同步 API (KV) ─────────────────────────
 * POST   /api/v1/ingest   Body: 單筆或整包行程 JSON (需 Bearer Token 或 X-API-Key)
 * GET    /api/v1/ingest   讀取雲端通道最新資料 (支援 ?channel=default&sinceRevision=0)
 * DELETE /api/v1/ingest   清空指定雲端通道資料
 *
 * 環境變數（Secrets）：
 *   AVIATIONSTACK_API_KEY  - AviationStack 金鑰
 *   AIRLABS_API_KEY        - AirLabs 金鑰
 *   API_SECRET_TOKEN       - 外部寫入/讀取 API 授權金鑰 (若未設定則 fallback 至 SHARE_SECRET_TOKEN)
 *   SHARE_SECRET_TOKEN     - [選配] 分享端點授權金鑰
 *   ALLOWED_ORIGINS        - [選配] 允許存取的來源清單 (以逗號分隔)
 *
 * KV Namespace 綁定（wrangler.toml）：
 *   SHARED_TRIPS  - 用於分享與 API 同步功能的 KV namespace
 */

function uuid() {
  return crypto.randomUUID();
}

// 同毫秒內單調遞增序號，避免快速連續 POST -> PATCH -> DELETE 落於同一 ms 時因隨機 UUID 排序顛倒
let _lastInboxTs = 0;
let _inboxSeqInMs = 0;
function nextMonotonicInboxKey(channel, eventId) {
  const now = Date.now();
  if (now === _lastInboxTs) {
    _inboxSeqInMs += 1;
  } else {
    _lastInboxTs = now;
    _inboxSeqInMs = 0;
  }
  const paddedTs = String(now).padStart(15, "0");
  const paddedSeq = String(_inboxSeqInMs).padStart(4, "0");
  return `api_inbox:${channel}:${paddedTs}_${paddedSeq}_${eventId}`;
}

const MAX_PAYLOAD_BYTES = 900 * 1024; // 900 KB 上限防護（安全低於 D1 單列 1MB 上限，兼顧長途多週行程）
const API_KV_TTL_SECONDS = 60 * 60 * 24 * 90; // 90 天有效期
const SUBKEYS_REGISTRY_KV_KEY = "api_keys:registry";
const DEFAULT_ALLOWED_ORIGINS = [
  "https://trip.imcloud.dev",
  "https://imhahac.github.io",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
];
const UPSTREAM_TIMEOUT_MS = 8000;
const MAX_REDIRECT_HOPS = 5;

/**
 * 結構化資安稽核日誌（嚴禁輸出任何明文 Token / Credential）
 */
function auditLog(event, meta = {}) {
  try {
    console.log(JSON.stringify({
      ts: new Date().toISOString(),
      service: "light-trip-plan-worker",
      event,
      ...meta,
    }));
  } catch {
    // ignore logging failure
  }
}

/**
 * 依據 env.ALLOWED_ORIGINS 白名單解析 CORS Origin（不再反射任意惡意 Origin）
 */
export function resolveAllowedCorsOrigin(requestOrigin, env = {}) {
  if (!requestOrigin) return "null";
  const normalizedReq = String(requestOrigin).trim().replace(/\/+$/, "").toLowerCase();
  const configured = env.ALLOWED_ORIGINS
    ? String(env.ALLOWED_ORIGINS)
        .split(",")
        .map((o) => o.trim().replace(/\/+$/, "").toLowerCase())
        .filter(Boolean)
    : DEFAULT_ALLOWED_ORIGINS;

  if (configured.includes("*")) return "*";
  if (configured.includes(normalizedReq)) return requestOrigin;
  return "null";
}

/**
 * 嚴格驗證 URL 是否為公開網際網路位址（防範 SSRF、302 內網跳轉、IPv6 私有段、八進位/整數 IP）
 */
export function validateSafePublicUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { safe: false, status: 400, error: "無效的 URL 格式" };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { safe: false, status: 400, error: "不支援的協議，僅允許 HTTP/HTTPS" };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !hostname ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname === "metadata.google.internal" ||
    hostname === "0.0.0.0" ||
    hostname === "::1" ||
    hostname === "::" ||
    hostname.startsWith("127.") ||
    hostname.startsWith("10.") ||
    hostname.startsWith("192.168.") ||
    hostname.startsWith("169.254.") ||
    hostname.startsWith("0.") ||
    /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(hostname) ||
    /^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\./.test(hostname) ||
    /^::ffff:/i.test(hostname) ||
    /^(fc|fd|fe[89ab])[0-9a-f]{2}:/i.test(hostname) ||
    /^\d+$/.test(hostname) ||
    /^0x[0-9a-f]+$/i.test(hostname) ||
    /^0\d+\./.test(hostname)
  ) {
    return { safe: false, status: 403, error: "禁止存取本機、內網、雲端 Metadata 或私有 IP 網址" };
  }

  return { safe: true, url: parsed.toString() };
}

/**
 * 具備逾時控制之上游 fetch
 */
async function fetchWithTimeout(targetUrl, init = {}, timeoutMs = UPSTREAM_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(targetUrl, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

const ALLOWED_ITEM_TYPES = new Set([
  "tickets", "hotels", "activities", "places", "days",
  "reservations", "expenses", "packingItems", "todos", "collabItems",
  "collections", "journalEntries", "vacayLeaves", "atlasBucket",
]);

// 有界記憶體級認證失敗頻率限制器（零 KV 寫入；僅針對帶有真實 Client IP 的請求，不汙染本機單元測試）
const MAX_TRACKED_IPS = 2000;
const AUTH_RATE_WINDOW_MS = 60 * 1000;
const AUTH_RATE_MAX_FAILURES = 20;
const authFailureBuckets = new Map();

function getClientIp(request) {
  const cfIp = request.headers.get("CF-Connecting-IP");
  if (cfIp && cfIp.trim()) return cfIp.trim();
  const xff = request.headers.get("X-Forwarded-For");
  if (xff && xff.trim()) return xff.split(",")[0].trim();
  return null;
}

function isAuthRateLimited(request) {
  const ip = getClientIp(request);
  if (!ip) return false;
  const now = Date.now();
  const rec = authFailureBuckets.get(ip);
  if (!rec) return false;
  if (now - rec.windowStart > AUTH_RATE_WINDOW_MS) {
    authFailureBuckets.delete(ip);
    return false;
  }
  return rec.count >= AUTH_RATE_MAX_FAILURES;
}

function recordAuthFailure(request) {
  const ip = getClientIp(request);
  if (!ip) return;
  const now = Date.now();
  if (authFailureBuckets.size >= MAX_TRACKED_IPS && !authFailureBuckets.has(ip)) {
    for (const [k, v] of authFailureBuckets.entries()) {
      if (now - v.windowStart > AUTH_RATE_WINDOW_MS) authFailureBuckets.delete(k);
    }
    if (authFailureBuckets.size >= MAX_TRACKED_IPS) {
      const oldestKey = authFailureBuckets.keys().next().value;
      if (oldestKey) authFailureBuckets.delete(oldestKey);
    }
  }
  const rec = authFailureBuckets.get(ip);
  if (!rec || now - rec.windowStart > AUTH_RATE_WINDOW_MS) {
    authFailureBuckets.set(ip, { count: 1, windowStart: now });
  } else {
    rec.count += 1;
  }
}

function escapeCsvCell(val) {
  let str = String(val ?? "");
  // 防範 Excel CSV Formula Injection
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

function escapeXml(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function escapeIcs(val) {
  return String(val ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

function summarizeIngestPayload(payload = {}) {
  return {
    tickets: payload?.tickets?.length || 0,
    hotels: payload?.hotels?.length || 0,
    activities: payload?.activities?.length || 0,
    places: payload?.places?.length || 0,
    days: payload?.days?.length || 0,
    reservations: payload?.reservations?.length || 0,
    expenses: payload?.expenses?.length || 0,
    packingItems: payload?.packingItems?.length || 0,
    todos: payload?.todos?.length || 0,
    collabItems: payload?.collabItems?.length || 0,
    collections: payload?.collections?.length || 0,
    journalEntries: payload?.journalEntries?.length || 0,
    vacayLeaves: payload?.vacayLeaves?.length || 0,
    atlasBucket: payload?.atlasBucket?.length || 0,
  };
}

function filterIngestPayload(payload = {}, { types = null, date = null } = {}) {
  const out = {};
  const allowedTypes = types ? new Set(types) : null;
  const matchDate = (item) => {
    if (!date) return true;
    const candidates = [
      item?.date, item?.startDate, item?.endDate, item?.outboundDate,
      item?.returnDate, item?.checkIn, item?.checkOut, item?.dueDate,
      item?.flightDetails?.departureTime, item?.accommodationDetails?.checkInDate,
    ].filter(Boolean).map((d) => String(d).slice(0, 10));
    return candidates.includes(date);
  };

  if (!allowedTypes && payload.trip) out.trip = payload.trip;
  for (const field of ALLOWED_ITEM_TYPES) {
    if (allowedTypes && !allowedTypes.has(field)) continue;
    const arr = Array.isArray(payload[field]) ? payload[field] : [];
    out[field] = date ? arr.filter(matchDate) : arr;
  }
  return out;
}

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
  ].filter((p) => Number.isFinite(Number(p?.lat)) && Number.isFinite(Number(p?.lng)) && !(Number(p.lat) === 0 && Number(p.lng) === 0));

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
      version: "0.5.0",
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
        post: { summary: "Workers AI batch place extractor from article text or public URL (hop-by-hop SSRF guard & 200KB stream cap)" },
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
        post: { summary: "Clear ltp_session cookie", security: [] },
      },
      "/api/v1/invites": {
        get: { summary: "List invite codes (Master Admin only)" },
        post: { summary: "Create invite code with maxUses and expiry (Master Admin only)" },
        delete: { summary: "Revoke invite code (Master Admin only)" },
      },
      "/api/v1/user/global": {
        get: { summary: "Read per-user isolated global items (collections, vacayLeaves, atlasBucket)" },
        patch: { summary: "Upsert/delete per-user isolated global items" },
      },
      "/mcp": {
        post: { summary: "Streamable HTTP MCP Server (JSON-RPC 2.0, 12 travel tools, rate-limited & Sub-Key RBAC)" },
      },
    },
  };
}

/**
 * 讀取並依時序重播 Append-Only Inbox 事件（消除 KV 併發讀寫 Lost Update，支援 Tombstone 與手動 Compaction）
 */
async function replayChannelInbox(kv, channel, { forceCompact = false } = {}) {
  const inboxPrefix = `api_inbox:${channel}:`;
  const legacyKey = `api_sync:${channel}`;
  let eventKeys = [];

  if (typeof kv.list === "function") {
    let cursor;
    do {
      const page = await kv.list({ prefix: inboxPrefix, cursor });
      if (Array.isArray(page?.keys)) {
        eventKeys.push(...page.keys.map((k) => k.name));
      }
      cursor = page?.list_complete ? undefined : page?.cursor;
    } while (cursor);
  }

  eventKeys.sort(); // 零補齊時間戳前綴保證嚴格時序

  if (eventKeys.length === 0) {
    // 向下相容：讀取舊版單鍵 api_sync:<channel>
    const rawLegacy = await kv.get(legacyKey);
    if (!rawLegacy) {
      return { revision: 0, updatedAt: null, snapshotId: null, payload: null, tombstones: [], compactedCount: 0 };
    }
    try {
      const parsedLegacy = JSON.parse(rawLegacy);
      return {
        revision: Number(parsedLegacy.revision) || 1,
        updatedAt: parsedLegacy.updatedAt || null,
        snapshotId: parsedLegacy.snapshotId || null,
        payload: parsedLegacy.payload || parsedLegacy,
        tombstones: Array.isArray(parsedLegacy.tombstones) ? parsedLegacy.tombstones : [],
        compactedCount: 0,
      };
    } catch {
      return { revision: 0, updatedAt: null, snapshotId: null, payload: null, tombstones: [], compactedCount: 0 };
    }
  }

  // 讀取既有基底快照（支援歷史版本或自動壓縮後的 checkpoint）
  let baseRevision = 0;
  let state = {};
  let seenKeys = new Set();
  let tombstones = [];
  let latestUpdatedAt = null;
  let latestSnapshotId = null;

  const baseRaw = await kv.get(`api_sync:${channel}`);
  if (baseRaw) {
    try {
      const baseRecord = JSON.parse(baseRaw);
      baseRevision = Number(baseRecord.revision || 0);
      state = baseRecord.payload || {};
      latestUpdatedAt = baseRecord.updatedAt || null;
      latestSnapshotId = baseRecord.snapshotId || null;
      if (Array.isArray(baseRecord.seenIdempotencyKeys)) {
        seenKeys = new Set(baseRecord.seenIdempotencyKeys.slice(-200));
      }
      if (Array.isArray(baseRecord.tombstones)) {
        tombstones = baseRecord.tombstones.slice(-200);
      }
    } catch {
      // ignore malformed base
    }
  }

  // 批次讀取所有 Inbox 事件
  const rawEvents = await Promise.all(eventKeys.map((k) => kv.get(k)));
  const events = rawEvents
    .map((raw) => {
      if (!raw) return null;
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    })
    .filter(Boolean);

  // 去重（支援離線 Outbox X-Idempotency-Key 冪等重播）
  const uniqueEvents = [];
  for (const ev of events) {
    if (ev.idempotencyKey) {
      if (seenKeys.has(ev.idempotencyKey)) continue;
      seenKeys.add(ev.idempotencyKey);
    }
    uniqueEvents.push(ev);
  }

  // 從最後一次 replace checkpoint 開始重播，大幅加速讀取
  let startIdx = 0;
  let hasReplace = false;
  for (let i = uniqueEvents.length - 1; i >= 0; i--) {
    if (uniqueEvents[i].mode === "replace") {
      startIdx = i;
      hasReplace = true;
      break;
    }
  }
  if (hasReplace) {
    state = {};
    tombstones = [];
  }

  for (let i = startIdx; i < uniqueEvents.length; i++) {
    const ev = uniqueEvents[i];
    if (ev.mode === "delete_item" && ev.targetType && ev.targetId) {
      if (Array.isArray(state[ev.targetType])) {
        state[ev.targetType] = state[ev.targetType].filter((item) => String(item?.id) !== String(ev.targetId));
      }
      tombstones.push({ type: ev.targetType, id: String(ev.targetId), deletedAt: ev.createdAt || null });
    } else {
      state = mergeIngestPayload(state, ev.payload || {}, ev.mode === "replace" ? "replace" : "merge");
    }
  }

  const latest = uniqueEvents[uniqueEvents.length - 1];
  const totalRevision = baseRevision + uniqueEvents.length;
  const finalUpdatedAt = latest?.createdAt || latestUpdatedAt;
  const finalSnapshotId = latest?.snapshotId || latestSnapshotId;
  const cappedTombstones = tombstones.slice(-200);

  // Auto-Compaction（達 20 筆或手動 forceCompact 時壓縮回單一快照鍵）
  if ((eventKeys.length >= 20 || (forceCompact && eventKeys.length > 0))) {
    const compacted = {
      revision: totalRevision,
      updatedAt: finalUpdatedAt,
      snapshotId: finalSnapshotId,
      payload: state,
      seenIdempotencyKeys: Array.from(seenKeys).slice(-200),
      tombstones: cappedTombstones,
    };
    await kv.put(`api_sync:${channel}`, JSON.stringify(compacted), {
      expirationTtl: API_KV_TTL_SECONDS,
    });
    await Promise.all(eventKeys.map((k) => kv.delete(k)));
    auditLog("inbox_compacted", { channel, compactedEvents: eventKeys.length, revision: totalRevision });
  }

  return {
    revision: totalRevision,
    updatedAt: finalUpdatedAt,
    snapshotId: finalSnapshotId,
    payload: state,
    tombstones: cappedTombstones,
    compactedCount: eventKeys.length,
  };
}

/**
 * 常數時間字串比對，防範時序旁路攻擊 (Timing Attack)
 */
function timingSafeEqualStr(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const enc = new TextEncoder();
  const aBytes = enc.encode(a);
  const bBytes = enc.encode(b);
  if (aBytes.length !== bBytes.length) return false;
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

/**
 * 計算字串之 SHA-256 Hex 雜湊（子金鑰僅於 KV 儲存雜湊值，不落盤明文）
 */
async function sha256Hex(input) {
  const data = new TextEncoder().encode(String(input || ""));
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * 產生高強度子金鑰明文 (僅於簽發當下回傳一次)
 */
function generateSubKeyToken() {
  const part1 = uuid().replace(/-/g, "");
  const part2 = uuid().replace(/-/g, "").slice(0, 16);
  return `ltp_sk_${part1}${part2}`;
}

/**
 * 產生遮罩顯示字串 (例如 ltp_sk_9f8a...3c1d)
 */
function maskToken(rawToken) {
  const s = String(rawToken || "");
  if (s.length <= 14) return `${s.slice(0, 4)}...`;
  return `${s.slice(0, 11)}...${s.slice(-4)}`;
}

async function loadSubKeysRegistry(kv) {
  const raw = await kv.get(SUBKEYS_REGISTRY_KV_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveSubKeysRegistry(kv, list) {
  await kv.put(SUBKEYS_REGISTRY_KV_KEY, JSON.stringify(list));
}

// ── D1 Hybrid 儲存層 (env.TRIPS_DB 綁定時優先啟用，未綁定時自動回退 KV) ──────
const IDEM_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function hasApiStorage(env) {
  return Boolean(env?.TRIPS_DB || env?.SHARED_TRIPS);
}

function parseJsonSafe(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function d1EnsureSubKeysMigrated(env) {
  if (!env.TRIPS_DB || !env.SHARED_TRIPS) return;
  const countRow = await env.TRIPS_DB.prepare("SELECT COUNT(*) AS cnt FROM sub_keys").first();
  if ((countRow?.cnt || 0) > 0) return;
  const kvKeys = await loadSubKeysRegistry(env.SHARED_TRIPS);
  if (!kvKeys.length) return;
  const stmts = kvKeys
    .filter((k) => k && k.id && k.tokenHash)
    .map((k) =>
      env.TRIPS_DB.prepare(
        `INSERT OR IGNORE INTO sub_keys
         (id, token_hash, token_preview, label, permissions_json, allowed_channels_json, created_at, expires_at, revoked)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`
      ).bind(
        k.id,
        k.tokenHash,
        k.tokenMask || "",
        k.label || k.id,
        JSON.stringify(Array.isArray(k.permissions) ? k.permissions : ["read", "write"]),
        JSON.stringify(Array.isArray(k.allowedChannels) && k.allowedChannels.length ? k.allowedChannels : ["*"]),
        k.createdAt || new Date().toISOString(),
        k.expiresAt || null
      )
    );
  if (stmts.length > 0) {
    await env.TRIPS_DB.batch(stmts);
    auditLog("d1_lazy_migrated_subkeys", { count: stmts.length });
  }
}

async function d1FindSubKeyByHash(env, tokenHash) {
  await d1EnsureSubKeysMigrated(env);
  const row = await env.TRIPS_DB.prepare(
    `SELECT id, token_hash, token_preview, label, permissions_json, allowed_channels_json, created_at, expires_at
     FROM sub_keys WHERE token_hash = ? AND revoked = 0`
  ).bind(tokenHash).first();
  if (!row) return null;
  return {
    id: row.id,
    tokenHash: row.token_hash,
    tokenMask: row.token_preview,
    label: row.label,
    permissions: parseJsonSafe(row.permissions_json, ["read", "write"]),
    allowedChannels: parseJsonSafe(row.allowed_channels_json, ["*"]),
    createdAt: row.created_at,
    expiresAt: row.expires_at || null,
  };
}

async function d1ListSubKeys(env) {
  await d1EnsureSubKeysMigrated(env);
  const res = await env.TRIPS_DB.prepare(
    `SELECT id, token_preview, label, permissions_json, allowed_channels_json, created_at, expires_at
     FROM sub_keys WHERE revoked = 0 ORDER BY created_at ASC`
  ).all();
  return (res?.results || []).map((row) => ({
    id: row.id,
    tokenMask: row.token_preview,
    label: row.label,
    permissions: parseJsonSafe(row.permissions_json, ["read", "write"]),
    allowedChannels: parseJsonSafe(row.allowed_channels_json, ["*"]),
    createdAt: row.created_at,
    expiresAt: row.expires_at || null,
  }));
}

async function d1CreateSubKey(env, entry) {
  await d1EnsureSubKeysMigrated(env);
  await env.TRIPS_DB.prepare(
    `INSERT INTO sub_keys
     (id, token_hash, token_preview, label, permissions_json, allowed_channels_json, created_at, expires_at, revoked)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`
  ).bind(
    entry.id,
    entry.tokenHash,
    entry.tokenMask,
    entry.label,
    JSON.stringify(entry.permissions),
    JSON.stringify(entry.allowedChannels),
    entry.createdAt,
    entry.expiresAt || null
  ).run();
}

async function d1RevokeSubKey(env, keyId) {
  await d1EnsureSubKeysMigrated(env);
  const res = await env.TRIPS_DB.prepare(
    "UPDATE sub_keys SET revoked = 1 WHERE id = ? AND revoked = 0"
  ).bind(keyId).run();
  const changed = res?.meta?.changes || 0;
  if (changed === 0) return { found: false, remainingCount: 0 };
  const cntRow = await env.TRIPS_DB.prepare("SELECT COUNT(*) AS cnt FROM sub_keys WHERE revoked = 0").first();
  return { found: true, remainingCount: cntRow?.cnt || 0 };
}

async function d1EnsureChannelMigrated(env, channel) {
  const existing = await env.TRIPS_DB.prepare(
    "SELECT channel, revision, payload_json, updated_at, last_snapshot_id FROM channels WHERE channel = ?"
  ).bind(channel).first();
  if (existing) return existing;

  // 若 D1 尚無此頻道且 KV 有舊資料，自動執行零停機懶遷移 (Lazy Migration)
  if (env.SHARED_TRIPS) {
    const kvState = await replayChannelInbox(env.SHARED_TRIPS, channel);
    if (kvState && kvState.revision > 0 && kvState.payload) {
      const updatedAt = kvState.updatedAt || new Date().toISOString();
      const stmts = [
        env.TRIPS_DB.prepare(
          `INSERT OR IGNORE INTO channels (channel, revision, payload_json, updated_at, last_snapshot_id)
           VALUES (?, ?, ?, ?, ?)`
        ).bind(channel, kvState.revision, JSON.stringify(kvState.payload), updatedAt, kvState.snapshotId || null),
      ];
      for (const t of kvState.tombstones || []) {
        if (t?.type && t?.id) {
          stmts.push(
            env.TRIPS_DB.prepare(
              `INSERT OR IGNORE INTO tombstones (channel, item_type, item_id, deleted_at)
               VALUES (?, ?, ?, ?)`
            ).bind(channel, t.type, t.id, t.deletedAt || updatedAt)
          );
        }
      }
      await env.TRIPS_DB.batch(stmts);
      auditLog("d1_lazy_migrated_channel", { channel, revision: kvState.revision });
      return env.TRIPS_DB.prepare(
        "SELECT channel, revision, payload_json, updated_at, last_snapshot_id FROM channels WHERE channel = ?"
      ).bind(channel).first();
    }
  }
  return null;
}

async function d1ReadChannel(env, channel) {
  const row = await d1EnsureChannelMigrated(env, channel);
  if (!row) {
    return { payload: null, revision: 0, updatedAt: null, snapshotId: null, tombstones: [] };
  }
  const tombRes = await env.TRIPS_DB.prepare(
    "SELECT item_type AS type, item_id AS id, deleted_at AS deletedAt FROM tombstones WHERE channel = ? ORDER BY deleted_at ASC"
  ).bind(channel).all();
  return {
    payload: parseJsonSafe(row.payload_json, {}),
    revision: Number(row.revision) || 0,
    updatedAt: row.updated_at || null,
    snapshotId: row.last_snapshot_id || null,
    tombstones: tombRes?.results || [],
  };
}

async function d1WriteChannel(env, { channel, normalizedInput, mode, idempotencyKey, snapshotId, updatedAt, baseRevision = null }) {
  if (idempotencyKey) {
    const idemRow = await env.TRIPS_DB.prepare(
      "SELECT response_json FROM idempotency_keys WHERE channel = ? AND idem_key = ?"
    ).bind(channel, idempotencyKey).first();
    if (idemRow?.response_json) {
      const cached = parseJsonSafe(idemRow.response_json, null);
      if (cached) {
        return { deduplicated: true, cachedResponse: { ...cached, deduplicated: true } };
      }
    }
  }

  const row = await d1EnsureChannelMigrated(env, channel);
  const currentRevision = row ? (Number(row.revision) || 0) : 0;
  const currentPayload = row ? parseJsonSafe(row.payload_json, {}) : {};

  if (baseRevision !== null && Number.isFinite(baseRevision) && currentRevision !== baseRevision) {
    return { conflict: true, currentRevision };
  }

  const mergedPayload = mergeIngestPayload(currentPayload, normalizedInput, mode);
  const nextRevision = currentRevision + 1;
  const payloadJson = JSON.stringify(mergedPayload);

  const responseObj = {
    success: true,
    channel,
    mode,
    revision: nextRevision,
    updatedAt,
    ...(snapshotId
      ? {
          snapshotId,
          magicImportQuery: `?magic=${snapshotId}`,
          shareViewQuery: `?view=${snapshotId}`,
        }
      : {}),
    summary: summarizeIngestPayload(mergedPayload),
  };

  const stmts = [];
  if (!row) {
    stmts.push(
      env.TRIPS_DB.prepare(
        `INSERT INTO channels (channel, revision, payload_json, updated_at, last_snapshot_id)
         VALUES (?, ?, ?, ?, ?)`
      ).bind(channel, nextRevision, payloadJson, updatedAt, snapshotId || null)
    );
  } else {
    stmts.push(
      env.TRIPS_DB.prepare(
        `UPDATE channels
         SET revision = ?, payload_json = ?, updated_at = ?, last_snapshot_id = COALESCE(?, last_snapshot_id)
         WHERE channel = ? AND revision = ?`
      ).bind(nextRevision, payloadJson, updatedAt, snapshotId || null, channel, currentRevision)
    );
  }

  if (mode === "replace") {
    stmts.push(env.TRIPS_DB.prepare("DELETE FROM tombstones WHERE channel = ?").bind(channel));
  }
  if (idempotencyKey) {
    stmts.push(
      env.TRIPS_DB.prepare(
        `INSERT OR REPLACE INTO idempotency_keys (channel, idem_key, revision, response_json, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).bind(channel, idempotencyKey, nextRevision, JSON.stringify(responseObj), Date.now())
    );
  }

  const batchResults = await env.TRIPS_DB.batch(stmts);
  if (row && (batchResults?.[0]?.meta?.changes || 0) === 0) {
    return { conflict: true, currentRevision };
  }

  return {
    conflict: false,
    deduplicated: false,
    mergedPayload,
    nextRevision,
    responseObj,
  };
}

async function d1DeleteItem(env, { channel, targetType, targetId, deletedAt }) {
  // F-04 修復：使用 WHERE channel = ? AND revision = ? 原子 CAS 樂觀鎖並於併發衝突時自動重讀重試最多 2 次，杜絕 Lost Update
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await d1EnsureChannelMigrated(env, channel);
    const currentRevision = row ? (Number(row.revision) || 0) : 0;
    const currentPayload = row ? parseJsonSafe(row.payload_json, {}) : {};

    const nextPayload = { ...currentPayload };
    if (Array.isArray(nextPayload[targetType])) {
      nextPayload[targetType] = nextPayload[targetType].filter((item) => item && item.id !== targetId);
    }
    const nextRevision = currentRevision + 1;
    const payloadJson = JSON.stringify(nextPayload);

    const stmts = [
      !row
        ? env.TRIPS_DB.prepare(
            `INSERT INTO channels (channel, revision, payload_json, updated_at, last_snapshot_id)
             VALUES (?, ?, ?, ?, NULL)`
          ).bind(channel, nextRevision, payloadJson, deletedAt)
        : env.TRIPS_DB.prepare(
            `UPDATE channels SET revision = ?, payload_json = ?, updated_at = ? WHERE channel = ? AND revision = ?`
          ).bind(nextRevision, payloadJson, deletedAt, channel, currentRevision),
      env.TRIPS_DB.prepare(
        `INSERT OR REPLACE INTO tombstones (channel, item_type, item_id, deleted_at)
         VALUES (?, ?, ?, ?)`
      ).bind(channel, targetType, targetId, deletedAt),
    ];

    const batchResults = await env.TRIPS_DB.batch(stmts);
    if (!row || (batchResults?.[0]?.meta?.changes || 0) > 0) {
      return { payload: nextPayload, revision: nextRevision };
    }
  }
  return { conflict: true };
}

async function d1ClearChannel(env, channel) {
  await env.TRIPS_DB.batch([
    env.TRIPS_DB.prepare("DELETE FROM channels WHERE channel = ?").bind(channel),
    env.TRIPS_DB.prepare("DELETE FROM tombstones WHERE channel = ?").bind(channel),
    env.TRIPS_DB.prepare("DELETE FROM idempotency_keys WHERE channel = ?").bind(channel),
  ]);
  // 若 KV 仍有同頻道舊鍵一併清除，避免後續懶遷移復活已刪除頻道
  if (env.SHARED_TRIPS) {
    const keysToDelete = [`api_sync:${channel}`];
    if (typeof env.SHARED_TRIPS.list === "function") {
      const inboxPrefix = `api_inbox:${channel}:`;
      let cursor;
      do {
        const page = await env.SHARED_TRIPS.list({ prefix: inboxPrefix, cursor });
        if (Array.isArray(page?.keys)) {
          keysToDelete.push(...page.keys.map((k) => k.name));
        }
        cursor = page?.list_complete ? undefined : page?.cursor;
      } while (cursor);
    }
    await Promise.all(keysToDelete.map((k) => env.SHARED_TRIPS.delete(k)));
  }
}

async function d1ListChannels(env) {
  const channels = new Set();
  const res = await env.TRIPS_DB.prepare("SELECT channel FROM channels ORDER BY channel ASC").all();
  for (const row of res?.results || []) {
    if (row?.channel && !String(row.channel).startsWith("_")) channels.add(row.channel);
  }
  // R-05: 同步合併 v0.4.0 正規化 trips 表的頻道，避免僅走 /ops 新建之旅程漏列
  try {
    const tripRes = await env.TRIPS_DB.prepare("SELECT channel FROM trips ORDER BY channel ASC").all();
    for (const row of tripRes?.results || []) {
      if (row?.channel && !String(row.channel).startsWith("_")) channels.add(row.channel);
    }
  } catch {
    // 舊資料庫尚未套用 0004 migration 時安全略過
  }
  // 合併尚未懶遷移的 KV 頻道名稱，確保清單完整（排除 _ 開頭之全域系統頻道）
  if (env.SHARED_TRIPS && typeof env.SHARED_TRIPS.list === "function") {
    for (const prefix of ["api_sync:", "api_inbox:"]) {
      let cursor;
      do {
        const page = await env.SHARED_TRIPS.list({ prefix, cursor });
        for (const k of page?.keys || []) {
          const name = k.name || "";
          if (name.startsWith("api_sync:")) {
            const ch = name.slice("api_sync:".length);
            if (ch && !ch.startsWith("_")) channels.add(ch);
          } else if (name.startsWith("api_inbox:")) {
            const ch = name.slice("api_inbox:".length).split(":")[0];
            if (ch && !ch.startsWith("_")) channels.add(ch);
          }
        }
        cursor = page?.list_complete ? undefined : page?.cursor;
      } while (cursor);
    }
  }
  return Array.from(channels).sort();
}

/**
 * R-05 + R-06：以 SQLite 原生 json_extract 一次取出 channels 與 trips 兩表的輕量旅程摘要
 * （零 JS 大檔 JSON.parse，確保 Workers Free 10ms CPU 充裕）
 */
async function d1ListChannelsWithMeta(env) {
  const byChannel = new Map();

  // 1. 讀取 channels 表（以 SQLite json_extract 抽輕量欄位）
  const chRes = await env.TRIPS_DB.prepare(
    `SELECT channel, revision, updated_at,
            json_extract(payload_json, '$.trip.title') AS title,
            json_extract(payload_json, '$.trip.startDate') AS start_date,
            json_extract(payload_json, '$.trip.endDate') AS end_date
     FROM channels
     ORDER BY channel ASC`
  ).all();
  for (const row of chRes?.results || []) {
    const ch = String(row?.channel || "").trim();
    if (!ch || ch.startsWith("_")) continue;
    byChannel.set(ch, {
      channel: ch,
      title: String(row?.title || "").trim(),
      startDate: String(row?.start_date || "").trim(),
      endDate: String(row?.end_date || "").trim(),
      revision: Number(row?.revision) || 0,
      updatedAt: row?.updated_at || null,
    });
  }

  // 2. 合併 v0.4.0 正規化 trips 表（若 trips 較新或 channels 無紀錄則補上／覆寫摘要）
  try {
    const tripRes = await env.TRIPS_DB.prepare(
      `SELECT channel, title, start_date, end_date, revision, updated_at
       FROM trips
       ORDER BY channel ASC`
    ).all();
    for (const row of tripRes?.results || []) {
      const ch = String(row?.channel || "").trim();
      if (!ch || ch.startsWith("_")) continue;
      const prev = byChannel.get(ch);
      const rev = Number(row?.revision) || 0;
      if (!prev || rev >= prev.revision) {
        byChannel.set(ch, {
          channel: ch,
          title: String(row?.title || prev?.title || "").trim(),
          startDate: String(row?.start_date || prev?.startDate || "").trim(),
          endDate: String(row?.end_date || prev?.endDate || "").trim(),
          revision: Math.max(rev, prev?.revision || 0),
          updatedAt: row?.updated_at || prev?.updatedAt || null,
        });
      }
    }
  } catch {
    // 尚未套用 0004 migration 時安全略過
  }

  // 3. 補上尚未懶遷移至 D1 的 KV 頻道
  const allNames = await d1ListChannels(env);
  for (const ch of allNames) {
    if (!byChannel.has(ch)) {
      byChannel.set(ch, {
        channel: ch,
        title: "",
        startDate: "",
        endDate: "",
        revision: 0,
        updatedAt: null,
      });
    }
  }

  return Array.from(byChannel.values()).sort((a, b) => a.channel.localeCompare(b.channel));
}

async function d1CompactCleanup(env, channel) {
  const cutoff = Date.now() - IDEM_TTL_MS;
  const delRes = await env.TRIPS_DB.prepare(
    "DELETE FROM idempotency_keys WHERE created_at < ?"
  ).bind(cutoff).run();
  try {
    await env.TRIPS_DB.prepare("DELETE FROM ws_tickets WHERE expires_at < ?").bind(Date.now()).run();
  } catch {
    // 若尚未套用 0002_ops_and_media.sql 則優雅略過
  }
  const state = await d1ReadChannel(env, channel);
  return {
    revision: state.revision,
    cleanedIdemKeys: delRes?.meta?.changes || 0,
  };
}

// ── Phase CF-1：Cron 每日行程摘要 ＋ LINE & Resend 雙軌推播引擎 ───────────────
function escapeHtml(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getTaipeiDateStr(nowMs = Date.now()) {
  const tw = new Date(nowMs + 8 * 60 * 60 * 1000);
  const y = tw.getUTCFullYear();
  const m = String(tw.getUTCMonth() + 1).padStart(2, "0");
  const d = String(tw.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addDaysToYmd(ymd, deltaDays) {
  const [y, m, d] = String(ymd).split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function getChineseWeekday(ymd) {
  const [y, m, d] = String(ymd).split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return ["(日)", "(一)", "(二)", "(三)", "(四)", "(五)", "(六)"][dt.getUTCDay()] || "";
}

export function buildDailyTripDigest(payload = {}, channel = "default", targetDate = getTaipeiDateStr()) {
  const tomorrowDate = addDaysToYmd(targetDate, 1);
  const weekday = getChineseWeekday(targetDate);
  const tripTitle = payload?.trip?.title || channel;

  // 1. 今日與明日航班
  const flights = [];
  for (const t of Array.isArray(payload.tickets) ? payload.tickets : []) {
    const outDate = String(t.outboundDate || "").slice(0, 10);
    const inDate = String(t.inboundDate || "").slice(0, 10);
    if (outDate === targetDate || outDate === tomorrowDate) {
      flights.push({
        when: outDate === targetDate ? "今日去程" : "明日去程",
        date: outDate,
        flightNo: t.outboundFlightNo || t.airline || "航班",
        time: `${t.outboundTime || "--:--"} → ${t.outboundArrivalTime || "--:--"}`,
        route: `${t.departRegion || ""} → ${t.returnRegion || ""}`.trim(),
      });
    }
    if (inDate === targetDate || inDate === tomorrowDate) {
      flights.push({
        when: inDate === targetDate ? "今日返程" : "明日返程",
        date: inDate,
        flightNo: t.inboundFlightNo || t.airline || "航班",
        time: `${t.inboundTime || "--:--"} → ${t.inboundArrivalTime || "--:--"}`,
        route: `${t.returnRegion || ""} → ${t.departRegion || ""}`.trim(),
      });
    }
  }

  // 2. 今日入住 / 換宿 / 退房
  const hotels = Array.isArray(payload.hotels) ? payload.hotels : [];
  const checkoutHotel = hotels.find((h) => String(h.checkOut || "").slice(0, 10) === targetDate) || null;
  const checkinHotel = hotels.find((h) => String(h.checkIn || "").slice(0, 10) === targetDate) || null;
  const stayingHotel = hotels.find((h) => {
    const ci = String(h.checkIn || "").slice(0, 10);
    const co = String(h.checkOut || "").slice(0, 10);
    return ci && co && targetDate >= ci && targetDate < co;
  }) || checkinHotel;

  let hotelSummary = "";
  if (checkoutHotel && checkinHotel && checkoutHotel.id !== checkinHotel.id) {
    hotelSummary = `🧳 今日換宿：退房 ${checkoutHotel.name} ➔ 入住 ${checkinHotel.name}${checkinHotel.confirmationNo ? ` (#${checkinHotel.confirmationNo})` : ""}`;
  } else if (checkinHotel) {
    hotelSummary = `🏨 今日入住：${checkinHotel.name}${checkinHotel.confirmationNo ? ` (#${checkinHotel.confirmationNo})` : ""}`;
  } else if (stayingHotel) {
    hotelSummary = `🏨 今晚續住：${stayingHotel.name}${stayingHotel.confirmationNo ? ` (#${stayingHotel.confirmationNo})` : ""}`;
  } else if (checkoutHotel) {
    hotelSummary = `🧳 今日退房：${checkoutHotel.name}`;
  }

  // 3. 今日行程活動
  const todayActs = (Array.isArray(payload.activities) ? payload.activities : [])
    .filter((a) => String(a.startDate || a.date || "").slice(0, 10) === targetDate)
    .sort((a, b) => String(a.time || "").localeCompare(String(b.time || "")));

  // 4. 今日與明日到期未完成待辦
  const dueTodos = (Array.isArray(payload.todos) ? payload.todos : [])
    .filter((td) => {
      if (td.completed || td.isDone) return false;
      const due = String(td.dueDate || "").slice(0, 10);
      return due === targetDate || due === tomorrowDate;
    });

  const hasContent = flights.length > 0 || Boolean(hotelSummary) || todayActs.length > 0 || dueTodos.length > 0;
  const subject = `🧭 [${tripTitle}] ${targetDate} ${weekday} 每日行程提醒`;

  const lines = [subject, ""];
  if (flights.length > 0) {
    lines.push("✈️ 航班提醒：");
    flights.forEach((f) => lines.push(`• [${f.when}] ${f.flightNo} (${f.time}) ${f.route}`));
    lines.push("");
  }
  if (hotelSummary) {
    lines.push(hotelSummary, "");
  }
  if (todayActs.length > 0) {
    lines.push(`📍 今日行程 (${todayActs.length} 項)：`);
    todayActs.slice(0, 8).forEach((a) => {
      lines.push(`• ${a.time ? `${a.time} ` : ""}${a.title || a.name}`);
    });
    lines.push("");
  }
  if (dueTodos.length > 0) {
    lines.push("⏰ 近期到期待辦：");
    dueTodos.forEach((td) => lines.push(`• [${String(td.dueDate).slice(0, 10)}] ${td.title}`));
  }

  const plainText = lines.join("\n").trim();

  const htmlParts = [
    `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;padding:20px;background:#f8fafc;color:#0f172a;border-radius:16px;">`,
    `<div style="background:linear-gradient(135deg,#312e81,#0f172a);color:#fff;padding:18px 20px;border-radius:12px;margin-bottom:16px;">`,
    `<div style="font-size:12px;opacity:.85;">Light Trip Plan 每日行程簡報</div>`,
    `<h2 style="margin:6px 0 0;font-size:18px;">${escapeHtml(tripTitle)}</h2>`,
    `<div style="font-size:13px;color:#c7d2fe;margin-top:4px;">📅 ${escapeHtml(targetDate)} ${escapeHtml(weekday)}</div>`,
    `</div>`,
  ];

  if (flights.length > 0) {
    htmlParts.push(`<div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:14px;margin-bottom:12px;"><div style="font-weight:700;margin-bottom:8px;color:#4338ca;">✈️ 航班提醒</div>`);
    flights.forEach((f) => {
      htmlParts.push(`<div style="font-size:13px;margin:4px 0;"><strong>[${escapeHtml(f.when)}] ${escapeHtml(f.flightNo)}</strong> · ${escapeHtml(f.time)}<br/><span style="color:#64748b;font-size:12px;">${escapeHtml(f.route)}</span></div>`);
    });
    htmlParts.push(`</div>`);
  }

  if (hotelSummary) {
    htmlParts.push(`<div style="background:#fffbeb;border:1px solid #fde68a;border-radius:12px;padding:12px 14px;margin-bottom:12px;font-size:13px;font-weight:600;color:#92400e;">${escapeHtml(hotelSummary)}</div>`);
  }

  if (todayActs.length > 0) {
    htmlParts.push(`<div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:14px;margin-bottom:12px;"><div style="font-weight:700;margin-bottom:8px;color:#0f172a;">📍 今日行程 (${todayActs.length})</div>`);
    todayActs.slice(0, 10).forEach((a) => {
      htmlParts.push(`<div style="font-size:13px;padding:5px 0;border-bottom:1px solid #f1f5f9;"><span style="font-family:monospace;color:#4f46e5;font-weight:700;">${escapeHtml(a.time || "--:--")}</span> ${escapeHtml(a.title || a.name)}</div>`);
    });
    htmlParts.push(`</div>`);
  }

  if (dueTodos.length > 0) {
    htmlParts.push(`<div style="background:#fef2f2;border:1px solid #fecaca;border-radius:12px;padding:14px;margin-bottom:12px;"><div style="font-weight:700;margin-bottom:6px;color:#b91c1c;">⏰ 到期待辦提醒</div>`);
    dueTodos.forEach((td) => {
      htmlParts.push(`<div style="font-size:13px;margin:3px 0;">• [${escapeHtml(String(td.dueDate).slice(0, 10))}] ${escapeHtml(td.title)}</div>`);
    });
    htmlParts.push(`</div>`);
  }

  htmlParts.push(`<div style="text-align:center;font-size:11px;color:#94a3b8;margin-top:12px;">由 Cloudflare Worker Cron + D1 自動發送 · 頻道：${escapeHtml(channel)}</div></div>`);

  return {
    hasContent,
    dateStr: targetDate,
    weekday,
    subject,
    plainText,
    html: htmlParts.join(""),
    counts: {
      flights: flights.length,
      hasHotel: Boolean(hotelSummary),
      activities: todayActs.length,
      todos: dueTodos.length,
    },
  };
}

async function sendLinePushMessage(env, text) {
  if (!env.LINE_CHANNEL_ACCESS_TOKEN || !env.LINE_USER_ID) {
    return { skipped: true, reason: "LINE credentials not configured" };
  }
  const resp = await fetchWithTimeout("https://api.line.me/v2/bot/message/push", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}`,
    },
    body: JSON.stringify({
      to: env.LINE_USER_ID,
      messages: [{ type: "text", text: String(text).slice(0, 4900) }],
    }),
  });
  return { ok: resp.ok, status: resp.status };
}

async function sendResendEmail(env, { to, subject, html, text }) {
  const recipient = to || env.NOTIFY_EMAIL_TO;
  if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL || !recipient) {
    return { skipped: true, reason: "Resend credentials not configured" };
  }
  const recipients = Array.isArray(recipient)
    ? recipient
    : String(recipient).split(",").map((s) => s.trim()).filter(Boolean);
  const resp = await fetchWithTimeout("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
    },
    body: JSON.stringify({
      from: env.RESEND_FROM_EMAIL,
      to: recipients,
      subject,
      html,
      text,
    }),
  });
  let body = null;
  try { body = await resp.json(); } catch { body = null; }
  return { ok: resp.ok, status: resp.status, id: body?.id || null };
}

async function dispatchDailyNotifyForChannel(env, channel, { targetDate = getTaipeiDateStr(), dryRun = false, force = false } = {}) {
  const state = env.TRIPS_DB
    ? await d1ReadChannel(env, channel)
    : (env.SHARED_TRIPS ? await replayChannelInbox(env.SHARED_TRIPS, channel) : { payload: null, revision: 0 });

  const digest = buildDailyTripDigest(state?.payload || {}, channel, targetDate);

  // D1 當日去重保護（防止 Cloudflare Cron at-least-once 重複觸發）
  if (!dryRun && !force && env.TRIPS_DB) {
    try {
      const existingRun = await env.TRIPS_DB.prepare(
        "SELECT run_date FROM cron_runs WHERE run_date = ? AND channel = ?"
      ).bind(targetDate, channel).first();
      if (existingRun) {
        return { channel, dateStr: targetDate, deduplicated: true, skipped: true, digest };
      }
    } catch {
      // 尚未執行 0002_ops_and_media.sql 時優雅降級
    }
  }

  if (!digest.hasContent && !force) {
    return { channel, dateStr: targetDate, skipped: true, reason: "no_events_today", digest };
  }

  if (dryRun) {
    return {
      channel,
      dateStr: targetDate,
      dryRun: true,
      configuredProviders: {
        line: Boolean(env.LINE_CHANNEL_ACCESS_TOKEN && env.LINE_USER_ID),
        resend: Boolean(env.RESEND_API_KEY && env.RESEND_FROM_EMAIL && env.NOTIFY_EMAIL_TO),
      },
      digest,
    };
  }

  const [lineRes, resendRes] = await Promise.all([
    sendLinePushMessage(env, digest.plainText),
    sendResendEmail(env, {
      subject: digest.subject,
      html: digest.html,
      text: digest.plainText,
    }),
  ]);

  const delivered = [];
  if (lineRes?.ok) delivered.push("line");
  if (resendRes?.ok) delivered.push("resend");

  if (delivered.length > 0 && env.TRIPS_DB) {
    try {
      await env.TRIPS_DB.prepare(
        "INSERT OR REPLACE INTO cron_runs (run_date, channel, sent_at, channels_sent) VALUES (?, ?, ?, ?)"
      ).bind(targetDate, channel, new Date().toISOString(), delivered.join(",")).run();
    } catch {
      // 尚未套用 0002 時優雅略過
    }
  }

  auditLog("daily_notify_dispatched", { channel, dateStr: targetDate, delivered, counts: digest.counts });
  return { channel, dateStr: targetDate, delivered, line: lineRes, resend: resendRes, counts: digest.counts };
}

// ── Phase CF-2：R2 HMAC-SHA256 簽名媒體儲存 ＋ Workers AI 辨識引擎 ─────────────
const MAX_MEDIA_BYTES = 10 * 1024 * 1024; // 10 MB
const MEDIA_SIGN_TTL_SECONDS = 24 * 60 * 60; // 24 小時簽名 URL 效期
const ALLOWED_MEDIA_MIME = new Map([
  ["image/jpeg", "jpg"],
  ["image/jpg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
  ["application/pdf", "pdf"],
  ["application/gpx+xml", "gpx"],
  ["text/xml", "gpx"],
]);

/**
 * F-03 修復：驗證上傳檔案魔術字節 (Magic Bytes) 並阻斷惡意 XML/XHTML 腳本注入
 */
function validateMediaMagicBytes(contentType, bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 4) return false;
  if (contentType === "image/jpeg" || contentType === "image/jpg") {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (contentType === "image/png") {
    return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  }
  if (contentType === "image/webp") {
    return bytes.byteLength >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  }
  if (contentType === "application/pdf") {
    return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
  }
  if (contentType === "application/gpx+xml" || contentType === "text/xml") {
    const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 4096)).trimStart().toLowerCase();
    if (!head.startsWith("<") || (!head.includes("<gpx") && !head.includes("<?xml"))) return false;
    if (head.includes("<script") || head.includes("http://www.w3.org/1999/xhtml")) return false;
    return true;
  }
  return false;
}

async function importHmacKey(secret) {
  const enc = new TextEncoder();
  return crypto.subtle.importKey(
    "raw",
    enc.encode(String(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
}

async function hmacSha256HexWithKey(cryptoKey, message) {
  const enc = new TextEncoder();
  const sigBuf = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(String(message)));
  return Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function hmacSha256Hex(secret, message) {
  const key = await importHmacKey(secret);
  return hmacSha256HexWithKey(key, message);
}

async function signMediaUrl(origin, mediaId, env, ttlSeconds = MEDIA_SIGN_TTL_SECONDS) {
  const masters = getMasterTokens(env);
  if (!masters.length) return null;
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const sig = await hmacSha256Hex(masters[0], `${mediaId}:${exp}`);
  return {
    signedUrl: `${origin}/api/v1/media/${encodeURIComponent(mediaId)}?exp=${exp}&sig=${sig}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

async function verifyMediaSignature(mediaId, expStr, sig, env) {
  const exp = Number(expStr);
  if (!sig || !Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) {
    return false;
  }
  const masters = getMasterTokens(env);
  for (const secret of masters) {
    const expected = await hmacSha256Hex(secret, `${mediaId}:${exp}`);
    if (timingSafeEqualStr(expected, String(sig))) {
      return true;
    }
  }
  return false;
}

function base64ToUint8Array(b64) {
  const clean = String(b64 || "").replace(/^data:[^;]+;base64,/, "").trim();
  const binStr = atob(clean);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return bytes;
}

function extractJsonObjectFromText(rawText) {
  if (rawText && typeof rawText === "object" && !Array.isArray(rawText)) {
    return rawText;
  }
  const str = String(rawText || "").trim();
  const fenced = str.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : str;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  const slice = candidate.slice(start, end + 1);
  try {
    return JSON.parse(slice);
  } catch {
    try {
      // Llama 等開源模型常誤把單引號寫成 \'（非法 JSON 跳脫），修正後重試解析
      return JSON.parse(slice.replace(/\\'/g, "'"));
    } catch {
      return null;
    }
  }
}

const DEFAULT_AI_TEXT_MODELS = [
  "@cf/meta/llama-3.1-8b-instruct-fast",
  "@cf/meta/llama-4-scout-17b-16e-instruct",
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
];

const DEFAULT_AI_VISION_MODELS = [
  "@cf/meta/llama-3.2-11b-vision-instruct",
  "@cf/moondream/moondream3.1-9B-A2B",
];

const DEFAULT_AI_GATEWAY_ID = "default";
const DEFAULT_MEDIA_QUOTA_BYTES = 50 * 1024 * 1024; // 每通道預設 50 MB R2 媒體配額防護

function resolveAiGatewayId(env) {
  const raw = String(env?.AI_GATEWAY_ID ?? DEFAULT_AI_GATEWAY_ID).trim();
  if (!raw || raw.toLowerCase() === "off" || raw.toLowerCase() === "none" || raw === "false") {
    return null;
  }
  return raw;
}

/**
 * Workers Analytics Engine 統一非同步遙測（R-06 強制規範：嚴格 1 個 index ≤ 96 bytes，絕不拋錯）
 */
function trackMetric(env, {
  event = "request",
  route = "/",
  method = "GET",
  status = 200,
  latencyMs = 0,
  bytes = 0,
  subjectId = "anon",
  extra = "",
} = {}) {
  if (!env?.ANALYTICS || typeof env.ANALYTICS.writeDataPoint !== "function") return;
  try {
    env.ANALYTICS.writeDataPoint({
      blobs: [
        String(event).slice(0, 64),
        String(route).slice(0, 128),
        String(method).slice(0, 16),
        `${Math.floor(Number(status || 200) / 100)}xx`,
        String(extra || "").slice(0, 128),
      ],
      doubles: [
        Math.max(0, Number(latencyMs) || 0),
        Math.max(0, Number(bytes) || 0),
        1,
      ],
      indexes: [String(subjectId || "anon").slice(0, 90)],
    });
  } catch {
    // 遙測寫入永不影響主流程
  }
}

/**
 * 統一呼叫 Workers AI：
 * 1. 優先經由 Cloudflare AI Gateway（預設 "default" 自動建立，支援 cacheTtl / skipCache）
 * 2. R-09 雙層防護：若 Gateway 層偶發異常（如 7003 / 403 / gateway），自動降級直連 env.AI.run()
 * 3. 多模型自動降級（防範 Cloudflare 模型淘汰 5028 錯誤）
 */
async function runWorkersAiWithFallback(env, { kind = "text", payload, skipCache = false, cacheTtl = 300 }) {
  const custom = kind === "vision" ? env.AI_VISION_MODEL : env.AI_TEXT_MODEL;
  const baseList = kind === "vision" ? DEFAULT_AI_VISION_MODELS : DEFAULT_AI_TEXT_MODELS;
  const candidates = Array.from(new Set([custom, ...baseList].filter((m) => typeof m === "string" && m.trim())));
  const gatewayId = resolveAiGatewayId(env);
  const aiOptions = gatewayId
    ? {
        gateway: {
          id: gatewayId,
          skipCache: Boolean(skipCache),
          ...(skipCache ? {} : { cacheTtl: Math.max(0, Number(cacheTtl) || 300) }),
        },
      }
    : undefined;

  let lastErr = null;
  for (const model of candidates) {
    try {
      const resp = aiOptions ? await env.AI.run(model, payload, aiOptions) : await env.AI.run(model, payload);
      return { resp, model, viaGateway: Boolean(aiOptions) };
    } catch (err) {
      const msg = err?.message || String(err);
      // R-09：若是 AI Gateway 層錯誤，立即同模型降級直連 Workers AI
      if (aiOptions && /gateway|7003|403|unauthorized|forbidden/i.test(msg)) {
        auditLog("ai_gateway_fallback_direct", { kind, model, gatewayId, error: msg });
        try {
          const directResp = await env.AI.run(model, payload);
          return { resp: directResp, model, viaGateway: false };
        } catch (directErr) {
          lastErr = directErr;
          auditLog("workers_ai_model_fallback", { kind, model, error: directErr?.message || String(directErr) });
          continue;
        }
      }
      lastErr = err;
      auditLog("workers_ai_model_fallback", { kind, model, error: msg });
    }
  }
  throw lastErr || new Error("所有 Workers AI 候選模型皆無法回應");
}

/**
 * 雙層 AI 每日配額防護（全站保護上限 + 每金鑰/用戶獨立上限，避免單一用戶耗盡全站額度）
 */
async function consumeAiDailyQuota(env, subjectId = "master", isAdmin = true) {
  const globalLimit = Math.max(1, Number(env.AI_DAILY_LIMIT) || 50);
  const perUserLimit = isAdmin
    ? globalLimit
    : Math.max(1, Math.min(globalLimit, Number(env.AI_PER_USER_DAILY_LIMIT) || 15));
  if (!env.TRIPS_DB) {
    return { allowed: true, used: 0, limit: perUserLimit, remaining: perUserLimit, scope: "none" };
  }
  const today = getTaipeiDateStr();
  const safeSubject = String(subjectId || "master").slice(0, 90);
  try {
    const globalRow = await env.TRIPS_DB.prepare(
      "SELECT count FROM ai_daily_usage WHERE usage_date = ?"
    ).bind(today).first();
    const globalCur = Number(globalRow?.count || 0);
    if (globalCur >= globalLimit) {
      return { allowed: false, used: globalCur, limit: globalLimit, remaining: 0, scope: "global" };
    }

    let userCur = 0;
    let hasPerUserTable = true;
    try {
      const userRow = await env.TRIPS_DB.prepare(
        "SELECT count FROM ai_user_daily_usage WHERE usage_date = ? AND subject_id = ?"
      ).bind(today, safeSubject).first();
      userCur = Number(userRow?.count || 0);
      if (userCur >= perUserLimit) {
        return { allowed: false, used: userCur, limit: perUserLimit, remaining: 0, scope: "user" };
      }
    } catch {
      // 尚未套用 0003_phase1_quotas.sql 時優雅降級為僅全站配額
      hasPerUserTable = false;
    }

    const stmts = [
      env.TRIPS_DB.prepare(
        `INSERT INTO ai_daily_usage (usage_date, count) VALUES (?, 1)
         ON CONFLICT(usage_date) DO UPDATE SET count = count + 1`
      ).bind(today),
    ];
    if (hasPerUserTable) {
      stmts.push(
        env.TRIPS_DB.prepare(
          `INSERT INTO ai_user_daily_usage (usage_date, subject_id, count) VALUES (?, ?, 1)
           ON CONFLICT(usage_date, subject_id) DO UPDATE SET count = count + 1`
        ).bind(today, safeSubject)
      );
    }
    await env.TRIPS_DB.batch(stmts);

    const nextUser = userCur + 1;
    const nextGlobal = globalCur + 1;
    const effectiveLimit = hasPerUserTable && !isAdmin ? perUserLimit : globalLimit;
    const effectiveUsed = hasPerUserTable && !isAdmin ? nextUser : nextGlobal;
    return {
      allowed: true,
      used: effectiveUsed,
      limit: effectiveLimit,
      remaining: Math.max(0, Math.min(globalLimit - nextGlobal, perUserLimit - nextUser)),
      scope: hasPerUserTable && !isAdmin ? "user" : "global",
    };
  } catch {
    return { allowed: true, used: 0, limit: perUserLimit, remaining: perUserLimit, scope: "fallback" };
  }
}

// ── v4.0 Phase 4：多租戶 JWT Session、Google OAuth RS256 驗簽與邀請碼控管 ────
const USER_SESSION_TTL_SEC = 30 * 24 * 60 * 60; // 30 天
const MAGIC_LINK_TTL_MS = 15 * 60 * 1000;       // 15 分鐘單次有效
const MAGIC_LINK_MAX_PER_15M = 2;               // R-03：防 Resend 100 封/天配額被刷爆
const MAX_CRON_CHANNELS_PER_RUN = 20;           // R-04：安全低於 Workers Free 50 subrequests 上限

function base64UrlEncodeBytes(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlEncodeStr(str) {
  return base64UrlEncodeBytes(new TextEncoder().encode(str));
}

function base64UrlDecodeToBytes(b64u) {
  const norm = String(b64u || "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 ? "=".repeat(4 - (norm.length % 4)) : "";
  const bin = atob(norm + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function extractCookie(request, name) {
  const cookieHeader = request.headers.get("Cookie") || "";
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return "";
}

function getJwtSecret(env) {
  return String(env?.JWT_SECRET || env?.MEDIA_SIGNING_SECRET || getMasterTokens(env)[0] || "").trim();
}

async function signUserJwt(env, claims, ttlSec = USER_SESSION_TTL_SEC) {
  const secret = getJwtSecret(env);
  if (!secret) throw new Error("伺服器尚未設定 JWT 簽章密鑰");
  const now = Math.floor(Date.now() / 1000);
  const headerB64 = base64UrlEncodeStr(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payloadB64 = base64UrlEncodeStr(JSON.stringify({ ...claims, iat: now, exp: now + ttlSec }));
  const data = `${headerB64}.${payloadB64}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
  return `${data}.${base64UrlEncodeBytes(sig)}`;
}

async function verifyUserJwt(env, token) {
  const secret = getJwtSecret(env);
  if (!secret || !token) return null;
  const parts = String(token).split(".");
  if (parts.length !== 3) return null;
  try {
    const [headerB64, payloadB64, sigB64] = parts;
    const header = JSON.parse(new TextDecoder().decode(base64UrlDecodeToBytes(headerB64)));
    if (header?.alg !== "HS256") return null;
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const expectedSig = new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${headerB64}.${payloadB64}`))
    );
    if (!timingSafeEqualStr(base64UrlEncodeBytes(expectedSig), sigB64)) return null;
    const payload = JSON.parse(new TextDecoder().decode(base64UrlDecodeToBytes(payloadB64)));
    if (!payload?.sub || !payload?.exp || Number(payload.exp) < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function buildSessionCookieHeader(jwt, clear = false) {
  if (clear) {
    return "ltp_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0";
  }
  return `ltp_session=${encodeURIComponent(jwt)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${USER_SESSION_TTL_SEC}`;
}

/**
 * R-02：透過 Web Crypto RS256 + Google JWKS 嚴格驗證 Google ID Token
 */
async function verifyGoogleIdToken(env, idToken) {
  const parts = String(idToken || "").split(".");
  if (parts.length !== 3) return { ok: false, error: "無效的 Google ID Token 格式" };
  try {
    const [headerB64, payloadB64, sigB64] = parts;
    const header = JSON.parse(new TextDecoder().decode(base64UrlDecodeToBytes(headerB64)));
    const payload = JSON.parse(new TextDecoder().decode(base64UrlDecodeToBytes(payloadB64)));
    if (header?.alg !== "RS256" || !header?.kid) {
      return { ok: false, error: "不支援的 Google Token 演算法" };
    }
    const now = Math.floor(Date.now() / 1000);
    if (!payload?.exp || Number(payload.exp) < now) {
      return { ok: false, error: "Google ID Token 已過期" };
    }
    if (!["https://accounts.google.com", "accounts.google.com"].includes(payload.iss)) {
      return { ok: false, error: "無效的 Google Token 簽發者 (iss)" };
    }
    if (env.GOOGLE_CLIENT_ID && payload.aud !== env.GOOGLE_CLIENT_ID) {
      return { ok: false, error: "Google Token aud 與本系統 Client ID 不符" };
    }
    if (payload.email_verified !== true || !payload.email) {
      return { ok: false, error: "Google 帳號 Email 尚未通過驗證" };
    }

    // 抓取並快取 Google JWKS（6 小時）
    const jwksUrl = "https://www.googleapis.com/oauth2/v3/certs";
    let jwks = null;
    try {
      const cache = typeof caches !== "undefined" ? caches.default : null;
      const cacheReq = new Request(jwksUrl);
      const cached = cache ? await cache.match(cacheReq) : null;
      if (cached) {
        jwks = await cached.json();
      } else {
        const res = await fetch(jwksUrl);
        if (!res.ok) return { ok: false, error: "無法取得 Google 公鑰 (JWKS)" };
        const text = await res.text();
        jwks = JSON.parse(text);
        if (cache) {
          await cache.put(cacheReq, new Response(text, {
            headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=21600" },
          }));
        }
      }
    } catch {
      return { ok: false, error: "Google 公鑰載入失敗" };
    }

    const jwk = (jwks?.keys || []).find((k) => k.kid === header.kid);
    if (!jwk) return { ok: false, error: "找不到對應的 Google 公鑰 kid" };

    const pubKey = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      pubKey,
      base64UrlDecodeToBytes(sigB64),
      new TextEncoder().encode(`${headerB64}.${payloadB64}`)
    );
    if (!valid) return { ok: false, error: "Google ID Token 簽章驗證失敗" };

    return {
      ok: true,
      email: String(payload.email).toLowerCase(),
      displayName: String(payload.name || payload.email.split("@")[0]).slice(0, 60),
      avatarUrl: String(payload.picture || "").slice(0, 300),
    };
  } catch (err) {
    return { ok: false, error: `Google Token 驗證例外：${err?.message || String(err)}` };
  }
}

async function upsertAuthUser(env, { email, displayName, avatarUrl = "", authProvider = "google", inviteCode = "" }) {
  const normEmail = String(email || "").trim().toLowerCase();
  if (!normEmail || !normEmail.includes("@")) {
    return { ok: false, status: 400, error: "無效的 Email 格式" };
  }
  const nowIso = new Date().toISOString();
  const existing = await env.TRIPS_DB.prepare(
    "SELECT id, email, display_name, avatar_url, auth_provider, role, storage_used_bytes, created_at FROM users WHERE email = ?"
  ).bind(normEmail).first();

  if (existing) {
    await env.TRIPS_DB.prepare(
      "UPDATE users SET last_login_at = ?, display_name = COALESCE(NULLIF(?, ''), display_name), avatar_url = COALESCE(NULLIF(?, ''), avatar_url) WHERE id = ?"
    ).bind(nowIso, displayName || "", avatarUrl || "", existing.id).run();
    return {
      ok: true,
      isNew: false,
      user: {
        id: existing.id,
        email: existing.email,
        displayName: displayName || existing.display_name,
        avatarUrl: avatarUrl || existing.avatar_url || "",
        role: existing.role,
      },
    };
  }

  // 新註冊用戶：必須提供有效且未額滿之邀請碼
  const code = String(inviteCode || "").trim();
  if (!code) {
    return { ok: false, status: 403, error: "本系統採邀請制註冊，請輸入有效邀請碼 (403)" };
  }
  const invRes = await env.TRIPS_DB.prepare(
    `UPDATE invite_codes
     SET used_count = used_count + 1
     WHERE code = ? AND revoked = 0 AND used_count < max_uses
       AND (expires_at IS NULL OR expires_at > ?)`
  ).bind(code, nowIso).run();
  if (Number(invRes?.meta?.changes || 0) < 1) {
    return { ok: false, status: 403, error: "邀請碼無效、已過期、已撤銷或名額已滿 (403)" };
  }

  const userId = `usr_${uuid().replace(/-/g, "").slice(0, 16)}`;
  const safeName = String(displayName || normEmail.split("@")[0]).slice(0, 60);
  await env.TRIPS_DB.prepare(
    `INSERT INTO users (id, email, display_name, avatar_url, auth_provider, role, storage_used_bytes, created_at, last_login_at)
     VALUES (?, ?, ?, ?, ?, 'user', 0, ?, ?)`
  ).bind(userId, normEmail, safeName, String(avatarUrl || "").slice(0, 300), authProvider, nowIso, nowIso).run();

  return {
    ok: true,
    isNew: true,
    user: { id: userId, email: normEmail, displayName: safeName, avatarUrl: avatarUrl || "", role: "user" },
  };
}

/**
 * 檢查多租戶旅程成員權限（Admin 與既有 Sub-Key 走原有邏輯；一般用戶嚴格查 trip_members / owner_id）
 */
async function checkTripMemberAccess(env, auth, channel, requiredPermission = "read") {
  if (!auth?.ok) return { allowed: false, status: 401, error: "未授權存取" };
  if (auth.role === "admin") return { allowed: true, memberRole: "owner" };
  if (auth.role === "subkey") return checkKeyAuthorization(auth, requiredPermission, channel);

  if (!env?.TRIPS_DB || !auth.userId) {
    return { allowed: false, status: 403, error: "權限不足 (403)" };
  }
  const trip = await env.TRIPS_DB.prepare(
    "SELECT id, owner_id FROM trips WHERE id = ?"
  ).bind(channel).first();

  // 若為全新旅程且要求寫入，自動由當前登入用戶建立並設為 owner
  if (!trip) {
    if (requiredPermission === "write") {
      const nowIso = new Date().toISOString();
      await env.TRIPS_DB.prepare(
        `INSERT OR IGNORE INTO trips (id, legacy_channel, title, revision, owner_id, created_at, updated_at)
         VALUES (?, ?, ?, 0, ?, ?, ?)`
      ).bind(channel, channel, channel, auth.userId, nowIso, nowIso).run();
      await env.TRIPS_DB.prepare(
        `INSERT OR IGNORE INTO trip_members (trip_id, user_id, role, joined_at)
         VALUES (?, ?, 'owner', ?)`
      ).bind(channel, auth.userId, nowIso).run();
      return { allowed: true, memberRole: "owner" };
    }
    return { allowed: false, status: 403, error: `權限不足：您尚未加入旅程「${channel}」(403)` };
  }

  if (trip.owner_id === auth.userId) {
    return { allowed: true, memberRole: "owner" };
  }
  const member = await env.TRIPS_DB.prepare(
    "SELECT role FROM trip_members WHERE trip_id = ? AND user_id = ?"
  ).bind(channel, auth.userId).first();
  if (!member) {
    return { allowed: false, status: 403, error: `權限不足：您無權存取旅程「${channel}」(403)` };
  }
  const role = member.role || "viewer";
  if (requiredPermission === "read") return { allowed: true, memberRole: role };
  if ((requiredPermission === "write" || requiredPermission === "delete") && (role === "owner" || role === "editor")) {
    return { allowed: true, memberRole: role };
  }
  if (requiredPermission === "admin" && role === "owner") {
    return { allowed: true, memberRole: role };
  }
  return { allowed: false, status: 403, error: `權限不足：您的角色 (${role}) 無法執行「${requiredPermission}」(403)` };
}

/**
 * 解析環境變數中的 Master Token 清單（支援以逗號分隔多組靜態 Master Token）
 */
function getMasterTokens(env) {
  const rawMaster = env.API_SECRET_TOKEN || env.SHARE_SECRET_TOKEN || "";
  return String(rawMaster)
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * 驗證請求 Token（同時支援 Master Token 清單與 KV 動態子金鑰）
 */
async function authenticateApiRequest(request, env) {
  const masterTokens = getMasterTokens(env);
  if (masterTokens.length === 0) {
    return {
      ok: false,
      status: 503,
      error: "伺服器尚未配置 API_SECRET_TOKEN (或 SHARE_SECRET_TOKEN)，拒絕未受保護的 API 存取",
    };
  }

  const providedToken = extractAuthToken(request) || extractCookie(request, "ltp_session");
  if (!providedToken) {
    return {
      ok: false,
      status: 401,
      error: "未授權存取 (401 Unauthorized)：請於 Authorization: Bearer <TOKEN>、X-API-Key 或登入 Session 提供有效憑證",
    };
  }

  // 1. 先比對是否為 Master Token (支援多組逗號分隔之管理員金鑰)
  for (const master of masterTokens) {
    if (timingSafeEqualStr(providedToken, master)) {
      return {
        ok: true,
        role: "admin",
        keyId: "master",
        label: "Master Admin Token",
        permissions: ["read", "write", "delete", "admin"],
        allowedChannels: ["*"],
      };
    }
  }

  // 2. 再比對子金鑰註冊表（D1 優先，未綁定 D1 時回退 KV；皆以 SHA-256 雜湊比對）
  if (hasApiStorage(env)) {
    const tokenHash = await sha256Hex(providedToken);
    let matched = null;
    if (env.TRIPS_DB) {
      matched = await d1FindSubKeyByHash(env, tokenHash);
    } else if (env.SHARED_TRIPS) {
      const registry = await loadSubKeysRegistry(env.SHARED_TRIPS);
      matched = registry.find((k) => k && k.tokenHash && timingSafeEqualStr(k.tokenHash, tokenHash)) || null;
    }

    if (matched) {
      if (matched.expiresAt && new Date(matched.expiresAt).getTime() < Date.now()) {
        return {
          ok: false,
          status: 401,
          error: `未授權存取：子金鑰「${matched.label || matched.id}」已過期`,
        };
      }
      return {
        ok: true,
        role: "subkey",
        keyId: matched.id,
        label: matched.label || matched.id,
        permissions: Array.isArray(matched.permissions) ? matched.permissions : ["read", "write"],
        allowedChannels: Array.isArray(matched.allowedChannels) && matched.allowedChannels.length > 0
          ? matched.allowedChannels
          : ["*"],
        expiresAt: matched.expiresAt || null,
      };
    }
  }

  // 3. Phase 4 多租戶 User Session JWT（支援 Authorization: Bearer 或 First-Party Cookie ltp_session）
  if (providedToken.split(".").length === 3) {
    const jwtPayload = await verifyUserJwt(env, providedToken);
    if (jwtPayload?.sub) {
      return {
        ok: true,
        role: jwtPayload.role === "admin" ? "admin" : "user",
        keyId: jwtPayload.sub,
        userId: jwtPayload.sub,
        email: jwtPayload.email || "",
        label: jwtPayload.name || jwtPayload.email || jwtPayload.sub,
        permissions: ["read", "write", "delete"],
        allowedChannels: ["*"],
      };
    }
  }

  return {
    ok: false,
    status: 401,
    error: "未授權存取 (401 Unauthorized)：無效或已撤銷的 API 金鑰",
  };
}

/**
 * 檢查金鑰是否具備指定動作與通道之權限
 */
function checkKeyAuthorization(auth, requiredPermission, targetChannel = "default") {
  if (!auth?.ok) {
    return { allowed: false, status: auth?.status || 401, error: auth?.error || "未授權" };
  }
  if (auth.role === "admin") {
    return { allowed: true };
  }
  // F-09 修復：Fail-Closed，若子金鑰異常缺少 allowedChannels 欄位一律拒絕，不得預設放行全頻道
  const channels = Array.isArray(auth.allowedChannels) ? auth.allowedChannels : [];
  if (!channels.includes("*") && !channels.includes(targetChannel)) {
    return {
      allowed: false,
      status: 403,
      error: `權限不足 (403 Forbidden)：子金鑰「${auth.label}」未獲授權存取通道 "${targetChannel}"`,
    };
  }
  const perms = auth.permissions || [];
  if (!perms.includes(requiredPermission) && !perms.includes("admin")) {
    return {
      allowed: false,
      status: 403,
      error: `權限不足 (403 Forbidden)：子金鑰「${auth.label}」缺少 "${requiredPermission}" 權限`,
    };
  }
  return { allowed: true };
}

/**
 * 從 Request Header 提取認證 Token (支援 Authorization: Bearer <TOKEN>、X-API-Key、X-Share-Token)
 */
function extractAuthToken(request) {
  const authHeader = request.headers.get("Authorization") || "";
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  if (bearerMatch && bearerMatch[1]) return bearerMatch[1].trim();
  const apiKey = request.headers.get("X-API-Key") || "";
  if (apiKey.trim()) return apiKey.trim();
  const shareToken = request.headers.get("X-Share-Token") || "";
  return shareToken.trim();
}

/**
 * 規範化通道名稱 (僅允許英數字、底線與連字號，最長 64 字元)
 */
function sanitizeChannel(raw) {
  const cleaned = String(raw || "default").trim();
  if (/^[a-zA-Z0-9_-]{1,64}$/.test(cleaned)) return cleaned;
  return "default";
}

/**
 * 依 id 合併陣列（若傳入項目無 id 則自動補上 UUID）
 */
function mergeItemsById(existingArr = [], incomingArr = [], prefix = "item") {
  const safeExisting = Array.isArray(existingArr) ? existingArr : [];
  const safeIncoming = Array.isArray(incomingArr) ? incomingArr : [];
  const map = new Map();

  safeExisting.forEach((item) => {
    if (item && typeof item === "object") {
      const id = String(item.id || `${prefix}_${uuid()}`);
      map.set(id, { ...item, id });
    }
  });

  safeIncoming.forEach((item) => {
    if (item && typeof item === "object") {
      const id = String(item.id || `${prefix}_${uuid()}`);
      const prev = map.get(id) || {};
      map.set(id, { ...prev, ...item, id });
    }
  });

  return Array.from(map.values());
}

/**
 * 將外部傳入的單筆簡寫 (ticket / hotel / activity / place...) 或整包 JSON 合併至既有雲端狀態
 */
export function mergeIngestPayload(existingPayload = {}, incomingRaw = {}, mode = "merge") {
  const incoming = { ...incomingRaw };

  // 支援單筆簡寫欄位自動轉為陣列
  const singularMappings = [
    ["ticket", "tickets"],
    ["hotel", "hotels"],
    ["activity", "activities"],
    ["place", "places"],
    ["day", "days"],
    ["reservation", "reservations"],
    ["expense", "expenses"],
    ["packingItem", "packingItems"],
    ["todo", "todos"],
    ["collabItem", "collabItems"],
    ["collection", "collections"],
    ["journalEntry", "journalEntries"],
    ["vacayLeave", "vacayLeaves"],
    ["atlasEntry", "atlasBucket"],
  ];

  for (const [singular, plural] of singularMappings) {
    if (incoming[singular] && typeof incoming[singular] === "object" && !Array.isArray(incoming[singular])) {
      incoming[plural] = [
        ...(Array.isArray(incoming[plural]) ? incoming[plural] : []),
        incoming[singular],
      ];
      delete incoming[singular];
    }
  }

  const base = mode === "replace" || !existingPayload || typeof existingPayload !== "object"
    ? {}
    : existingPayload;

  const arrayFields = [
    ["tickets", "ticket"],
    ["hotels", "hotel"],
    ["activities", "act"],
    ["places", "place"],
    ["days", "day"],
    ["reservations", "res"],
    ["expenses", "exp"],
    ["packingItems", "pack"],
    ["todos", "todo"],
    ["collabItems", "collab"],
    ["collections", "col"],
    ["journalEntries", "jrn"],
    ["vacayLeaves", "vac"],
    ["atlasBucket", "atl"],
  ];

  const merged = {
    schemaVersion: 2,
    ...(base.trip || incoming.trip
      ? { trip: mode === "replace" ? incoming.trip : { ...(base.trip || {}), ...(incoming.trip || {}) } }
      : {}),
    tripLabels: mode === "replace"
      ? (incoming.tripLabels || {})
      : { ...(base.tripLabels || {}), ...(incoming.tripLabels || {}) },
    tripBudgets: mode === "replace"
      ? (incoming.tripBudgets || {})
      : { ...(base.tripBudgets || {}), ...(incoming.tripBudgets || {}) },
    tripOverrides: mode === "replace"
      ? (incoming.tripOverrides || { version: 1, segTripId: {}, removedSegIds: [], tripOrder: [] })
      : {
          version: 1,
          segTripId: { ...(base.tripOverrides?.segTripId || {}), ...(incoming.tripOverrides?.segTripId || {}) },
          removedSegIds: Array.from(
            new Set([...(base.tripOverrides?.removedSegIds || []), ...(incoming.tripOverrides?.removedSegIds || [])])
          ),
          tripOrder: incoming.tripOverrides?.tripOrder?.length
            ? incoming.tripOverrides.tripOrder
            : (base.tripOverrides?.tripOrder || []),
        },
  };

  for (const [field, prefix] of arrayFields) {
    if (mode === "replace") {
      merged[field] = Array.isArray(incoming[field])
        ? mergeItemsById([], incoming[field], prefix)
        : [];
    } else if (Array.isArray(incoming[field])) {
      merged[field] = mergeItemsById(base[field], incoming[field], prefix);
    } else if (Array.isArray(base[field])) {
      merged[field] = base[field];
    } else {
      merged[field] = [];
    }
  }

  return merged;
}

const WS_TICKET_TTL_MS = 60 * 1000;

/**
 * Phase CF-4：透過 Durable Objects (TripRoomDO) 非同步廣播頻道版本異動
 */
async function notifyTripRoomOps(env, ctx, channel, revision, ops = [], actor = null) {
  if (!env?.TRIP_ROOMS || !channel || !revision) return;
  const doTask = async () => {
    try {
      const id = env.TRIP_ROOMS.idFromName(channel);
      const stub = env.TRIP_ROOMS.get(id);
      await stub.fetch(new Request("https://trip-room.internal/broadcast", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "op_applied",
          channel,
          revision,
          ops,
          actor: actor || null,
          ts: new Date().toISOString(),
        }),
      }));
    } catch (err) {
      auditLog("realtime_ops_broadcast_error", { channel, revision, error: err?.message || String(err) });
    }
  };
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(doTask());
  } else {
    await doTask();
  }
}

// ── v4.0 Phase 2：D1 項目列正規化引擎 (trips + trip_items) 與舊 channels 雙讀懶遷移 ──
const ALLOWED_TRIP_ITEM_TYPES = new Set([
  "tickets", "hotels", "activities", "places", "dayPlans", "expenses",
  "todos", "packing", "reservations", "journals", "collabItems",
  "collections", "vacayLeaves", "atlasBucket", "journalEntries",
  "settlementLogs", "overrides", "meta",
]);
const MAX_SINGLE_ITEM_BYTES = 90 * 1024; // 安全低於 D1 單句 100 KB 上限
const MAX_OPS_PER_BATCH = 100;

async function ensureTripItemsInitialized(env, channel) {
  if (!env?.TRIPS_DB) return { ok: false, error: "D1 (TRIPS_DB) 尚未綁定" };
  const existing = await env.TRIPS_DB.prepare(
    "SELECT id, legacy_channel, title, revision, live_share_token, live_share_include_costs, owner_id, created_at, updated_at FROM trips WHERE id = ?"
  ).bind(channel).first();
  if (existing) {
    return { ok: true, trip: existing, lazyMigrated: false };
  }

  const nowIso = new Date().toISOString();
  // 檢查舊 channels 表（及 KV 懶遷移資料）是否存在既有行程資料
  const legacyRow = await env.TRIPS_DB.prepare(
    "SELECT revision, payload_json, updated_at FROM channels WHERE channel = ?"
  ).bind(channel).first();

  let legacyRev = Number(legacyRow?.revision || 0);
  let legacyPayload = null;
  if (legacyRow?.payload_json) {
    try {
      legacyPayload = JSON.parse(legacyRow.payload_json);
    } catch {
      legacyPayload = null;
    }
  }

  const tripTitle = String(legacyPayload?.trip?.title || legacyPayload?.title || channel).slice(0, 120);
  const updatedAt = legacyRow?.updated_at || nowIso;

  // 建立 trips 主列（INSERT OR IGNORE 防止併發首次讀取競態）
  await env.TRIPS_DB.prepare(
    `INSERT OR IGNORE INTO trips (id, legacy_channel, title, revision, owner_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'master', ?, ?)`
  ).bind(channel, channel, tripTitle, legacyRev, updatedAt, updatedAt).run();

  let migratedCount = 0;
  if (legacyPayload && typeof legacyPayload === "object") {
    const insertStmts = [];
    for (const [key, val] of Object.entries(legacyPayload)) {
      if (!ALLOWED_TRIP_ITEM_TYPES.has(key)) continue;
      if (Array.isArray(val)) {
        for (let idx = 0; idx < val.length; idx++) {
          const item = val[idx];
          if (!item || typeof item !== "object") continue;
          const itemId = String(item.id || `${key}_${idx}`).slice(0, 128);
          const dataJson = JSON.stringify(item);
          if (new TextEncoder().encode(dataJson).byteLength > MAX_SINGLE_ITEM_BYTES) continue;
          insertStmts.push(
            env.TRIPS_DB.prepare(
              `INSERT OR IGNORE INTO trip_items (trip_id, item_type, item_id, version, trip_revision, data_json, deleted, updated_by, updated_at)
               VALUES (?, ?, ?, 1, ?, ?, 0, 'legacy_migration', ?)`
            ).bind(channel, key, itemId, Math.max(1, legacyRev), dataJson, updatedAt)
          );
          migratedCount += 1;
        }
      } else if (val && typeof val === "object" && key === "meta") {
        const dataJson = JSON.stringify(val);
        if (new TextEncoder().encode(dataJson).byteLength <= MAX_SINGLE_ITEM_BYTES) {
          insertStmts.push(
            env.TRIPS_DB.prepare(
              `INSERT OR IGNORE INTO trip_items (trip_id, item_type, item_id, version, trip_revision, data_json, deleted, updated_by, updated_at)
               VALUES (?, 'meta', 'default', 1, ?, ?, 0, 'legacy_migration', ?)`
            ).bind(channel, Math.max(1, legacyRev), dataJson, updatedAt)
          );
          migratedCount += 1;
        }
      }
    }
    // 依官方文件：db.batch() 整批僅計 1 次 Worker subrequest，每 80 句分批確保安全
    for (let i = 0; i < insertStmts.length; i += 80) {
      await env.TRIPS_DB.batch(insertStmts.slice(i, i + 80));
    }
    if (migratedCount > 0) {
      auditLog("d1_trip_items_lazy_migrated", { channel, legacyRev, migratedCount });
    }
  }

  const trip = await env.TRIPS_DB.prepare(
    "SELECT id, legacy_channel, title, revision, live_share_token, live_share_include_costs, owner_id, created_at, updated_at FROM trips WHERE id = ?"
  ).bind(channel).first();
  return { ok: true, trip, lazyMigrated: migratedCount > 0, migratedCount };
}

async function d1ReadTripOps(env, channel, { sinceRevision = 0, itemType = null } = {}) {
  const init = await ensureTripItemsInitialized(env, channel);
  if (!init.ok) return init;
  const rev = Number(init.trip?.revision || 0);
  const since = Math.max(0, Number(sinceRevision) || 0);

  let rowsRes;
  if (itemType && ALLOWED_TRIP_ITEM_TYPES.has(itemType)) {
    rowsRes = await env.TRIPS_DB.prepare(
      `SELECT item_type, item_id, version, trip_revision, data_json, deleted, updated_by, updated_at
       FROM trip_items
       WHERE trip_id = ? AND trip_revision > ? AND item_type = ?
       ORDER BY trip_revision ASC`
    ).bind(channel, since, itemType).all();
  } else {
    rowsRes = await env.TRIPS_DB.prepare(
      `SELECT item_type, item_id, version, trip_revision, data_json, deleted, updated_by, updated_at
       FROM trip_items
       WHERE trip_id = ? AND trip_revision > ?
       ORDER BY trip_revision ASC`
    ).bind(channel, since).all();
  }

  const items = [];
  const deletedItems = [];
  for (const r of rowsRes?.results || []) {
    if (Number(r.deleted) === 1) {
      deletedItems.push({
        type: r.item_type,
        id: r.item_id,
        version: Number(r.version),
        tripRevision: Number(r.trip_revision),
        updatedBy: r.updated_by,
        updatedAt: r.updated_at,
      });
    } else {
      let data = {};
      try { data = JSON.parse(r.data_json); } catch { data = {}; }
      items.push({
        type: r.item_type,
        id: r.item_id,
        version: Number(r.version),
        tripRevision: Number(r.trip_revision),
        updatedBy: r.updated_by,
        updatedAt: r.updated_at,
        data,
      });
    }
  }

  return {
    ok: true,
    channel,
    revision: rev,
    incremental: since > 0,
    lazyMigrated: init.lazyMigrated,
    items,
    deletedItems,
  };
}

async function d1ApplyTripOps(env, channel, rawOps, actor = "master") {
  if (!Array.isArray(rawOps) || rawOps.length === 0 || rawOps.length > MAX_OPS_PER_BATCH) {
    return { ok: false, status: 400, error: `ops 必須為 1 至 ${MAX_OPS_PER_BATCH} 筆的非空陣列` };
  }
  const init = await ensureTripItemsInitialized(env, channel);
  if (!init.ok) return { ok: false, status: 500, error: init.error };

  const normalized = [];
  for (const raw of rawOps) {
    const op = raw?.op === "delete" ? "delete" : "upsert";
    const type = String(raw?.type || "").trim();
    const id = String(raw?.id || raw?.data?.id || "").trim();
    if (!ALLOWED_TRIP_ITEM_TYPES.has(type)) {
      return { ok: false, status: 400, error: `不支援的 item type: ${type}` };
    }
    if (!id || id.length > 128) {
      return { ok: false, status: 400, error: "每筆 op 皆須提供長度 1~128 字元的 id" };
    }
    let dataJson = "{}";
    if (op === "upsert") {
      if (!raw?.data || typeof raw.data !== "object" || Array.isArray(raw.data)) {
        return { ok: false, status: 400, error: `upsert (${type}:${id}) 缺少有效的 data 物件` };
      }
      dataJson = JSON.stringify({ ...raw.data, id });
      if (new TextEncoder().encode(dataJson).byteLength > MAX_SINGLE_ITEM_BYTES) {
        return { ok: false, status: 413, error: `單筆項目 (${type}:${id}) 超過 90KB 上限` };
      }
    }
    const baseVersion = raw?.baseVersion !== undefined && raw?.baseVersion !== null
      ? Number(raw.baseVersion)
      : null;
    normalized.push({ op, type, id, baseVersion, dataJson, data: op === "upsert" ? { ...raw.data, id } : null });
  }

  // 檢查單筆樂觀鎖（僅比對該 (item_type, item_id) 的 version，不同項目併發永不互撞 409！）
  const existingMap = new Map();
  for (const item of normalized) {
    const row = await env.TRIPS_DB.prepare(
      "SELECT version, data_json, deleted FROM trip_items WHERE trip_id = ? AND item_type = ? AND item_id = ?"
    ).bind(channel, item.type, item.id).first();
    existingMap.set(`${item.type}:${item.id}`, row || null);
    if (item.baseVersion !== null) {
      const currentVer = row ? Number(row.version) : 0;
      if (currentVer !== item.baseVersion) {
        let currentData = null;
        if (row?.data_json) {
          try { currentData = JSON.parse(row.data_json); } catch { currentData = null; }
        }
        return {
          ok: false,
          status: 409,
          error: `單筆版本衝突 (${item.type}:${item.id})：預期 v${item.baseVersion}，雲端目前為 v${currentVer}`,
          conflict: {
            type: item.type,
            id: item.id,
            expectedVersion: item.baseVersion,
            currentVersion: currentVer,
            deleted: Boolean(row?.deleted),
            currentData,
          },
        };
      }
    }
  }

  const nowIso = new Date().toISOString();
  // 原子遞增 trips.revision
  await env.TRIPS_DB.prepare(
    "UPDATE trips SET revision = revision + 1, updated_at = ? WHERE id = ?"
  ).bind(nowIso, channel).run();
  const revRow = await env.TRIPS_DB.prepare(
    "SELECT revision FROM trips WHERE id = ?"
  ).bind(channel).first();
  const nextRevision = Number(revRow?.revision || 1);

  const stmts = [];
  const appliedOps = [];
  for (const item of normalized) {
    const prev = existingMap.get(`${item.type}:${item.id}`);
    const nextVersion = prev ? Number(prev.version) + 1 : 1;
    if (item.op === "delete") {
      stmts.push(
        env.TRIPS_DB.prepare(
          `INSERT INTO trip_items (trip_id, item_type, item_id, version, trip_revision, data_json, deleted, updated_by, updated_at)
           VALUES (?, ?, ?, ?, ?, '{}', 1, ?, ?)
           ON CONFLICT(trip_id, item_type, item_id) DO UPDATE SET
             version = version + 1,
             trip_revision = excluded.trip_revision,
             deleted = 1,
             updated_by = excluded.updated_by,
             updated_at = excluded.updated_at`
        ).bind(channel, item.type, item.id, nextVersion, nextRevision, actor, nowIso)
      );
      appliedOps.push({ op: "delete", type: item.type, id: item.id, version: nextVersion, tripRevision: nextRevision });
    } else {
      stmts.push(
        env.TRIPS_DB.prepare(
          `INSERT INTO trip_items (trip_id, item_type, item_id, version, trip_revision, data_json, deleted, updated_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
           ON CONFLICT(trip_id, item_type, item_id) DO UPDATE SET
             version = version + 1,
             trip_revision = excluded.trip_revision,
             data_json = excluded.data_json,
             deleted = 0,
             updated_by = excluded.updated_by,
             updated_at = excluded.updated_at`
        ).bind(channel, item.type, item.id, nextVersion, nextRevision, item.dataJson, actor, nowIso)
      );
      appliedOps.push({ op: "upsert", type: item.type, id: item.id, version: nextVersion, tripRevision: nextRevision, data: item.data });
    }
  }

  for (let i = 0; i < stmts.length; i += 80) {
    await env.TRIPS_DB.batch(stmts.slice(i, i + 80));
  }

  return {
    ok: true,
    channel,
    revision: nextRevision,
    appliedCount: appliedOps.length,
    ops: appliedOps,
    updatedAt: nowIso,
  };
}

async function notifyTripRoomRevision(env, ctx, channel, revision, actor = null) {
  if (!env?.TRIP_ROOMS || !channel || !revision) return;
  const doTask = async () => {
    try {
      const id = env.TRIP_ROOMS.idFromName(channel);
      const stub = env.TRIP_ROOMS.get(id);
      await stub.fetch(new Request("https://trip-room.internal/broadcast", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "revision_bumped",
          channel,
          revision,
          actor: actor || null,
          ts: new Date().toISOString(),
        }),
      }));
    } catch (err) {
      auditLog("realtime_broadcast_error", { channel, revision, error: err?.message || String(err) });
    }
  };

  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(doTask());
  } else {
    await doTask();
  }
}

/**
 * Phase CF-4：驗證 Cloudflare Turnstile 權杖
 */
async function verifyTurnstileToken(token, remoteIp, env) {
  if (!env?.TURNSTILE_SECRET_KEY) return { ok: true, skipped: true };
  if (!token || typeof token !== "string") {
    return { ok: false, status: 403, error: "缺少人機驗證權杖 (Turnstile token required)", turnstileRequired: true };
  }
  try {
    const payload = new URLSearchParams();
    payload.set("secret", env.TURNSTILE_SECRET_KEY);
    payload.set("response", token.trim());
    if (remoteIp) payload.set("remoteip", remoteIp);

    const res = await fetchWithTimeout("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: payload.toString(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
      return {
        ok: false,
        status: 403,
        error: "人機驗證未通過，請重新操作 (Turnstile verification failed)",
        codes: Array.isArray(data["error-codes"]) ? data["error-codes"] : [],
      };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: `人機驗證服務暫時無法連線：${err?.message || String(err)}`,
    };
  }
}

/**
 * Phase CF-4：Durable Object 即時旅伴廣播室（SQLite-backed + Hibernatable WebSockets）
 * - 支援多裝置連線 Presence 計數與 revision_bumped 即時廣播
 * - 使用 ctx.acceptWebSocket(server) 達成 Hibernation（待機零 CPU 耗時，完全相容 Free Plan）
 */
const SENSITIVE_PRICE_KEYS = ["price", "priceTWD", "priceTotal", "totalCostTWD", "cost", "budget"];

function stripSensitivePricesFromObject(obj) {
  if (!obj || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.map(stripSensitivePricesFromObject);
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SENSITIVE_PRICE_KEYS.includes(k)) continue;
    out[k] = typeof v === "object" && v !== null ? stripSensitivePricesFromObject(v) : v;
  }
  return out;
}

function sanitizeOpsForViewer(ops, includeCosts) {
  if (!Array.isArray(ops)) return [];
  if (includeCosts) return ops;
  return ops
    .filter((o) => o?.type !== "expenses" && o?.type !== "settlementLogs")
    .map((o) => (o?.data ? { ...o, data: stripSensitivePricesFromObject(o.data) } : o));
}

export class TripRoomDO {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    // Phase 3：Edge 自動回應 "ping" -> "pong"，完全不喚醒 DO、0 耗時、0 計費
    if (
      typeof this.ctx?.setWebSocketAutoResponse === "function" &&
      typeof globalThis.WebSocketRequestResponsePair === "function"
    ) {
      try {
        this.ctx.setWebSocketAutoResponse(new globalThis.WebSocketRequestResponsePair("ping", "pong"));
      } catch {
        // ignore in mock/test environments
      }
    }
  }

  _getSocketMeta(ws) {
    try {
      return typeof ws.deserializeAttachment === "function" ? ws.deserializeAttachment() : null;
    } catch {
      return null;
    }
  }

  _broadcastJson(payload, excludeWs = null) {
    const sockets = typeof this.ctx?.getWebSockets === "function" ? this.ctx.getWebSockets() : [];
    const defaultSerialized = JSON.stringify(payload);
    let delivered = 0;
    for (const ws of sockets) {
      if (excludeWs && ws === excludeWs) continue;
      try {
        // Phase 3 + F-02：對未授權金額之 Live 唯讀觀看者，於 DO 端強制過濾費用與價格欄位
        if (payload?.type === "op_applied") {
          const meta = this._getSocketMeta(ws);
          if (meta?.role === "viewer" && !meta?.includeCosts) {
            const filteredOps = sanitizeOpsForViewer(payload.ops, false);
            if (filteredOps.length === 0) continue;
            ws.send(JSON.stringify({ ...payload, ops: filteredOps }));
            delivered += 1;
            continue;
          }
        }
        ws.send(defaultSerialized);
        delivered += 1;
      } catch {
        // 忽略已斷線的 socket
      }
    }
    return delivered;
  }

  _collectMembers(excludeWs = null) {
    const sockets = typeof this.ctx?.getWebSockets === "function" ? this.ctx.getWebSockets() : [];
    const active = excludeWs ? sockets.filter((s) => s !== excludeWs) : sockets;
    const members = active.slice(0, 50).map((s) => {
      const m = this._getSocketMeta(s) || {};
      return {
        label: String(m.label || "member").slice(0, 40),
        role: m.role === "viewer" ? "viewer" : "editor",
        activeDay: m.activeDay ?? null,
        editingKey: m.editingKey || null,
      };
    });
    return { count: active.length, members };
  }

  _broadcastPresence(channel, excludeWs = null) {
    const { count, members } = this._collectMembers(excludeWs);
    return this._broadcastJson({
      type: "presence",
      channel: channel || "default",
      count,
      members,
      ts: new Date().toISOString(),
    }, excludeWs);
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/presence" && request.method === "GET") {
      const { count, members } = this._collectMembers();
      return new Response(JSON.stringify({ ok: true, count, members }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (url.pathname === "/broadcast" && request.method === "POST") {
      let body = {};
      try {
        body = await request.json();
      } catch {
        return new Response(JSON.stringify({ error: "Invalid JSON" }), { status: 400 });
      }
      const delivered = this._broadcastJson(body);
      return new Response(JSON.stringify({ ok: true, delivered }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (url.pathname === "/connect") {
      const upgradeHeader = (request.headers.get("Upgrade") || "").toLowerCase();
      if (upgradeHeader !== "websocket") {
        return new Response("Expected Upgrade: websocket", { status: 426 });
      }
      const channel = sanitizeChannel(url.searchParams.get("channel"));
      const label = (url.searchParams.get("label") || "member").slice(0, 60);
      const keyId = (url.searchParams.get("keyId") || "master").slice(0, 60);
      const role = url.searchParams.get("role") === "viewer" ? "viewer" : "editor";
      const includeCosts = url.searchParams.get("includeCosts") === "1";

      // globalThis.WebSocketPair 為 Cloudflare Workers 內建 API
      const pair = new globalThis.WebSocketPair();
      const [client, server] = Object.values(pair);

      if (typeof server.serializeAttachment === "function") {
        server.serializeAttachment({
          channel,
          label,
          keyId,
          role,
          includeCosts,
          activeDay: null,
          editingKey: null,
          connectedAt: Date.now(),
        });
      }
      this.ctx.acceptWebSocket(server);
      this._broadcastPresence(channel);

      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response("Not Found", { status: 404 });
  }

  webSocketMessage(ws, message) {
    try {
      const text = typeof message === "string" ? message : "";
      if (text === "ping") {
        ws.send(JSON.stringify({ type: "pong", ts: Date.now() }));
        return;
      }
      const parsed = JSON.parse(text);
      if (parsed?.type === "ping") {
        ws.send(JSON.stringify({ type: "pong", ts: Date.now() }));
        return;
      }
      if (parsed?.type === "focus") {
        const meta = this._getSocketMeta(ws) || { channel: "default", label: "member", role: "editor" };
        // 唯讀觀看者僅可回報 activeDay，不可宣告 editingKey 軟鎖定
        const nextMeta = {
          ...meta,
          activeDay: Number.isInteger(Number(parsed.activeDay)) ? Number(parsed.activeDay) : null,
          editingKey: meta.role === "viewer" ? null : (parsed.editingKey ? String(parsed.editingKey).slice(0, 140) : null),
        };
        if (typeof ws.serializeAttachment === "function") {
          ws.serializeAttachment(nextMeta);
        }
        this._broadcastPresence(nextMeta.channel);
      }
    } catch {
      // 忽略無法解析之心跳或訊息
    }
  }

  webSocketClose(ws) {
    let channel = "default";
    try {
      const meta = typeof ws.deserializeAttachment === "function" ? ws.deserializeAttachment() : null;
      if (meta?.channel) channel = meta.channel;
    } catch {
      // ignore
    }
    this._broadcastPresence(channel, ws);
  }

  webSocketError(ws) {
    try {
      ws.close(1011, "WebSocket error");
    } catch {
      // ignore
    }
    this.webSocketClose(ws);
  }
}

// ── v4.1.0 原生 Rate Limiter 輔助（未綁定時優雅回退，不中斷本地測試） ──────────
async function checkNativeRateLimit(env, bucketName, key) {
  const limiter = env?.[bucketName];
  if (!limiter || typeof limiter.limit !== "function") {
    return { allowed: true, native: false };
  }
  try {
    const res = await limiter.limit({ key: String(key || "anonymous").slice(0, 128) });
    return { allowed: Boolean(res?.success), native: true };
  } catch {
    return { allowed: true, native: false };
  }
}

// ── v4.1.0 Cloudflare AI Search（強制鎖定 R2 media/<channel>/ 防跨團資料外洩） ──
async function searchChannelR2Docs(env, channel, query, maxResults = 3) {
  const safeChannel = sanitizeChannel(channel);
  const cleanQuery = String(query || "").trim().slice(0, 2000);
  if (!env?.TRIP_SEARCH || typeof env.TRIP_SEARCH.search !== "function") {
    return { available: false, results: [], folder: `media/${safeChannel}/` };
  }
  if (!cleanQuery) {
    return { available: true, results: [], folder: `media/${safeChannel}/` };
  }
  // 官方規範：R2 folder metadata 必須帶結尾斜線 '/'
  const folderPrefix = `media/${safeChannel}/`;
  const raw = await env.TRIP_SEARCH.search({
    query: cleanQuery,
    max_num_results: Math.max(1, Math.min(10, Number(maxResults) || 3)),
    filters: {
      type: "eq",
      key: "folder",
      value: folderPrefix,
    },
  });
  const rows = Array.isArray(raw?.data) ? raw.data : (Array.isArray(raw?.results) ? raw.results : []);
  const results = rows.map((item) => {
    const snippetParts = Array.isArray(item?.content)
      ? item.content.map((c) => c?.text || "").filter(Boolean)
      : [item?.text || item?.snippet || ""].filter(Boolean);
    return {
      filename: String(item?.filename || item?.file_id || item?.key || "document"),
      score: typeof item?.score === "number" ? Number(item.score.toFixed(3)) : null,
      snippet: snippetParts.join(" ").trim().slice(0, 800),
    };
  }).filter((r) => r.snippet);

  return {
    available: true,
    folder: folderPrefix,
    results,
  };
}

// ── v4.1.0 Cloudflare Workflows：DailyDigestWorkflow（每步批次 5 頻道 + 指數退避重試） ──
const WORKFLOW_CHANNELS_PER_STEP = 5;
const WORKFLOW_MAX_CHANNELS = 200;

export class DailyDigestWorkflow extends WorkflowEntrypoint {
  async run(event, step) {
    const params = event?.payload || {};
    const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(String(params.targetDate || ""))
      ? String(params.targetDate)
      : getTaipeiDateStr();
    const dryRun = Boolean(params.dryRun);
    const force = Boolean(params.force);

    const channels = await step.do("collect-channels", async () => {
      if (Array.isArray(params.channels) && params.channels.length > 0) {
        return params.channels.map((c) => sanitizeChannel(c)).filter(Boolean).slice(0, WORKFLOW_MAX_CHANNELS);
      }
      if (this.env?.CRON_NOTIFY_CHANNELS) {
        return String(this.env.CRON_NOTIFY_CHANNELS)
          .split(",")
          .map((c) => sanitizeChannel(c))
          .filter(Boolean)
          .slice(0, WORKFLOW_MAX_CHANNELS);
      }
      if (this.env?.TRIPS_DB) {
        const all = await d1ListChannels(this.env);
        return all.slice(0, WORKFLOW_MAX_CHANNELS);
      }
      return [];
    });

    const summary = { targetDate, totalChannels: channels.length, batches: 0, dispatched: 0, errors: 0 };
    for (let i = 0; i < channels.length; i += WORKFLOW_CHANNELS_PER_STEP) {
      const batchIdx = Math.floor(i / WORKFLOW_CHANNELS_PER_STEP);
      const batch = channels.slice(i, i + WORKFLOW_CHANNELS_PER_STEP);
      const batchOut = await step.do(
        `dispatch-batch-${batchIdx}`,
        { retries: { limit: 3, delay: "10 seconds", backoff: "exponential" } },
        async () => {
          let okCount = 0;
          let errCount = 0;
          for (const ch of batch) {
            try {
              await dispatchDailyNotifyForChannel(this.env, ch, { targetDate, dryRun, force });
              okCount += 1;
            } catch (err) {
              errCount += 1;
              auditLog("workflow_notify_channel_error", { channel: ch, targetDate, error: err?.message || String(err) });
            }
          }
          return { okCount, errCount };
        }
      );
      summary.batches += 1;
      summary.dispatched += Number(batchOut?.okCount || 0);
      summary.errors += Number(batchOut?.errCount || 0);
    }

    auditLog("workflow_daily_digest_done", summary);
    return summary;
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const requestOrigin = request.headers.get("Origin");
    const allowedOrigin = resolveAllowedCorsOrigin(requestOrigin, env);
    const apiType = url.searchParams.get("api");
    const rawFlightNo = url.searchParams.get("flight");

    // 嚴格 CORS 標頭控制（R-08：僅在精確命中白名單非 "*"/"null" 時才附加 Allow-Credentials，避免瀏覽器拒收）
    const corsHeaders = {
      "Access-Control-Allow-Origin": allowedOrigin,
      ...(allowedOrigin && allowedOrigin !== "*" && allowedOrigin !== "null" ? { "Access-Control-Allow-Credentials": "true" } : {}),
      "Vary": "Origin",
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-API-Key, X-Share-Token, X-Idempotency-Key, If-Match, CF-Turnstile-Response",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store"
    };

    // CORS 預檢
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const json = (data, status = 200, extraHeaders = {}) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json", ...corsHeaders, ...extraHeaders }
      });

    // ── 公開診斷與規格端點 (零 KV 寫入) ──────────────────────────────────────
    if (url.pathname === "/api/v1/health" && request.method === "GET") {
      const verMeta = env.CF_VERSION_METADATA
        ? {
            id: env.CF_VERSION_METADATA.id || null,
            tag: env.CF_VERSION_METADATA.tag || null,
            timestamp: env.CF_VERSION_METADATA.timestamp || null,
          }
        : null;
      return json({
        ok: true,
        service: "light-trip-plan-worker",
        version: "0.5.0",
        workerDeployment: verMeta,
        storageEngine: env.TRIPS_DB ? "d1-hybrid" : "kv",
        d1Bound: Boolean(env.TRIPS_DB),
        kvBound: Boolean(env.SHARED_TRIPS),
        r2Bound: Boolean(env.TRIP_MEDIA),
        aiBound: Boolean(env.AI),
        aiGatewayId: resolveAiGatewayId(env),
        aiSearchBound: Boolean(env.TRIP_SEARCH),
        analyticsBound: Boolean(env.ANALYTICS),
        doBound: Boolean(env.TRIP_ROOMS),
        rateLimiterBound: Boolean(env.AUTH_RATE_LIMITER || env.API_RATE_LIMITER),
        workflowBound: Boolean(env.DIGEST_WORKFLOW),
        mcpEnabled: true,
        turnstileEnabled: Boolean(env.TURNSTILE_SECRET_KEY),
        emailIngestConfigured: Boolean(env.ALLOWED_EMAIL_SENDERS),
        cronEnabled: true,
        lineConfigured: Boolean(env.LINE_CHANNEL_ACCESS_TOKEN && env.LINE_USER_ID),
        resendConfigured: Boolean(env.RESEND_API_KEY && env.RESEND_FROM_EMAIL && env.NOTIFY_EMAIL_TO),
        ts: new Date().toISOString(),
      });
    }

    if (url.pathname === "/api/v1/openapi.json" && request.method === "GET") {
      return json(buildOpenApiSpec(url.origin));
    }

    // ── 認證失敗速率限制檢查（涵蓋 /api/v1/* 與 /mcp 保護端點） ─────────────────
    if ((url.pathname.startsWith("/api/v1/") || url.pathname === "/mcp") && isAuthRateLimited(request)) {
      auditLog("rate_limited", { path: url.pathname, method: request.method });
      return json(
        { error: "認證失敗次數過多，請稍後再試 (429 Too Many Requests)" },
        429,
        { "Retry-After": "60" }
      );
    }

    // ── T2-3 路由：輕量 MCP Server (POST /mcp · Streamable HTTP JSON-RPC 2.0) ───
    if (url.pathname === "/mcp" && request.method === "POST") {
      if (!hasApiStorage(env)) {
        return json({ error: "D1 (TRIPS_DB) 與 KV (SHARED_TRIPS) 皆未綁定" }, 500);
      }
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        auditLog("mcp_auth_failed", { status: auth.status });
        return json({ error: auth.error }, auth.status);
      }

      let rpcReq;
      try {
        rpcReq = await request.json();
      } catch {
        return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: invalid JSON" } }, 400);
      }

      const helpers = {
        sanitizeChannel,
        checkKeyAuthorization,
        allowedItemTypes: ALLOWED_ITEM_TYPES,
        summarizePayload: summarizeIngestPayload,
        listChannels: async () => (env.TRIPS_DB ? d1ListChannels(env) : []),
        readChannel: async (ch) => {
          if (env.TRIPS_DB) return d1ReadChannel(env, ch);
          return replayChannelInbox(env.SHARED_TRIPS, ch);
        },
        writeChannel: async (ch, payload) => {
          const updatedAt = new Date().toISOString();
          if (env.TRIPS_DB) {
            const res = await d1WriteChannel(env, {
              channel: ch,
              normalizedInput: payload,
              mode: "merge",
              idempotencyKey: null,
              snapshotId: null,
              updatedAt,
              baseRevision: null,
            });
            await notifyTripRoomRevision(env, ctx, ch, res.nextRevision, `mcp:${auth.label || auth.keyId}`);
            return { revision: res.nextRevision, summary: summarizeIngestPayload(res.mergedPayload || {}) };
          }
          const eventId = uuid();
          await env.SHARED_TRIPS.put(nextMonotonicInboxKey(ch, eventId), JSON.stringify({
            id: eventId, channel: ch, mode: "merge", createdAt: updatedAt, author: `mcp:${auth.keyId}`, payload,
          }), { expirationTtl: API_KV_TTL_SECONDS });
          const replayed = await replayChannelInbox(env.SHARED_TRIPS, ch);
          await notifyTripRoomRevision(env, ctx, ch, replayed.revision || 1, `mcp:${auth.label || auth.keyId}`);
          return { revision: replayed.revision || 1, summary: summarizeIngestPayload(replayed.payload || {}) };
        },
        deleteItem: async (ch, targetType, targetId) => {
          const deletedAt = new Date().toISOString();
          if (env.TRIPS_DB) {
            const res = await d1DeleteItem(env, { channel: ch, targetType, targetId, deletedAt });
            await notifyTripRoomRevision(env, ctx, ch, res.revision, `mcp:${auth.label || auth.keyId}`);
            return { revision: res.revision };
          }
          const eventId = uuid();
          await env.SHARED_TRIPS.put(nextMonotonicInboxKey(ch, eventId), JSON.stringify({
            id: eventId, channel: ch, mode: "delete_item", targetType, targetId, createdAt: deletedAt, author: `mcp:${auth.keyId}`,
          }), { expirationTtl: API_KV_TTL_SECONDS });
          const replayed = await replayChannelInbox(env.SHARED_TRIPS, ch);
          return { revision: replayed.revision || 1 };
        },
        searchChannelDocs: (ch, query, maxResults) => searchChannelR2Docs(env, ch, query, maxResults),
      };

      const mcpRlKey = auth.userId || auth.keyId || getClientIp(request);
      const mcpRl = await checkNativeRateLimit(env, "API_RATE_LIMITER", `mcp:${mcpRlKey}`);
      if (!mcpRl.allowed) {
        trackMetric(env, { event: "rate_limited", route: "/mcp", method: "POST", status: 429, subjectId: mcpRlKey });
        return json({ error: "MCP 請求頻率過高，請稍後再試 (429)" }, 429, { "Retry-After": "60" });
      }

      const mcpOut = await handleMcpRpc(rpcReq, { auth, env, helpers });
      auditLog("mcp_rpc", { method: rpcReq?.method, tool: rpcReq?.params?.name || null, keyId: auth.keyId, status: mcpOut.status });
      return json(mcpOut.body, mcpOut.status);
    }

    // ── 路由 /api/v1/whoami — 檢驗當前 Master Token 或子金鑰權限與到期日 ───────
    if (url.pathname === "/api/v1/whoami" && request.method === "GET") {
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        auditLog("auth_failed", { path: url.pathname, method: "GET", status: auth.status });
        return json({ error: auth.error }, auth.status);
      }
      return json({
        success: true,
        role: auth.role,
        keyId: auth.keyId,
        label: auth.label,
        permissions: auth.permissions,
        allowedChannels: auth.allowedChannels,
        expiresAt: auth.expiresAt || null,
      });
    }

    // ── Phase CF-4 路由：Durable Objects 即時廣播室一次性 Ticket 簽發 ──────────
    if (url.pathname === "/api/v1/realtime/ticket" && request.method === "POST") {
      if (!env.TRIP_ROOMS) {
        return json({ error: "Durable Objects (TRIP_ROOMS) 尚未綁定啟用" }, 503);
      }
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      const channel = sanitizeChannel(url.searchParams.get("channel"));
      const access = checkKeyAuthorization(auth, "read", channel);
      if (!access.allowed) return json({ error: access.error }, access.status);

      const ticket = `wst_${uuid().replace(/-/g, "")}`;
      const expiresAt = Date.now() + WS_TICKET_TTL_MS;
      const keyId = auth.keyId || "master";
      const label = auth.label || "member";

      if (env.TRIPS_DB) {
        await env.TRIPS_DB.prepare(
          `INSERT INTO ws_tickets (ticket, channel, key_id, label, expires_at)
           VALUES (?, ?, ?, ?, ?)`
        ).bind(ticket, channel, keyId, label, expiresAt).run();
      } else if (env.SHARED_TRIPS) {
        await env.SHARED_TRIPS.put(
          `ws_ticket:${ticket}`,
          JSON.stringify({ channel, key_id: keyId, label, expires_at: expiresAt }),
          { expirationTtl: 60 }
        );
      } else {
        return json({ error: "未綁定可用於儲存 WS 票券之 D1 或 KV 儲存體" }, 500);
      }

      auditLog("realtime_ticket_issued", { channel, keyId, expiresAt });
      return json({
        success: true,
        ticket,
        channel,
        expiresAt,
        wsPath: `/api/v1/realtime?ticket=${encodeURIComponent(ticket)}`,
      });
    }

    // ── Phase CF-4 路由：Durable Objects WebSocket 升級端點（核銷一次性 Ticket） ──
    if (url.pathname === "/api/v1/realtime" && request.method === "GET") {
      if (!env.TRIP_ROOMS) {
        return json({ error: "Durable Objects (TRIP_ROOMS) 尚未綁定啟用" }, 503);
      }
      const ticket = (url.searchParams.get("ticket") || "").trim();
      if (!ticket || !/^wst_[a-f0-9]{16,64}$/i.test(ticket)) {
        return json({ error: "即時連線票券格式無效 (401 Unauthorized)" }, 401);
      }

      let ticketRow = null;
      if (env.TRIPS_DB) {
        const found = await env.TRIPS_DB.prepare(
          "SELECT ticket, channel, key_id, label, expires_at FROM ws_tickets WHERE ticket = ?"
        ).bind(ticket).first();
        if (found) {
          const del = await env.TRIPS_DB.prepare(
            "DELETE FROM ws_tickets WHERE ticket = ?"
          ).bind(ticket).run();
          const changes = Number(del?.meta?.changes ?? 1);
          if (changes >= 1) {
            ticketRow = found;
          }
        }
      } else if (env.SHARED_TRIPS) {
        const raw = await env.SHARED_TRIPS.get(`ws_ticket:${ticket}`);
        if (raw) {
          await env.SHARED_TRIPS.delete(`ws_ticket:${ticket}`);
          try {
            ticketRow = JSON.parse(raw);
          } catch {
            ticketRow = null;
          }
        }
      }

      if (!ticketRow || Number(ticketRow.expires_at) < Date.now()) {
        auditLog("realtime_ticket_rejected", { reason: ticketRow ? "expired" : "invalid_or_reused" });
        return json({ error: "即時連線票券無效、已使用或已過期 (401 Unauthorized)" }, 401);
      }

      const upgradeHeader = (request.headers.get("Upgrade") || "").toLowerCase();
      if (upgradeHeader !== "websocket") {
        return json({ error: "此端點僅支援 WebSocket 升級連線 (Upgrade: websocket)" }, 426);
      }

      const channel = sanitizeChannel(ticketRow.channel);
      const isViewer = String(ticketRow.key_id || "").startsWith("viewer:");
      const viewerIncludeCosts = ticketRow.key_id === "viewer:1" ? "1" : "0";
      const id = env.TRIP_ROOMS.idFromName(channel);
      const stub = env.TRIP_ROOMS.get(id);
      const connectUrl = `https://trip-room.internal/connect?channel=${encodeURIComponent(channel)}&label=${encodeURIComponent(ticketRow.label || "member")}&keyId=${encodeURIComponent(ticketRow.key_id || "master")}&role=${isViewer ? "viewer" : "editor"}&includeCosts=${isViewer ? viewerIncludeCosts : "1"}`;
      const doReq = new Request(connectUrl, {
        method: "GET",
        headers: request.headers,
      });
      return stub.fetch(doReq);
    }

    // ── Phase 3 路由：公開 Live 唯讀觀看者一次性 WS 票券 (GET /api/v1/realtime/viewer-ticket) ──
    if (url.pathname === "/api/v1/realtime/viewer-ticket" && request.method === "GET") {
      if (!env.TRIP_ROOMS || !env.TRIPS_DB) {
        return json({ error: "D1 或 Durable Objects 尚未綁定啟用" }, 503);
      }
      const channel = sanitizeChannel(url.searchParams.get("channel"));
      const liveToken = String(url.searchParams.get("token") || "").trim();
      if (!liveToken || liveToken.length < 16) {
        return json({ error: "缺少有效的 Live 觀看金鑰 (401)" }, 401);
      }
      const tripRow = await env.TRIPS_DB.prepare(
        "SELECT id, revision, live_share_token, live_share_include_costs FROM trips WHERE id = ?"
      ).bind(channel).first();
      if (!tripRow?.live_share_token || !timingSafeEqualStr(tripRow.live_share_token, liveToken)) {
        return json({ error: "Live 觀看連結無效或已撤銷 (403)" }, 403);
      }
      const ticket = `wst_${uuid().replace(/-/g, "")}`;
      const expiresAt = Date.now() + WS_TICKET_TTL_MS;
      const includeCosts = Number(tripRow.live_share_include_costs) === 1;
      const viewerLabel = String(url.searchParams.get("name") || "旅伴觀看中").slice(0, 32);
      await env.TRIPS_DB.prepare(
        `INSERT INTO ws_tickets (ticket, channel, key_id, label, expires_at)
         VALUES (?, ?, ?, ?, ?)`
      ).bind(ticket, channel, includeCosts ? "viewer:1" : "viewer:0", viewerLabel, expiresAt).run();
      return json({
        success: true,
        ticket,
        channel,
        role: "viewer",
        includeCosts,
        revision: Number(tripRow.revision || 0),
        expiresAt,
        wsPath: `/api/v1/realtime?ticket=${encodeURIComponent(ticket)}`,
      });
    }

    // ── Phase CF-2 路由：R2 媒體與憑證儲存 (/api/v1/media) ────────────────────
    if (url.pathname === "/api/v1/media" && request.method === "POST") {
      if (!env.TRIP_MEDIA) {
        return json({ error: "R2 Bucket (TRIP_MEDIA) 尚未綁定啟用" }, 503);
      }
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      const channel = sanitizeChannel(url.searchParams.get("channel"));
      const access = checkKeyAuthorization(auth, "write", channel);
      if (!access.allowed) return json({ error: access.error }, access.status);

      let bytes;
      let contentType = (request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();

      if (contentType === "multipart/form-data") {
        let form;
        try {
          form = await request.formData();
        } catch {
          return json({ error: "無效的 multipart/form-data 格式" }, 400);
        }
        const file = form.get("file");
        if (!file || typeof file.arrayBuffer !== "function") {
          return json({ error: "缺少上傳檔案欄位 'file'" }, 400);
        }
        contentType = String(file.type || "application/octet-stream").split(";")[0].trim().toLowerCase();
        bytes = new Uint8Array(await file.arrayBuffer());
      } else {
        bytes = new Uint8Array(await request.arrayBuffer());
      }

      if (!ALLOWED_MEDIA_MIME.has(contentType)) {
        return json({ error: `不支援的媒體格式 (${contentType || "unknown"})，僅允許 JPEG/PNG/WebP/PDF/GPX` }, 415);
      }
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_MEDIA_BYTES) {
        return json({ error: "檔案大小須介於 1 Byte 至 10 MB 之間" }, 413);
      }
      if (!validateMediaMagicBytes(contentType, bytes)) {
        return json({ error: "檔案內容特徵與宣告的媒體格式不符，或包含不安全標記 (415)" }, 415);
      }

      // Phase 1 R2 通道儲存容量配額防護（預設 50 MB / 通道，可透過 MEDIA_QUOTA_BYTES 覆寫）
      const mediaQuotaBytes = Math.max(1024 * 1024, Number(env.MEDIA_QUOTA_BYTES) || DEFAULT_MEDIA_QUOTA_BYTES);
      if (env.TRIPS_DB) {
        try {
          const sumRow = await env.TRIPS_DB.prepare(
            "SELECT COALESCE(SUM(size_bytes), 0) AS total_bytes FROM media_files WHERE channel = ?"
          ).bind(channel).first();
          const currentTotal = Number(sumRow?.total_bytes || 0);
          if (currentTotal + bytes.byteLength > mediaQuotaBytes) {
            trackMetric(env, { event: "media_quota_exceeded", route: url.pathname, method: "POST", status: 413, bytes: bytes.byteLength, subjectId: auth.keyId || "master", extra: channel });
            return json({
              error: `此頻道 R2 媒體容量已達上限 (${Math.round(mediaQuotaBytes / (1024 * 1024))} MB)，請先清理舊檔案再上傳`,
              usedBytes: currentTotal,
              quotaBytes: mediaQuotaBytes,
            }, 413);
          }
        } catch {
          // 尚未套用 media_files 表時優雅略過
        }
      }

      const ext = ALLOWED_MEDIA_MIME.get(contentType);
      const id = `med_${uuid().replace(/-/g, "").slice(0, 16)}`;
      const r2Key = `media/${channel}/${id}.${ext}`;
      const createdAt = new Date().toISOString();

      await env.TRIP_MEDIA.put(r2Key, bytes, {
        httpMetadata: { contentType },
        customMetadata: { channel, id, uploadedBy: auth.keyId || "master" },
      });

      if (env.TRIPS_DB) {
        try {
          await env.TRIPS_DB.prepare(
            `INSERT INTO media_files (id, channel, r2_key, content_type, size_bytes, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`
          ).bind(id, channel, r2Key, contentType, bytes.byteLength, createdAt).run();
        } catch {
          // 尚未執行 0002_ops_and_media.sql 時優雅略過索引寫入
        }
      }

      const signed = await signMediaUrl(url.origin, id, env);
      auditLog("media_uploaded", { id, channel, contentType, sizeBytes: bytes.byteLength, keyId: auth.keyId });
      trackMetric(env, { event: "media_uploaded", route: url.pathname, method: "POST", status: 200, bytes: bytes.byteLength, subjectId: auth.keyId || "master", extra: contentType });

      return json({
        success: true,
        id,
        channel,
        key: r2Key,
        contentType,
        sizeBytes: bytes.byteLength,
        signedUrl: signed?.signedUrl || null,
        expiresAt: signed?.expiresAt || null,
      });
    }

    // ── T3-2 路由：批次續簽 R2 24h 簽名 URL (/api/v1/media/sign-batch，解決旅途日誌隔天破圖) ──
    if (url.pathname === "/api/v1/media/sign-batch" && request.method === "POST") {
      if (!env.TRIP_MEDIA || !env.TRIPS_DB) {
        return json({ error: "需同時綁定 R2 (TRIP_MEDIA) 與 D1 (TRIPS_DB) 才能批次續簽" }, 503);
      }
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      let body = {};
      try {
        body = await request.json();
      } catch {
        return json({ error: "無效的 JSON 請求內容" }, 400);
      }
      const rawIds = Array.isArray(body.ids) ? body.ids : [];
      const cleanIds = Array.from(new Set(
        rawIds.map((x) => String(x || "").trim()).filter((id) => /^[a-zA-Z0-9._-]{4,80}$/.test(id))
      )).slice(0, 50);

      const urls = {};
      if (cleanIds.length > 0) {
        const masters = getMasterTokens(env);
        if (masters.length > 0) {
          // Workers Free 優化：以單次 SQL IN (...) 取代 50 次迴圈查詢（50 -> 1 subrequest），並複用單一 HMAC CryptoKey（大幅降低 10ms CPU 消耗）
          const placeholders = cleanIds.map(() => "?").join(", ");
          let rows = [];
          try {
            const res = await env.TRIPS_DB.prepare(
              `SELECT id, channel, r2_key FROM media_files WHERE id IN (${placeholders})`
            ).bind(...cleanIds).all();
            rows = Array.isArray(res?.results) ? res.results : [];
          } catch {
            rows = [];
          }
          if (rows.length > 0) {
            const hmacKey = await importHmacKey(masters[0]);
            const exp = Math.floor(Date.now() / 1000) + MEDIA_SIGN_TTL_SECONDS;
            const expiresAt = new Date(exp * 1000).toISOString();
            for (const row of rows) {
              if (!row?.id || !row?.r2_key) continue;
              const access = checkKeyAuthorization(auth, "read", row.channel || "default");
              if (!access.allowed) continue;
              const sig = await hmacSha256HexWithKey(hmacKey, `${row.id}:${exp}`);
              urls[row.id] = {
                signedUrl: `${url.origin}/api/v1/media/${encodeURIComponent(row.id)}?exp=${exp}&sig=${sig}`,
                expiresAt,
              };
            }
          }
        }
      }

      return json({ success: true, count: Object.keys(urls).length, urls });
    }

    if (url.pathname.startsWith("/api/v1/media/") && request.method === "GET") {
      if (!env.TRIP_MEDIA) {
        return json({ error: "R2 Bucket (TRIP_MEDIA) 尚未綁定啟用" }, 503);
      }
      const mediaId = decodeURIComponent(url.pathname.slice("/api/v1/media/".length)).trim();
      if (!mediaId || !/^[a-zA-Z0-9._-]{4,80}$/.test(mediaId)) {
        return json({ error: "無效的媒體識別碼" }, 400);
      }

      const expParam = url.searchParams.get("exp");
      const sigParam = url.searchParams.get("sig");
      let bearerAuth = null;
      if (expParam && sigParam) {
        const authorized = await verifyMediaSignature(mediaId, expParam, sigParam, env);
        if (!authorized) {
          return json({ error: "媒體簽名無效或已過期 (403 Forbidden)" }, 403);
        }
      } else {
        const auth = await authenticateApiRequest(request, env);
        if (!auth.ok) {
          if (auth.status === 401) recordAuthFailure(request);
          return json({ error: auth.error }, auth.status);
        }
        bearerAuth = auth;
      }

      let r2Key = null;
      let mediaChannel = "default";
      let fallbackContentType = "application/octet-stream";
      if (env.TRIPS_DB) {
        try {
          const row = await env.TRIPS_DB.prepare(
            "SELECT channel, r2_key, content_type FROM media_files WHERE id = ?"
          ).bind(mediaId).first();
          if (row?.r2_key) {
            r2Key = row.r2_key;
            mediaChannel = row.channel || "default";
            fallbackContentType = row.content_type || fallbackContentType;
          }
        } catch {
          r2Key = null;
        }
      }
      if (!r2Key) {
        return json({ error: "找不到指定的媒體檔案" }, 404);
      }

      // 若採 Bearer Token 存取（非 HMAC 簽名），強制驗證該金鑰對目標頻道之 read 權限，防範跨頻道越權讀取
      if (bearerAuth) {
        const access = checkKeyAuthorization(bearerAuth, "read", mediaChannel);
        if (!access.allowed) return json({ error: access.error }, access.status);
      }

      const obj = await env.TRIP_MEDIA.get(r2Key);
      if (!obj) {
        return json({ error: "媒體物件不存在" }, 404);
      }

      const ct = obj.httpMetadata?.contentType || fallbackContentType;
      const etag = obj.httpEtag || (obj.etag ? `"${obj.etag}"` : `"${mediaId}"`);
      const ifNoneMatch = request.headers.get("If-None-Match");
      if (ifNoneMatch && ifNoneMatch.trim() === etag) {
        return new Response(null, {
          status: 304,
          headers: {
            ...corsHeaders,
            "ETag": etag,
            "Cache-Control": "private, max-age=86400",
          },
        });
      }
      const isXmlLike = ct === "text/xml" || ct === "application/gpx+xml";
      return new Response(obj.body, {
        status: 200,
        headers: {
          ...corsHeaders,
          "Content-Type": ct,
          "ETag": etag,
          "Cache-Control": "private, max-age=86400",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; sandbox",
          ...(isXmlLike ? { "Content-Disposition": `attachment; filename="${mediaId}.gpx"` } : {}),
        },
      });
    }

    if (url.pathname.startsWith("/api/v1/media/") && request.method === "DELETE") {
      if (!env.TRIP_MEDIA) {
        return json({ error: "R2 Bucket (TRIP_MEDIA) 尚未綁定啟用" }, 503);
      }
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      const mediaId = decodeURIComponent(url.pathname.slice("/api/v1/media/".length)).trim();
      if (!mediaId || !/^[a-zA-Z0-9._-]{4,80}$/.test(mediaId)) {
        return json({ error: "無效的媒體識別碼" }, 400);
      }

      let row = null;
      if (env.TRIPS_DB) {
        try {
          row = await env.TRIPS_DB.prepare("SELECT channel, r2_key FROM media_files WHERE id = ?").bind(mediaId).first();
        } catch {
          row = null;
        }
      }
      if (!row?.r2_key) {
        return json({ error: "找不到指定的媒體檔案" }, 404);
      }
      const access = checkKeyAuthorization(auth, "delete", row.channel || "default");
      if (!access.allowed) return json({ error: access.error }, access.status);

      await env.TRIP_MEDIA.delete(row.r2_key);
      if (env.TRIPS_DB) {
        await env.TRIPS_DB.prepare("DELETE FROM media_files WHERE id = ?").bind(mediaId).run();
      }
      auditLog("media_deleted", { id: mediaId, channel: row.channel, keyId: auth.keyId });
      return json({ success: true, deletedId: mediaId });
    }

    // ── Phase CF-2 路由：Workers AI 收據辨識與訂房信解析 (/api/v1/ai/*) ─────────
    if (url.pathname === "/api/v1/ai/parse-receipt" && request.method === "POST") {
      if (!env.AI) {
        return json({ error: "Workers AI (env.AI) 尚未綁定啟用，請改用 BYOK 模式" }, 503);
      }
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      const access = checkKeyAuthorization(auth, "write", sanitizeChannel(url.searchParams.get("channel")));
      if (!access.allowed) return json({ error: access.error }, access.status);

      let body = {};
      try {
        body = await request.json();
      } catch {
        return json({ error: "請以 JSON 傳入 { imageBase64 }" }, 400);
      }
      if (!body.imageBase64 || String(body.imageBase64).length > MAX_PAYLOAD_BYTES) {
        return json({ error: "缺少 imageBase64 或圖片壓縮後仍超過 900KB 上限" }, 400);
      }

      const imageBytes = base64ToUint8Array(body.imageBase64);
      if (!imageBytes || imageBytes.byteLength === 0) {
        return json({ error: "無效的 Base64 圖片資料" }, 400);
      }

      const quota = await consumeAiDailyQuota(env, auth.keyId || "master", auth.role === "admin");
      if (!quota.allowed) {
        trackMetric(env, { event: "ai_quota_exceeded", route: url.pathname, method: "POST", status: 429, subjectId: auth.keyId || "master", extra: quota.scope });
        return json({
          error: `今日 Workers AI 免費保護額度已達上限 (${quota.used}/${quota.limit} 次)，請改用 BYOK 或明日再試`,
          quota,
        }, 429);
      }

      let aiResp;
      let aiModelUsed = null;
      const aiStart = Date.now();
      try {
        ({ resp: aiResp, model: aiModelUsed } = await runWorkersAiWithFallback(env, {
          kind: "vision",
          skipCache: true,
          payload: {
            prompt: "Extract receipt fields and return ONLY valid JSON with keys: title (string, merchant or item), amount (number), currency (3-letter ISO like JPY/TWD/USD), date (YYYY-MM-DD or empty string), category (one of food/transport/shopping/lodging/ticket/other).",
            image: Array.from(imageBytes),
            max_tokens: 384,
          },
        }));
      } catch (err) {
        auditLog("ai_parse_receipt_error", { keyId: auth.keyId, error: err?.message || String(err) });
        return json({ error: `Workers AI 暫時無法回應：${err?.message || String(err)}` }, 502);
      }

      const rawText = aiResp?.response || aiResp?.description || (typeof aiResp === "string" ? aiResp : JSON.stringify(aiResp));
      const parsed = extractJsonObjectFromText(rawText) || {};
      const receipt = {
        title: String(parsed.title || "收據消費").trim().slice(0, 80),
        amount: Number(parsed.amount) > 0 ? Number(parsed.amount) : 0,
        currency: /^[A-Z]{3}$/.test(String(parsed.currency || "").toUpperCase())
          ? String(parsed.currency).toUpperCase()
          : "JPY",
        date: /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.date || "")) ? String(parsed.date) : getTaipeiDateStr(),
        category: ["food", "transport", "shopping", "lodging", "ticket", "other"].includes(String(parsed.category || "").toLowerCase())
          ? String(parsed.category).toLowerCase()
          : "other",
      };

      auditLog("ai_parse_receipt", { keyId: auth.keyId, model: aiModelUsed, currency: receipt.currency, amount: receipt.amount, remaining: quota.remaining });
      trackMetric(env, { event: "ai_parse_receipt", route: url.pathname, method: "POST", status: 200, latencyMs: Date.now() - aiStart, subjectId: auth.keyId || "master", extra: aiModelUsed || "" });
      return json({
        success: true,
        provider: "workers-ai",
        receipt,
        remainingToday: quota.remaining,
      });
    }

    if (url.pathname === "/api/v1/ai/parse-booking" && request.method === "POST") {
      if (!env.AI) {
        return json({ error: "Workers AI (env.AI) 尚未綁定啟用" }, 503);
      }
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      const channel = sanitizeChannel(url.searchParams.get("channel"));
      const access = checkKeyAuthorization(auth, "write", channel);
      if (!access.allowed) return json({ error: access.error }, access.status);

      let body = {};
      try {
        body = await request.json();
      } catch {
        return json({ error: "無效的 JSON 請求內容" }, 400);
      }
      const text = String(body.text || "").trim();
      if (!text || text.length > 64 * 1024) {
        return json({ error: "text 內容不可為空且上限為 64KB" }, 400);
      }

      const quota = await consumeAiDailyQuota(env, auth.keyId || "master", auth.role === "admin");
      if (!quota.allowed) {
        trackMetric(env, { event: "ai_quota_exceeded", route: url.pathname, method: "POST", status: 429, subjectId: auth.keyId || "master", extra: quota.scope });
        return json({ error: `今日 Workers AI 免費保護額度已達上限 (${quota.used}/${quota.limit} 次)`, quota }, 429);
      }

      let aiResp;
      let aiModelUsed = null;
      const aiStart = Date.now();
      try {
        ({ resp: aiResp, model: aiModelUsed } = await runWorkersAiWithFallback(env, {
          kind: "text",
          skipCache: true,
          payload: {
            messages: [
              {
                role: "system",
                content:
                  "You extract travel bookings (flights, hotels, trains, activities) from e-ticket PDFs or confirmation emails into strict JSON ONLY (no markdown, no explanation). " +
                  "Return an object with optional arrays: tickets, hotels, activities. " +
                  "Each item in tickets uses: {category: 'flight'|'train'|'bus'|'ferry', airline, flightNumber, from, to, departureDate, departureTime, arrivalDate, arrivalTime, confirmationNo, passengerName, seat, terminal, currency, priceTotal, notes} where dates are YYYY-MM-DD, times are HH:mm, and from/to are 3-letter IATA airport codes or station names. " +
                  "Each item in hotels uses: {name, address, checkIn, checkOut, confirmationNo, currency, priceTotal, notes}. " +
                  "Each item in activities uses: {title, startDate, time, location, confirmationNo, currency, priceTotal, notes}. " +
                  "Omit unknown fields or set them to empty string. Never invent airport codes or dates.",
              },
              { role: "user", content: text.slice(0, 12000) },
            ],
            max_tokens: 1024,
          },
        }));
      } catch (err) {
        auditLog("ai_parse_booking_error", { keyId: auth.keyId, channel, error: err?.message || String(err) });
        return json({ error: `Workers AI 暫時無法回應：${err?.message || String(err)}` }, 502);
      }

      const rawText = aiResp?.response || (typeof aiResp === "string" ? aiResp : JSON.stringify(aiResp));
      const parsed = extractJsonObjectFromText(rawText);
      if (!parsed || typeof parsed !== "object") {
        return json({ error: "AI 無法從文字中萃取出結構化預訂資料", rawPreview: String(rawText).slice(0, 200) }, 422);
      }

      auditLog("ai_parse_booking", { keyId: auth.keyId, channel, model: aiModelUsed, remaining: quota.remaining });
      trackMetric(env, { event: "ai_parse_booking", route: url.pathname, method: "POST", status: 200, latencyMs: Date.now() - aiStart, subjectId: auth.keyId || "master", extra: aiModelUsed || channel });
      return json({
        success: true,
        provider: "workers-ai",
        channel,
        parsed,
        remainingToday: quota.remaining,
      });
    }

    // ── v0.5.0 功能 #3：貼文章 / 公開 URL AI 批次抽景點（防 SSRF 逐跳校驗 + 200KB 串流截斷） ──
    if (url.pathname === "/api/v1/ai/extract-places" && request.method === "POST") {
      if (!env.AI) {
        return json({ error: "Workers AI (env.AI) 尚未綁定啟用" }, 503);
      }
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      const rawChannel = url.searchParams.get("channel");
      const channel = rawChannel ? sanitizeChannel(rawChannel) : "";
      if (channel && auth.role === "subkey") {
        const readAccess = checkKeyAuthorization(auth, "read", channel);
        const writeAccess = checkKeyAuthorization(auth, "write", channel);
        if (!readAccess.allowed && !writeAccess.allowed) {
          return json({ error: readAccess.error }, readAccess.status);
        }
      }

      const aiRlKey = auth.userId || auth.keyId || getClientIp(request);
      const aiRl = await checkNativeRateLimit(env, "API_RATE_LIMITER", `ai:${aiRlKey}`);
      if (!aiRl.allowed) {
        trackMetric(env, { event: "rate_limited", route: url.pathname, method: "POST", status: 429, subjectId: aiRlKey });
        return json({ error: "AI 請求頻率過高，請稍後再試 (429)" }, 429, { "Retry-After": "60" });
      }

      let body = {};
      try {
        body = await request.json();
      } catch {
        return json({ error: "無效的 JSON 請求內容" }, 400);
      }

      const rawTextInput = String(body.text || "").trim();
      const rawUrlInput = String(body.url || "").trim();
      if (!rawTextInput && !rawUrlInput) {
        return json({ error: "請提供文章文字 (text) 或公開網址 (url)" }, 400);
      }
      if (rawTextInput.length > 64 * 1024) {
        return json({ error: "文章內容上限為 64KB，請精簡後再試" }, 400);
      }

      const validateSafePublicUrl = (candidate) => {
        let parsedUrl;
        try {
          parsedUrl = new URL(candidate);
        } catch {
          return { ok: false, error: "無效的網址格式" };
        }
        if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
          return { ok: false, error: "僅支援 http:// 或 https:// 公開網址" };
        }
        if (parsedUrl.username || parsedUrl.password) {
          return { ok: false, error: "不允許包含帳號密碼的網址" };
        }
        const host = parsedUrl.hostname.toLowerCase().replace(/^\[|\]$/g, "");
        if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".localhost")) {
          return { ok: false, error: "禁止存取本機或內部網路位址 (SSRF 防護)" };
        }
        // 封鎖純數字 / 十六進位 / 八進位 IP 變形（如 0x7f000001、2130706433、0177.0.0.1）
        if (/^(0x[0-9a-f]+|\d+)$/i.test(host) || /^0\d+\./.test(host)) {
          return { ok: false, error: "禁止存取數值編碼 IP 位址 (SSRF 防護)" };
        }
        // 封鎖 IPv6 本機/私網/IPv4-mapped
        if (host.includes(":")) {
          if (
            host === "::1" ||
            host === "::" ||
            host.startsWith("fe80:") ||
            host.startsWith("fc") ||
            host.startsWith("fd") ||
            host.startsWith("::ffff:")
          ) {
            return { ok: false, error: "禁止存取私網或本機 IPv6 位址 (SSRF 防護)" };
          }
        }
        // 封鎖 IPv4 私網 / 本機 / Link-Local / CGNAT / 0.0.0.0
        const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
        if (ipv4) {
          const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
          if (
            a === 0 ||
            a === 10 ||
            a === 127 ||
            (a === 169 && b === 254) ||
            (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168) ||
            (a === 100 && b >= 64 && b <= 127)
          ) {
            return { ok: false, error: "禁止存取私網或雲端 Metadata IP 位址 (SSRF 防護)" };
          }
        }
        return { ok: true, url: parsedUrl.toString() };
      };

      let sourceText = rawTextInput;
      let fetchedTitle = "";
      if (!sourceText && rawUrlInput) {
        let currentUrl = rawUrlInput;
        let finalResponse = null;
        for (let hop = 0; hop <= 3; hop++) {
          const check = validateSafePublicUrl(currentUrl);
          if (!check.ok) {
            return json({ error: check.error }, 400);
          }
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 6000);
          let res;
          try {
            res = await fetch(check.url, {
              method: "GET",
              redirect: "manual",
              headers: {
                "User-Agent": "LightTripPlanBot/0.5 (+https://trip.imcloud.dev)",
                "Accept": "text/html,text/plain;q=0.9,*/*;q=0.1",
              },
              signal: controller.signal,
            });
          } catch (err) {
            clearTimeout(timer);
            return json({ error: `無法連線至目標網頁（${err?.name === "AbortError" ? "連線逾時" : "網路錯誤"}），建議直接複製文章內文貼上` }, 422);
          } finally {
            clearTimeout(timer);
          }

          if (res.status >= 300 && res.status < 400) {
            const loc = res.headers.get("location");
            if (!loc || hop === 3) {
              return json({ error: "網頁重導向次數過多或無效，請直接複製文章內文貼上" }, 422);
            }
            try {
              currentUrl = new URL(loc, check.url).toString();
            } catch {
              return json({ error: "無效的重導向網址" }, 400);
            }
            continue;
          }
          finalResponse = res;
          break;
        }

        if (!finalResponse) {
          return json({ error: "無法取得網頁內容，請改直接貼上文章文字" }, 422);
        }
        if (finalResponse.status === 403 || finalResponse.status === 429 || finalResponse.status === 503) {
          return json({ error: `該網站啟用了防爬蟲保護 (HTTP ${finalResponse.status})，請直接複製文章內文貼上進行萃取` }, 422);
        }
        if (!finalResponse.ok) {
          return json({ error: `目標網頁回傳錯誤 (HTTP ${finalResponse.status})，請直接複製文章內文貼上` }, 422);
        }
        const contentType = String(finalResponse.headers.get("content-type") || "").toLowerCase();
        if (contentType && !contentType.startsWith("text/") && !contentType.includes("xhtml") && !contentType.includes("json")) {
          return json({ error: "目標網址為非文字檔案（例如圖片、PDF 或壓縮檔），請改貼文章網頁連結或直接貼上文字" }, 422);
        }

        // 以串流讀取上限 200KB，避免超大回應耗盡 Worker 記憶體 (R-05)
        const MAX_BYTES = 200 * 1024;
        let htmlText = "";
        if (finalResponse.body && typeof finalResponse.body.getReader === "function") {
          const reader = finalResponse.body.getReader();
          const decoder = new TextDecoder("utf-8", { fatal: false });
          let totalBytes = 0;
          try {
            while (totalBytes < MAX_BYTES) {
              const { value, done } = await reader.read();
              if (done) break;
              if (value) {
                const remain = MAX_BYTES - totalBytes;
                const chunk = value.byteLength > remain ? value.subarray(0, remain) : value;
                totalBytes += chunk.byteLength;
                htmlText += decoder.decode(chunk, { stream: true });
              }
            }
            htmlText += decoder.decode();
          } finally {
            try { await reader.cancel(); } catch { /* ignore */ }
          }
        } else {
          htmlText = (await finalResponse.text()).slice(0, MAX_BYTES);
        }

        const titleMatch = htmlText.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        fetchedTitle = titleMatch ? titleMatch[1].replace(/\s+/g, " ").trim().slice(0, 120) : "";
        sourceText = htmlText
          .replace(/<script[\s\S]*?<\/script>/gi, " ")
          .replace(/<style[\s\S]*?<\/style>/gi, " ")
          .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
          .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
          .replace(/<[^>]+>/g, " ")
          .replace(/&nbsp;/gi, " ")
          .replace(/&amp;/gi, "&")
          .replace(/\s+/g, " ")
          .trim();

        if (sourceText.length < 20) {
          return json({ error: "該網頁內容可能為前端動態載入或受限，無法抽出足夠文字，請直接複製文章內文貼上" }, 422);
        }
      }

      const quota = await consumeAiDailyQuota(env, auth.userId || auth.keyId || "master", auth.role === "admin");
      if (!quota.allowed) {
        trackMetric(env, { event: "ai_quota_exceeded", route: url.pathname, method: "POST", status: 429, subjectId: auth.userId || auth.keyId || "master", extra: quota.scope });
        return json({ error: `今日 Workers AI 免費保護額度已達上限 (${quota.used}/${quota.limit} 次)`, quota }, 429);
      }

      let aiResp;
      let aiModelUsed = null;
      const aiStart = Date.now();
      try {
        ({ resp: aiResp, model: aiModelUsed } = await runWorkersAiWithFallback(env, {
          kind: "text",
          skipCache: true,
          payload: {
            messages: [
              {
                role: "system",
                content:
                  "You extract concrete travel places (attractions, restaurants, cafes, shops, parks, hotels) from travel articles or notes into strict JSON ONLY (no markdown, no explanation). " +
                  "Return an object: {\"places\": [{\"name\": \"\", \"city\": \"\", \"category\": \"attraction|restaurant|cafe|shopping|nature|hotel\", \"suggestedDurationMin\": 60, \"note\": \"\"}]}. " +
                  "Extract at most 25 distinct, real places. Keep name concise and searchable on OpenStreetMap/Google Maps, include city/region for accurate geocoding, and keep note under 60 chars.",
              },
              { role: "user", content: sourceText.slice(0, 12000) },
            ],
            max_tokens: 1536,
          },
        }));
      } catch (err) {
        auditLog("ai_extract_places_error", { keyId: auth.keyId, channel, error: err?.message || String(err) });
        return json({ error: `Workers AI 暫時無法回應：${err?.message || String(err)}` }, 502);
      }

      const rawAiText = aiResp?.response || (typeof aiResp === "string" ? aiResp : JSON.stringify(aiResp));
      const parsed = extractJsonObjectFromText(rawAiText);
      const rawList = Array.isArray(parsed?.places) ? parsed.places : (Array.isArray(parsed) ? parsed : []);
      const allowedCats = new Set(["attraction", "restaurant", "cafe", "shopping", "nature", "hotel"]);
      const seenNames = new Set();
      const places = [];
      for (const item of rawList) {
        if (!item || typeof item !== "object") continue;
        const name = String(item.name || item.title || "").trim().slice(0, 100);
        if (!name) continue;
        const normKey = name.toLowerCase();
        if (seenNames.has(normKey)) continue;
        seenNames.add(normKey);
        const rawCat = String(item.category || "attraction").toLowerCase();
        const dur = Number(item.suggestedDurationMin);
        places.push({
          name,
          city: String(item.city || "").trim().slice(0, 60),
          category: allowedCats.has(rawCat) ? rawCat : "attraction",
          suggestedDurationMin: Number.isFinite(dur) && dur >= 15 && dur <= 600 ? Math.round(dur) : 60,
          note: String(item.note || item.notes || "").trim().slice(0, 120),
        });
        if (places.length >= 25) break;
      }

      auditLog("ai_extract_places", { keyId: auth.keyId, channel, model: aiModelUsed, count: places.length, remaining: quota.remaining });
      trackMetric(env, { event: "ai_extract_places", route: url.pathname, method: "POST", status: 200, latencyMs: Date.now() - aiStart, subjectId: auth.userId || auth.keyId || "master", extra: aiModelUsed || channel });
      return json({
        success: true,
        provider: "workers-ai",
        fetchedTitle,
        places,
        remainingToday: quota.remaining,
      });
    }

    // ── T2-1 路由：Workers AI 旅遊規劃對話助手 (/api/v1/ai/chat，回傳結構化變更提案) ──
    if (url.pathname === "/api/v1/ai/chat" && request.method === "POST") {
      if (!env.AI) {
        return json({ error: "Workers AI (env.AI) 尚未綁定啟用，請改用 BYOK 模式" }, 503);
      }
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      const channel = sanitizeChannel(url.searchParams.get("channel"));
      const access = await checkTripMemberAccess(env, auth, channel, "read");
      if (!access.allowed) return json({ error: access.error }, access.status);

      const aiRlKey = auth.userId || auth.keyId || getClientIp(request);
      const aiRl = await checkNativeRateLimit(env, "API_RATE_LIMITER", `ai:${aiRlKey}`);
      if (!aiRl.allowed) {
        trackMetric(env, { event: "rate_limited", route: url.pathname, method: "POST", status: 429, subjectId: aiRlKey });
        return json({ error: "AI 請求頻率過高，請稍後再試 (429)" }, 429, { "Retry-After": "60" });
      }

      let body = {};
      try {
        body = await request.json();
      } catch {
        return json({ error: "無效的 JSON 請求內容" }, 400);
      }
      const userMessage = String(body.message || "").trim();
      if (!userMessage || userMessage.length > 8000) {
        return json({ error: "message 不可為空且上限為 8KB" }, 400);
      }
      const tripContext = String(body.tripContext || "").slice(0, 10000);
      const includeDocs = body.includeDocs === true;

      const quota = await consumeAiDailyQuota(env, auth.keyId || "master", auth.role === "admin");
      if (!quota.allowed) {
        trackMetric(env, { event: "ai_quota_exceeded", route: url.pathname, method: "POST", status: 429, subjectId: auth.keyId || "master", extra: quota.scope });
        return json({ error: `今日 Workers AI 免費保護額度已達上限 (${quota.used}/${quota.limit} 次)，請改用 BYOK`, quota }, 429);
      }

      // v4.1.0 選配 AI Search：若開啟 includeDocs 且已綁定 TRIP_SEARCH，先以強制 folder 過濾檢索 R2 憑證
      let docSources = [];
      let docContextBlock = "";
      if (includeDocs && env.TRIP_SEARCH) {
        try {
          const docRes = await searchChannelR2Docs(env, channel, userMessage, 3);
          docSources = docRes.results || [];
          if (docSources.length > 0) {
            docContextBlock = "\n\nUploaded Trip Documents (from R2):\n" + docSources
              .map((d, idx) => `[Doc ${idx + 1}: ${d.filename}]\n${d.snippet}`)
              .join("\n---\n");
          }
        } catch (err) {
          auditLog("ai_search_rag_warn", { channel, error: err?.message || String(err) });
        }
      }

      let aiResp;
      let aiModelUsed = null;
      let viaGateway = false;
      const aiStart = Date.now();
      try {
        ({ resp: aiResp, model: aiModelUsed, viaGateway } = await runWorkersAiWithFallback(env, {
          kind: "text",
          skipCache: false,
          cacheTtl: 300,
          payload: {
            messages: [
              {
                role: "system",
                content:
                  "You are a concise Traditional Chinese travel planning assistant for Light Trip Plan. " +
                  "Return ONLY valid JSON with shape: {\"reply\": string, \"proposals\": Array}. " +
                  "Only include proposals when the user asks to add/modify something. Allowed proposal actions: " +
                  "\"add_place\" (payload: {dayIndex: number, name: string, time?: string, address?: string, notes?: string}), " +
                  "\"add_todo\" (payload: {title: string, dueDate?: string, priority?: 'low'|'medium'|'high'}), " +
                  "\"add_expense\" (payload: {title: string, amount: number, currency: string, category?: string}), " +
                  "\"add_collection\" (payload: {name: string, listName?: string, address?: string, notes?: string}). " +
                  "Each proposal MUST have {id, action, summary, payload}.",
              },
              {
                role: "user",
                content: `Trip Context:\n${tripContext || "(none)"}${docContextBlock}\n\nUser Request:\n${userMessage}`,
              },
            ],
            max_tokens: 768,
          },
        }));
      } catch (err) {
        auditLog("ai_chat_error", { keyId: auth.keyId, channel, error: err?.message || String(err) });
        return json({ error: `Workers AI 暫時無法回應：${err?.message || String(err)}` }, 502);
      }

      const rawText = aiResp?.response ?? (typeof aiResp === "string" ? aiResp : JSON.stringify(aiResp));
      const parsed = extractJsonObjectFromText(rawText);
      const reply = parsed?.reply
        ? (typeof parsed.reply === "string" ? parsed.reply : JSON.stringify(parsed.reply))
        : (typeof rawText === "string" ? rawText.trim() : JSON.stringify(rawText));
      const proposals = Array.isArray(parsed?.proposals) ? parsed.proposals : [];

      auditLog("ai_chat", { keyId: auth.keyId, channel, model: aiModelUsed, viaGateway, proposalCount: proposals.length, remaining: quota.remaining });
      trackMetric(env, { event: "ai_chat", route: url.pathname, method: "POST", status: 200, latencyMs: Date.now() - aiStart, subjectId: auth.keyId || "master", extra: aiModelUsed || "" });
      return json({
        success: true,
        provider: "workers-ai",
        model: aiModelUsed,
        viaGateway,
        reply,
        proposals,
        docSources,
        remainingToday: quota.remaining,
      });
    }

    // ── v4.1.0 路由：Cloudflare AI Search 單頻道 R2 憑證與日誌語意檢索 (/api/v1/ai/search) ──
    if (url.pathname === "/api/v1/ai/search" && request.method === "POST") {
      if (!env.TRIP_SEARCH) {
        return json({ error: "Cloudflare AI Search (TRIP_SEARCH) 尚未綁定啟用" }, 503);
      }
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      let body = {};
      try { body = await request.json(); } catch { return json({ error: "無效的 JSON 請求內容" }, 400); }
      const channel = sanitizeChannel(body.channel || url.searchParams.get("channel"));
      const access = await checkTripMemberAccess(env, auth, channel, "read");
      if (!access.allowed) return json({ error: access.error }, access.status);

      const rlKey = auth.userId || auth.keyId || getClientIp(request);
      const rl = await checkNativeRateLimit(env, "API_RATE_LIMITER", `ai_search:${rlKey}`);
      if (!rl.allowed) {
        trackMetric(env, { event: "rate_limited", route: url.pathname, method: "POST", status: 429, subjectId: rlKey });
        return json({ error: "搜尋請求頻率過高，請稍後再試 (429)" }, 429, { "Retry-After": "60" });
      }

      const query = String(body.query || "").trim();
      if (!query || query.length > 2000) {
        return json({ error: "query 不可為空且上限為 2000 字元" }, 400);
      }
      const quota = await consumeAiDailyQuota(env, auth.keyId || "master", auth.role === "admin");
      if (!quota.allowed) {
        return json({ error: `今日 AI 免費保護額度已達上限 (${quota.used}/${quota.limit} 次)`, quota }, 429);
      }

      const startedAt = Date.now();
      const searchRes = await searchChannelR2Docs(env, channel, query, Number(body.maxResults) || 5);
      let answer = null;
      if (body.generateAnswer !== false && env.AI && searchRes.results.length > 0) {
        try {
          const contextText = searchRes.results
            .map((r, i) => `[${i + 1}] (${r.filename}): ${r.snippet}`)
            .join("\n");
          const aiOut = await runWorkersAiWithFallback(env, {
            kind: "text",
            skipCache: false,
            cacheTtl: 180,
            payload: {
              messages: [
                { role: "system", content: "You are a concise travel document assistant. Answer ONLY based on the provided snippets from the user's trip documents." },
                { role: "user", content: `Documents:\n${contextText}\n\nQuestion: ${query}` },
              ],
              max_tokens: 400,
            },
          });
          answer = typeof aiOut.resp?.response === "string" ? aiOut.resp.response.trim() : null;
        } catch {
          // 檢索結果仍正常回傳
        }
      }
      trackMetric(env, { event: "ai_search", route: url.pathname, method: "POST", status: 200, latencyMs: Date.now() - startedAt, subjectId: rlKey, extra: channel });
      return json({
        success: true,
        channel,
        folder: searchRes.folder,
        answer,
        sources: searchRes.results,
        remainingToday: quota.remaining,
      });
    }

    // ── 路由 /api/v1/notify/test — 手動測試每日 LINE & Resend 雙軌行程推播 (僅 Master Token) ──
    if (url.pathname === "/api/v1/notify/test" && request.method === "POST") {
      if (!hasApiStorage(env)) return json({ error: "D1 (TRIPS_DB) 與 KV (SHARED_TRIPS) 皆未綁定" }, 500);
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      if (auth.role !== "admin") {
        return json({ error: "權限不足 (403 Forbidden)：僅限 Master Admin Token 可觸發推播測試" }, 403);
      }
      const channel = sanitizeChannel(url.searchParams.get("channel"));
      const rawDate = (url.searchParams.get("date") || "").trim();
      const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : getTaipeiDateStr();
      const dryRun = url.searchParams.get("dryRun") === "true";
      const force = url.searchParams.get("force") === "true";
      const runAsync = url.searchParams.get("async") === "true";
      if (runAsync && env.DIGEST_WORKFLOW && typeof env.DIGEST_WORKFLOW.create === "function") {
        const instanceId = `digest-test-${targetDate}-${Date.now()}`;
        const instance = await env.DIGEST_WORKFLOW.create({
          id: instanceId,
          params: { targetDate, channels: [channel], dryRun, force },
        });
        return json({ success: true, async: true, workflowInstanceId: instance?.id || instanceId, channel, targetDate, dryRun }, 202);
      }
      const result = await dispatchDailyNotifyForChannel(env, channel, { targetDate, dryRun, force });
      return json({ success: true, ...result });
    }

    // ── v4.1.0 路由：查詢 DailyDigestWorkflow 執行狀態 (僅 Master Admin) ──
    const wfMatch = url.pathname.match(/^\/api\/v1\/workflows\/digest\/([^/]+)$/);
    if (wfMatch && request.method === "GET") {
      if (!env.DIGEST_WORKFLOW || typeof env.DIGEST_WORKFLOW.get !== "function") {
        return json({ error: "Cloudflare Workflows (DIGEST_WORKFLOW) 尚未綁定啟用" }, 503);
      }
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) return json({ error: auth.error }, auth.status);
      if (auth.role !== "admin") return json({ error: "僅管理員可查詢 Workflow 狀態 (403)" }, 403);
      const instanceId = decodeURIComponent(wfMatch[1]);
      try {
        const inst = await env.DIGEST_WORKFLOW.get(instanceId);
        const status = await inst.status();
        return json({ success: true, instanceId, status });
      } catch (err) {
        return json({ error: `找不到 Workflow 實例 (${instanceId})：${err?.message || String(err)}` }, 404);
      }
    }

    // ── v4.0 Phase 4 路由：多租戶認證 (Google OAuth / Magic Link / Invites / Members / User Global) ──
    if (url.pathname === "/api/v1/auth/google" && request.method === "POST") {
      const authRl = await checkNativeRateLimit(env, "AUTH_RATE_LIMITER", `auth:${getClientIp(request)}`);
      if (!authRl.allowed) {
        trackMetric(env, { event: "rate_limited", route: url.pathname, method: "POST", status: 429, subjectId: getClientIp(request) });
        return json({ error: "登入請求頻率過高，請於 1 分鐘後再試 (429)" }, 429, { "Retry-After": "60" });
      }
      if (!env.TRIPS_DB) return json({ error: "D1 (TRIPS_DB) 尚未綁定" }, 503);
      let body = {};
      try { body = await request.json(); } catch { return json({ error: "無效的 JSON 請求" }, 400); }
      const verified = await verifyGoogleIdToken(env, body.idToken || body.credential);
      if (!verified.ok) {
        recordAuthFailure(request);
        return json({ error: verified.error }, 401);
      }
      const userRes = await upsertAuthUser(env, {
        email: verified.email,
        displayName: verified.displayName,
        avatarUrl: verified.avatarUrl,
        authProvider: "google",
        inviteCode: body.inviteCode || "",
      });
      if (!userRes.ok) return json({ error: userRes.error }, userRes.status || 403);
      const jwt = await signUserJwt(env, {
        sub: userRes.user.id,
        email: userRes.user.email,
        name: userRes.user.displayName,
        role: userRes.user.role,
      });
      auditLog("auth_google_login", { userId: userRes.user.id, isNew: userRes.isNew });
      trackMetric(env, { event: "auth_google_login", route: url.pathname, method: "POST", status: 200, subjectId: userRes.user.id });
      return json(
        { success: true, user: userRes.user, accessToken: jwt, isNew: userRes.isNew },
        200,
        { "Set-Cookie": buildSessionCookieHeader(jwt) }
      );
    }

    if (url.pathname === "/api/v1/auth/magic-link" && request.method === "POST") {
      const authRl = await checkNativeRateLimit(env, "AUTH_RATE_LIMITER", `auth:${getClientIp(request)}`);
      if (!authRl.allowed) {
        trackMetric(env, { event: "rate_limited", route: url.pathname, method: "POST", status: 429, subjectId: getClientIp(request) });
        return json({ error: "登入請求頻率過高，請於 1 分鐘後再試 (429)" }, 429, { "Retry-After": "60" });
      }
      if (!env.TRIPS_DB) return json({ error: "D1 (TRIPS_DB) 尚未綁定" }, 503);
      let body = {};
      try { body = await request.json(); } catch { return json({ error: "無效的 JSON 請求" }, 400); }
      const turnstileCheck = await verifyTurnstileToken(request, body, env);
      if (!turnstileCheck.ok) return json({ error: turnstileCheck.error }, turnstileCheck.status || 403);

      const email = String(body.email || "").trim().toLowerCase();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return json({ error: "請輸入有效的 Email 信箱" }, 400);
      }
      // R-03：防 Resend 100 封/天配額被刷爆 — 同一 Email 15 分鐘內最多寄 2 封
      const windowStart = Date.now() - MAGIC_LINK_TTL_MS;
      const recentRow = await env.TRIPS_DB.prepare(
        "SELECT COUNT(*) AS cnt FROM auth_sessions WHERE email = ? AND token_type = 'magic_link' AND created_at > ?"
      ).bind(email, windowStart).first();
      if (Number(recentRow?.cnt || 0) >= MAGIC_LINK_MAX_PER_15M) {
        return json({ error: "寄信頻率過高，請於 15 分鐘後再試 (429)" }, 429, { "Retry-After": "900" });
      }

      const rawToken = `mlk_${uuid().replace(/-/g, "")}${uuid().replace(/-/g, "").slice(0, 16)}`;
      const tokenHash = await sha256Hex(rawToken);
      const nowMs = Date.now();
      const expiresAt = nowMs + MAGIC_LINK_TTL_MS;
      const inviteCode = String(body.inviteCode || "").trim().slice(0, 64);

      await env.TRIPS_DB.prepare(
        `INSERT INTO auth_sessions (token_hash, user_id, email, token_type, invite_code, expires_at, consumed, created_at)
         VALUES (?, '', ?, 'magic_link', ?, ?, 0, ?)`
      ).bind(tokenHash, email, inviteCode, expiresAt, nowMs).run();

      const appBase = String(body.redirectOrigin || "https://trip.imcloud.dev").replace(/\/+$/, "");
      const verifyUrl = `${appBase}/?magicToken=${encodeURIComponent(rawToken)}`;
      if (env.RESEND_API_KEY && env.RESEND_FROM_EMAIL) {
        await sendResendEmail(env, {
          to: email,
          subject: "🔐 [Light Trip Plan] 您的免密碼登入連結（15 分鐘內有效）",
          html: `<p>您好！請點擊下方連結登入 Light Trip Plan（單次有效，15 分鐘後自動失效）：</p><p><a href="${verifyUrl}">立即登入 Light Trip Plan</a></p>`,
        });
      }
      auditLog("auth_magic_link_sent", { email });
      return json({
        success: true,
        message: "登入連結已寄出，請檢查您的信箱（15 分鐘內有效）",
        // 僅於未設定 RESEND_API_KEY 的測試/本地開發模式回傳 debugToken
        ...(!env.RESEND_API_KEY ? { debugToken: rawToken } : {}),
      });
    }

    if (url.pathname === "/api/v1/auth/magic-link/verify" && request.method === "POST") {
      const authRl = await checkNativeRateLimit(env, "AUTH_RATE_LIMITER", `auth:${getClientIp(request)}`);
      if (!authRl.allowed) {
        trackMetric(env, { event: "rate_limited", route: url.pathname, method: "POST", status: 429, subjectId: getClientIp(request) });
        return json({ error: "驗證請求頻率過高，請於 1 分鐘後再試 (429)" }, 429, { "Retry-After": "60" });
      }
      if (!env.TRIPS_DB) return json({ error: "D1 (TRIPS_DB) 尚未綁定" }, 503);
      let body = {};
      try { body = await request.json(); } catch { return json({ error: "無效的 JSON 請求" }, 400); }
      const rawToken = String(body.token || "").trim();
      if (!rawToken || !rawToken.startsWith("mlk_")) {
        return json({ error: "無效的登入連結 Token (401)" }, 401);
      }
      const tokenHash = await sha256Hex(rawToken);
      const nowMs = Date.now();
      const row = await env.TRIPS_DB.prepare(
        "SELECT token_hash, email, invite_code, expires_at, consumed FROM auth_sessions WHERE token_hash = ? AND token_type = 'magic_link'"
      ).bind(tokenHash).first();
      if (!row || Number(row.consumed) === 1 || Number(row.expires_at) < nowMs) {
        return json({ error: "登入連結無效、已使用或已過期 (401)" }, 401);
      }
      const consumeRes = await env.TRIPS_DB.prepare(
        "UPDATE auth_sessions SET consumed = 1 WHERE token_hash = ? AND consumed = 0"
      ).bind(tokenHash).run();
      if (Number(consumeRes?.meta?.changes || 0) < 1) {
        return json({ error: "登入連結已被使用 (401)" }, 401);
      }

      const userRes = await upsertAuthUser(env, {
        email: row.email,
        displayName: body.displayName || row.email.split("@")[0],
        authProvider: "magic_link",
        inviteCode: body.inviteCode || row.invite_code || "",
      });
      if (!userRes.ok) return json({ error: userRes.error }, userRes.status || 403);

      const jwt = await signUserJwt(env, {
        sub: userRes.user.id,
        email: userRes.user.email,
        name: userRes.user.displayName,
        role: userRes.user.role,
      });
      auditLog("auth_magic_link_verified", { userId: userRes.user.id, isNew: userRes.isNew });
      return json(
        { success: true, user: userRes.user, accessToken: jwt, isNew: userRes.isNew },
        200,
        { "Set-Cookie": buildSessionCookieHeader(jwt) }
      );
    }

    if (url.pathname === "/api/v1/auth/me" && request.method === "GET") {
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) return json({ authenticated: false, user: null }, 200);
      return json({
        authenticated: true,
        user: {
          id: auth.userId || auth.keyId,
          email: auth.email || "",
          displayName: auth.label,
          role: auth.role,
        },
      });
    }

    if (url.pathname === "/api/v1/auth/logout" && request.method === "POST") {
      return json({ success: true }, 200, { "Set-Cookie": buildSessionCookieHeader("", true) });
    }

    // ── 邀請碼管理（僅限 Admin） ──
    if (url.pathname === "/api/v1/invites" && (request.method === "GET" || request.method === "POST")) {
      if (!env.TRIPS_DB) return json({ error: "D1 (TRIPS_DB) 尚未綁定" }, 503);
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) return json({ error: auth.error }, auth.status);
      if (auth.role !== "admin") return json({ error: "僅管理員可管理邀請碼 (403)" }, 403);

      if (request.method === "GET") {
        const res = await env.TRIPS_DB.prepare(
          "SELECT code, created_by, max_uses, used_count, expires_at, revoked, created_at FROM invite_codes ORDER BY created_at DESC LIMIT 100"
        ).all();
        return json({ success: true, invites: res?.results || [] });
      }
      let body = {};
      try { body = await request.json(); } catch { body = {}; }
      const code = String(body.code || `LTP-${uuid().replace(/-/g, "").slice(0, 8).toUpperCase()}`).trim().slice(0, 40);
      const maxUses = Math.max(1, Math.min(500, Number(body.maxUses) || 10));
      const expiresAt = body.expiresInDays
        ? new Date(Date.now() + Number(body.expiresInDays) * 86400000).toISOString()
        : null;
      const nowIso = new Date().toISOString();
      await env.TRIPS_DB.prepare(
        `INSERT INTO invite_codes (code, created_by, max_uses, used_count, expires_at, revoked, created_at)
         VALUES (?, ?, ?, 0, ?, 0, ?)`
      ).bind(code, auth.keyId || "master", maxUses, expiresAt, nowIso).run();
      return json({ success: true, invite: { code, maxUses, usedCount: 0, expiresAt } }, 201);
    }

    const inviteDelMatch = url.pathname.match(/^\/api\/v1\/invites\/([^/]+)$/);
    if (inviteDelMatch && request.method === "DELETE") {
      if (!env.TRIPS_DB) return json({ error: "D1 (TRIPS_DB) 尚未綁定" }, 503);
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) return json({ error: auth.error }, auth.status);
      if (auth.role !== "admin") return json({ error: "僅管理員可撤銷邀請碼 (403)" }, 403);
      const code = decodeURIComponent(inviteDelMatch[1]);
      await env.TRIPS_DB.prepare("UPDATE invite_codes SET revoked = 1 WHERE code = ?").bind(code).run();
      return json({ success: true, revokedCode: code });
    }

    // ── 旅程成員 RBAC 管理 (/api/v1/trips/:channel/members) ──
    const membersMatch = url.pathname.match(/^\/api\/v1\/trips\/([^/]+)\/members$/);
    if (membersMatch && (request.method === "GET" || request.method === "POST" || request.method === "DELETE")) {
      if (!env.TRIPS_DB) return json({ error: "D1 (TRIPS_DB) 尚未綁定" }, 503);
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) return json({ error: auth.error }, auth.status);
      const channel = sanitizeChannel(decodeURIComponent(membersMatch[1]));
      const needed = request.method === "GET" ? "read" : "admin";
      const access = await checkTripMemberAccess(env, auth, channel, needed);
      if (!access.allowed) return json({ error: access.error }, access.status);

      if (request.method === "GET") {
        const rows = await env.TRIPS_DB.prepare(
          `SELECT tm.user_id, tm.role, tm.joined_at, u.email, u.display_name, u.avatar_url
           FROM trip_members tm LEFT JOIN users u ON tm.user_id = u.id
           WHERE tm.trip_id = ?`
        ).bind(channel).all();
        return json({ success: true, channel, members: rows?.results || [] });
      }
      let body = {};
      try { body = await request.json(); } catch { return json({ error: "無效的 JSON" }, 400); }
      const targetEmail = String(body.email || "").trim().toLowerCase();
      const targetUser = await env.TRIPS_DB.prepare("SELECT id, email, display_name FROM users WHERE email = ?").bind(targetEmail).first();
      if (!targetUser) return json({ error: "找不到該 Email 對應之已註冊用戶" }, 404);

      if (request.method === "DELETE") {
        await env.TRIPS_DB.prepare("DELETE FROM trip_members WHERE trip_id = ? AND user_id = ?").bind(channel, targetUser.id).run();
        return json({ success: true, removedUserId: targetUser.id });
      }
      const role = ["owner", "editor", "viewer"].includes(body.role) ? body.role : "editor";
      await env.TRIPS_DB.prepare(
        `INSERT INTO trip_members (trip_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(trip_id, user_id) DO UPDATE SET role = excluded.role`
      ).bind(channel, targetUser.id, role, new Date().toISOString()).run();
      return json({ success: true, channel, member: { userId: targetUser.id, email: targetUser.email, role } });
    }

    // ── 個人全域資料嚴格隔離 (/api/v1/user/global — 取代共用 _global) ──
    if (url.pathname === "/api/v1/user/global" && (request.method === "GET" || request.method === "PATCH")) {
      if (!env.TRIPS_DB) return json({ error: "D1 (TRIPS_DB) 尚未綁定" }, 503);
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) return json({ error: auth.error }, auth.status);
      const userId = auth.userId || auth.keyId || "master";

      if (request.method === "GET") {
        const res = await env.TRIPS_DB.prepare(
          "SELECT item_type, item_id, version, data_json, updated_at FROM user_global_items WHERE user_id = ? AND deleted = 0"
        ).bind(userId).all();
        const grouped = { collections: [], vacayLeaves: [], atlasBucket: [], journalEntries: [] };
        for (const r of res?.results || []) {
          if (!grouped[r.item_type]) grouped[r.item_type] = [];
          try {
            grouped[r.item_type].push({ ...JSON.parse(r.data_json), id: r.item_id, _version: Number(r.version) });
          } catch {
            // ignore corrupted row
          }
        }
        return json({ success: true, userId, data: grouped });
      }

      let body = {};
      try { body = await request.json(); } catch { return json({ error: "無效的 JSON" }, 400); }
      const ops = Array.isArray(body.ops) ? body.ops : [];
      if (ops.length === 0 || ops.length > MAX_OPS_PER_BATCH) {
        return json({ error: `ops 必須為 1 至 ${MAX_OPS_PER_BATCH} 筆` }, 400);
      }
      const allowedGlobalTypes = new Set(["collections", "vacayLeaves", "atlasBucket", "journalEntries"]);
      const nowIso = new Date().toISOString();
      const stmts = [];
      for (const op of ops) {
        const type = String(op?.type || "");
        const id = String(op?.id || op?.data?.id || "").trim();
        if (!allowedGlobalTypes.has(type) || !id) continue;
        if (op.op === "delete") {
          stmts.push(
            env.TRIPS_DB.prepare(
              `INSERT INTO user_global_items (user_id, item_type, item_id, version, data_json, deleted, updated_at)
               VALUES (?, ?, ?, 1, '{}', 1, ?)
               ON CONFLICT(user_id, item_type, item_id) DO UPDATE SET version = version + 1, deleted = 1, updated_at = excluded.updated_at`
            ).bind(userId, type, id, nowIso)
          );
        } else if (op.data && typeof op.data === "object") {
          stmts.push(
            env.TRIPS_DB.prepare(
              `INSERT INTO user_global_items (user_id, item_type, item_id, version, data_json, deleted, updated_at)
               VALUES (?, ?, ?, 1, ?, 0, ?)
               ON CONFLICT(user_id, item_type, item_id) DO UPDATE SET version = version + 1, data_json = excluded.data_json, deleted = 0, updated_at = excluded.updated_at`
            ).bind(userId, type, id, JSON.stringify({ ...op.data, id }), nowIso)
          );
        }
      }
      if (stmts.length > 0) await env.TRIPS_DB.batch(stmts);
      return json({ success: true, userId, appliedCount: stmts.length });
    }

    // ── v4.0 Phase 2 路由：/api/v1/trips/:channel/ops — 項目列級增量拉取與單筆 CAS 寫入 ──
    const tripOpsMatch = url.pathname.match(/^\/api\/v1\/trips\/([^/]+)\/ops$/);
    if (tripOpsMatch && (request.method === "GET" || request.method === "PATCH" || request.method === "POST")) {
      if (!env.TRIPS_DB) {
        return json({ error: "D1 (TRIPS_DB) 尚未綁定，無法使用項目列同步 API" }, 503);
      }
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      const channel = sanitizeChannel(decodeURIComponent(tripOpsMatch[1]));
      const reqPerm = request.method === "GET" ? "read" : "write";
      const access = await checkTripMemberAccess(env, auth, channel, reqPerm);
      if (!access.allowed) return json({ error: access.error }, access.status);

      const startedAt = Date.now();
      if (request.method === "GET") {
        const sinceRevision = Number(url.searchParams.get("sinceRevision") || 0);
        const itemType = url.searchParams.get("type") || null;
        const readRes = await d1ReadTripOps(env, channel, { sinceRevision, itemType });
        if (!readRes.ok) return json({ error: readRes.error }, 500);
        trackMetric(env, {
          event: "trip_ops_get",
          route: "/api/v1/trips/:channel/ops",
          method: "GET",
          status: 200,
          latencyMs: Date.now() - startedAt,
          subjectId: auth.keyId || "master",
          extra: channel,
        });
        return json({ success: true, ...readRes });
      }

      let body = {};
      try {
        body = await request.json();
      } catch {
        return json({ error: "無效的 JSON 請求內容" }, 400);
      }
      const actor = auth.label || auth.keyId || "master";
      const applyRes = await d1ApplyTripOps(env, channel, body.ops, actor);
      if (!applyRes.ok) {
        return json({ error: applyRes.error, ...(applyRes.conflict ? { conflict: applyRes.conflict } : {}) }, applyRes.status || 400);
      }
      auditLog("trip_ops_applied", { channel, revision: applyRes.revision, count: applyRes.appliedCount, keyId: auth.keyId });
      trackMetric(env, {
        event: "trip_ops_patch",
        route: "/api/v1/trips/:channel/ops",
        method: request.method,
        status: 200,
        latencyMs: Date.now() - startedAt,
        subjectId: auth.keyId || "master",
        extra: channel,
      });
      await notifyTripRoomOps(env, ctx, channel, applyRes.revision, applyRes.ops, actor);
      return json({ success: true, ...applyRes });
    }

    // ── Phase 3 路由：啟用/撤銷 Live 唯讀分享連結 (POST /api/v1/trips/:channel/live-share) ──
    const liveShareMatch = url.pathname.match(/^\/api\/v1\/trips\/([^/]+)\/live-share$/);
    if (liveShareMatch && request.method === "POST") {
      if (!env.TRIPS_DB) return json({ error: "D1 (TRIPS_DB) 尚未綁定" }, 503);
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      const channel = sanitizeChannel(decodeURIComponent(liveShareMatch[1]));
      const access = await checkTripMemberAccess(env, auth, channel, "write");
      if (!access.allowed) return json({ error: access.error }, access.status);

      let body = {};
      try { body = await request.json(); } catch { body = {}; }
      await ensureTripItemsInitialized(env, channel);
      const enabled = body.enabled !== false;
      const includeCosts = body.includeCosts === true ? 1 : 0;
      const nextToken = enabled ? `live_${uuid().replace(/-/g, "")}` : null;
      await env.TRIPS_DB.prepare(
        "UPDATE trips SET live_share_token = ?, live_share_include_costs = ?, updated_at = ? WHERE id = ?"
      ).bind(nextToken, includeCosts, new Date().toISOString(), channel).run();
      auditLog("live_share_updated", { channel, enabled, includeCosts: Boolean(includeCosts), keyId: auth.keyId });
      return json({ success: true, channel, enabled, includeCosts: Boolean(includeCosts), liveShareToken: nextToken });
    }

    // ── Phase 3 路由：公開 Live 唯讀增量拉取 (GET /api/v1/trips/:channel/live-ops?token=...) ──
    const liveOpsMatch = url.pathname.match(/^\/api\/v1\/trips\/([^/]+)\/live-ops$/);
    if (liveOpsMatch && request.method === "GET") {
      if (!env.TRIPS_DB) return json({ error: "D1 (TRIPS_DB) 尚未綁定" }, 503);
      const channel = sanitizeChannel(decodeURIComponent(liveOpsMatch[1]));
      const liveToken = String(url.searchParams.get("token") || "").trim();
      if (!liveToken || liveToken.length < 16) {
        return json({ error: "缺少有效的 Live 觀看金鑰 (401)" }, 401);
      }
      const tripRow = await env.TRIPS_DB.prepare(
        "SELECT id, live_share_token, live_share_include_costs FROM trips WHERE id = ?"
      ).bind(channel).first();
      if (!tripRow?.live_share_token || !timingSafeEqualStr(tripRow.live_share_token, liveToken)) {
        return json({ error: "Live 觀看連結無效或已撤銷 (403)" }, 403);
      }
      const sinceRevision = Number(url.searchParams.get("sinceRevision") || 0);
      const readRes = await d1ReadTripOps(env, channel, { sinceRevision });
      if (!readRes.ok) return json({ error: readRes.error }, 500);
      const includeCosts = Number(tripRow.live_share_include_costs) === 1;
      const safeItems = includeCosts
        ? readRes.items
        : readRes.items
            .filter((it) => it.type !== "expenses" && it.type !== "settlementLogs")
            .map((it) => ({ ...it, data: stripSensitivePricesFromObject(it.data) }));
      return json({
        success: true,
        channel,
        role: "viewer",
        includeCosts,
        revision: readRes.revision,
        incremental: readRes.incremental,
        items: safeItems,
        deletedItems: readRes.deletedItems,
      });
    }

    // ── 路由 /api/v1/channels — 列出有權限之活躍同步通道（支援 ?meta=true 輕量摘要 + R-08 嚴格分權過濾） ──
    if (url.pathname === "/api/v1/channels" && request.method === "GET") {
      if (!hasApiStorage(env)) return json({ error: "D1 (TRIPS_DB) 與 KV (SHARED_TRIPS) 皆未綁定" }, 500);
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }

      // R-08：write-only 子金鑰無 read 權限直接拒絕
      if (auth.role === "subkey") {
        const perms = Array.isArray(auth.permissions) ? auth.permissions : [];
        if (!perms.includes("read")) {
          return json({ error: "權限不足 (403 Forbidden)：此子金鑰未具備 read 權限" }, 403);
        }
      }

      const includeMeta = url.searchParams.get("meta") === "true" || url.searchParams.get("meta") === "1";

      // 若為 Team User，先查詢 trip_members 授權清單
      let userAllowedSet = null;
      if (auth.role === "user") {
        userAllowedSet = new Set();
        if (env.TRIPS_DB && auth.userId) {
          try {
            const memRes = await env.TRIPS_DB.prepare(
              "SELECT channel FROM trip_members WHERE user_id = ?"
            ).bind(auth.userId).all();
            for (const row of memRes?.results || []) {
              if (row?.channel) userAllowedSet.add(String(row.channel));
            }
          } catch {
            // trip_members 表尚未建立時回傳空集合（Fail-Closed）
          }
        }
      }

      const isChannelAllowed = (ch) => {
        if (!ch || String(ch).startsWith("_")) return false;
        if (auth.role === "admin") return true;
        if (auth.role === "subkey") return checkKeyAuthorization(auth, "read", ch).allowed;
        if (auth.role === "user") return Boolean(userAllowedSet?.has(ch));
        return false;
      };

      if (env.TRIPS_DB) {
        if (includeMeta) {
          const rawItems = await d1ListChannelsWithMeta(env);
          const items = rawItems.filter((it) => isChannelAllowed(it.channel));
          return json({
            success: true,
            storageEngine: "d1-hybrid",
            channels: items.map((it) => it.channel),
            items,
          });
        }
        const list = (await d1ListChannels(env)).filter(isChannelAllowed);
        return json({ success: true, storageEngine: "d1-hybrid", channels: list });
      }

      const kvChannels = new Set();
      if (typeof env.SHARED_TRIPS.list === "function") {
        for (const prefix of ["api_sync:", "api_inbox:"]) {
          let cursor;
          do {
            const page = await env.SHARED_TRIPS.list({ prefix, cursor });
            for (const k of page?.keys || []) {
              const name = k.name || "";
              if (name.startsWith("api_sync:")) {
                const ch = name.slice("api_sync:".length);
                if (ch && isChannelAllowed(ch)) kvChannels.add(ch);
              } else if (name.startsWith("api_inbox:")) {
                const rest = name.slice("api_inbox:".length);
                const ch = rest.split(":")[0];
                if (ch && isChannelAllowed(ch)) kvChannels.add(ch);
              }
            }
            cursor = page?.list_complete ? undefined : page?.cursor;
          } while (cursor);
        }
      }
      const sortedKv = Array.from(kvChannels).sort();
      return json({
        success: true,
        storageEngine: "kv",
        channels: sortedKv,
        ...(includeMeta ? { items: sortedKv.map((channel) => ({ channel, title: "", startDate: "", endDate: "", revision: 0, updatedAt: null })) } : {}),
      });
    }

    // ── 路由 /api/v1/ingest/compact — 手動壓縮指定通道 Inbox（D1 模式下清理過期冪等鍵） ──
    if (url.pathname === "/api/v1/ingest/compact" && request.method === "POST") {
      if (!hasApiStorage(env)) return json({ error: "D1 (TRIPS_DB) 與 KV (SHARED_TRIPS) 皆未綁定" }, 500);
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      const channel = sanitizeChannel(url.searchParams.get("channel"));
      const access = checkKeyAuthorization(auth, "write", channel);
      if (!access.allowed) return json({ error: access.error }, access.status);
      if (env.TRIPS_DB) {
        const cleaned = await d1CompactCleanup(env, channel);
        return json({
          success: true,
          storageEngine: "d1-hybrid",
          channel,
          revision: cleaned.revision,
          compactedEvents: cleaned.cleanedIdemKeys,
        });
      }
      const replayed = await replayChannelInbox(env.SHARED_TRIPS, channel, { forceCompact: true });
      return json({
        success: true,
        storageEngine: "kv",
        channel,
        revision: replayed.revision,
        compactedEvents: replayed.compactedCount || 0,
      });
    }

    // ── 路由 /api/v1/export — 直接匯出 ics / gpx / csv / json ─────────────────
    if (url.pathname === "/api/v1/export" && request.method === "GET") {
      if (!hasApiStorage(env)) return json({ error: "D1 (TRIPS_DB) 與 KV (SHARED_TRIPS) 皆未綁定" }, 500);
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      const channel = sanitizeChannel(url.searchParams.get("channel"));
      const access = checkKeyAuthorization(auth, "read", channel);
      if (!access.allowed) return json({ error: access.error }, access.status);

      const format = (url.searchParams.get("format") || "json").toLowerCase();
      const replayed = env.TRIPS_DB
        ? await d1ReadChannel(env, channel)
        : await replayChannelInbox(env.SHARED_TRIPS, channel);
      const payload = replayed.payload || {};

      if (format === "csv") {
        return new Response(buildCsvExport(payload), {
          status: 200,
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="${channel}-expenses.csv"`,
            ...corsHeaders,
          },
        });
      }
      if (format === "gpx") {
        return new Response(buildGpxExport(payload, channel), {
          status: 200,
          headers: {
            "Content-Type": "application/gpx+xml; charset=utf-8",
            "Content-Disposition": `attachment; filename="${channel}.gpx"`,
            ...corsHeaders,
          },
        });
      }
      if (format === "ics") {
        return new Response(buildIcsExport(payload, channel), {
          status: 200,
          headers: {
            "Content-Type": "text/calendar; charset=utf-8",
            "Content-Disposition": `attachment; filename="${channel}.ics"`,
            ...corsHeaders,
          },
        });
      }
      return new Response(JSON.stringify(payload, null, 2), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": `attachment; filename="${channel}.json"`,
          ...corsHeaders,
        },
      });
    }

    // ── 路由 /api/v1/keys — 子金鑰簽發、清單查詢與撤銷管理接口 (僅限 Master Token) ──
    if (url.pathname === "/api/v1/keys") {
      if (!hasApiStorage(env)) {
        return json({ error: "D1 (TRIPS_DB) 與 KV (SHARED_TRIPS) 皆未綁定" }, 500);
      }

      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        auditLog("auth_failed", { path: url.pathname, method: request.method, status: auth.status });
        return json({ error: auth.error }, auth.status);
      }
      if (auth.role !== "admin") {
        auditLog("authz_denied", { path: url.pathname, method: request.method, keyId: auth.keyId, label: auth.label });
        return json({ error: "權限不足 (403 Forbidden)：僅限 Master Admin Token 可管理或簽發子金鑰" }, 403);
      }

      // 1. GET /api/v1/keys — 列出所有已簽發的子金鑰 (僅回傳遮罩與權限設定，不回傳雜湊或明文)
      if (request.method === "GET") {
        const registry = env.TRIPS_DB
          ? await d1ListSubKeys(env)
          : await loadSubKeysRegistry(env.SHARED_TRIPS);
        const now = Date.now();
        const safeKeys = registry.map((k) => ({
          id: k.id,
          label: k.label,
          tokenMask: k.tokenMask,
          permissions: k.permissions || ["read", "write"],
          allowedChannels: k.allowedChannels || ["*"],
          createdAt: k.createdAt,
          expiresAt: k.expiresAt || null,
          isExpired: Boolean(k.expiresAt && new Date(k.expiresAt).getTime() < now),
        }));
        return json({ success: true, keys: safeKeys });
      }

      // 2. POST /api/v1/keys — 簽發新子金鑰 (明文 token 僅在建立當下回傳一次)
      if (request.method === "POST") {
        let body = {};
        try {
          body = await request.json();
        } catch {
          return json({ error: "無效的 JSON 請求內容" }, 400);
        }

        const label = String(body.label || "").trim() || `SubKey-${new Date().toISOString().slice(0, 10)}`;
        const validPerms = ["read", "write", "delete"];
        const rawPerms = Array.isArray(body.permissions) ? body.permissions : ["read", "write"];
        const permissions = rawPerms.filter((p) => validPerms.includes(p));
        if (permissions.length === 0) permissions.push("read");

        const rawChannels = Array.isArray(body.allowedChannels)
          ? body.allowedChannels
          : typeof body.allowedChannels === "string"
            ? body.allowedChannels.split(",")
            : ["*"];
        const allowedChannels = rawChannels
          .map((c) => String(c || "").trim())
          .filter((c) => c === "*" || /^[a-zA-Z0-9_-]{1,64}$/.test(c));
        if (allowedChannels.length === 0) allowedChannels.push("*");

        const expiresInDays = Number(body.expiresInDays) || 0;
        const expiresAt = expiresInDays > 0
          ? new Date(Date.now() + expiresInDays * 86400 * 1000).toISOString()
          : null;

        const rawToken = generateSubKeyToken();
        const tokenHash = await sha256Hex(rawToken);
        const tokenMask = maskToken(rawToken);
        const id = `key_${uuid().slice(0, 12)}`;
        const createdAt = new Date().toISOString();

        const newEntry = {
          id,
          label,
          tokenHash,
          tokenMask,
          permissions,
          allowedChannels,
          createdAt,
          expiresAt,
        };
        if (env.TRIPS_DB) {
          await d1CreateSubKey(env, newEntry);
        } else {
          const registry = await loadSubKeysRegistry(env.SHARED_TRIPS);
          registry.push(newEntry);
          await saveSubKeysRegistry(env.SHARED_TRIPS, registry);
        }
        auditLog("subkey_created", { keyId: id, label, permissions, allowedChannels, expiresAt });

        return json({
          success: true,
          key: {
            id,
            label,
            token: rawToken, // 僅此次回傳明文
            tokenMask,
            permissions,
            allowedChannels,
            createdAt,
            expiresAt,
          },
        });
      }

      // 3. DELETE /api/v1/keys?id=<keyId> — 立即撤銷指定子金鑰
      if (request.method === "DELETE") {
        let keyId = url.searchParams.get("id") || "";
        if (!keyId) {
          try {
            const body = await request.json();
            keyId = body?.id || "";
          } catch {
            keyId = "";
          }
        }
        keyId = String(keyId).trim();
        if (!keyId) {
          return json({ error: "請提供欲撤銷的子金鑰 id (?id=key_...)" }, 400);
        }

        if (env.TRIPS_DB) {
          const res = await d1RevokeSubKey(env, keyId);
          if (!res.found) {
            return json({ error: `找不到指定的子金鑰 (${keyId})` }, 404);
          }
          auditLog("subkey_revoked", { revokedId: keyId, remainingCount: res.remainingCount });
          return json({ success: true, revokedId: keyId, remainingCount: res.remainingCount });
        }

        const registry = await loadSubKeysRegistry(env.SHARED_TRIPS);
        const nextRegistry = registry.filter((k) => k && k.id !== keyId);
        if (nextRegistry.length === registry.length) {
          return json({ error: `找不到指定的子金鑰 (${keyId})` }, 404);
        }
        await saveSubKeysRegistry(env.SHARED_TRIPS, nextRegistry);
        auditLog("subkey_revoked", { revokedId: keyId, remainingCount: nextRegistry.length });
        return json({ success: true, revokedId: keyId, remainingCount: nextRegistry.length });
      }

      return json({ error: `不支援的 HTTP 方法: ${request.method}` }, 405);
    }

    // ── 路由 /api/v1/ingest (或 /api/v1/sync) — 帶認證的外部寫入與前端同步接口 ──
    if (url.pathname === "/api/v1/ingest" || url.pathname === "/api/v1/sync") {
      if (!hasApiStorage(env)) {
        return json({ error: "D1 (TRIPS_DB) 與 KV (SHARED_TRIPS) 皆未綁定" }, 500);
      }

      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        auditLog("auth_failed", { path: url.pathname, method: request.method, status: auth.status });
        return json({ error: auth.error }, auth.status);
      }

      const queryChannel = url.searchParams.get("channel");

      // 1. GET /api/v1/ingest — 讀取通道最新資料（D1 強一致讀取 / KV 重播，支援 summaryOnly / type / date 篩選）
      if (request.method === "GET") {
        const channel = sanitizeChannel(queryChannel);
        const access = checkKeyAuthorization(auth, "read", channel);
        if (!access.allowed) {
          auditLog("authz_denied", { path: url.pathname, method: "GET", channel, keyId: auth.keyId });
          return json({ error: access.error }, access.status);
        }

        const replayed = env.TRIPS_DB
          ? await d1ReadChannel(env, channel)
          : await replayChannelInbox(env.SHARED_TRIPS, channel);
        if (!replayed.payload || replayed.revision === 0) {
          return json({
            success: true,
            channel,
            revision: 0,
            updatedAt: null,
            hasUpdate: false,
            data: null,
            tombstones: [],
          });
        }

        const currentRevision = replayed.revision;
        const sinceRevParam = url.searchParams.get("sinceRevision");
        const sinceRevision = sinceRevParam !== null && sinceRevParam !== "" ? Number(sinceRevParam) : -1;

        if (sinceRevision >= currentRevision) {
          return json({
            success: true,
            channel,
            revision: currentRevision,
            updatedAt: replayed.updatedAt,
            snapshotId: replayed.snapshotId,
            hasUpdate: false,
          });
        }

        const summaryOnly = url.searchParams.get("summaryOnly") === "true";
        if (summaryOnly) {
          return json({
            success: true,
            channel,
            revision: currentRevision,
            updatedAt: replayed.updatedAt,
            snapshotId: replayed.snapshotId,
            hasUpdate: true,
            summary: summarizeIngestPayload(replayed.payload),
            tombstoneCount: replayed.tombstones?.length || 0,
          });
        }

        const typeParam = (url.searchParams.get("type") || "").trim();
        const dateParam = (url.searchParams.get("date") || "").trim();
        const requestedTypes = typeParam
          ? typeParam.split(",").map((s) => s.trim()).filter((s) => ALLOWED_ITEM_TYPES.has(s))
          : null;
        const isFiltered = Boolean((requestedTypes && requestedTypes.length > 0) || dateParam);
        const responseData = isFiltered
          ? filterIngestPayload(replayed.payload, { types: requestedTypes, date: dateParam || null })
          : replayed.payload;

        return json({
          success: true,
          channel,
          revision: currentRevision,
          updatedAt: replayed.updatedAt,
          snapshotId: replayed.snapshotId,
          hasUpdate: true,
          ...(isFiltered ? { filtered: true, filters: { type: requestedTypes, date: dateParam || null } } : {}),
          data: responseData,
          tombstones: replayed.tombstones || [],
        });
      }

      // 2. POST / PUT / PATCH /api/v1/ingest — Append-Only Inbox 寫入（支援 PATCH 局部更新與 ?dryRun=true 試跑）
      if (request.method === "POST" || request.method === "PUT" || request.method === "PATCH") {
        const contentLength = parseInt(request.headers.get("content-length") || "0", 10);
        if (contentLength > MAX_PAYLOAD_BYTES) {
          return json({ error: "承載資料過大 (Payload Too Large，上限 900KB)" }, 413);
        }

        let parsedBody;
        try {
          const rawText = await request.text();
          const rawByteLen = new TextEncoder().encode(rawText).byteLength;
          if (rawByteLen > MAX_PAYLOAD_BYTES) {
            return json({ error: "承載資料過大 (上限 900KB)" }, 413);
          }
          parsedBody = JSON.parse(rawText);
        } catch (e) {
          return json({ error: "無效的 JSON 格式: " + e.message }, 400);
        }

        if (!parsedBody || typeof parsedBody !== "object") {
          return json({ error: "無效的 JSON：根節點必須是物件或陣列" }, 400);
        }

        const normalizedInput = Array.isArray(parsedBody) ? { tickets: parsedBody } : parsedBody;
        const channel = sanitizeChannel(normalizedInput.channel || queryChannel);
        const access = checkKeyAuthorization(auth, "write", channel);
        if (!access.allowed) {
          auditLog("authz_denied", { path: url.pathname, method: request.method, channel, keyId: auth.keyId });
          return json({ error: access.error }, access.status);
        }
        const mode = request.method === "PATCH"
          ? "merge"
          : (normalizedInput.mode || url.searchParams.get("mode") || (request.method === "PUT" ? "replace" : "merge")) === "replace"
            ? "replace"
            : "merge";
        const isDryRun = url.searchParams.get("dryRun") === "true" || normalizedInput.dryRun === true;
        const shouldCreateSnapshot =
          !isDryRun && (url.searchParams.get("createSnapshot") === "true" || normalizedInput.createSnapshot === true);

        if (isDryRun) {
          const current = env.TRIPS_DB
            ? await d1ReadChannel(env, channel)
            : await replayChannelInbox(env.SHARED_TRIPS, channel);
          const simulated = mergeIngestPayload(current.payload || {}, normalizedInput, mode);
          return json({
            success: true,
            dryRun: true,
            channel,
            mode,
            currentRevision: current.revision || 0,
            projectedSummary: summarizeIngestPayload(simulated),
          });
        }

        const eventId = uuid();
        const updatedAt = new Date().toISOString();
        const snapshotId = shouldCreateSnapshot ? uuid() : null;
        const rawIdemKey = (request.headers.get("X-Idempotency-Key") || "").trim();
        const idempotencyKey = rawIdemKey && /^[a-zA-Z0-9._:-]{1,64}$/.test(rawIdemKey) ? rawIdemKey : null;

        // 樂觀併發控制：支援 If-Match Header 或 Query/Body baseRevision
        const rawIfMatch = (request.headers.get("If-Match") || "").replace(/"/g, "").trim();
        const rawBaseRev = rawIfMatch || url.searchParams.get("baseRevision") || (normalizedInput.baseRevision ?? "");
        const baseRevision = rawBaseRev !== "" && Number.isFinite(Number(rawBaseRev)) ? Number(rawBaseRev) : null;

        if (env.TRIPS_DB) {
          const d1Res = await d1WriteChannel(env, {
            channel,
            normalizedInput,
            mode,
            idempotencyKey,
            snapshotId,
            updatedAt,
            baseRevision,
          });
          if (d1Res.deduplicated) {
            return json(d1Res.cachedResponse);
          }
          if (d1Res.conflict) {
            return json({
              error: `版本衝突 (409 Conflict)：雲端最新版本為 revision ${d1Res.currentRevision}，請先拉取最新版本再重試`,
              channel,
              currentRevision: d1Res.currentRevision,
            }, 409);
          }

          if (shouldCreateSnapshot && snapshotId && env.SHARED_TRIPS) {
            await env.SHARED_TRIPS.put(snapshotId, JSON.stringify(d1Res.mergedPayload), {
              expirationTtl: 60 * 60 * 24 * 30,
            });
          }

          auditLog("ingest_write", {
            storageEngine: "d1-hybrid",
            channel,
            method: request.method,
            mode,
            revision: d1Res.nextRevision,
            keyId: auth.keyId,
            author: auth.label,
            createdSnapshot: Boolean(snapshotId && env.SHARED_TRIPS),
          });

          await notifyTripRoomRevision(env, ctx, channel, d1Res.nextRevision, auth.label || auth.keyId);
          return json(d1Res.responseObj);
        }

        // KV 回退模式：每個寫入事件寫入獨立 KV Key（含同毫秒單調序號），完全避免併發覆蓋與排序顛倒
        const inboxEventKey = nextMonotonicInboxKey(channel, eventId);
        const eventRecord = {
          id: eventId,
          channel,
          mode,
          idempotencyKey,
          createdAt: updatedAt,
          author: auth.label || auth.keyId,
          snapshotId,
          payload: normalizedInput,
        };

        await env.SHARED_TRIPS.put(inboxEventKey, JSON.stringify(eventRecord), {
          expirationTtl: API_KV_TTL_SECONDS,
        });

        // 重播目前通道狀態以計算回傳摘要與版本號
        const replayed = await replayChannelInbox(env.SHARED_TRIPS, channel);
        const mergedPayload = replayed.payload || mergeIngestPayload({}, normalizedInput, mode);
        const nextRevision = replayed.revision || 1;

        // 僅於明確要求 ?createSnapshot=true 時才建立無認證 30 天分享快照，避免機敏資料隱性暴露
        if (shouldCreateSnapshot && snapshotId) {
          await env.SHARED_TRIPS.put(snapshotId, JSON.stringify(mergedPayload), {
            expirationTtl: 60 * 60 * 24 * 30,
          });
        }

        auditLog("ingest_write", {
          channel,
          method: request.method,
          mode,
          revision: nextRevision,
          keyId: auth.keyId,
          author: auth.label,
          createdSnapshot: Boolean(snapshotId),
        });

        await notifyTripRoomRevision(env, ctx, channel, nextRevision, auth.label || auth.keyId);
        return json({
          success: true,
          channel,
          mode,
          revision: nextRevision,
          updatedAt,
          ...(snapshotId
            ? {
                snapshotId,
                magicImportQuery: `?magic=${snapshotId}`,
                shareViewQuery: `?view=${snapshotId}`,
              }
            : {}),
          summary: summarizeIngestPayload(mergedPayload),
        });
      }

      // 3. DELETE /api/v1/ingest — 單筆 Tombstone 刪除 (?type=&id=) 或清空整個通道（一律要求 delete 權限）
      if (request.method === "DELETE") {
        const channel = sanitizeChannel(queryChannel);
        const access = checkKeyAuthorization(auth, "delete", channel);
        if (!access.allowed) {
          auditLog("authz_denied", { path: url.pathname, method: "DELETE", channel, keyId: auth.keyId });
          return json({ error: access.error }, access.status);
        }

        const targetType = (url.searchParams.get("type") || "").trim();
        const targetId = (url.searchParams.get("id") || "").trim();
        if (targetType || targetId) {
          if (!ALLOWED_ITEM_TYPES.has(targetType) || !targetId) {
            return json({ error: "單筆刪除必須同時提供合法的 type（如 activities / expenses / todos）與 id" }, 400);
          }
          const deletedAt = new Date().toISOString();
          if (env.TRIPS_DB) {
            const d1Del = await d1DeleteItem(env, { channel, targetType, targetId, deletedAt });
            if (d1Del.conflict) {
              return json({ error: "併發衝突 (409 Conflict)：頻道版本已更新，請重試單筆刪除" }, 409);
            }
            auditLog("ingest_item_deleted", { storageEngine: "d1-hybrid", channel, targetType, targetId, revision: d1Del.revision, keyId: auth.keyId });
            await notifyTripRoomRevision(env, ctx, channel, d1Del.revision, auth.label || auth.keyId);
            return json({
              success: true,
              channel,
              deleted: { type: targetType, id: targetId, deletedAt },
              revision: d1Del.revision,
              summary: summarizeIngestPayload(d1Del.payload || {}),
            });
          }

          const eventId = uuid();
          const inboxEventKey = nextMonotonicInboxKey(channel, eventId);
          await env.SHARED_TRIPS.put(inboxEventKey, JSON.stringify({
            id: eventId,
            channel,
            mode: "delete_item",
            targetType,
            targetId,
            createdAt: deletedAt,
            author: auth.label || auth.keyId,
          }), { expirationTtl: API_KV_TTL_SECONDS });

          const replayed = await replayChannelInbox(env.SHARED_TRIPS, channel);
          auditLog("ingest_item_deleted", { storageEngine: "kv", channel, targetType, targetId, revision: replayed.revision, keyId: auth.keyId });
          return json({
            success: true,
            channel,
            deleted: { type: targetType, id: targetId, deletedAt },
            revision: replayed.revision,
            summary: summarizeIngestPayload(replayed.payload || {}),
          });
        }

        // F-06 修復：清空整個雲端頻道屬高破壞性操作，嚴格限定 Master Admin Token，防止子金鑰誤清整庫
        if (auth.role !== "admin") {
          auditLog("authz_denied_clear_channel", { channel, keyId: auth.keyId });
          return json({ error: "權限不足 (403 Forbidden)：清空整個頻道僅限 Master Admin Token，子金鑰請使用 ?type=&id= 單筆刪除" }, 403);
        }

        if (env.TRIPS_DB) {
          await d1ClearChannel(env, channel);
          auditLog("ingest_cleared", { storageEngine: "d1-hybrid", channel, keyId: auth.keyId });
          return json({
            success: true,
            channel,
            cleared: true,
            deletedEventsCount: 0,
          });
        }

        const keysToDelete = [`api_sync:${channel}`];
        if (typeof env.SHARED_TRIPS.list === "function") {
          const inboxPrefix = `api_inbox:${channel}:`;
          let cursor;
          do {
            const page = await env.SHARED_TRIPS.list({ prefix: inboxPrefix, cursor });
            if (Array.isArray(page?.keys)) {
              keysToDelete.push(...page.keys.map((k) => k.name));
            }
            cursor = page?.list_complete ? undefined : page?.cursor;
          } while (cursor);
        }

        await Promise.all(keysToDelete.map((k) => env.SHARED_TRIPS.delete(k)));
        auditLog("ingest_cleared", { channel, deletedKeys: keysToDelete.length, keyId: auth.keyId });

        return json({
          success: true,
          channel,
          cleared: true,
          deletedEventsCount: Math.max(0, keysToDelete.length - 1),
        });
      }

      return json({ error: `不支援的 HTTP 方法: ${request.method}` }, 405);
    }

    // ── 路由 /share ──────────────────────────────────────────────────────────
    if (url.pathname === "/share" && request.method === "POST") {
      if (!env.SHARED_TRIPS) {
        return json({ error: "KV namespace SHARED_TRIPS 未綁定" }, 500);
      }

      // 1. 驗證 Authorization (若 Worker 配置了 SHARE_SECRET_TOKEN，採常數時間比對)
      let hasValidToken = false;
      if (env.SHARE_SECRET_TOKEN) {
        const token = extractAuthToken(request);
        if (!token || !timingSafeEqualStr(token, env.SHARE_SECRET_TOKEN)) {
          auditLog("share_auth_failed", { path: "/share" });
          return json({ error: "未授權存取：缺少有效的分享金鑰" }, 401);
        }
        hasValidToken = true;
      } else if (extractAuthToken(request)) {
        // 若請求帶有有效 API Token (Master 或子金鑰)，視為已驗證請求，可免除 Turnstile
        const maybeAuth = await authenticateApiRequest(request, env);
        if (maybeAuth.ok) hasValidToken = true;
      }

      // 2. 嚴格檢查 Content-Length 防範 DoS
      const contentLength = parseInt(request.headers.get("content-length") || "0", 10);
      if (contentLength > MAX_PAYLOAD_BYTES) {
        return json({ error: "承載資料過大 (Payload Too Large，上限 900KB)" }, 413);
      }

      try {
        const body = await request.text();
        if (new TextEncoder().encode(body).byteLength > MAX_PAYLOAD_BYTES) {
          return json({ error: "承載資料過大 (上限 900KB)" }, 413);
        }

        // 3. 驗證是合法結構化 JSON 物件
        const parsed = JSON.parse(body);
        if (!parsed || typeof parsed !== 'object') {
          return json({ error: "無效的 JSON：根節點必須是物件" }, 400);
        }

        // 4. Phase CF-4：若已啟用 TURNSTILE_SECRET_KEY 且未帶有效 API Token，驗證 Turnstile 人機驗證
        const turnstileToken = request.headers.get("CF-Turnstile-Response") || parsed.turnstileToken || "";
        if ("turnstileToken" in parsed) {
          delete parsed.turnstileToken;
        }
        if (env.TURNSTILE_SECRET_KEY && !hasValidToken) {
          const remoteIp = request.headers.get("CF-Connecting-IP") || "";
          const tsCheck = await verifyTurnstileToken(turnstileToken, remoteIp, env);
          if (!tsCheck.ok) {
            auditLog("share_turnstile_failed", { path: "/share", codes: tsCheck.codes || [] });
            return json({
              error: tsCheck.error,
              ...(tsCheck.turnstileRequired ? { turnstileRequired: true } : {}),
              ...(tsCheck.codes ? { codes: tsCheck.codes } : {}),
            }, tsCheck.status || 403);
          }
        }

        const id = uuid();
        // 有效期 30 天（秒數）
        await env.SHARED_TRIPS.put(id, JSON.stringify(parsed), { expirationTtl: 60 * 60 * 24 * 30 });
        return json({ id });
      } catch (e) {
        return json({ error: "無效的 JSON 格式: " + e.message }, 400);
      }
    }

    if (url.pathname.startsWith("/share/") && request.method === "GET") {
      if (!env.SHARED_TRIPS) {
        return json({ error: "KV namespace SHARED_TRIPS 未綁定" }, 500);
      }
      const id = url.pathname.replace("/share/", "").trim();
      if (!id || !/^[0-9a-fA-F-]{36}$/.test(id)) {
        return json({ error: "無效的分享識別碼 ID (必須為 UUID 格式)" }, 400);
      }

      const data = await env.SHARED_TRIPS.get(id);
      if (!data) return json({ error: "分享連結已過期或不存在" }, 404);
      return new Response(data, {
        status: 200,
        headers: { "Content-Type": "application/json", ...corsHeaders }
      });
    }

    // ── 功能一：短網址邊緣還原代理 (逐跳手動驗證防範 302 SSRF 繞過 + 24h Edge Cache) ──
    if (apiType === 'unshorten') {
      const targetUrl = url.searchParams.get('url');
      if (!targetUrl) {
        return json({ error: "缺少必要的 'url' 參數" }, 400);
      }

      // Workers Free 免費 Edge Cache：使用真實 Worker Origin（避免合成 .internal 網域被 Cache API 略過）
      const edgeCache = typeof caches !== "undefined" && caches?.default ? caches.default : null;
      const cacheKey = edgeCache ? new Request(`${url.origin}/__edge_cache/unshorten?url=${encodeURIComponent(targetUrl)}`, { method: "GET" }) : null;
      if (edgeCache && cacheKey) {
        try {
          const cached = await edgeCache.match(cacheKey);
          if (cached) {
            const cachedText = await cached.text();
            return new Response(cachedText, {
              status: 200,
              headers: { "Content-Type": "application/json", "X-Edge-Cache": "HIT", ...corsHeaders },
            });
          }
        } catch {
          // 忽略快取異常，直接回源
        }
      }

      const respondUnshorten = (resolvedUrl) => {
        const bodyStr = JSON.stringify({ success: true, resolvedUrl });
        if (edgeCache && cacheKey) {
          const putPromise = edgeCache.put(
            cacheKey,
            new Response(bodyStr, {
              status: 200,
              headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=86400" },
            })
          ).catch(() => {});
          if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(putPromise);
        }
        return new Response(bodyStr, {
          status: 200,
          headers: { "Content-Type": "application/json", "X-Edge-Cache": "MISS", ...corsHeaders },
        });
      };

      let currentUrl = targetUrl;
      try {
        for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
          const check = validateSafePublicUrl(currentUrl);
          if (!check.safe) {
            auditLog("ssrf_blocked", { hop, reason: check.error });
            return json({ error: check.error }, check.status);
          }

          const resp = await fetchWithTimeout(check.url, { redirect: "manual" }, UPSTREAM_TIMEOUT_MS);
          if (resp.status >= 300 && resp.status < 400) {
            const location = resp.headers.get("Location");
            if (!location) {
              return respondUnshorten(check.url);
            }
            // 解析相對或絕對轉址目標，並於下一跳重新驗證 SSRF
            currentUrl = new URL(location, check.url).toString();
            continue;
          }
          return respondUnshorten(resp.url || check.url);
        }
        return json({ error: "轉址次數過多，已中止還原" }, 400);
      } catch (error) {
        return json({ error: error.message }, 500);
      }
    }

    // ── 功能二：航班 API 代理 (強制走 HTTPS、逾時控制與參數 URL 編碼) ──────────
    // 若 Worker 啟用 REQUIRE_PROXY_AUTH="true"，強制驗證 API 金鑰防止第三方盜用付費額度
    if (env.REQUIRE_PROXY_AUTH === "true") {
      const proxyAuth = await authenticateApiRequest(request, env);
      if (!proxyAuth.ok) {
        auditLog("proxy_auth_failed", { apiType, status: proxyAuth.status });
        return json({ error: proxyAuth.error }, proxyAuth.status);
      }
    }

    if (!rawFlightNo) {
      return json({ error: "缺少必要的 'api' 或 'flight' 參數" }, 400);
    }

    // 參數安全清理與編碼
    const flightNo = encodeURIComponent(rawFlightNo.trim().toUpperCase());
    let targetUrl = "";

    try {
      if (apiType === 'aviationstack') {
        if (!env.AVIATIONSTACK_API_KEY) throw new Error("Worker 環境變數遺失: AVIATIONSTACK_API_KEY");
        // 修正：強制採用 HTTPS 協議
        targetUrl = `https://api.aviationstack.com/v1/flights?access_key=${encodeURIComponent(env.AVIATIONSTACK_API_KEY)}&flight_iata=${flightNo}`;
      } else if (apiType === 'airlabs') {
        if (!env.AIRLABS_API_KEY) throw new Error("Worker 環境變數遺失: AIRLABS_API_KEY");
        targetUrl = `https://airlabs.co/api/v9/routes?api_key=${encodeURIComponent(env.AIRLABS_API_KEY)}&flight_iata=${flightNo}`;
      } else {
        return json({ error: "參數 'api' 無效。請使用 'unshorten'、'aviationstack' 或 'airlabs'" }, 400);
      }

      // Workers Free 免費 Edge Cache：航班查詢快取 5 分鐘（驗證通過後才讀快取，使用真實 Worker Origin）
      const edgeCache = typeof caches !== "undefined" && caches?.default ? caches.default : null;
      const flightCacheKey = edgeCache ? new Request(`${url.origin}/__edge_cache/flight/${apiType}/${flightNo}`, { method: "GET" }) : null;
      if (edgeCache && flightCacheKey) {
        try {
          const cached = await edgeCache.match(flightCacheKey);
          if (cached) {
            const cachedText = await cached.text();
            return new Response(cachedText, {
              status: 200,
              headers: { "Content-Type": "application/json", "X-Edge-Cache": "HIT", ...corsHeaders },
            });
          }
        } catch {
          // 忽略快取異常
        }
      }

      const response = await fetchWithTimeout(targetUrl, {}, UPSTREAM_TIMEOUT_MS);
      const data = await response.json();
      const bodyStr = JSON.stringify(data);
      if (response.status === 200 && edgeCache && flightCacheKey) {
        const putPromise = edgeCache.put(
          flightCacheKey,
          new Response(bodyStr, {
            status: 200,
            headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" },
          })
        ).catch(() => {});
        if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(putPromise);
      }
      return new Response(bodyStr, {
        status: response.status,
        headers: { "Content-Type": "application/json", "X-Edge-Cache": "MISS", ...corsHeaders }
      });

    } catch (error) {
      return json({ error: error.message }, 500);
    }
  },

  // ── Phase CF-1：Cloudflare Cron Triggers 定時排程 ────────────────────────────
  // 1) "15 0 * * *"   (每日 08:15 TW)：專責 LINE + Resend 行程摘要推播（保持 10ms CPU 輕量化）
  // 2) "0 3 * * SUN"  (每週日 11:00 TW)：專責 D1 過期冪等鍵、WS 票券、舊 AI 額度與舊 Cron 紀錄清理
  async scheduled(event, env, ctx) {
    const runTask = async () => {
      if (!hasApiStorage(env)) return;

      // 週期清理任務（每週日 03:00 UTC）
      if (event?.cron === "0 3 * * SUN") {
        if (env.TRIPS_DB) {
          try {
            const nowMs = Date.now();
            const aiCutoffDate = new Date(nowMs - 30 * 86400000).toISOString().slice(0, 10);
            const cronCutoffDate = new Date(nowMs - 90 * 86400000).toISOString().slice(0, 10);
            const cleanupStmts = [
              env.TRIPS_DB.prepare("DELETE FROM idempotency_keys WHERE created_at < ?").bind(nowMs - IDEM_TTL_MS),
              env.TRIPS_DB.prepare("DELETE FROM ws_tickets WHERE expires_at < ?").bind(nowMs),
              env.TRIPS_DB.prepare("DELETE FROM ai_daily_usage WHERE usage_date < ?").bind(aiCutoffDate),
              env.TRIPS_DB.prepare("DELETE FROM cron_runs WHERE run_date < ?").bind(cronCutoffDate),
            ];
            await env.TRIPS_DB.batch(cleanupStmts);
            try {
              await env.TRIPS_DB.prepare("DELETE FROM ai_user_daily_usage WHERE usage_date < ?").bind(aiCutoffDate).run();
              await env.TRIPS_DB.prepare("DELETE FROM auth_sessions WHERE expires_at < ?").bind(nowMs).run();
            } catch {
              // 尚未套用 0003/0005 migration 時優雅略過
            }
            auditLog("cron_weekly_cleanup_done", { aiCutoffDate, cronCutoffDate });
          } catch (err) {
            auditLog("cron_weekly_cleanup_error", { error: err?.message || String(err) });
          }
        }
        return;
      }

      const targetDate = getTaipeiDateStr();

      // v4.1.0 優先派發 Cloudflare Workflows 耐久批次推播（每步 5 頻道 + 自動重試，10405 重複 ID 安全略過）
      if (env.DIGEST_WORKFLOW && typeof env.DIGEST_WORKFLOW.create === "function") {
        const instanceId = `digest-${targetDate}`;
        try {
          await env.DIGEST_WORKFLOW.create({
            id: instanceId,
            params: { targetDate, dryRun: false, force: false },
          });
          auditLog("cron_workflow_dispatched", { instanceId, targetDate });
        } catch (err) {
          const msg = String(err?.message || err || "");
          if (msg.includes("already exists") || err?.code === 10405) {
            auditLog("cron_workflow_already_exists", { instanceId, targetDate });
          } else {
            auditLog("cron_workflow_dispatch_error", { instanceId, targetDate, error: msg });
          }
        }
        return;
      }

      // 未綁定 Workflows 時優雅回退原 Cron 同步推播（單次最多 20 頻道保護）
      let targetChannels = [];
      if (env.CRON_NOTIFY_CHANNELS) {
        targetChannels = String(env.CRON_NOTIFY_CHANNELS)
          .split(",")
          .map((c) => sanitizeChannel(c))
          .filter(Boolean);
      } else if (env.TRIPS_DB) {
        targetChannels = await d1ListChannels(env);
      }

      const batchChannels = targetChannels.slice(0, MAX_CRON_CHANNELS_PER_RUN);
      for (const ch of batchChannels) {
        try {
          await dispatchDailyNotifyForChannel(env, ch, { targetDate, dryRun: false, force: false });
        } catch (err) {
          auditLog("cron_notify_error", { channel: ch, dateStr: targetDate, error: err?.message || String(err) });
        }
      }
    };

    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(runTask());
    } else {
      await runTask();
    }
  },

  // ── Phase CF-3：Cloudflare Email Workers 子網域防偽收信 (trip-in.<domain>) ────
  async email(message, env, ctx) {
    const sender = String(message?.from || "").trim().toLowerCase();
    const recipient = String(message?.to || "").trim();

    // 1. 嚴格寄件人白名單 (Fail-Closed：未設定白名單一律拒收)
    const allowedSenders = String(env.ALLOWED_EMAIL_SENDERS || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (allowedSenders.length === 0 || !allowedSenders.includes(sender)) {
      auditLog("email_rejected_sender", { sender, recipient });
      if (typeof message?.setReject === "function") {
        message.setReject("Sender not authorized for trip email ingestion");
      }
      return;
    }

    // 2. 讀取原始 RFC 5322 信件內容
    let rawEmail = "";
    try {
      rawEmail = typeof message.raw === "string"
        ? message.raw
        : await new Response(message.raw).text();
    } catch (err) {
      auditLog("email_read_error", { sender, error: err?.message || String(err) });
      return;
    }

    const parsedEmail = parseRawEmail(rawEmail);

    // 3. 防偽驗證：檢查 Cloudflare Email Routing 的 Authentication-Results (dkim=pass 或 spf=pass)
    const headerAuthResults = typeof message?.headers?.get === "function"
      ? (message.headers.get("authentication-results") || "")
      : "";
    const combinedAuth = `${headerAuthResults} ${parsedEmail.authResults}`;
    const passedDkimOrSpf = /\b(dkim=pass|spf=pass)\b/i.test(combinedAuth);
    if (!passedDkimOrSpf) {
      auditLog("email_rejected_auth", { sender, subject: parsedEmail.subject });
      if (typeof message?.setReject === "function") {
        message.setReject("Email failed DKIM/SPF verification");
      }
      return;
    }

    // 4. 選配 PIN 碼驗證 (若設定 EMAIL_INGEST_PIN，主旨或內文須含該 PIN)
    if (env.EMAIL_INGEST_PIN) {
      const pin = String(env.EMAIL_INGEST_PIN).trim();
      if (pin && !parsedEmail.subject.includes(pin) && !parsedEmail.text.includes(pin)) {
        auditLog("email_rejected_pin", { sender, subject: parsedEmail.subject });
        if (typeof message?.setReject === "function") {
          message.setReject("Missing required ingestion PIN");
        }
        return;
      }
    }

    const defaultChannel = sanitizeChannel(env.CRON_DEFAULT_CHANNEL || "default");
    const targetChannel = sanitizeChannel(resolveEmailTargetChannel(recipient, parsedEmail.subject, defaultChannel));

    const processEmail = async () => {
      if (!env.AI || !hasApiStorage(env)) {
        auditLog("email_ingest_skipped_missing_bindings", { targetChannel, hasAI: Boolean(env.AI), hasStorage: hasApiStorage(env) });
        return;
      }

      const quota = await consumeAiDailyQuota(env, `email:${sender}`, false);
      if (!quota.allowed) {
        await sendResendEmail(env, {
          to: sender,
          subject: `⚠️ [Light Trip Plan] 今日 AI 額度已滿，信件未匯入 (${parsedEmail.subject})`,
          text: `收到您的轉寄信件「${parsedEmail.subject}」，但今日 Workers AI 免費保護額度已達上限 (${quota.used}/${quota.limit})，請明日再試或手動匯入。`,
          html: `<p>收到您的轉寄信件「<strong>${escapeHtml(parsedEmail.subject)}</strong>」，但今日 Workers AI 免費保護額度已達上限 (${quota.used}/${quota.limit})。</p>`,
        });
        return;
      }

      const { resp: aiResp } = await runWorkersAiWithFallback(env, {
        kind: "text",
        skipCache: true,
        payload: {
          messages: [
            {
              role: "system",
              content: "Extract travel booking details from this forwarded email into strict JSON ONLY (no markdown). Allowed top-level arrays: tickets, hotels, activities. Hotels: {name, address, checkIn, checkOut, confirmationNo, currency, priceTotal}. Tickets: {airline, outboundFlightNo, outboundDate, outboundTime, departRegion, returnRegion}. Activities: {title, startDate, time, location, notes}.",
            },
            {
              role: "user",
              content: `Subject: ${parsedEmail.subject}\n\n${parsedEmail.text.slice(0, 12000)}`,
            },
          ],
          max_tokens: 768,
        },
      });

      const rawAiText = aiResp?.response || (typeof aiResp === "string" ? aiResp : JSON.stringify(aiResp));
      const extracted = extractJsonObjectFromText(rawAiText);
      const hasAnyItems = extracted && (
        (Array.isArray(extracted.tickets) && extracted.tickets.length > 0) ||
        (Array.isArray(extracted.hotels) && extracted.hotels.length > 0) ||
        (Array.isArray(extracted.activities) && extracted.activities.length > 0)
      );

      if (!hasAnyItems) {
        auditLog("email_ingest_unparseable", { sender, targetChannel, subject: parsedEmail.subject });
        await sendResendEmail(env, {
          to: sender,
          subject: `⚠️ [Light Trip Plan] 無法解析轉寄信件：${parsedEmail.subject}`,
          text: `系統已收到您轉寄至 ${targetChannel} 的信件「${parsedEmail.subject}」，但無法萃取出機票、飯店或活動資訊。`,
          html: `<p>系統已收到您轉寄至 <code>${escapeHtml(targetChannel)}</code> 的信件「<strong>${escapeHtml(parsedEmail.subject)}</strong>」，但無法萃取出機票、飯店或活動資訊。</p>`,
        });
        return;
      }

      const updatedAt = new Date().toISOString();
      let newRevision = 1;
      if (env.TRIPS_DB) {
        const wRes = await d1WriteChannel(env, {
          channel: targetChannel,
          normalizedInput: extracted,
          mode: "merge",
          idempotencyKey: null,
          snapshotId: null,
          updatedAt,
          baseRevision: null,
        });
        newRevision = wRes.nextRevision || 1;
      } else if (env.SHARED_TRIPS) {
        const eventId = uuid();
        await env.SHARED_TRIPS.put(nextMonotonicInboxKey(targetChannel, eventId), JSON.stringify({
          id: eventId,
          channel: targetChannel,
          mode: "merge",
          createdAt: updatedAt,
          author: `email:${sender}`,
          payload: extracted,
        }), { expirationTtl: API_KV_TTL_SECONDS });
        const replayed = await replayChannelInbox(env.SHARED_TRIPS, targetChannel);
        newRevision = replayed.revision || 1;
      }

      const summary = summarizeIngestPayload(extracted);
      auditLog("email_ingest_success", { sender, targetChannel, revision: newRevision, summary });
      await notifyTripRoomRevision(env, ctx, targetChannel, newRevision, `email:${sender}`);

      await sendResendEmail(env, {
        to: sender,
        subject: `✅ [Light Trip Plan] 已自動匯入至 ${targetChannel} (v${newRevision})`,
        text: `已成功解析信件「${parsedEmail.subject}」並合併寫入頻道 ${targetChannel}（版本 v${newRevision}）：機票 ${summary.tickets} 筆、飯店 ${summary.hotels} 筆、活動 ${summary.activities} 筆。`,
        html: `<div style="font-family:sans-serif;max-width:520px;padding:16px;border:1px solid #e2e8f0;border-radius:12px;">
          <h3 style="margin:0 0 8px;color:#059669;">✅ 轉寄信件已自動寫入行程</h3>
          <p style="font-size:13px;color:#334155;">主旨：<strong>${escapeHtml(parsedEmail.subject)}</strong></p>
          <p style="font-size:13px;color:#334155;">目標頻道：<code>${escapeHtml(targetChannel)}</code> · 最新版本：<strong>v${newRevision}</strong></p>
          <p style="font-size:13px;color:#334155;">本次新增：機票 ${summary.tickets} 筆 · 飯店 ${summary.hotels} 筆 · 活動 ${summary.activities} 筆</p>
        </div>`,
      });
    };

    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(processEmail());
    } else {
      await processEmail();
    }
  }
};
