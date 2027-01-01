/**
 * sharedUtils.js
 * Cloudflare Worker 共用基礎工具、安全檢查、速率限制與資料正規化函式
 */

import {
  stripAiThinkingTags,
  extractJsonObjectFromText,
  extractPartialReplyFromText,
  cleanAiChatReply,
  parseOptionalDayIndex,
} from "./sharedPure.js";

/**
 * 嚴格限制位元組大小後再解析 JSON body（防 chunked transfer encoding 繞過 Content-Length 的 DoS）
 */
async function readJsonBodyWithLimit(request, maxBytes = 1024 * 1024) {
  const declared = parseInt(request.headers.get("content-length") || "0", 10);
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false, status: 413, error: `Payload Too Large (max ${maxBytes} bytes)` };
  }
  let rawText = "";
  try {
    rawText = await request.text();
  } catch {
    return { ok: false, status: 400, error: "讀取請求內容失敗" };
  }
  const actualBytes = new TextEncoder().encode(rawText).byteLength;
  if (actualBytes > maxBytes) {
    return { ok: false, status: 413, error: `Payload Too Large (max ${maxBytes} bytes)` };
  }
  if (!rawText.trim()) {
    return { ok: true, data: {} };
  }
  try {
    const data = JSON.parse(rawText);
    return { ok: true, data: data && typeof data === "object" ? data : {} };
  } catch {
    return { ok: false, status: 400, error: "無效的 JSON 請求內容" };
  }
}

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
const DEFAULT_PROD_ORIGINS = [
  "https://trip.imcloud.dev",
  "https://imhahac.github.io",
];
const DEFAULT_ALLOWED_ORIGINS = [
  ...DEFAULT_PROD_ORIGINS,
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
  const fallbackOrigins = env?.ENVIRONMENT === "production" ? DEFAULT_PROD_ORIGINS : DEFAULT_ALLOWED_ORIGINS;
  const configured = env.ALLOWED_ORIGINS
    ? String(env.ALLOWED_ORIGINS)
        .split(",")
        .map((o) => o.trim().replace(/\/+$/, "").toLowerCase())
        .filter(Boolean)
    : fallbackOrigins;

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
  if (parsed.username || parsed.password) {
    return { safe: false, status: 400, error: "禁止於網址中夾帶帳號密碼憑證" };
  }

  if (parsed.port && parsed.port !== "80" && parsed.port !== "443") {
    return { safe: false, status: 403, error: "禁止存取非標準連接埠網址" };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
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
    /^(22[4-9]|23\d|24\d|25[0-5])\./.test(hostname) ||
    /^::ffff:/i.test(hostname) ||
    /^::[0-9a-f:.]+$/i.test(hostname) ||
    /^64:ff9b:/i.test(hostname) ||
    /^100::/i.test(hostname) ||
    /^2002:/i.test(hostname) ||
    /^(fc|fd|fe[89ab])[0-9a-f]{0,2}:/i.test(hostname) ||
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
  "collections", "journalEntries", "vacayLeaves", "atlasBucket", "settlementLogs",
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
    settlementLogs: payload?.settlementLogs?.length || 0,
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


function base64ToUint8Array(b64) {
  const clean = String(b64 || "").replace(/^data:[^;]+;base64,/, "").trim();
  const binStr = atob(clean);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return bytes;
}

/**
 * R2 安全過濾：淨化前端傳入的 AI 多輪對話歷史，
 * 僅允許 user / assistant 角色（嚴禁注入 system role）、最多保留 12 則（6 輪）、每則上限 600 字。
 */
function sanitizeAiChatHistory(rawHistory) {
  if (!Array.isArray(rawHistory) || rawHistory.length === 0) return [];
  const cleaned = [];
  for (const item of rawHistory) {
    if (!item || typeof item !== "object") continue;
    const role = item.role === "assistant" ? "assistant" : (item.role === "user" ? "user" : null);
    if (!role) continue;
    const content = String(item.content ?? item.text ?? "").trim().slice(0, 600);
    if (!content) continue;
    cleaned.push({ role, content });
  }
  return cleaned.slice(-12);
}

/**
 * 統一抽取 Cloudflare Workers AI 回應純文字：
 * 相容新版 vLLM / OpenAI 格式 ({ choices: [{ message: { content } }] })、
 * 舊版 Llama 格式 ({ response }) 與 Vision 格式 ({ description })。
 */
function extractWorkersAiText(aiResp) {
  if (typeof aiResp === "string") return aiResp;
  if (!aiResp || typeof aiResp !== "object") return "";
  const choiceContent = aiResp?.choices?.[0]?.message?.content;
  if (typeof choiceContent === "string") return choiceContent;
  if (Array.isArray(choiceContent)) {
    const joined = choiceContent
      .map((part) => (typeof part === "string" ? part : part?.text || ""))
      .join("");
    if (joined) return joined;
  }
  if (typeof aiResp.response === "string") return aiResp.response;
  if (aiResp.response !== undefined && aiResp.response !== null) {
    return typeof aiResp.response === "object" ? JSON.stringify(aiResp.response) : String(aiResp.response);
  }
  if (typeof aiResp.description === "string") return aiResp.description;
  return JSON.stringify(aiResp);
}

// U5：stripAiThinkingTags / extractJsonObjectFromText / extractPartialReplyFromText / cleanAiChatReply 改由 ./sharedPure.js 單一真相匯入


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
    ["settlementLog", "settlementLogs"],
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
    ["settlementLogs", "settle"],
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

  // 防護舊版客戶端在 mode='replace' 時僅帶 days[].places 而省略頂層 places 造成 D1 清空全部景點
  if (!Array.isArray(incoming.places) && Array.isArray(incoming.days)) {
    const extractedPlaces = [];
    incoming.days.forEach((day, dIdx) => {
      if (!day || !Array.isArray(day.places)) return;
      const resolvedDayIndex = day.dayIndex !== null && day.dayIndex !== undefined && day.dayIndex !== "" && Number.isFinite(Number(day.dayIndex))
        ? Number(day.dayIndex)
        : dIdx;
      const dayDate = typeof day.date === "string" ? day.date.slice(0, 10) : "";
      day.places.forEach((pl, pIdx) => {
        if (!pl || typeof pl !== "object") return;
        extractedPlaces.push({
          ...pl,
          dayIndex: pl.dayIndex !== null && pl.dayIndex !== undefined && pl.dayIndex !== "" && Number.isFinite(Number(pl.dayIndex))
            ? Number(pl.dayIndex)
            : resolvedDayIndex,
          orderIndex: pl.orderIndex !== null && pl.orderIndex !== undefined && pl.orderIndex !== "" && Number.isFinite(Number(pl.orderIndex))
            ? Number(pl.orderIndex)
            : pIdx,
          ...(pl.sourceDate ? {} : (dayDate ? { sourceDate: dayDate } : {})),
        });
      });
    });
    if (extractedPlaces.length > 0) {
      merged.places = mode === "replace"
        ? mergeItemsById([], extractedPlaces, "plc")
        : mergeItemsById(base.places, extractedPlaces, "plc");
    }
  }

  // 連動同步：若外部（如 MCP patch_item / add_activity）僅更新 activities 而未帶 days/places，
  // 自動將最新 title/time/notes/location/startDate 同步至既有 place_<actId> 卡片，
  // 若為 MCP 新增活動 (act_mcp_*) 且尚未有對應卡片則自動建立，避免被已有景點的日程略過
  if (
    mode !== "replace" &&
    Array.isArray(incoming.activities) &&
    incoming.activities.length > 0 &&
    !Array.isArray(incoming.days) &&
    !Array.isArray(incoming.places)
  ) {
    const incomingActIds = new Set(
      incoming.activities.map((a) => (a && a.id ? String(a.id) : "")).filter(Boolean)
    );
    const updatedActById = new Map();
    for (const act of merged.activities || []) {
      if (act?.id && incomingActIds.has(String(act.id))) {
        updatedActById.set(String(act.id), act);
      }
    }
    const tripStartStr = String(merged?.trip?.startDate || "").slice(0, 10);
    const calcActDayIndex = (dateStr, fallbackIdx = 0) => {
      const cleanDate = String(dateStr || "").slice(0, 10);
      if (tripStartStr && cleanDate) {
        const d1 = new Date(`${tripStartStr}T00:00:00Z`);
        const d2 = new Date(`${cleanDate}T00:00:00Z`);
        if (!Number.isNaN(d1.getTime()) && !Number.isNaN(d2.getTime())) {
          const diff = Math.round((d2 - d1) / 86400000);
          if (diff >= 0) return diff;
        }
      }
      return fallbackIdx;
    };
    const extractValidLatLng = (obj) => {
      if (!obj || obj.lat === undefined || obj.lat === null || obj.lng === undefined || obj.lng === null) {
        return null;
      }
      if (typeof obj.lat === "string" && obj.lat.trim() === "") return null;
      if (typeof obj.lng === "string" && obj.lng.trim() === "") return null;
      if (typeof obj.lat === "boolean" || typeof obj.lng === "boolean") return null;
      const lat = Number(obj.lat);
      const lng = Number(obj.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
      if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
      if (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001) return null;
      return { lat, lng };
    };
    const matchedActIds = new Set();
    const syncPlaceWithAct = (p) => {
      if (!p || typeof p !== "object") return p;
      const linkedActId = p.activityId
        ? String(p.activityId)
        : (typeof p.id === "string" && p.id.startsWith("place_") ? p.id.slice("place_".length) : "");
      if (!linkedActId || !updatedActById.has(linkedActId)) return p;
      matchedActIds.add(linkedActId);
      const act = updatedActById.get(linkedActId);
      const nextDayIndex = act.startDate ? calcActDayIndex(act.startDate, p.dayIndex ?? 0) : p.dayIndex;
      const actCoords = extractValidLatLng(act);
      return {
        ...p,
        activityId: linkedActId,
        ...(act.startDate ? { sourceDate: String(act.startDate).slice(0, 10), dayIndex: nextDayIndex } : {}),
        ...(act.title ? { name: act.title } : {}),
        ...(act.time !== undefined && act.time !== "" ? { time: act.time } : {}),
        ...(act.notes !== undefined && act.notes !== "" ? { notes: act.notes } : {}),
        ...(act.location ? { address: act.location } : {}),
        ...(act.category ? { category: act.category } : {}),
        ...(actCoords ? { lat: actCoords.lat, lng: actCoords.lng } : {}),
      };
    };
    if (Array.isArray(merged.days) && merged.days.length > 0) {
      merged.days = merged.days.map((day) =>
        day && Array.isArray(day.places)
          ? { ...day, places: day.places.map(syncPlaceWithAct) }
          : day
      );
    }
    if (Array.isArray(merged.places) && merged.places.length > 0) {
      merged.places = merged.places.map(syncPlaceWithAct);
    }
    // 對於外部（MCP patch_item / add_activity / API ingest）新增之活動，不論 ID 格式（act_mcp_* 或自訂 act-1228-*），
    // 只要帶有 startDate 且尚無對應 place 卡片（且同日無同名景點），一律自動補建至 merged.places 並依 HH:mm 時間順序插入
    const parseMin = (t) => {
      const m = String(t || "").trim().match(/^(\d{1,2}):(\d{2})/);
      if (!m) return null;
      const hh = Number(m[1]);
      const mm = Number(m[2]);
      return (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) ? hh * 60 + mm : null;
    };
    for (const [actId, act] of updatedActById.entries()) {
      if (matchedActIds.has(actId)) continue;
      if (!act?.startDate) continue;
      const dayIndex = calcActDayIndex(act.startDate, 0);
      const normTitle = String(act.title || "").trim().toLowerCase();
      const allPlaces = Array.isArray(merged.places) ? merged.places : [];
      const sameDayPlaces = allPlaces
        .filter((pl) => parseOptionalDayIndex(pl?.dayIndex) === dayIndex)
        .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));
      if (normTitle && sameDayPlaces.some((pl) => String(pl?.name || "").trim().toLowerCase() === normTitle)) {
        continue;
      }
      const newActCoords = extractValidLatLng(act);
      const newPlace = {
        id: `place_${actId}`,
        activityId: actId,
        dayIndex,
        orderIndex: sameDayPlaces.length,
        sourceDate: String(act.startDate).slice(0, 10),
        name: act.title || "未命名活動",
        time: act.time || "",
        address: act.location || "",
        notes: act.notes || "",
        category: act.category || "attraction",
        ...(newActCoords ? { lat: newActCoords.lat, lng: newActCoords.lng } : {}),
        ...(Array.isArray(act.members) && act.members.length > 0 ? { members: act.members } : {}),
      };
      const newMin = parseMin(newPlace.time);
      let insertAt = sameDayPlaces.length;
      if (newMin !== null) {
        for (let i = 0; i < sameDayPlaces.length; i++) {
          const curMin = parseMin(sameDayPlaces[i]?.time);
          if (curMin !== null && newMin < curMin) {
            insertAt = i;
            break;
          }
        }
      }
      const reorderedDay = [
        ...sameDayPlaces.slice(0, insertAt),
        newPlace,
        ...sameDayPlaces.slice(insertAt),
      ].map((pl, idx) => ({ ...pl, orderIndex: idx }));
      const otherDayPlaces = allPlaces.filter((pl) => parseOptionalDayIndex(pl?.dayIndex) !== dayIndex);
      merged.places = [...otherDayPlaces, ...reorderedDay];
    }
  }

  return merged;
}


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
const SENSITIVE_PRICE_KEYS = ["price", "priceTWD", "priceTotal", "totalCostTWD", "cost", "budget", "tripBudgets"];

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

