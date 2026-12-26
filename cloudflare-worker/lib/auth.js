/**
 * auth.js
 * 多租戶 JWT Session、Google OAuth RS256 驗簽、Magic Link、邀請碼與 API 請求認證
 */

import {
  uuid,
  timingSafeEqualStr,
  sha256Hex,
  hasApiStorage,
  resolveAllowedCorsOrigin,
  fetchWithTimeout,
} from "./sharedUtils.js";
import {
  d1FindSubKeyByHash,
  loadSubKeysRegistry,
} from "./d1Storage.js";

const USER_SESSION_TTL_SEC = 30 * 60;           // M1：短期 Access JWT（30 分鐘）
const USER_REFRESH_TTL_SEC = 30 * 24 * 60 * 60; // M1：可撤銷輪換 Refresh Token（30 天）
const REFRESH_GRACE_WINDOW_MS = 15 * 1000;      // M1：多分頁並發 401 刷新寬限視窗（15 秒）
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
    if (k === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return "";
      }
    }
  }
  return "";
}

function getJwtSecret(env) {
  // M1：正式環境強制獨立 JWT_SECRET，禁止回退至 API_SECRET_TOKEN
  if (env?.ENVIRONMENT === "production") {
    return String(env?.JWT_SECRET || "").trim();
  }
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

function resolveCookieSameSite(request) {
  const origin = request?.headers?.get("Origin") || "";
  if (!origin) return "Lax";
  try {
    const reqUrl = new URL(request.url);
    const originUrl = new URL(origin);
    // 跨站部署（如 imhahac.github.io → workers.dev）使用 SameSite=None; Secure；同站使用 SameSite=Lax
    const sameHost = reqUrl.hostname === originUrl.hostname
      || reqUrl.hostname.endsWith(`.${originUrl.hostname}`)
      || originUrl.hostname.endsWith(`.${reqUrl.hostname}`);
    return sameHost ? "Lax" : "None";
  } catch {
    return "Lax";
  }
}

function buildSessionCookieHeader(jwt, clear = false, request = null) {
  const sameSite = resolveCookieSameSite(request);
  if (clear) {
    return `ltp_session=; Path=/; HttpOnly; Secure; SameSite=${sameSite}; Max-Age=0`;
  }
  return `ltp_session=${encodeURIComponent(jwt)}; Path=/; HttpOnly; Secure; SameSite=${sameSite}; Max-Age=${USER_SESSION_TTL_SEC}`;
}

function buildRefreshCookieHeader(rawRefresh, clear = false, request = null) {
  const sameSite = resolveCookieSameSite(request);
  if (clear) {
    return `ltp_refresh=; Path=/api/v1/auth; HttpOnly; Secure; SameSite=${sameSite}; Max-Age=0`;
  }
  return `ltp_refresh=${encodeURIComponent(rawRefresh)}; Path=/api/v1/auth; HttpOnly; Secure; SameSite=${sameSite}; Max-Age=${USER_REFRESH_TTL_SEC}`;
}

/**
 * M1：Cookie 認證狀態變更請求 CSRF Origin 白名單驗證
 */
function verifyCookieCsrfOrigin(request, env) {
  const method = String(request?.method || "GET").toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return { ok: true };
  }
  const origin = request.headers.get("Origin") || "";
  const referer = request.headers.get("Referer") || "";
  let candidateOrigin = origin;
  if (!candidateOrigin && referer) {
    try {
      candidateOrigin = new URL(referer).origin;
    } catch {
      candidateOrigin = "";
    }
  }
  if (!candidateOrigin) {
    if (env?.ENVIRONMENT === "production") {
      return { ok: false, status: 403, error: "CSRF 防護：缺少受信任的 Origin 標頭 (403)" };
    }
    return { ok: true };
  }
  const allowed = resolveAllowedCorsOrigin(candidateOrigin, env);
  if (!allowed || allowed === "null" || allowed === "*") {
    return { ok: false, status: 403, error: "CSRF 防護：來源 Origin 不在允許白名單中 (403)" };
  }
  return { ok: true };
}

/**
 * M1：簽發可撤銷 D1 Refresh Token（256-bit 隨機碼，僅存 SHA-256 雜湊）
 */
