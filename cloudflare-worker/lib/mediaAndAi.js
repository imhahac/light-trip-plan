/**
 * mediaAndAi.js
 * R2 HMAC-SHA256 簽名媒體儲存、Magic Bytes 驗證、AI Gateway / Workers AI Fallback、每日額度與 AI Search
 */

import {
  auditLog,
  timingSafeEqualStr,
  getTaipeiDateStr,
  sanitizeChannel,
} from "./sharedUtils.js";
import { getMasterTokens } from "./auth.js";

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

/**
 * 依二進位 Magic Bytes 辨識常見圖片 MIME（供 Gemma 4 多模態 Data URI 使用）
 */
function detectImageMimeFromBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 4) return "image/jpeg";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return "image/jpeg";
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

function getMediaSigningSecrets(env) {
  const out = [];
  const dedicated = env?.MEDIA_SIGNING_SECRET ? String(env.MEDIA_SIGNING_SECRET).trim() : "";
  if (dedicated) out.push(dedicated);
  // M1：正式環境強制隔離 MEDIA_SIGNING_SECRET，禁止回退至 API_SECRET_TOKEN
  if (env?.ENVIRONMENT === "production") {
    return out;
  }
  for (const m of getMasterTokens(env)) {
    if (m && !out.includes(m)) out.push(m);
  }
  return out;
}

async function signMediaUrl(origin, mediaId, env, ttlSeconds = MEDIA_SIGN_TTL_SECONDS) {
  const secrets = getMediaSigningSecrets(env);
  if (!secrets.length) return null;
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const sig = await hmacSha256Hex(secrets[0], `${mediaId}:${exp}`);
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
  const secrets = getMediaSigningSecrets(env);
  for (const secret of secrets) {
    const expected = await hmacSha256Hex(secret, `${mediaId}:${exp}`);
    if (timingSafeEqualStr(expected, String(sig))) {
      return true;
    }
  }
  return false;
}


const DEFAULT_AI_TEXT_MODELS = [
  "@cf/google/gemma-4-26b-a4b-it",
  "@cf/qwen/qwen3-30b-a3b-fp8",
  "@cf/meta/llama-4-scout-17b-16e-instruct",
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
];

const DEFAULT_AI_MULTIMODAL_MODELS = [
  "@cf/google/gemma-4-26b-a4b-it",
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

async function runWorkersAiWithFallback(env, { kind = "text", payload, skipCache = false, cacheTtl = 300 }) {
  const custom =
    kind === "vision"
      ? env.AI_VISION_MODEL
      : kind === "multimodal"
        ? env.AI_MULTIMODAL_MODEL
        : env.AI_TEXT_MODEL;
  const baseList =
    kind === "vision"
      ? DEFAULT_AI_VISION_MODELS
      : kind === "multimodal"
        ? DEFAULT_AI_MULTIMODAL_MODELS
        : DEFAULT_AI_TEXT_MODELS;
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

    if (!isAdmin && hasPerUserTable) {
      // 先原子驗證／遞增個人配額，避免單一用戶超限併發耗盡全站每日 AI 配額
      const userRes = await env.TRIPS_DB.prepare(
        `INSERT INTO ai_user_daily_usage (usage_date, subject_id, count) VALUES (?, ?, 1)
         ON CONFLICT(usage_date, subject_id) DO UPDATE SET count = count + 1
         WHERE count < ?`
      ).bind(today, safeSubject, perUserLimit).run();
      if (Number(userRes?.meta?.changes ?? 1) === 0) {
        return { allowed: false, used: perUserLimit, limit: perUserLimit, remaining: 0, scope: "user" };
      }
      const globalRes = await env.TRIPS_DB.prepare(
        `INSERT INTO ai_daily_usage (usage_date, count) VALUES (?, 1)
         ON CONFLICT(usage_date) DO UPDATE SET count = count + 1
         WHERE count < ?`
      ).bind(today, globalLimit).run();
      if (Number(globalRes?.meta?.changes ?? 1) === 0) {
        // 全站已達上限時回補剛扣的個人配額
        await env.TRIPS_DB.prepare(
          "UPDATE ai_user_daily_usage SET count = MAX(0, count - 1) WHERE usage_date = ? AND subject_id = ?"
        ).bind(today, safeSubject).run().catch(() => {});
        return { allowed: false, used: globalLimit, limit: globalLimit, remaining: 0, scope: "global" };
      }
    } else {
      const globalRes = await env.TRIPS_DB.prepare(
        `INSERT INTO ai_daily_usage (usage_date, count) VALUES (?, 1)
         ON CONFLICT(usage_date) DO UPDATE SET count = count + 1
         WHERE count < ?`
      ).bind(today, globalLimit).run();
      if (Number(globalRes?.meta?.changes ?? 1) === 0) {
        return { allowed: false, used: globalLimit, limit: globalLimit, remaining: 0, scope: "global" };
      }
      if (hasPerUserTable) {
        await env.TRIPS_DB.prepare(
          `INSERT INTO ai_user_daily_usage (usage_date, subject_id, count) VALUES (?, ?, 1)
           ON CONFLICT(usage_date, subject_id) DO UPDATE SET count = count + 1`
        ).bind(today, safeSubject).run().catch(() => {});
      }
    }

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
  } catch (err) {
    // P1-3：AI 配額改為 fail-closed，避免 D1 異常時無限放行付費／免費額度
    auditLog("ai_quota_db_error", { error: err?.message || String(err) });
    return { allowed: false, used: perUserLimit, limit: perUserLimit, remaining: 0, scope: "error" };
  }
}

// ── v4.0 Phase 4：多租戶 JWT Session、Google OAuth RS256 驗簽與邀請碼控管 ────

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

export {
  MAX_MEDIA_BYTES,
  MEDIA_SIGN_TTL_SECONDS,
  ALLOWED_MEDIA_MIME,
  DEFAULT_MEDIA_QUOTA_BYTES,
  validateMediaMagicBytes,
  detectImageMimeFromBytes,
  importHmacKey,
  hmacSha256HexWithKey,
  hmacSha256Hex,
  getMediaSigningSecrets,
  signMediaUrl,
  verifyMediaSignature,
  DEFAULT_AI_TEXT_MODELS,
  DEFAULT_AI_MULTIMODAL_MODELS,
  DEFAULT_AI_VISION_MODELS,
  DEFAULT_AI_GATEWAY_ID,
  resolveAiGatewayId,
  runWorkersAiWithFallback,
  consumeAiDailyQuota,
  searchChannelR2Docs,
};