function stripViewerPrivateMemberProfiles(obj) {
  if (!obj || typeof obj !== "object" || !("memberProfiles" in obj)) return obj;
  const copy = { ...obj };
  delete copy.memberProfiles;
  return copy;
}

function sanitizeOpsForViewer(ops, includeCosts) {
  if (!Array.isArray(ops)) return [];
  const filtered = includeCosts
    ? ops
    : ops.filter((o) => o?.type !== "expenses" && o?.type !== "settlementLogs");
  return filtered.map((o) => {
    if (!o?.data) return o;
    let nextData = o.type === "trips" ? stripViewerPrivateMemberProfiles(o.data) : o.data;
    if (!includeCosts) nextData = stripSensitivePricesFromObject(nextData);
    return { ...o, data: nextData };
  });
}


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

// ── API 請求追蹤、統一錯誤碼與 ETag 條件式快取工具 ──

const REQUEST_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;

function resolveRequestId(request) {
  const incoming = String(request?.headers?.get?.("X-Request-Id") || "").trim();
  if (incoming && REQUEST_ID_RE.test(incoming)) return incoming;
  return `req_${uuid().replace(/-/g, "").slice(0, 12)}`;
}

const HTTP_STATUS_ERROR_CODES = {
  400: "BAD_REQUEST",
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  405: "METHOD_NOT_ALLOWED",
  409: "CONFLICT",
  410: "GONE",
  413: "PAYLOAD_TOO_LARGE",
  422: "UNPROCESSABLE_ENTITY",
  429: "RATE_LIMITED",
  500: "INTERNAL_ERROR",
  502: "BAD_GATEWAY",
  503: "SERVICE_UNAVAILABLE",
};