async function issueRefreshToken(env, userId, familyId = null) {
  if (!env?.TRIPS_DB || !userId) return null;
  const rawToken = `rtk_${uuid().replace(/-/g, "")}${uuid().replace(/-/g, "")}`;
  const tokenHash = await sha256Hex(rawToken);
  const fam = familyId || `fam_${uuid().replace(/-/g, "").slice(0, 16)}`;
  const nowMs = Date.now();
  const expiresAt = nowMs + USER_REFRESH_TTL_SEC * 1000;
  try {
    await env.TRIPS_DB.prepare(
      `INSERT INTO refresh_tokens (token_hash, user_id, family_id, expires_at, revoked, created_at)
       VALUES (?, ?, ?, ?, 0, ?)`
    ).bind(tokenHash, String(userId), fam, expiresAt, nowMs).run();
    return { rawToken, tokenHash, familyId: fam, expiresAt };
  } catch {
    // 尚未套用 0008 migration 時優雅降級
    return null;
  }
}

/**
 * M1：Refresh Token 單次輪換（支援 15 秒多分頁寬限視窗，逾時重用立即撤銷整條 family_id）
 */
async function rotateRefreshToken(env, rawToken) {
  if (!env?.TRIPS_DB || !rawToken || !String(rawToken).startsWith("rtk_")) {
    return { ok: false, status: 401, error: "無效的 Refresh Token (401)" };
  }
  const tokenHash = await sha256Hex(String(rawToken));
  const row = await env.TRIPS_DB.prepare(
    "SELECT token_hash, user_id, family_id, replaced_by_hash, rotated_at, expires_at, revoked FROM refresh_tokens WHERE token_hash = ?"
  ).bind(tokenHash).first();

  const nowMs = Date.now();
  if (!row || Number(row.expires_at) < nowMs) {
    return { ok: false, status: 401, error: "Refresh Token 無效或已過期，請重新登入 (401)" };
  }
  if (Number(row.revoked) === 1) {
    // 已撤銷 token 被重用 -> 撤銷整個家族並遞增 token_version
    await env.TRIPS_DB.prepare("UPDATE refresh_tokens SET revoked = 1 WHERE family_id = ?").bind(row.family_id).run();
    await env.TRIPS_DB.prepare("UPDATE users SET token_version = COALESCE(token_version, 1) + 1 WHERE id = ?").bind(row.user_id).run().catch(() => {});
    return { ok: false, status: 401, replayDetected: true, error: "偵測到憑證異常重用，已強制登出所有工作階段 (401)" };
  }

  if (row.replaced_by_hash) {
    const rotatedAt = Number(row.rotated_at || 0);
    if (rotatedAt > 0 && nowMs - rotatedAt <= REFRESH_GRACE_WINDOW_MS) {
      // 多分頁並發寬限視窗（15 秒內）：允許核發新 Access JWT 且不撤銷家族
      return { ok: true, graceReuse: true, userId: row.user_id, familyId: row.family_id, newRawToken: null };
    }
    // 超過寬限視窗重用已輪換舊 Token -> 判定重放攻擊，立即撤銷整條 family_id
    await env.TRIPS_DB.prepare("UPDATE refresh_tokens SET revoked = 1 WHERE family_id = ?").bind(row.family_id).run();
    await env.TRIPS_DB.prepare("UPDATE users SET token_version = COALESCE(token_version, 1) + 1 WHERE id = ?").bind(row.user_id).run().catch(() => {});
    return { ok: false, status: 401, replayDetected: true, error: "偵測到 Refresh Token 重放攻擊，已撤銷全部工作階段 (401)" };
  }

  const next = await issueRefreshToken(env, row.user_id, row.family_id);
  if (!next) {
    return { ok: false, status: 503, error: "無法輪換 Refresh Token" };
  }
  const updateRes = await env.TRIPS_DB.prepare(
    "UPDATE refresh_tokens SET replaced_by_hash = ?, rotated_at = ? WHERE token_hash = ? AND replaced_by_hash IS NULL AND revoked = 0"
  ).bind(next.tokenHash, nowMs, tokenHash).run();
  if (Number(updateRes?.meta?.changes ?? 1) === 0) {
    // 並發競態：清理本次多餘新 Token，並重新確認原 Token 未被登出/撤銷且確實仍在 15 秒輪換寬限視窗內
    await env.TRIPS_DB.prepare("DELETE FROM refresh_tokens WHERE token_hash = ?").bind(next.tokenHash).run().catch(() => {});
    const latest = await env.TRIPS_DB.prepare(
      "SELECT revoked, replaced_by_hash, rotated_at FROM refresh_tokens WHERE token_hash = ?"
    ).bind(tokenHash).first();
    const latestRotatedAt = Number(latest?.rotated_at || 0);
    if (
      latest &&
      Number(latest.revoked) === 0 &&
      latest.replaced_by_hash &&
      latestRotatedAt > 0 &&
      nowMs - latestRotatedAt <= REFRESH_GRACE_WINDOW_MS
    ) {
      return { ok: true, graceReuse: true, userId: row.user_id, familyId: row.family_id, newRawToken: null };
    }
    return { ok: false, status: 401, error: "Refresh Token 已撤銷或失效 (401)" };
  }
  return { ok: true, graceReuse: false, userId: row.user_id, familyId: row.family_id, newRawToken: next.rawToken };
}

