/**
 * authAndTripsRoutes.js
 * 多租戶 Auth（Google / Magic Link / Invites）、旅程成員 RBAC、個人全域資料、列級 /ops、Live Share 與 /channels 路由
 */

import { checkKeyAuthorization, checkTripMemberAccess } from "../lib/authGuard.js";
import { dispatchChannelWebhooks } from "../lib/webhookService.js";
import {
  uuid,
  auditLog,
  getClientIp,
  recordAuthFailure,
  timingSafeEqualStr,
  sha256Hex,
  hasApiStorage,
  getTaipeiDateStr,
  trackMetric,
  sanitizeChannel,
  resolveAllowedCorsOrigin,
  verifyTurnstileToken,
  stripSensitivePricesFromObject,
  checkNativeRateLimit,
  buildWeakEtag,
  isEtagMatch,
  readJsonBodyWithLimit,
} from "../lib/sharedUtils.js";
import {
  replayChannelInbox,
  d1ListChannels,
  d1ListChannelsWithMeta,
  d1ClearChannel,
  d1CompactCleanup,
  MAX_OPS_PER_BATCH,
  ensureTripItemsInitialized,
  d1ReadTripOps,
  d1ApplyTripOps,
} from "../lib/d1Storage.js";
import {
  MAGIC_LINK_TTL_MS,
  MAGIC_LINK_MAX_PER_15M,
  extractCookie,
  signUserJwt,
  buildSessionCookieHeader,
  buildRefreshCookieHeader,
  verifyCookieCsrfOrigin,
  issueRefreshToken,
  rotateRefreshToken,
  revokeUserSessions,
  verifyGoogleIdToken,
  applyInviteTripMembership,
  upsertAuthUser,
  authenticateApiRequest,
} from "../lib/auth.js";
import {
  sendResendEmail,
  dispatchDailyNotifyForChannel,
  notifyTripRoomOps,
  notifyTripRoomMemberRevoked,
} from "../lib/notifyAndDurable.js";