function inferErrorCode(status, payload = null) {
  if (payload && typeof payload === "object" && typeof payload.code === "string" && payload.code.trim()) {
    return payload.code.trim();
  }
  return HTTP_STATUS_ERROR_CODES[Number(status)] || (Number(status) >= 500 ? "INTERNAL_ERROR" : "API_ERROR");
}

function buildWeakEtag(parts = []) {
  const cleaned = (Array.isArray(parts) ? parts : [parts])
    .map((p) => String(p ?? "").replace(/[^a-zA-Z0-9._:-]/g, "_"))
    .join(":");
  return `W/"${cleaned}"`;
}

function normalizeEtagToken(tag) {
  return String(tag || "").trim().replace(/^W\//i, "");
}

function isEtagMatch(request, etag) {
  if (!request || !etag) return false;
  const inm = String(request.headers?.get?.("If-None-Match") || "").trim();
  if (!inm) return false;
  if (inm === "*") return true;
  const target = normalizeEtagToken(etag);
  return inm.split(",").some((candidate) => normalizeEtagToken(candidate) === target);
}

// ── v4.1.0 Cloudflare AI Search（強制鎖定 R2 media/<channel>/ 防跨團資料外洩） ──

export {
  uuid,
  nextMonotonicInboxKey,
  MAX_PAYLOAD_BYTES,
  API_KV_TTL_SECONDS,
  SUBKEYS_REGISTRY_KV_KEY,
  DEFAULT_ALLOWED_ORIGINS,
  UPSTREAM_TIMEOUT_MS,
  MAX_REDIRECT_HOPS,
  IDEM_TTL_MS,
  auditLog,
  fetchWithTimeout,
  ALLOWED_ITEM_TYPES,
  getClientIp,
  isAuthRateLimited,
  recordAuthFailure,
  escapeCsvCell,
  escapeXml,
  escapeIcs,
  escapeHtml,
  summarizeIngestPayload,
  filterIngestPayload,
  timingSafeEqualStr,
  sha256Hex,
  generateSubKeyToken,
  maskToken,
  hasApiStorage,
  parseJsonSafe,
  getTaipeiDateStr,
  addDaysToYmd,
  getChineseWeekday,
  base64ToUint8Array,
  sanitizeAiChatHistory,
  extractWorkersAiText,
  extractJsonObjectFromText,
  extractPartialReplyFromText,
  cleanAiChatReply,
  trackMetric,
  sanitizeChannel,
  mergeItemsById,
  verifyTurnstileToken,
  SENSITIVE_PRICE_KEYS,
  stripSensitivePricesFromObject,
  sanitizeOpsForViewer,
  checkNativeRateLimit,
  resolveRequestId,
  inferErrorCode,
  buildWeakEtag,
  isEtagMatch,
  readJsonBodyWithLimit,
};