/**
 * M1：登出即時撤銷（撤銷 Refresh Token 家族 + 遞增 users.token_version 立即失效既有 JWT）
 */
async function revokeUserSessions(env, userId, rawRefreshToken = "") {
  if (!env?.TRIPS_DB) return;
  try {
    if (rawRefreshToken && String(rawRefreshToken).startsWith("rtk_")) {
      const hash = await sha256Hex(String(rawRefreshToken));
      const row = await env.TRIPS_DB.prepare("SELECT family_id, user_id FROM refresh_tokens WHERE token_hash = ?").bind(hash).first();
      if (row?.family_id) {
        await env.TRIPS_DB.prepare("UPDATE refresh_tokens SET revoked = 1 WHERE family_id = ?").bind(row.family_id).run();
      }
      if (!userId && row?.user_id) userId = row.user_id;
    }
    if (userId) {
      await env.TRIPS_DB.prepare("UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ?").bind(String(userId)).run();
      await env.TRIPS_DB.prepare("UPDATE users SET token_version = COALESCE(token_version, 1) + 1 WHERE id = ?").bind(String(userId)).run();
    }
  } catch {
    // 忽略尚未套用 0008 migration 時之錯誤
  }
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
    if (!env?.GOOGLE_CLIENT_ID) {
      return { ok: false, error: "伺服器尚未配置 GOOGLE_CLIENT_ID，拒絕未指定受眾的 Google 登入" };
    }
    if (payload.aud !== env.GOOGLE_CLIENT_ID) {
      return { ok: false, error: "Google Token aud 與本系統 Client ID 不符" };
    }
    if (payload.email_verified !== true || !payload.email) {
      return { ok: false, error: "Google 帳號 Email 尚未通過驗證" };
    }

    // 抓取並快取 Google JWKS（6 小時，遇 kid 輪換立即強制重抓一次）
    const jwksUrl = "https://www.googleapis.com/oauth2/v3/certs";
    const cache = typeof caches !== "undefined" ? caches.default : null;
    const cacheReq = new Request(jwksUrl);
    const fetchFreshJwks = async () => {
      const res = await fetchWithTimeout(jwksUrl, {}, 5000);
      if (!res.ok) return null;
      const text = await res.text();
      const parsed = JSON.parse(text);
      if (cache) {
        await cache.put(cacheReq, new Response(text, {
          headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=21600" },
        })).catch(() => {});
      }
      return parsed;
    };
    let jwks = null;
    let fromCache = false;
    try {
      const cached = cache ? await cache.match(cacheReq) : null;
      if (cached) {
        jwks = await cached.json();
        fromCache = true;
      } else {
        jwks = await fetchFreshJwks();
        if (!jwks) return { ok: false, error: "無法取得 Google 公鑰 (JWKS)" };
      }
    } catch {
      return { ok: false, error: "Google 公鑰載入失敗" };
    }

    let jwk = (jwks?.keys || []).find((k) => k.kid === header.kid);
    if (!jwk && fromCache) {
      try {
        const freshJwks = await fetchFreshJwks();
        if (freshJwks) {
          jwk = (freshJwks?.keys || []).find((k) => k.kid === header.kid);
        }
      } catch {
        // ignore refetch error and fail below
      }
    }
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

const ROLE_RANK = { viewer: 1, editor: 2, owner: 3 };

/**
 * 若邀請碼有綁定行程頻道 (trip_channel)，自動將 userId 加入 trip_members（絕不降級 owner 或 editor）
 */
async function applyInviteTripMembership(
  env,
  userId,
  inviteCode,
  nowIso = new Date().toISOString(),
  { alreadyConsumed = false, requireTripBinding = false } = {}
) {
  const code = String(inviteCode || "").trim();
  if (!code) {
    return requireTripBinding
      ? { ok: false, status: 400, error: "請提供有效的邀請碼" }
      : { ok: true, joinedTrip: null };
  }
  let inv = null;
  try {
    inv = await env.TRIPS_DB.prepare(
      "SELECT code, trip_channel, trip_role, revoked, used_count, max_uses, expires_at FROM invite_codes WHERE UPPER(code) = UPPER(?)"
    ).bind(code).first();
  } catch {
    // 舊資料庫尚未套用 0006 遷移時優雅降級
    return requireTripBinding
      ? { ok: false, status: 503, error: "資料庫尚未完成邀請連結遷移 (0006)" }
      : { ok: true, joinedTrip: null };
  }
  if (!inv) {
    return requireTripBinding
      ? { ok: false, status: 403, error: "邀請碼無效或不存在 (403)" }
      : { ok: true, joinedTrip: null };
  }
  const channel = String(inv.trip_channel || "").trim();
  if (!channel) {
    return requireTripBinding
      ? { ok: false, status: 400, error: "此邀請碼未綁定特定行程頻道" }
      : { ok: true, joinedTrip: null };
  }
  const targetRole = ["editor", "viewer"].includes(inv.trip_role) ? inv.trip_role : "editor";

  // 先檢核行程擁有者身份，避免 owner 誤兌換自己的邀請碼時被降級並消耗名額
  const tripRow = await env.TRIPS_DB.prepare(
    "SELECT owner_id FROM trips WHERE id = ? OR legacy_channel = ?"
  ).bind(channel, channel).first().catch(() => null);
  if (tripRow?.owner_id && String(tripRow.owner_id) === String(userId)) {
    return {
      ok: true,
      joinedTrip: { channel, role: "owner", alreadyMember: true },
    };
  }

  // 先驗證邀請碼有效性（revoked / 過期 / 名額已滿），避免無效邀請碼回傳 200 OK
  if (!alreadyConsumed) {
    if (Number(inv.revoked) === 1) {
      return { ok: false, status: 403, error: "此邀請碼已被撤銷 (403)" };
    }
    if (inv.expires_at && String(inv.expires_at) <= nowIso) {
      return { ok: false, status: 403, error: "此邀請碼已過期 (403)" };
    }
    if (Number(inv.used_count || 0) >= Number(inv.max_uses || 1)) {
      return { ok: false, status: 403, error: "此邀請碼名額已滿 (403)" };
    }
  }

  const existingMember = await env.TRIPS_DB.prepare(
    "SELECT role FROM trip_members WHERE trip_id = ? AND user_id = ?"
  ).bind(channel, userId).first();
  const existingRank = existingMember ? (ROLE_RANK[existingMember.role] || 0) : 0;
  const targetRank = ROLE_RANK[targetRole] || 2;
  if (existingRank >= targetRank) {
    return {
      ok: true,
      joinedTrip: { channel, role: existingMember.role, alreadyMember: true },
    };
  }

  if (!alreadyConsumed) {
    const consumeRes = await env.TRIPS_DB.prepare(
      `UPDATE invite_codes
       SET used_count = used_count + 1
       WHERE UPPER(code) = UPPER(?) AND revoked = 0 AND used_count < max_uses
         AND (expires_at IS NULL OR expires_at > ?)`
    ).bind(code, nowIso).run();
    if (Number(consumeRes?.meta?.changes || 0) < 1) {
      return { ok: false, status: 403, error: "邀請碼無效、已過期、已撤銷或名額已滿 (403)" };
    }
  }

  await env.TRIPS_DB.prepare(
    `INSERT INTO trip_members (trip_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(trip_id, user_id) DO UPDATE SET role = CASE
       WHEN (CASE trip_members.role WHEN 'owner' THEN 3 WHEN 'editor' THEN 2 WHEN 'viewer' THEN 1 ELSE 0 END)
          >= (CASE excluded.role WHEN 'owner' THEN 3 WHEN 'editor' THEN 2 WHEN 'viewer' THEN 1 ELSE 0 END)
       THEN trip_members.role
       ELSE excluded.role
     END`
  ).bind(channel, userId, targetRole, nowIso).run();

  return {
    ok: true,
    joinedTrip: { channel, role: targetRole, alreadyMember: false },
  };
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
    // 已註冊成員若透過綁定行程的邀請連結登入，自動加入該行程成員（不影響登入本身）
    let joinedTrip = null;
    if (String(inviteCode || "").trim()) {
      const joinRes = await applyInviteTripMembership(env, existing.id, inviteCode, nowIso, {
        alreadyConsumed: false,
        requireTripBinding: false,
      });
      if (joinRes.ok && joinRes.joinedTrip) joinedTrip = joinRes.joinedTrip;
    }
    return {
      ok: true,
      isNew: false,
      joinedTrip,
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
     WHERE UPPER(code) = UPPER(?) AND revoked = 0 AND used_count < max_uses
       AND (expires_at IS NULL OR expires_at > ?)`
  ).bind(code, nowIso).run();
  if (Number(invRes?.meta?.changes || 0) < 1) {
    return { ok: false, status: 403, error: "邀請碼無效、已過期、已撤銷或名額已滿 (403)" };
  }

  const userId = `usr_${uuid().replace(/-/g, "").slice(0, 16)}`;
  const safeName = String(displayName || normEmail.split("@")[0]).slice(0, 60);
  try {
    await env.TRIPS_DB.prepare(
      `INSERT INTO users (id, email, display_name, avatar_url, auth_provider, role, storage_used_bytes, created_at, last_login_at)
       VALUES (?, ?, ?, ?, ?, 'user', 0, ?, ?)`
    ).bind(userId, normEmail, safeName, String(avatarUrl || "").slice(0, 300), authProvider, nowIso, nowIso).run();
  } catch (err) {
    // 若 INSERT 失敗（例如同 Email 併發註冊觸發 UNIQUE 衝突），立即回補邀請碼名額避免永久外洩
    await env.TRIPS_DB.prepare(
      "UPDATE invite_codes SET used_count = MAX(0, used_count - 1) WHERE UPPER(code) = UPPER(?)"
    ).bind(code).run();
    const racedUser = await env.TRIPS_DB.prepare(
      "SELECT id, email, display_name, avatar_url, role FROM users WHERE email = ?"
    ).bind(normEmail).first();
    if (racedUser) {
      const racedJoin = await applyInviteTripMembership(env, racedUser.id, code, nowIso, {
        alreadyConsumed: false,
        requireTripBinding: false,
      });
      return {
        ok: true,
        isNew: false,
        joinedTrip: racedJoin.ok ? racedJoin.joinedTrip : null,
        user: {
          id: racedUser.id,
          email: racedUser.email,
          displayName: racedUser.display_name,
          avatarUrl: racedUser.avatar_url || "",
          role: racedUser.role,
        },
      };
    }
    throw err;
  }

  // 若邀請碼有綁定行程頻道，新用戶註冊完成立即自動取得對應行程權限
  const joinRes = await applyInviteTripMembership(env, userId, code, nowIso, {
    alreadyConsumed: true,
    requireTripBinding: false,
  });

  return {
    ok: true,
    isNew: true,
    joinedTrip: joinRes.ok ? joinRes.joinedTrip : null,
    user: { id: userId, email: normEmail, displayName: safeName, avatarUrl: avatarUrl || "", role: "user" },
  };
}

// checkTripMemberAccess 已模組化抽離至 ./lib/authGuard.js（F-01 / F-02 / F-07 修復）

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

  const headerToken = extractAuthToken(request);
  const cookieToken = extractCookie(request, "ltp_session");
  const providedToken = headerToken || cookieToken;
  const authViaCookieOnly = !headerToken && Boolean(cookieToken);
  if (!providedToken) {
    return {
      ok: false,
      status: 401,
      error: "未授權存取 (401 Unauthorized)：請於 Authorization: Bearer <TOKEN>、X-API-Key 或登入 Session 提供有效憑證",
    };
  }
  if (authViaCookieOnly) {
    const csrfCheck = verifyCookieCsrfOrigin(request, env);
    if (!csrfCheck.ok) {
      return { ok: false, status: csrfCheck.status, error: csrfCheck.error };
    }
  }

  // 1. 先比對是否為 Master Token (支援多組逗號分隔之管理員金鑰)
  for (const master of masterTokens) {
    if (timingSafeEqualStr(providedToken, master)) {
      // 若瀏覽器同時攜帶有效的 ltp_session Cookie，安全解析 sessionUserId 供新建頻道自動歸屬（失敗靜默忽略，不影響 Master Token 認證）
      let sessionUserId = null;
      const sessionCookie = extractCookie(request, "ltp_session");
      if (sessionCookie && sessionCookie.split(".").length === 3) {
        try {
          const jwtPayload = await verifyUserJwt(env, sessionCookie);
          if (jwtPayload?.sub) {
            sessionUserId = String(jwtPayload.sub);
          }
        } catch {
          sessionUserId = null;
        }
      }
      return {
        ok: true,
        role: "admin",
        keyId: "master",
        label: "Master Admin Token",
        permissions: ["read", "write", "delete", "admin"],
        allowedChannels: ["*"],
        ...(sessionUserId ? { sessionUserId } : {}),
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

  // 3. Phase 4 + M1 多租戶 User Session JWT（支援即時 token_version 撤銷與即時角色校驗）
  if (providedToken.split(".").length === 3) {
    const jwtPayload = await verifyUserJwt(env, providedToken);
    if (jwtPayload?.sub) {
      let effectiveRole = jwtPayload.role === "admin" ? "admin" : "user";
      if (env?.TRIPS_DB) {
        try {
          const userRow = await env.TRIPS_DB.prepare(
            "SELECT role, token_version FROM users WHERE id = ?"
          ).bind(String(jwtPayload.sub)).first();
          if (!userRow) {
            // CR-P1-2：帳號已刪除時立即令舊 JWT 失效（禁止 30 分鐘殘留權限）
            return { ok: false, status: 401, error: "帳號不存在或已刪除，請重新登入 (401)" };
          }
          const currentVer = Number(userRow.token_version || 1);
          const tokenVer = Number(jwtPayload.ver || 1);
          if (tokenVer < currentVer) {
            return { ok: false, status: 401, error: "登入工作階段已登出或撤銷，請重新登入 (401)" };
          }
          effectiveRole = userRow.role === "admin" ? "admin" : "user";
        } catch (err) {
          const msg = String(err?.message || err || "");
          const isSchemaCompat = /no such (column|table)/i.test(msg);
          if (!isSchemaCompat) {
            // Fail-Closed：D1 非預期異常時不得放行可能已撤銷之 Token
            return { ok: false, status: 503, error: "認證服務暫時無法驗證工作階段 (503)" };
          }
        }
      }
      return {
        ok: true,
        role: effectiveRole,
        keyId: jwtPayload.sub,
        userId: jwtPayload.sub,
        email: jwtPayload.email || "",
        label: jwtPayload.name || jwtPayload.email || jwtPayload.sub,
        permissions: effectiveRole === "admin" ? ["read", "write", "delete", "admin"] : [],
        allowedChannels: effectiveRole === "admin" ? ["*"] : [],
      };
    }
  }

  return {
    ok: false,
    status: 401,
    error: "未授權存取 (401 Unauthorized)：無效或已撤銷的 API 金鑰",
  };
}

// checkKeyAuthorization 已模組化抽離至 ./lib/authGuard.js（Fail-Closed 縱深防禦）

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

export {
  USER_SESSION_TTL_SEC,
  USER_REFRESH_TTL_SEC,
  REFRESH_GRACE_WINDOW_MS,
  MAGIC_LINK_TTL_MS,
  MAGIC_LINK_MAX_PER_15M,
  MAX_CRON_CHANNELS_PER_RUN,
  base64UrlEncodeBytes,
  base64UrlEncodeStr,
  base64UrlDecodeToBytes,
  extractCookie,
  getJwtSecret,
  signUserJwt,
  verifyUserJwt,
  buildSessionCookieHeader,
  buildRefreshCookieHeader,
  verifyCookieCsrfOrigin,
  issueRefreshToken,
  rotateRefreshToken,
  revokeUserSessions,
  verifyGoogleIdToken,
  applyInviteTripMembership,
  upsertAuthUser,
  getMasterTokens,
  authenticateApiRequest,
  extractAuthToken,
};
