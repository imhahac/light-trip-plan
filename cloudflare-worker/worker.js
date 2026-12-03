/**
 * Cloudflare Worker Entrypoint (Light Trip Plan v0.5.0 Beta)
 * 模組化架構：
 * - ./lib/sharedUtils.js      共用工具、CORS、SSRF 校驗、Rate Limiter、資料合併
 * - ./lib/authGuard.js        統一多租戶 RBAC 與 Sub-Key 權限守門員
 * - ./lib/auth.js             JWT Session、Google RS256、Magic Link、邀請碼與 API 認證
 * - ./lib/d1Storage.js        D1 Hybrid 儲存層與 trip_items 原子 CAS 引擎
 * - ./lib/mediaAndAi.js       R2 HMAC 媒體儲存、Workers AI Fallback、AI Search
 * - ./lib/notifyAndDurable.js 每日摘要推播、TripRoomDO、DailyDigestWorkflow
 * - ./lib/openapiSpec.js      OpenAPI 規格與 CSV/GPX/ICS 匯出
 * - ./lib/mcpHandler.js       Streamable HTTP MCP Server (JSON-RPC 2.0)
 * - ./lib/mimeParser.js       Email Workers MIME 解析與防偽路由
 */

import { parseRawEmail, resolveEmailTargetChannel } from "./lib/mimeParser.js";
import { handleMcpRpc } from "./lib/mcpHandler.js";
import { checkKeyAuthorization, checkTripMemberAccess } from "./lib/authGuard.js";
import {
  uuid,
  nextMonotonicInboxKey,
  MAX_PAYLOAD_BYTES,
  API_KV_TTL_SECONDS,
  UPSTREAM_TIMEOUT_MS,
  MAX_REDIRECT_HOPS,
  IDEM_TTL_MS,
  auditLog,
  resolveAllowedCorsOrigin,
  validateSafePublicUrl,
  fetchWithTimeout,
  ALLOWED_ITEM_TYPES,
  getClientIp,
  isAuthRateLimited,
  recordAuthFailure,
  escapeHtml,
  summarizeIngestPayload,
  filterIngestPayload,
  timingSafeEqualStr,
  sha256Hex,
  generateSubKeyToken,
  maskToken,
  hasApiStorage,
  getTaipeiDateStr,
  base64ToUint8Array,
  extractJsonObjectFromText,
  trackMetric,
  sanitizeChannel,
  mergeIngestPayload,
  verifyTurnstileToken,
  stripSensitivePricesFromObject,
  checkNativeRateLimit,
} from "./lib/sharedUtils.js";
import {
  buildCsvExport,
  buildGpxExport,
  buildIcsExport,
  buildOpenApiSpec,
} from "./lib/openapiSpec.js";
import {
  replayChannelInbox,
  loadSubKeysRegistry,
  saveSubKeysRegistry,
  d1ListSubKeys,
  d1CreateSubKey,
  d1RevokeSubKey,
  d1ReadChannel,
  d1WriteChannel,
  d1DeleteItem,
  d1ClearChannel,
  d1ListChannels,
  d1ListChannelsWithMeta,
  d1CompactCleanup,
  MAX_OPS_PER_BATCH,
  ensureTripItemsInitialized,
  d1ReadTripOps,
  d1ApplyTripOps,
} from "./lib/d1Storage.js";
import {
  MAGIC_LINK_TTL_MS,
  MAGIC_LINK_MAX_PER_15M,
  MAX_CRON_CHANNELS_PER_RUN,
  signUserJwt,
  buildSessionCookieHeader,
  verifyGoogleIdToken,
  upsertAuthUser,
  getMasterTokens,
  authenticateApiRequest,
  extractAuthToken,
} from "./lib/auth.js";
import {
  MAX_MEDIA_BYTES,
  MEDIA_SIGN_TTL_SECONDS,
  ALLOWED_MEDIA_MIME,
  DEFAULT_MEDIA_QUOTA_BYTES,
  validateMediaMagicBytes,
  importHmacKey,
  hmacSha256HexWithKey,
  signMediaUrl,
  verifyMediaSignature,
  resolveAiGatewayId,
  runWorkersAiWithFallback,
  consumeAiDailyQuota,
  searchChannelR2Docs,
} from "./lib/mediaAndAi.js";
import {
  buildDailyTripDigest,
  sendResendEmail,
  dispatchDailyNotifyForChannel,
  WS_TICKET_TTL_MS,
  notifyTripRoomOps,
  notifyTripRoomRevision,
  TripRoomDO,
  DailyDigestWorkflow,
} from "./lib/notifyAndDurable.js";

// 保留所有對外命名匯出（Wrangler DO / Workflows 與整合測試相容）
export {
  resolveAllowedCorsOrigin,
  validateSafePublicUrl,
  buildDailyTripDigest,
  mergeIngestPayload,
  TripRoomDO,
  DailyDigestWorkflow,
};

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
        checkKeyAuthorization: (authObj, perm, ch) => checkTripMemberAccess(env, authObj, ch, perm),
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
      const access = await checkTripMemberAccess(env, auth, channel, "read");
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
      const access = await checkTripMemberAccess(env, auth, channel, "write");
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
              const access = await checkTripMemberAccess(env, auth, row.channel || "default", "read");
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
        const access = await checkTripMemberAccess(env, bearerAuth, mediaChannel, "read");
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
      const access = await checkTripMemberAccess(env, auth, row.channel || "default", "delete");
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
      const access = await checkTripMemberAccess(env, auth, sanitizeChannel(url.searchParams.get("channel")), "write");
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
      const access = await checkTripMemberAccess(env, auth, channel, "write");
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

    // ── 路由 /api/v1/export — 直接匯出 ics / gpx / csv / json ─────────────────
    if (url.pathname === "/api/v1/export" && request.method === "GET") {
      if (!hasApiStorage(env)) return json({ error: "D1 (TRIPS_DB) 與 KV (SHARED_TRIPS) 皆未綁定" }, 500);
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      const channel = sanitizeChannel(url.searchParams.get("channel"));
      const access = await checkTripMemberAccess(env, auth, channel, "read");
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
        const access = await checkTripMemberAccess(env, auth, channel, "read");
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
        const access = await checkTripMemberAccess(env, auth, channel, "write");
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
        const access = await checkTripMemberAccess(env, auth, channel, "delete");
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

