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
      version: "2.5.0",
      description: "Cloudflare Full-Stack Travel API (D1 Hybrid + KV + R2 HMAC + Workers AI + Streamable HTTP MCP + Durable Objects + Dual Cron + Edge Cache). Max JSON payload: 900KB UTF-8.",
    },
    servers: [{ url: origin }],
    components: {
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer" },
        apiKeyAuth: { type: "apiKey", in: "header", name: "X-API-Key" },
      },
    },
    security: [{ bearerAuth: [] }, { apiKeyAuth: [] }],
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
      "/api/v1/ai/chat": {
        post: { summary: "Workers AI travel assistant returning structured Apply/Discard proposals (default 50/day D1 quota guard)" },
      },
      "/api/v1/notify/test": {
        post: { summary: "Preview (?dryRun=true) or dispatch daily LINE + Resend digest (Master Admin only)" },
      },
      "/api/v1/realtime/ticket": {
        post: { summary: "Issue 60s single-use WebSocket ticket for TripRoomDO" },
      },
      "/api/v1/realtime": {
        get: { summary: "Upgrade to Durable Objects Hibernatable WebSocket (?ticket=wst_...)" },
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

/**
 * 統一呼叫 Workers AI 並內建多模型自動降級（防範 Cloudflare 模型淘汰 5028 錯誤）
 * 亦可隨時於 Dashboard 設定 AI_TEXT_MODEL / AI_VISION_MODEL 覆寫主模型，免重新部署。
 */
async function runWorkersAiWithFallback(env, { kind = "text", payload }) {
  const custom = kind === "vision" ? env.AI_VISION_MODEL : env.AI_TEXT_MODEL;
  const baseList = kind === "vision" ? DEFAULT_AI_VISION_MODELS : DEFAULT_AI_TEXT_MODELS;
  const candidates = Array.from(new Set([custom, ...baseList].filter((m) => typeof m === "string" && m.trim())));
  let lastErr = null;
  for (const model of candidates) {
    try {
      const resp = await env.AI.run(model, payload);
      return { resp, model };
    } catch (err) {
      lastErr = err;
      auditLog("workers_ai_model_fallback", { kind, model, error: err?.message || String(err) });
    }
  }
  throw lastErr || new Error("所有 Workers AI 候選模型皆無法回應");
}

async function consumeAiDailyQuota(env) {
  const limit = Math.max(1, Number(env.AI_DAILY_LIMIT) || 50);
  if (!env.TRIPS_DB) {
    return { allowed: true, used: 0, limit, remaining: limit };
  }
  const today = getTaipeiDateStr();
  try {
    const row = await env.TRIPS_DB.prepare(
      "SELECT count FROM ai_daily_usage WHERE usage_date = ?"
    ).bind(today).first();
    const cur = Number(row?.count || 0);
    if (cur >= limit) {
      return { allowed: false, used: cur, limit, remaining: 0 };
    }
    await env.TRIPS_DB.prepare(
      `INSERT INTO ai_daily_usage (usage_date, count) VALUES (?, 1)
       ON CONFLICT(usage_date) DO UPDATE SET count = count + 1`
    ).bind(today).run();
    return { allowed: true, used: cur + 1, limit, remaining: Math.max(0, limit - (cur + 1)) };
  } catch {
    return { allowed: true, used: 0, limit, remaining: limit };
  }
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

  const providedToken = extractAuthToken(request);
  if (!providedToken) {
    return {
      ok: false,
      status: 401,
      error: "未授權存取 (401 Unauthorized)：請於 Authorization: Bearer <TOKEN> 或 X-API-Key 提供有效金鑰",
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
export class TripRoomDO {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  _broadcastJson(payload, excludeWs = null) {
    const sockets = typeof this.ctx?.getWebSockets === "function" ? this.ctx.getWebSockets() : [];
    const serialized = JSON.stringify(payload);
    let delivered = 0;
    for (const ws of sockets) {
      if (excludeWs && ws === excludeWs) continue;
      try {
        ws.send(serialized);
        delivered += 1;
      } catch {
        // 忽略已斷線的 socket
      }
    }
    return delivered;
  }

  _broadcastPresence(channel, excludeWs = null) {
    const sockets = typeof this.ctx?.getWebSockets === "function" ? this.ctx.getWebSockets() : [];
    const activeCount = excludeWs ? sockets.filter((s) => s !== excludeWs).length : sockets.length;
    return this._broadcastJson({
      type: "presence",
      channel: channel || "default",
      count: activeCount,
      ts: new Date().toISOString(),
    }, excludeWs);
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/presence" && request.method === "GET") {
      const sockets = typeof this.ctx?.getWebSockets === "function" ? this.ctx.getWebSockets() : [];
      return new Response(JSON.stringify({ ok: true, count: sockets.length }), {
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

      // globalThis.WebSocketPair 為 Cloudflare Workers 內建 API
      const pair = new globalThis.WebSocketPair();
      const [client, server] = Object.values(pair);

      if (typeof server.serializeAttachment === "function") {
        server.serializeAttachment({ channel, label, keyId, connectedAt: Date.now() });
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
      }
    } catch {
      // 忽略無法解析之心跳訊號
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

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const requestOrigin = request.headers.get("Origin");
    const allowedOrigin = resolveAllowedCorsOrigin(requestOrigin, env);
    const apiType = url.searchParams.get("api");
    const rawFlightNo = url.searchParams.get("flight");

    // 嚴格 CORS 標頭控制（依據 ALLOWED_ORIGINS 白名單，同步放行 PATCH、If-Match、Turnstile 與 X-Idempotency-Key）
    const corsHeaders = {
      "Access-Control-Allow-Origin": allowedOrigin,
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
      return json({
        ok: true,
        service: "light-trip-plan-worker",
        version: "2.5.0",
        storageEngine: env.TRIPS_DB ? "d1-hybrid" : "kv",
        d1Bound: Boolean(env.TRIPS_DB),
        kvBound: Boolean(env.SHARED_TRIPS),
        r2Bound: Boolean(env.TRIP_MEDIA),
        aiBound: Boolean(env.AI),
        doBound: Boolean(env.TRIP_ROOMS),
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
      };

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
      const id = env.TRIP_ROOMS.idFromName(channel);
      const stub = env.TRIP_ROOMS.get(id);
      const connectUrl = `https://trip-room.internal/connect?channel=${encodeURIComponent(channel)}&label=${encodeURIComponent(ticketRow.label || "member")}&keyId=${encodeURIComponent(ticketRow.key_id || "master")}`;
      const doReq = new Request(connectUrl, {
        method: "GET",
        headers: request.headers,
      });
      return stub.fetch(doReq);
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

      const quota = await consumeAiDailyQuota(env);
      if (!quota.allowed) {
        return json({
          error: `今日 Workers AI 免費保護額度已達上限 (${quota.used}/${quota.limit} 次)，請改用 BYOK 或明日再試`,
          quota,
        }, 429);
      }

      let aiResp;
      let aiModelUsed = null;
      try {
        ({ resp: aiResp, model: aiModelUsed } = await runWorkersAiWithFallback(env, {
          kind: "vision",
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

      auditLog("ai_parse_receipt", { keyId: auth.keyId, currency: receipt.currency, amount: receipt.amount, remaining: quota.remaining });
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

      const quota = await consumeAiDailyQuota(env);
      if (!quota.allowed) {
        return json({ error: `今日 Workers AI 免費保護額度已達上限 (${quota.used}/${quota.limit} 次)`, quota }, 429);
      }

      let aiResp;
      let aiModelUsed = null;
      try {
        ({ resp: aiResp, model: aiModelUsed } = await runWorkersAiWithFallback(env, {
          kind: "text",
          payload: {
            messages: [
              {
                role: "system",
                content: "You extract travel bookings into strict JSON ONLY (no markdown). Return an object with optional arrays: tickets, hotels, activities. Hotels use {name, address, checkIn, checkOut, confirmationNo, currency, priceTotal}. Activities use {title, startDate, time, location, notes}.",
              },
              { role: "user", content: text.slice(0, 12000) },
            ],
            max_tokens: 768,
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

      auditLog("ai_parse_booking", { keyId: auth.keyId, channel, remaining: quota.remaining });
      return json({
        success: true,
        provider: "workers-ai",
        channel,
        parsed,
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
      const access = checkKeyAuthorization(auth, "read", channel);
      if (!access.allowed) return json({ error: access.error }, access.status);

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

      const quota = await consumeAiDailyQuota(env);
      if (!quota.allowed) {
        return json({ error: `今日 Workers AI 免費保護額度已達上限 (${quota.used}/${quota.limit} 次)，請改用 BYOK`, quota }, 429);
      }

      let aiResp;
      let aiModelUsed = null;
      try {
        ({ resp: aiResp, model: aiModelUsed } = await runWorkersAiWithFallback(env, {
          kind: "text",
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
                content: `Trip Context:\n${tripContext || "(none)"}\n\nUser Request:\n${userMessage}`,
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

      auditLog("ai_chat", { keyId: auth.keyId, channel, model: aiModelUsed, proposalCount: proposals.length, remaining: quota.remaining });
      return json({
        success: true,
        provider: "workers-ai",
        model: aiModelUsed,
        reply,
        proposals,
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
      const result = await dispatchDailyNotifyForChannel(env, channel, { targetDate, dryRun, force });
      return json({ success: true, ...result });
    }

    // ── 路由 /api/v1/channels — 列出活躍同步通道 (僅 Master Token，嚴格排除系統鍵) ──
    if (url.pathname === "/api/v1/channels" && request.method === "GET") {
      if (!hasApiStorage(env)) return json({ error: "D1 (TRIPS_DB) 與 KV (SHARED_TRIPS) 皆未綁定" }, 500);
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      if (auth.role !== "admin") {
        return json({ error: "權限不足 (403 Forbidden)：僅限 Master Admin Token 可查詢通道清單" }, 403);
      }
      if (env.TRIPS_DB) {
        const list = await d1ListChannels(env);
        return json({ success: true, storageEngine: "d1-hybrid", channels: list });
      }
      const channels = new Set();
      if (typeof env.SHARED_TRIPS.list === "function") {
        for (const prefix of ["api_sync:", "api_inbox:"]) {
          let cursor;
          do {
            const page = await env.SHARED_TRIPS.list({ prefix, cursor });
            for (const k of page?.keys || []) {
              const name = k.name || "";
              if (name.startsWith("api_sync:")) {
                const ch = name.slice("api_sync:".length);
                if (ch) channels.add(ch);
              } else if (name.startsWith("api_inbox:")) {
                const rest = name.slice("api_inbox:".length);
                const ch = rest.split(":")[0];
                if (ch) channels.add(ch);
              }
            }
            cursor = page?.list_complete ? undefined : page?.cursor;
          } while (cursor);
        }
      }
      return json({ success: true, storageEngine: "kv", channels: Array.from(channels).sort() });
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
            await env.TRIPS_DB.batch([
              env.TRIPS_DB.prepare("DELETE FROM idempotency_keys WHERE created_at < ?").bind(nowMs - IDEM_TTL_MS),
              env.TRIPS_DB.prepare("DELETE FROM ws_tickets WHERE expires_at < ?").bind(nowMs),
              env.TRIPS_DB.prepare("DELETE FROM ai_daily_usage WHERE usage_date < ?").bind(aiCutoffDate),
              env.TRIPS_DB.prepare("DELETE FROM cron_runs WHERE run_date < ?").bind(cronCutoffDate),
            ]);
            auditLog("cron_weekly_cleanup_done", { aiCutoffDate, cronCutoffDate });
          } catch (err) {
            auditLog("cron_weekly_cleanup_error", { error: err?.message || String(err) });
          }
        }
        return;
      }

      const targetDate = getTaipeiDateStr();

      // 每日行程推播：決定要推播的頻道清單（CRON_NOTIFY_CHANNELS 優先，未設定時自動掃描 D1 活躍頻道）
      let targetChannels = [];
      if (env.CRON_NOTIFY_CHANNELS) {
        targetChannels = String(env.CRON_NOTIFY_CHANNELS)
          .split(",")
          .map((c) => sanitizeChannel(c))
          .filter(Boolean);
      } else if (env.TRIPS_DB) {
        targetChannels = await d1ListChannels(env);
      }

      for (const ch of targetChannels) {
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

      const quota = await consumeAiDailyQuota(env);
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