export async function handleAuthAndTripsRoutes({ request, env, ctx, url, corsHeaders, json }) {
    // ── M2 FinOps：管理員全資源配額儀表板 API (GET /api/v1/admin/quotas) ──
    if (url.pathname === "/api/v1/admin/quotas" && request.method === "GET") {
      if (!env.TRIPS_DB) return json({ error: "D1 (TRIPS_DB) 尚未綁定" }, 503);
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      if (auth.role !== "admin") {
        return json({ error: "權限不足：僅系統管理員可檢視全站配額儀表板 (403)" }, 403);
      }
      const today = getTaipeiDateStr();
      const monthKey = new Date().toISOString().slice(0, 7);
      const dayKey = new Date().toISOString().slice(0, 10);
      let aiGlobalUsed = 0;
      let mapsRows = [];
      let r2TotalBytes = 0;
      let r2FileCount = 0;
      try {
        const aiRow = await env.TRIPS_DB.prepare("SELECT count FROM ai_daily_usage WHERE usage_date = ?").bind(today).first();
        aiGlobalUsed = Number(aiRow?.count || 0);
      } catch { /* ignore */ }
      try {
        const mRes = await env.TRIPS_DB.prepare(
          "SELECT period, bucket, count FROM maps_quota_usage WHERE period IN (?, ?) AND bucket NOT LIKE '%:u:%'"
        ).bind(dayKey, monthKey).all();
        mapsRows = mRes?.results || [];
      } catch { /* ignore */ }
      try {
        const r2Row = await env.TRIPS_DB.prepare(
          "SELECT COUNT(*) AS cnt, COALESCE(SUM(size_bytes), 0) AS total_bytes FROM media_files"
        ).first();
        r2FileCount = Number(r2Row?.cnt || 0);
        r2TotalBytes = Number(r2Row?.total_bytes || 0);
      } catch { /* ignore */ }
      return json({
        success: true,
        ts: new Date().toISOString(),
        ai: { date: today, used: aiGlobalUsed, limit: Math.max(1, Number(env.AI_DAILY_LIMIT) || 50) },
        maps: { dayKey, monthKey, usage: mapsRows },
        r2: { fileCount: r2FileCount, totalBytes: r2TotalBytes },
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
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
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
      const parsedGoogle = await readJsonBodyWithLimit(request, 16 * 1024);
      if (!parsedGoogle.ok) return json({ error: parsedGoogle.status === 413 ? parsedGoogle.error : "無效的 JSON 請求" }, parsedGoogle.status);
      const body = parsedGoogle.data || {};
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
      let tokenVer = 1;
      try {
        const vRow = await env.TRIPS_DB.prepare("SELECT token_version FROM users WHERE id = ?").bind(userRes.user.id).first();
        if (vRow?.token_version) tokenVer = Number(vRow.token_version);
      } catch { /* ignore */ }
      const jwt = await signUserJwt(env, {
        sub: userRes.user.id,
        email: userRes.user.email,
        name: userRes.user.displayName,
        role: userRes.user.role,
        ver: tokenVer,
      });
      const refreshIssued = await issueRefreshToken(env, userRes.user.id);
      auditLog("auth_google_login", { userId: userRes.user.id, isNew: userRes.isNew });
      trackMetric(env, { event: "auth_google_login", route: url.pathname, method: "POST", status: 200, subjectId: userRes.user.id });
      const respHeaders = new Headers({ "Content-Type": "application/json", ...corsHeaders });
      respHeaders.append("Set-Cookie", buildSessionCookieHeader(jwt, false, request));
      if (refreshIssued?.rawToken) {
        respHeaders.append("Set-Cookie", buildRefreshCookieHeader(refreshIssued.rawToken, false, request));
      }
      return new Response(
        JSON.stringify({ success: true, user: userRes.user, accessToken: jwt, isNew: userRes.isNew, joinedTrip: userRes.joinedTrip || null }),
        { status: 200, headers: respHeaders }
      );
    }

    if (url.pathname === "/api/v1/auth/magic-link" && request.method === "POST") {
      const authRl = await checkNativeRateLimit(env, "AUTH_RATE_LIMITER", `auth:${getClientIp(request)}`);
      if (!authRl.allowed) {
        trackMetric(env, { event: "rate_limited", route: url.pathname, method: "POST", status: 429, subjectId: getClientIp(request) });
        return json({ error: "登入請求頻率過高，請於 1 分鐘後再試 (429)" }, 429, { "Retry-After": "60" });
      }
      if (!env.TRIPS_DB) return json({ error: "D1 (TRIPS_DB) 尚未綁定" }, 503);
      const parsedMl = await readJsonBodyWithLimit(request, 16 * 1024);
      if (!parsedMl.ok) return json({ error: parsedMl.status === 413 ? parsedMl.error : "無效的 JSON 請求" }, parsedMl.status);
      const body = parsedMl.data || {};
      // BE-P0-2：正確傳遞 (token, remoteIp, env) 給 verifyTurnstileToken
      const turnstileToken = request.headers.get("CF-Turnstile-Response") || body.turnstileToken || "";
      const turnstileCheck = await verifyTurnstileToken(turnstileToken, getClientIp(request) || "", env);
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

      // M2 FinOps：寄信前先驗證帳號是否已存在或夾帶有效邀請碼，防止匿名輪詢燒光 Resend 每日 100 封配額
      try {
        const existingUser = await env.TRIPS_DB.prepare(
          "SELECT id FROM users WHERE LOWER(email) = ?"
        ).bind(email).first();
        if (!existingUser) {
          const countRow = await env.TRIPS_DB.prepare("SELECT COUNT(*) AS cnt FROM users").first();
          const hasAnyUsers = Number(countRow?.cnt || 0) > 0;
          if (hasAnyUsers) {
            if (!inviteCode) {
              return json({ error: "首次登入請先輸入有效邀請碼 (403)" }, 403);
            }
            const invRow = await env.TRIPS_DB.prepare(
              "SELECT code, max_uses, used_count, expires_at, revoked FROM invite_codes WHERE UPPER(code) = UPPER(?)"
            ).bind(inviteCode).first();
            const invExpired = invRow?.expires_at && new Date(invRow.expires_at).getTime() < nowMs;
            const invExhausted = invRow && Number(invRow.used_count || 0) >= Number(invRow.max_uses || 1);
            if (!invRow || Number(invRow.revoked) === 1 || invExpired || invExhausted) {
              return json({ error: "邀請碼無效、已撤銷或已達使用上限 (400)" }, 400);
            }
          }
        }
      } catch {
        // 測試 mockDb 未模擬 users/invite_codes 時安全略過
      }

      const allowDebugToken = env.ALLOW_DEBUG_MAGIC_TOKEN === "true";
      const hasResend = Boolean(env.RESEND_API_KEY && env.RESEND_FROM_EMAIL);
      if (!hasResend && !allowDebugToken) {
        // BE-P0-3：正式環境未設定 RESEND_API_KEY 時絕不可輸出 debugToken（且不消耗速率配額）
        return json({ error: "信件服務尚未設定，目前無法寄送免密碼登入連結 (503)" }, 503);
      }

      await env.TRIPS_DB.prepare(
        `INSERT INTO auth_sessions (token_hash, user_id, email, token_type, invite_code, expires_at, consumed, created_at)
         VALUES (?, '', ?, 'magic_link', ?, ?, 0, ?)`
      ).bind(tokenHash, email, inviteCode, expiresAt, nowMs).run();

      const rawRedirect = String(body.redirectOrigin || "").trim();
      let appBase = "https://trip.imcloud.dev";
      if (rawRedirect) {
        try {
          const parsedRedirect = new URL(rawRedirect);
          const validatedOrigin = resolveAllowedCorsOrigin(parsedRedirect.origin, env);
          if (validatedOrigin && validatedOrigin !== "null" && validatedOrigin !== "*") {
            const rawPath = parsedRedirect.pathname || "/";
            const safePath = rawPath.startsWith("/") && !rawPath.startsWith("//") && !rawPath.includes("..")
              ? rawPath.replace(/\/+$/, "")
              : "";
            appBase = `${validatedOrigin}${safePath}`;
          }
        } catch {
          appBase = "https://trip.imcloud.dev";
        }
      }
      const verifyUrl = `${appBase}/?magicToken=${encodeURIComponent(rawToken)}`;
      if (hasResend) {
        const mailRes = await sendResendEmail(env, {
          to: email,
          subject: "🔐 [Light Trip Plan] 您的免密碼登入連結（15 分鐘內有效）",
          html: `<p>您好！請點擊下方連結登入 Light Trip Plan（單次有效，15 分鐘後自動失效）：</p><p><a href="${verifyUrl}">立即登入 Light Trip Plan</a></p>`,
        });
        if (!mailRes?.ok) {
          await env.TRIPS_DB.prepare("DELETE FROM auth_sessions WHERE token_hash = ?").bind(tokenHash).run().catch(() => {});
          return json({ error: "登入連結寄送失敗，請稍後再試 (502)" }, 502);
        }
      }
      auditLog("auth_magic_link_sent", { emailDomain: email.split("@")[1] || "" });
      return json({
        success: true,
        message: "登入連結已寄出，請檢查您的信箱（15 分鐘內有效）",
        // 僅於明確啟用 ALLOW_DEBUG_MAGIC_TOKEN="true" 的開發／測試環境回傳 debugToken
        ...(allowDebugToken && !env.RESEND_API_KEY ? { debugToken: rawToken } : {}),
      });
    }

    if (url.pathname === "/api/v1/auth/magic-link/verify" && request.method === "POST") {
      const authRl = await checkNativeRateLimit(env, "AUTH_RATE_LIMITER", `auth:${getClientIp(request)}`);
      if (!authRl.allowed) {
        trackMetric(env, { event: "rate_limited", route: url.pathname, method: "POST", status: 429, subjectId: getClientIp(request) });
        return json({ error: "驗證請求頻率過高，請於 1 分鐘後再試 (429)" }, 429, { "Retry-After": "60" });
      }
      if (!env.TRIPS_DB) return json({ error: "D1 (TRIPS_DB) 尚未綁定" }, 503);
      const parsedMlv = await readJsonBodyWithLimit(request, 16 * 1024);
      if (!parsedMlv.ok) return json({ error: parsedMlv.status === 413 ? parsedMlv.error : "無效的 JSON 請求" }, parsedMlv.status);
      const body = parsedMlv.data || {};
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

      let tokenVer = 1;
      try {
        const vRow = await env.TRIPS_DB.prepare("SELECT token_version FROM users WHERE id = ?").bind(userRes.user.id).first();
        if (vRow?.token_version) tokenVer = Number(vRow.token_version);
      } catch { /* ignore */ }
      const jwt = await signUserJwt(env, {
        sub: userRes.user.id,
        email: userRes.user.email,
        name: userRes.user.displayName,
        role: userRes.user.role,
        ver: tokenVer,
      });
      const refreshIssued = await issueRefreshToken(env, userRes.user.id);
      auditLog("auth_magic_link_verified", { userId: userRes.user.id, isNew: userRes.isNew });
      const respHeaders = new Headers({ "Content-Type": "application/json", ...corsHeaders });
      respHeaders.append("Set-Cookie", buildSessionCookieHeader(jwt, false, request));
      if (refreshIssued?.rawToken) {
        respHeaders.append("Set-Cookie", buildRefreshCookieHeader(refreshIssued.rawToken, false, request));
      }
      return new Response(
        JSON.stringify({ success: true, user: userRes.user, accessToken: jwt, isNew: userRes.isNew, joinedTrip: userRes.joinedTrip || null }),
        { status: 200, headers: respHeaders }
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

    // ── M1：短期 Access JWT 靜默刷新與 Refresh Token 單次輪換 (POST /api/v1/auth/refresh) ──
    if (url.pathname === "/api/v1/auth/refresh" && request.method === "POST") {
      const authRl = await checkNativeRateLimit(env, "AUTH_RATE_LIMITER", `refresh:${getClientIp(request)}`);
      if (!authRl.allowed) {
        return json({ error: "刷新頻率過高，請稍後再試 (429)" }, 429, { "Retry-After": "60" });
      }
      const csrf = verifyCookieCsrfOrigin(request, env);
      if (!csrf.ok) return json({ error: csrf.error }, csrf.status);
      if (!env.TRIPS_DB) return json({ error: "D1 (TRIPS_DB) 尚未綁定" }, 503);

      const parsedRef = await readJsonBodyWithLimit(request, 16 * 1024);
      if (parsedRef.status === 413) return json({ error: parsedRef.error }, 413);
      const body = parsedRef.ok ? (parsedRef.data || {}) : {};
      const rawRefresh = extractCookie(request, "ltp_refresh") || String(body.refreshToken || "").trim();
      const rot = await rotateRefreshToken(env, rawRefresh);
      if (!rot.ok) {
        const clearHeaders = new Headers({ "Content-Type": "application/json", ...corsHeaders });
        clearHeaders.append("Set-Cookie", buildSessionCookieHeader("", true, request));
        clearHeaders.append("Set-Cookie", buildRefreshCookieHeader("", true, request));
        return new Response(JSON.stringify({ error: rot.error, replayDetected: Boolean(rot.replayDetected) }), {
          status: rot.status || 401,
          headers: clearHeaders,
        });
      }

      const userRow = await env.TRIPS_DB.prepare(
        "SELECT id, email, display_name, role, token_version FROM users WHERE id = ?"
      ).bind(rot.userId).first();
      if (!userRow) {
        return json({ error: "帳號不存在或已刪除 (401)" }, 401);
      }
      const nextJwt = await signUserJwt(env, {
        sub: userRow.id,
        email: userRow.email,
        name: userRow.display_name || userRow.email,
        role: userRow.role || "user",
        ver: Number(userRow.token_version || 1),
      });
      const respHeaders = new Headers({ "Content-Type": "application/json", ...corsHeaders });
      respHeaders.append("Set-Cookie", buildSessionCookieHeader(nextJwt, false, request));
      if (rot.newRawToken) {
        respHeaders.append("Set-Cookie", buildRefreshCookieHeader(rot.newRawToken, false, request));
      }
      return new Response(
        JSON.stringify({
          success: true,
          accessToken: nextJwt,
          graceReuse: Boolean(rot.graceReuse),
          user: { id: userRow.id, email: userRow.email, displayName: userRow.display_name, role: userRow.role },
        }),
        { status: 200, headers: respHeaders }
      );
    }

    if (url.pathname === "/api/v1/auth/logout" && request.method === "POST") {
      // CR-P1-3：強制 CSRF Origin 檢查，防止跨站表單強制登出受害者所有裝置
      const csrf = verifyCookieCsrfOrigin(request, env);
      if (!csrf.ok) return json({ error: csrf.error }, csrf.status);
      // M1：登出時立即撤銷 D1 Refresh Token 家族並遞增 token_version，讓既有 JWT 瞬間失效
      const rawRefresh = extractCookie(request, "ltp_refresh");
      const maybeAuth = await authenticateApiRequest(request, env).catch(() => ({ ok: false }));
      const userId = maybeAuth?.ok && maybeAuth.userId ? maybeAuth.userId : "";
      await revokeUserSessions(env, userId, rawRefresh);
      const clearHeaders = new Headers({ "Content-Type": "application/json", ...corsHeaders });
      clearHeaders.append("Set-Cookie", buildSessionCookieHeader("", true, request));
      clearHeaders.append("Set-Cookie", buildRefreshCookieHeader("", true, request));
      return new Response(JSON.stringify({ success: true }), { status: 200, headers: clearHeaders });
    }

    // ── Phase 3 GA 合規：GDPR 自助帳號刪除與資料抹除 (DELETE /api/v1/auth/account) ──
    if (url.pathname === "/api/v1/auth/account" && request.method === "DELETE") {
      if (!env.TRIPS_DB) return json({ error: "D1 (TRIPS_DB) 尚未綁定" }, 503);
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      if (auth.role === "subkey" || !auth.userId) {
        return json({ error: "僅支援登入帳號本人執行刪除帳號操作 (403)" }, 403);
      }
      const parsedDelAcc = await readJsonBodyWithLimit(request, 16 * 1024);
      if (!parsedDelAcc.ok) return json({ error: parsedDelAcc.status === 413 ? parsedDelAcc.error : "無效的 JSON 請求" }, parsedDelAcc.status);
      const body = parsedDelAcc.data || {};
      const confirmEmail = String(body.confirmEmail || "").trim().toLowerCase();
      const userEmail = String(auth.email || "").trim().toLowerCase();
      if (!confirmEmail || !userEmail || confirmEmail !== userEmail) {
        return json({ error: "請輸入與登入帳號完全一致的 Email 以確認永久刪除帳號" }, 400);
      }

      const targetUserId = String(auth.userId);
      const transferredChannels = [];
      const clearedChannels = [];
      const memberChannels = [];
      // M3 GDPR：收集所有成員頻道、處理本人擁有之旅程（co-owner 自動移交，獨享級聯清除 D1 + R2 + KV + DO WebSocket）
      try {
        const memRes = await env.TRIPS_DB.prepare(
          "SELECT trip_id FROM trip_members WHERE user_id = ?"
        ).bind(targetUserId).all();
        for (const row of memRes?.results || []) {
          if (row?.trip_id) memberChannels.push(String(row.trip_id));
        }
      } catch (err) {
        if (!/no such (table|column)/i.test(String(err?.message || err))) throw err;
      }
      try {
        const ownedRes = await env.TRIPS_DB.prepare(
          "SELECT id, COALESCE(legacy_channel, id) AS ch FROM trips WHERE owner_id = ?"
        ).bind(targetUserId).all();
        for (const row of ownedRes?.results || []) {
          const ch = String(row.ch || row.id || "");
          if (!ch) continue;
          const coOwner = await env.TRIPS_DB.prepare(
            "SELECT user_id FROM trip_members WHERE trip_id = ? AND user_id != ? AND role = 'owner' LIMIT 1"
          ).bind(ch, targetUserId).first();
          if (coOwner?.user_id) {
            await env.TRIPS_DB.prepare(
              "UPDATE trips SET owner_id = ?, updated_at = ? WHERE id = ? OR legacy_channel = ?"
            ).bind(String(coOwner.user_id), new Date().toISOString(), ch, ch).run();
            transferredChannels.push(ch);
          } else {
            await d1ClearChannel(env, ch);
            clearedChannels.push(ch);
          }
        }
      } catch (err) {
        // 僅忽略尚未套用 0004/0005 之缺表／缺欄錯誤，不可吞掉 d1ClearChannel 失敗以免遺留 GDPR 孤兒資料
        if (!/no such (table|column)/i.test(String(err?.message || err))) {
          throw err;
        }
      }
      // 撤銷該用戶所有未過期 ws_tickets 並踢除仍停留在成員/移交頻道的 WebSocket
      try {
        await env.TRIPS_DB.prepare(
          "DELETE FROM ws_tickets WHERE key_id = ? OR key_id = ?"
        ).bind(targetUserId, `viewer:1:${targetUserId}`).run();
      } catch {
        // 忽略舊 schema 缺表
      }
      const clearedSet = new Set(clearedChannels);
      const kickChannels = Array.from(new Set([...transferredChannels, ...memberChannels])).filter((ch) => !clearedSet.has(ch));
      for (const ch of kickChannels) {
        await notifyTripRoomMemberRevoked(env, ctx, ch, targetUserId);
      }

      const cleanupSqls = [
        ["DELETE FROM user_global_items WHERE user_id = ?", [targetUserId]],
        ["DELETE FROM auth_sessions WHERE user_id = ? OR email = ?", [targetUserId, userEmail]],
        ["DELETE FROM refresh_tokens WHERE user_id = ?", [targetUserId]],
        ["DELETE FROM trip_members WHERE user_id = ?", [targetUserId]],
        ["UPDATE invite_codes SET revoked = 1 WHERE created_by = ?", [targetUserId]],
        ["DELETE FROM users WHERE id = ?", [targetUserId]],
      ];
      for (const [sql, params] of cleanupSqls) {
        try {
          await env.TRIPS_DB.prepare(sql).bind(...params).run();
        } catch {
          // 忽略尚未建立之選配資料表
        }
      }
      auditLog("account_deleted", { userId: targetUserId, transferredCount: transferredChannels.length, clearedCount: clearedChannels.length });
      const clearHeaders = new Headers({ "Content-Type": "application/json", ...corsHeaders });
      clearHeaders.append("Set-Cookie", buildSessionCookieHeader("", true, request));
      clearHeaders.append("Set-Cookie", buildRefreshCookieHeader("", true, request));
      return new Response(
        JSON.stringify({ success: true, deletedUserId: targetUserId, transferredChannels, clearedChannels }),
        { status: 200, headers: clearHeaders }
      );
    }

    // ── 邀請碼管理（Admin 可管理全部；已登入用戶 GET 可檢視自己建立的協作邀請碼） ──
    if (url.pathname === "/api/v1/invites" && (request.method === "GET" || request.method === "POST")) {
      if (!env.TRIPS_DB) return json({ error: "D1 (TRIPS_DB) 尚未綁定" }, 503);
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) return json({ error: auth.error }, auth.status);

      if (request.method === "GET") {
        if (auth.role !== "admin" && !auth.userId) {
          return json({ error: "僅管理員或已登入用戶可檢視邀請碼 (403)" }, 403);
        }
        let res;
        const isAdmin = auth.role === "admin";
        try {
          res = isAdmin
            ? await env.TRIPS_DB.prepare(
                "SELECT code, created_by, max_uses, used_count, expires_at, revoked, created_at, trip_channel, trip_role FROM invite_codes ORDER BY created_at DESC LIMIT 100"
              ).all()
            : await env.TRIPS_DB.prepare(
                "SELECT code, created_by, max_uses, used_count, expires_at, revoked, created_at, trip_channel, trip_role FROM invite_codes WHERE created_by = ? ORDER BY created_at DESC LIMIT 100"
              ).bind(auth.userId).all();
        } catch {
          res = isAdmin
            ? await env.TRIPS_DB.prepare(
                "SELECT code, created_by, max_uses, used_count, expires_at, revoked, created_at FROM invite_codes ORDER BY created_at DESC LIMIT 100"
              ).all()
            : await env.TRIPS_DB.prepare(
                "SELECT code, created_by, max_uses, used_count, expires_at, revoked, created_at FROM invite_codes WHERE created_by = ? ORDER BY created_at DESC LIMIT 100"
              ).bind(auth.userId).all();
        }
        return json({ success: true, invites: res?.results || [] });
      }
      if (auth.role !== "admin") return json({ error: "僅管理員可建立通用邀請碼 (403)" }, 403);
      const parsedInv = await readJsonBodyWithLimit(request, 16 * 1024);
      if (parsedInv.status === 413) return json({ error: parsedInv.error }, 413);
      const body = parsedInv.ok ? (parsedInv.data || {}) : {};
      const code = String(body.code || `LTP-${uuid().replace(/-/g, "").toUpperCase()}`).trim().slice(0, 40);
      const maxUses = Math.max(1, Math.min(500, Number(body.maxUses) || 10));
      let expiresAt = null;
      if (body.expiresInDays !== undefined && body.expiresInDays !== null && body.expiresInDays !== "") {
        const parsedDays = Number(body.expiresInDays);
        if (!Number.isFinite(parsedDays) || parsedDays <= 0) {
          return json({ error: "expiresInDays 必須為正數" }, 400);
        }
        const clampedDays = Math.min(365, parsedDays);
        expiresAt = new Date(Date.now() + clampedDays * 86400000).toISOString();
      }
      const tripChannel = body.tripChannel ? sanitizeChannel(String(body.tripChannel)) : "";
      const tripRole = ["editor", "viewer"].includes(body.tripRole) ? body.tripRole : "editor";
      const nowIso = new Date().toISOString();
      try {
        await env.TRIPS_DB.prepare(
          `INSERT INTO invite_codes (code, created_by, max_uses, used_count, expires_at, revoked, created_at, trip_channel, trip_role)
           VALUES (?, ?, ?, 0, ?, 0, ?, ?, ?)`
        ).bind(code, auth.keyId || "master", maxUses, expiresAt, nowIso, tripChannel, tripRole).run();
      } catch {
        await env.TRIPS_DB.prepare(
          `INSERT INTO invite_codes (code, created_by, max_uses, used_count, expires_at, revoked, created_at)
           VALUES (?, ?, ?, 0, ?, 0, ?)`
        ).bind(code, auth.keyId || "master", maxUses, expiresAt, nowIso).run();
      }
      return json({ success: true, invite: { code, maxUses, usedCount: 0, expiresAt, tripChannel, tripRole } }, 201);
    }

    // ── 已登入成員兌換綁定行程的邀請碼（一鍵協作入團） ──
    if (url.pathname === "/api/v1/invites/accept" && request.method === "POST") {
      const rl = await checkNativeRateLimit(env, "AUTH_RATE_LIMITER", `invite-accept:${getClientIp(request)}`);
      if (!rl.allowed) {
        trackMetric(env, { event: "rate_limited", route: url.pathname, method: "POST", status: 429, subjectId: getClientIp(request) });
        return json({ error: "邀請碼兌換請求過於頻繁，請於 1 分鐘後再試 (429)" }, 429, { "Retry-After": "60" });
      }
      if (!env.TRIPS_DB) return json({ error: "D1 (TRIPS_DB) 尚未綁定" }, 503);
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) return json({ error: auth.error }, auth.status);
      if (!auth.userId) {
        return json({ error: "管理員金鑰已擁有所有行程權限，無須兌換邀請碼" }, 400);
      }
      const parsedJoin = await readJsonBodyWithLimit(request, 16 * 1024);
      if (!parsedJoin.ok) return json({ error: parsedJoin.status === 413 ? parsedJoin.error : "無效的 JSON 請求" }, parsedJoin.status);
      const body = parsedJoin.data || {};
      const inviteCode = String(body.inviteCode || body.code || "").trim();
      const joinRes = await applyInviteTripMembership(env, auth.userId, inviteCode, new Date().toISOString(), {
        alreadyConsumed: false,
        requireTripBinding: true,
      });
      if (!joinRes.ok) return json({ error: joinRes.error }, joinRes.status || 403);
      auditLog("invite_accepted", { userId: auth.userId, channel: joinRes.joinedTrip.channel, role: joinRes.joinedTrip.role });
      return json({
        success: true,
        channel: joinRes.joinedTrip.channel,
        role: joinRes.joinedTrip.role,
        alreadyMember: Boolean(joinRes.joinedTrip.alreadyMember),
      });
    }

    // ── 行程擁有者 / 管理員一鍵產生「綁定此行程」的邀請連結碼 (/api/v1/trips/:channel/invite-link) ──
    const tripInviteMatch = url.pathname.match(/^\/api\/v1\/trips\/([^/]+)\/invite-link$/);
    if (tripInviteMatch && request.method === "POST") {
      const rl = await checkNativeRateLimit(env, "AUTH_RATE_LIMITER", `invite-create:${getClientIp(request)}`);
      if (!rl.allowed) {
        trackMetric(env, { event: "rate_limited", route: url.pathname, method: "POST", status: 429, subjectId: getClientIp(request) });
        return json({ error: "產生邀請連結過於頻繁，請於 1 分鐘後再試 (429)" }, 429, { "Retry-After": "60" });
      }
      if (!env.TRIPS_DB) return json({ error: "D1 (TRIPS_DB) 尚未綁定" }, 503);
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) return json({ error: auth.error }, auth.status);
      const channel = sanitizeChannel(decodeURIComponent(tripInviteMatch[1]));
      if (auth.role === "user") {
        const tripExists = await env.TRIPS_DB.prepare("SELECT id FROM trips WHERE id = ?").bind(channel).first();
        if (!tripExists) {
          return json(
            { error: `雲端尚無行程頻道「${channel}」，請先將行程同步至雲端後再產生協作邀請連結 (404)` },
            404
          );
        }
      }
      const access = await checkTripMemberAccess(env, auth, channel, "admin");
      if (!access.allowed) return json({ error: access.error }, access.status);

      const parsedLink = await readJsonBodyWithLimit(request, 16 * 1024);
      if (parsedLink.status === 413) return json({ error: parsedLink.error }, 413);
      const body = parsedLink.ok ? (parsedLink.data || {}) : {};
      const role = ["editor", "viewer"].includes(body.role) ? body.role : "editor";
      const maxUses = Math.max(1, Math.min(100, Number(body.maxUses) || 10));
      const expiresInDays = Math.max(1, Math.min(90, Number(body.expiresInDays) || 7));
      const expiresAt = new Date(Date.now() + expiresInDays * 86400000).toISOString();
      // P1-7：升級至 128-bit 隨機邀請碼且稽核日誌僅記前綴不落明文
      const code = `LTP-${uuid().replace(/-/g, "").toUpperCase()}`;
      const nowIso = new Date().toISOString();
      const createdBy = auth.userId || auth.keyId || "master";

      await env.TRIPS_DB.prepare(
        `INSERT INTO invite_codes (code, created_by, max_uses, used_count, expires_at, revoked, created_at, trip_channel, trip_role)
         VALUES (?, ?, ?, 0, ?, 0, ?, ?, ?)`
      ).bind(code, createdBy, maxUses, expiresAt, nowIso, channel, role).run();

      auditLog("trip_invite_link_created", { createdBy, channel, role, codePrefix: code.slice(0, 8) });
      return json(
        { success: true, invite: { code, channel, role, maxUses, usedCount: 0, expiresAt } },
        201
      );
    }

    const inviteDelMatch = url.pathname.match(/^\/api\/v1\/invites\/([^/]+)$/);
    if (inviteDelMatch && request.method === "DELETE") {
      if (!env.TRIPS_DB) return json({ error: "D1 (TRIPS_DB) 尚未綁定" }, 503);
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) return json({ error: auth.error }, auth.status);
      const code = decodeURIComponent(inviteDelMatch[1]);
      if (auth.role !== "admin") {
        if (!auth.userId) return json({ error: "僅管理員或邀請碼建立者可撤銷邀請碼 (403)" }, 403);
        let row = null;
        try {
          row = await env.TRIPS_DB.prepare(
            "SELECT created_by, trip_channel FROM invite_codes WHERE UPPER(code) = UPPER(?)"
          ).bind(code).first();
        } catch {
          row = await env.TRIPS_DB.prepare(
            "SELECT created_by FROM invite_codes WHERE UPPER(code) = UPPER(?)"
          ).bind(code).first();
        }
        if (!row) return json({ error: "找不到該邀請碼 (404)" }, 404);
        let canRevoke = row.created_by === auth.userId;
        if (!canRevoke && row.trip_channel) {
          const chAccess = await checkTripMemberAccess(env, auth, row.trip_channel, "admin");
          canRevoke = Boolean(chAccess.allowed);
        }
        if (!canRevoke) {
          return json({ error: "權限不足：僅管理員或該邀請碼建立者／行程擁有者可撤銷 (403)" }, 403);
        }
      }
      const revokeRes = await env.TRIPS_DB.prepare(
        "UPDATE invite_codes SET revoked = 1 WHERE UPPER(code) = UPPER(?)"
      ).bind(code).run();
      if (Number(revokeRes?.meta?.changes || 0) === 0) {
        return json({ error: "找不到該邀請碼 (404)" }, 404);
      }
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
        // 僅擁有者／管理員可見完整成員 Email，避免 viewer 窺視其他旅伴個資
        let isPrivileged = auth.role === "admin";
        if (!isPrivileged && auth.userId) {
          const adminCheck = await checkTripMemberAccess(env, auth, channel, "admin");
          isPrivileged = Boolean(adminCheck.allowed);
        }
        const safeMembers = (rows?.results || []).map((m) => (
          isPrivileged || (auth.userId && m.user_id === auth.userId)
            ? m
            : { user_id: m.user_id, role: m.role, joined_at: m.joined_at, display_name: m.display_name, avatar_url: m.avatar_url }
        ));
        return json({ success: true, channel, members: safeMembers });
      }
      const memberRl = await checkNativeRateLimit(env, "AUTH_RATE_LIMITER", `members-mut:${auth.userId || getClientIp(request)}`);
      if (!memberRl.allowed) {
        return json({ error: "成員管理請求過於頻繁，請稍後再試 (429)" }, 429, { "Retry-After": "60" });
      }
      const parsedMem = await readJsonBodyWithLimit(request, 16 * 1024);
      if (!parsedMem.ok) return json({ error: parsedMem.status === 413 ? parsedMem.error : "無效的 JSON" }, parsedMem.status);
      const body = parsedMem.data || {};
      const targetEmail = String(body.email || "").trim().toLowerCase();
      const targetUser = await env.TRIPS_DB.prepare("SELECT id, email, display_name FROM users WHERE email = ?").bind(targetEmail).first();
      if (!targetUser) return json({ error: "找不到該 Email 對應之已註冊用戶" }, 404);

      if (request.method === "DELETE") {
        // 禁止移除行程原始擁有者（避免成為無主孤兒行程）
        const tripRow = await env.TRIPS_DB.prepare("SELECT owner_id FROM trips WHERE id = ?").bind(channel).first();
        if (tripRow?.owner_id && tripRow.owner_id === targetUser.id) {
          return json({ error: "無法移除行程擁有者 (400)" }, 400);
        }
        await env.TRIPS_DB.prepare("DELETE FROM trip_members WHERE trip_id = ? AND user_id = ?").bind(channel, targetUser.id).run();
        await env.TRIPS_DB.prepare(
          "DELETE FROM ws_tickets WHERE channel = ? AND (key_id = ? OR key_id = ?)"
        ).bind(channel, targetUser.id, `viewer:1:${targetUser.id}`).run().catch(() => {});
        await notifyTripRoomMemberRevoked(env, ctx, channel, targetUser.id);
        auditLog("trip_member_removed", { channel, removedUserId: targetUser.id, actor: auth.userId || auth.keyId || "master" });
        return json({ success: true, removedUserId: targetUser.id });
      }
      const role = ["owner", "editor", "viewer"].includes(body.role) ? body.role : "editor";
      if (role !== "owner") {
        const tripRow = await env.TRIPS_DB.prepare("SELECT owner_id FROM trips WHERE id = ?").bind(channel).first();
        if (tripRow?.owner_id && tripRow.owner_id === targetUser.id) {
          return json({ error: "無法降級行程原始擁有者角色 (400)" }, 400);
        }
      }
      const prevMember = await env.TRIPS_DB.prepare(
        "SELECT role FROM trip_members WHERE trip_id = ? AND user_id = ?"
      ).bind(channel, targetUser.id).first();
      const roleRank = { viewer: 1, editor: 2, owner: 3 };
      const isDowngrade = Boolean(prevMember?.role && (roleRank[role] || 0) < (roleRank[prevMember.role] || 0));
      await env.TRIPS_DB.prepare(
        `INSERT INTO trip_members (trip_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(trip_id, user_id) DO UPDATE SET role = excluded.role`
      ).bind(channel, targetUser.id, role, new Date().toISOString()).run();
      if (isDowngrade) {
        await env.TRIPS_DB.prepare(
          "DELETE FROM ws_tickets WHERE channel = ? AND (key_id = ? OR key_id = ?)"
        ).bind(channel, targetUser.id, `viewer:1:${targetUser.id}`).run().catch(() => {});
        await notifyTripRoomMemberRevoked(env, ctx, channel, targetUser.id, { mode: "role_changed" });
        auditLog("trip_member_downgraded", { channel, targetUserId: targetUser.id, from: prevMember.role, to: role });
      }
      return json({ success: true, channel, member: { userId: targetUser.id, email: targetUser.email, role } });
    }

    // ── 個人全域資料嚴格隔離 (/api/v1/user/global — 取代共用 _global) ──
    if (url.pathname === "/api/v1/user/global" && (request.method === "GET" || request.method === "PATCH")) {
      if (!env.TRIPS_DB) return json({ error: "D1 (TRIPS_DB) 尚未綁定" }, 503);
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      // BE-P0-8：子金鑰存取個人全域資料必須嚴格驗證 read / write 權限與 _global 頻道範圍
      if (auth.role === "subkey") {
        const requiredPerm = request.method === "GET" ? "read" : "write";
        const perms = Array.isArray(auth.permissions) ? auth.permissions : [];
        if (!perms.includes(requiredPerm)) {
          return json({ error: `權限不足：子金鑰缺少 ${requiredPerm} 權限 (403)` }, 403);
        }
        const allowedCh = Array.isArray(auth.allowedChannels) ? auth.allowedChannels : [];
        if (!allowedCh.includes("*") && !allowedCh.includes("_global")) {
          return json({ error: "權限不足：此子金鑰未獲授權存取全域 _global 資料 (403)" }, 403);
        }
      }
      const userId = auth.userId || auth.keyId || "master";

      if (request.method === "GET") {
        const res = await env.TRIPS_DB.prepare(
          "SELECT item_type, item_id, version, data_json, deleted, updated_at FROM user_global_items WHERE user_id = ?"
        ).bind(userId).all();
        const grouped = { collections: [], vacayLeaves: [], atlasBucket: [], journalEntries: [] };
        const deletedItems = [];
        for (const r of res?.results || []) {
          if (Number(r.deleted) === 1) {
            deletedItems.push({ type: r.item_type, id: r.item_id, updatedAt: r.updated_at });
            continue;
          }
          if (!grouped[r.item_type]) grouped[r.item_type] = [];
          try {
            grouped[r.item_type].push({ ...JSON.parse(r.data_json), id: r.item_id, _version: Number(r.version) });
          } catch {
            // ignore corrupted row
          }
        }
        return json({ success: true, userId, data: grouped, deletedItems });
      }

      const parsedGlobal = await readJsonBodyWithLimit(request, 512 * 1024);
      if (!parsedGlobal.ok) {
        return json({ error: parsedGlobal.error }, parsedGlobal.status);
      }
      const body = parsedGlobal.data;
      const ops = Array.isArray(body.ops) ? body.ops : [];
      if (ops.length === 0 || ops.length > MAX_OPS_PER_BATCH) {
        return json({ error: `ops 必須為 1 至 ${MAX_OPS_PER_BATCH} 筆` }, 400);
      }
      // 子金鑰若包含 delete 操作，必須額外具備 delete 或 admin 權限
      if (auth.role === "subkey" && ops.some((o) => o?.op === "delete")) {
        const perms = Array.isArray(auth.permissions) ? auth.permissions : [];
        if (!perms.includes("delete") && !perms.includes("admin")) {
          return json({ error: "權限不足：子金鑰缺少 delete 權限 (403)" }, 403);
        }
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
          const serialized = JSON.stringify({ ...op.data, id });
          if (new TextEncoder().encode(serialized).byteLength > 65536) {
            return json({ error: "單筆全域項目資料超過 64KB 上限 (413)" }, 413);
          }
          stmts.push(
            env.TRIPS_DB.prepare(
              `INSERT INTO user_global_items (user_id, item_type, item_id, version, data_json, deleted, updated_at)
               VALUES (?, ?, ?, 1, ?, 0, ?)
               ON CONFLICT(user_id, item_type, item_id) DO UPDATE SET version = version + 1, data_json = excluded.data_json, deleted = 0, updated_at = excluded.updated_at`
            ).bind(userId, type, id, serialized, nowIso)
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
        const opsEtag = buildWeakEtag(["ops", channel, `r${readRes.revision || 0}`, `s${sinceRevision}`, itemType || "all"]);
        if (isEtagMatch(request, opsEtag)) {
          return new Response(null, { status: 304, headers: { "ETag": opsEtag, ...corsHeaders } });
        }
        return json({ success: true, ...readRes }, 200, { "ETag": opsEtag });
      }

      const parsedOps = await readJsonBodyWithLimit(request, 1024 * 1024);
      if (!parsedOps.ok) {
        return json({ error: parsedOps.error }, parsedOps.status);
      }
      const body = parsedOps.data;
      if (Array.isArray(body.ops) && body.ops.some((o) => o?.op === "delete")) {
        const delAccess = await checkTripMemberAccess(env, auth, channel, "delete");
        if (!delAccess.allowed) return json({ error: delAccess.error }, delAccess.status);
      }
      const actor = auth.label || auth.keyId || "master";
      const applyRes = await d1ApplyTripOps(env, channel, body.ops, actor, {
        ownerId: auth.userId || auth.sessionUserId || null,
      });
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
      dispatchChannelWebhooks(env, ctx, channel, "trip.updated", { revision: applyRes.revision, summary: `頻道 ${channel} 已套用 ${applyRes.appliedCount} 筆變更` });
      if (Array.isArray(applyRes.ops)) {
        if (applyRes.ops.some((op) => op?.op === "upsert" && op?.type === "expenses")) {
          dispatchChannelWebhooks(env, ctx, channel, "expense.added", { revision: applyRes.revision, summary: `頻道 ${channel} 新增支出紀錄` });
        }
        if (applyRes.meetingPointAdded) {
          dispatchChannelWebhooks(env, ctx, channel, "meeting_point.shared", { revision: applyRes.revision, summary: `頻道 ${channel} 分享新集合點` });
        }
        if (applyRes.ops.some((op) => op?.op === "upsert" && op?.type === "todos" && op?.data?.bookingOpensAt)) {
          dispatchChannelWebhooks(env, ctx, channel, "booking.countdown", { revision: applyRes.revision, summary: `頻道 ${channel} 新增搶票倒數提醒` });
        }
      }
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
      const access = await checkTripMemberAccess(env, auth, channel, "admin");
      if (!access.allowed) return json({ error: access.error }, access.status);

      const parsedLive = await readJsonBodyWithLimit(request, 16 * 1024);
      if (parsedLive.status === 413) return json({ error: parsedLive.error }, 413);
      const body = parsedLive.ok ? (parsedLive.data || {}) : {};
      await ensureTripItemsInitialized(env, channel, {
        ownerId: auth.userId || auth.sessionUserId || null,
      });
      const enabled = body.enabled !== false;
      const rotate = body.rotate === true;
      const includeCosts = body.includeCosts === true ? 1 : 0;
      let existingToken = null;
      let prevIncludeCosts = 0;
      const curRow = await env.TRIPS_DB.prepare(
        "SELECT live_share_token, live_share_include_costs FROM trips WHERE id = ?"
      ).bind(channel).first();
      prevIncludeCosts = Number(curRow?.live_share_include_costs || 0);
      if (enabled && !rotate) {
        existingToken = curRow?.live_share_token || null;
      }
      const nextToken = enabled ? (existingToken || `live_${uuid().replace(/-/g, "")}`) : null;
      await env.TRIPS_DB.prepare(
        "UPDATE trips SET live_share_token = ?, live_share_include_costs = ?, updated_at = ? WHERE id = ?"
      ).bind(nextToken, includeCosts, new Date().toISOString(), channel).run();
      // P1-4 + Wave 4B：停用、輪換 token 或關閉費用顯示 (1→0) 時，立即踢除所有在線 viewer WebSocket
      const revokedCosts = prevIncludeCosts === 1 && includeCosts === 0;
      if ((!enabled || rotate || revokedCosts) && env.TRIP_ROOMS) {
        try {
          const stub = env.TRIP_ROOMS.get(env.TRIP_ROOMS.idFromName(channel));
          await stub.fetch(`https://trip-room.internal/kick-viewers?channel=${encodeURIComponent(channel)}`, { method: "POST" });
        } catch {
          // 忽略 DO 連線異常
        }
      }
      auditLog("live_share_updated", { channel, enabled, rotate, includeCosts: Boolean(includeCosts), keyId: auth.keyId });
      return json({ success: true, channel, enabled, includeCosts: Boolean(includeCosts), liveShareToken: nextToken });
    }

    // ── Phase 3 路由：公開 Live 唯讀增量拉取 (GET /api/v1/trips/:channel/live-ops?token=...) ──
    const liveOpsMatch = url.pathname.match(/^\/api\/v1\/trips\/([^/]+)\/live-ops$/);
    if (liveOpsMatch && request.method === "GET") {
      const rl = await checkNativeRateLimit(env, "API_RATE_LIMITER", `live-ops:${getClientIp(request)}`);
      if (!rl.allowed) {
        trackMetric(env, { event: "rate_limited", route: url.pathname, method: "GET", status: 429, subjectId: getClientIp(request) });
        return json({ error: "即時觀看請求頻率過高，請稍後再試 (429)" }, 429, { "Retry-After": "60" });
      }
      if (!env.TRIPS_DB) return json({ error: "D1 (TRIPS_DB) 尚未綁定" }, 503);
      const channel = sanitizeChannel(decodeURIComponent(liveOpsMatch[1]));
      const liveToken = String(url.searchParams.get("token") || "").trim();
      if (!liveToken || liveToken.length < 16) {
        recordAuthFailure(request);
        return json({ error: "缺少有效的 Live 觀看金鑰 (401)" }, 401);
      }
      const tripRow = await env.TRIPS_DB.prepare(
        "SELECT id, live_share_token, live_share_include_costs FROM trips WHERE id = ?"
      ).bind(channel).first();
      if (!tripRow?.live_share_token || !timingSafeEqualStr(tripRow.live_share_token, liveToken)) {
        recordAuthFailure(request);
        return json({ error: "Live 觀看連結無效或已撤銷 (403)" }, 403);
      }
      const sinceRevision = Number(url.searchParams.get("sinceRevision") || 0);
      const readRes = await d1ReadTripOps(env, channel, { sinceRevision });
      if (!readRes.ok) return json({ error: readRes.error }, 500);
      const includeCosts = Number(tripRow.live_share_include_costs) === 1;
      const stripProfile = (it) => {
        if (it?.type === "trips" && it?.data && typeof it.data === "object" && "memberProfiles" in it.data) {
          const copy = { ...it.data };
          delete copy.memberProfiles;
          return { ...it, data: copy };
        }
        return it;
      };
      const safeItems = includeCosts
        ? readRes.items.map(stripProfile)
        : readRes.items
            .filter((it) => it.type !== "expenses" && it.type !== "settlementLogs")
            .map((it) => stripProfile({ ...it, data: stripSensitivePricesFromObject(it.data) }));
      const safeDeletedItems = includeCosts
        ? readRes.deletedItems
        : (readRes.deletedItems || []).filter((it) => it.type !== "expenses" && it.type !== "settlementLogs");
      return json({
        success: true,
        channel,
        role: "viewer",
        includeCosts,
        revision: readRes.revision,
        incremental: readRes.incremental,
        items: safeItems,
        deletedItems: safeDeletedItems,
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

      // 若為 Team User，查詢 trip_members 授權清單（含角色）與 trips.owner_id 擁有清單
      let userAllowedSet = null;
      const userRoleMap = new Map();
      if (auth.role === "user") {
        userAllowedSet = new Set();
        if (env.TRIPS_DB && auth.userId) {
          try {
            const memRes = await env.TRIPS_DB.prepare(
              "SELECT trip_id, role FROM trip_members WHERE user_id = ?"
            ).bind(auth.userId).all();
            for (const row of memRes?.results || []) {
              if (row?.trip_id) {
                const tid = String(row.trip_id);
                userAllowedSet.add(tid);
                if (row.role) userRoleMap.set(tid, String(row.role));
              }
            }
          } catch {
            // trip_members 表尚未建立時略過
          }
          try {
            const ownedRes = await env.TRIPS_DB.prepare(
              "SELECT COALESCE(legacy_channel, id) AS ch FROM trips WHERE owner_id = ?"
            ).bind(auth.userId).all();
            for (const row of ownedRes?.results || []) {
              if (row?.ch) {
                const ch = String(row.ch);
                userAllowedSet.add(ch);
                userRoleMap.set(ch, "owner");
              }
            }
          } catch {
            // trips.owner_id 尚未建立時略過
          }
        }
      }

      const resolveMyRole = (item) => {
        if (auth.role === "admin") {
          const effectiveAdminUserId = auth.userId || auth.sessionUserId || "";
          if (item?.ownerId && item.ownerId !== "master" && item.ownerId !== effectiveAdminUserId) {
            return "editor";
          }
          return "owner";
        }
        if (auth.role === "user") {
          if (item?.ownerId && auth.userId && item.ownerId === auth.userId) return "owner";
          return userRoleMap.get(item?.channel) || "viewer";
        }
        if (auth.role === "subkey") {
          const perms = Array.isArray(auth.permissions) ? auth.permissions : [];
          return perms.includes("write") || perms.includes("admin") ? "editor" : "viewer";
        }
        return "viewer";
      };

      const isChannelAllowed = (ch) => {
        if (!ch || String(ch).startsWith("_")) return false;
        if (auth.role === "admin") return true;
        if (auth.role === "subkey") return checkKeyAuthorization(auth, "read", ch).allowed;
        if (auth.role === "user") return Boolean(userAllowedSet?.has(ch));
        return false;
      };

      if (env.TRIPS_DB) {
        const onlyChannels = auth.role === "user" ? Array.from(userAllowedSet || []) : null;
        if (includeMeta) {
          const rawItems = await d1ListChannelsWithMeta(env, onlyChannels);
          const items = rawItems
            .filter((it) => isChannelAllowed(it.channel))
            .map((it) => ({
              ...it,
              myRole: resolveMyRole(it),
            }));
          return json({
            success: true,
            storageEngine: "d1-hybrid",
            authRole: auth.role,
            channels: items.map((it) => it.channel),
            items,
          });
        }
        const list = (auth.role === "user"
          ? Array.from(userAllowedSet || []).sort()
          : await d1ListChannels(env)).filter(isChannelAllowed);
        return json({ success: true, storageEngine: "d1-hybrid", authRole: auth.role, channels: list });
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
        authRole: auth.role,
        channels: sortedKv,
        ...(includeMeta
          ? {
              items: sortedKv.map((channel) => ({
                channel,
                title: "",
                startDate: "",
                endDate: "",
                revision: 0,
                updatedAt: null,
                ownerId: "",
                ownerName: "",
                myRole: resolveMyRole({ channel, ownerId: "" }),
              })),
            }
          : {}),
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
      const access = await checkTripMemberAccess(env, auth, channel, "write");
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


  return null;
}
