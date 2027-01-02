/**
 * Cloudflare Worker Entrypoint (Light Trip Plan v0.5.1 Beta)
 * 模組化分層架構：
 * - ./lib/*    共用工具、認證與 RBAC、D1 儲存層、R2/AI、推播與 Durable Object / Workflow
 * - ./routes/* 依領域切分之 HTTP 路由模組與 Cron / Email 處理器
 */

import {
  handleMcpRpc,
  MCP_TOOLS,
  MCP_PROTOCOL_VERSION,
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
} from "./lib/mcpHandler.js";
import { checkTripMemberAccess } from "./lib/authGuard.js";
import {
  auditLog,
  resolveAllowedCorsOrigin,
  validateSafePublicUrl,
  ALLOWED_ITEM_TYPES,
  getClientIp,
  isAuthRateLimited,
  recordAuthFailure,
  summarizeIngestPayload,
  hasApiStorage,
  trackMetric,
  sanitizeChannel,
  mergeIngestPayload,
  checkNativeRateLimit,
  uuid,
  nextMonotonicInboxKey,
  API_KV_TTL_SECONDS,
  resolveRequestId,
  inferErrorCode,
  buildWeakEtag,
  isEtagMatch,
} from "./lib/sharedUtils.js";
import { buildOpenApiSpec } from "./lib/openapiSpec.js";
import {
  replayChannelInbox,
  d1ReadChannel,
  d1WriteChannel,
  d1DeleteItem,
  d1ListChannels,
  d1ListChannelsForUser,
  d1ListChannelsWithMeta,
} from "./lib/d1Storage.js";
import { authenticateApiRequest } from "./lib/auth.js";
import { resolveAiGatewayId, searchChannelR2Docs } from "./lib/mediaAndAi.js";
import {
  buildDailyTripDigest,
  notifyTripRoomRevision,
  notifyTripRoomOps,
  TripRoomDO,
  DailyDigestWorkflow,
} from "./lib/notifyAndDurable.js";
import { handleRealtimeAndMediaRoutes } from "./routes/realtimeAndMediaRoutes.js";
import { handleAiRoutes } from "./routes/aiRoutes.js";
import { handleCommunityAndWebhookRoutes } from "./routes/communityAndWebhookRoutes.js";
import { dispatchChannelWebhooks } from "./lib/webhookService.js";
import { handleAuthAndTripsRoutes } from "./routes/authAndTripsRoutes.js";
import { handleMapsProxyRoutes } from "./routes/mapsProxyRoutes.js";
import { handleRecapRoutes } from "./routes/recapRoutes.js";
import { handleIngestAndKeysRoutes } from "./routes/ingestAndKeysRoutes.js";
import { handleScheduled, handleEmail } from "./routes/cronAndEmailHandlers.js";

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
    const requestId = resolveRequestId(request);
    const requestOrigin = request.headers.get("Origin");
    const allowedOrigin = resolveAllowedCorsOrigin(requestOrigin, env);
    const apiType = url.searchParams.get("api");
    const rawFlightNo = url.searchParams.get("flight");

    // 嚴格 CORS 與 API 安全標頭控制（R-08 + P1-2：防點擊劫持、防 Referrer 洩漏 URL Token、強制 HSTS、請求追蹤）
    const corsHeaders = {
      "Access-Control-Allow-Origin": allowedOrigin,
      ...(allowedOrigin && allowedOrigin !== "*" && allowedOrigin !== "null" ? { "Access-Control-Allow-Credentials": "true" } : {}),
      "Vary": "Origin",
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-API-Key, X-Share-Token, X-Idempotency-Key, If-Match, If-None-Match, X-Request-Id, MCP-Protocol-Version, Mcp-Session-Id, CF-Turnstile-Response",
      "Access-Control-Expose-Headers": "ETag, X-Request-Id, Retry-After, MCP-Protocol-Version, X-API-Version",
      "X-Request-Id": requestId,
      "X-API-Version": "0.5.1",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      "Cache-Control": "no-store"
    };

    // CORS 預檢
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const json = (data, status = 200, extraHeaders = {}) => {
      let body = data;
      if (status >= 400 && data && typeof data === "object" && !Array.isArray(data) && !data.jsonrpc) {
        body = {
          ...data,
          code: data.code || inferErrorCode(status, data),
          requestId: data.requestId || requestId,
        };
      }
      return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json", ...corsHeaders, ...extraHeaders },
      });
    };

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
        version: "0.5.1",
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
        mcpProtocolVersions: MCP_SUPPORTED_PROTOCOL_VERSIONS,
        mcpToolsCount: MCP_TOOLS.length,
        mcpResourcesEnabled: true,
        mcpPromptsEnabled: true,
        openapiUrl: "/api/v1/openapi.json",
        turnstileEnabled: Boolean(env.TURNSTILE_SECRET_KEY),
        jwtSecretIsolated: Boolean(env.JWT_SECRET),
        emailIngestConfigured: Boolean(env.ALLOWED_EMAIL_SENDERS),
        cronEnabled: true,
        lineConfigured: Boolean(env.LINE_CHANNEL_ACCESS_TOKEN && env.LINE_USER_ID),
        resendConfigured: Boolean(env.RESEND_API_KEY && env.RESEND_FROM_EMAIL && env.NOTIFY_EMAIL_TO),
        googleMapsProxyConfigured: Boolean(env.GOOGLE_MAPS_SERVER_KEY),
        ts: new Date().toISOString(),
      });
    }

    if (url.pathname === "/api/v1/openapi.json" && request.method === "GET") {
      const openApiEtag = buildWeakEtag(["openapi", "0.5.1"]);
      const cacheHeaders = { "ETag": openApiEtag, "Cache-Control": "public, max-age=300" };
      if (isEtagMatch(request, openApiEtag)) {
        return new Response(null, { status: 304, headers: { ...corsHeaders, ...cacheHeaders } });
      }
      return json(buildOpenApiSpec(url.origin), 200, cacheHeaders);
    }

    // P2-2：Worker 頂層錯誤邊界 — 統一涵蓋 /mcp、/api/v1/whoami、/telemetry 與所有業務路由，附帶 CORS 標頭與 requestId
    try {
      // ── 認證失敗速率限制檢查（涵蓋 /api/v1/* 與 /mcp 保護端點） ─────────────────
      if ((url.pathname.startsWith("/api/v1/") || url.pathname === "/mcp") && isAuthRateLimited(request)) {
        auditLog("rate_limited", { path: url.pathname, method: request.method });
        return json(
          { error: "認證失敗次數過多，請稍後再試 (429 Too Many Requests)" },
          429,
          { "Retry-After": "60" }
        );
      }

      // ── T2-3 路由：輕量 MCP Server (Streamable HTTP JSON-RPC 2.0 · 2025-06-18 / 2025-03-26 / 2024-11-05) ───
      if (url.pathname === "/mcp" && (request.method === "GET" || request.method === "DELETE")) {
        return json(
          { error: `Method ${request.method} Not Allowed on /mcp (use POST Streamable HTTP)` },
          405,
          { "Allow": "POST, OPTIONS", "MCP-Protocol-Version": MCP_PROTOCOL_VERSION }
        );
      }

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

        // P1-14：先驗證速率限制與 Payload 大小上限 (512KB) 再解析 JSON，防範未限流大封包 DoS
        const mcpRlKey = auth.userId || auth.keyId || getClientIp(request);
        const mcpRl = await checkNativeRateLimit(env, "API_RATE_LIMITER", `mcp:${mcpRlKey}`);
        if (!mcpRl.allowed) {
          trackMetric(env, { event: "rate_limited", route: "/mcp", method: "POST", status: 429, subjectId: mcpRlKey });
          return json({ error: "MCP 請求頻率過高，請稍後再試 (429)" }, 429, { "Retry-After": "60" });
        }
        const mcpMaxBytes = 512 * 1024;
        const declaredLen = parseInt(request.headers.get("content-length") || "0", 10);
        if (declaredLen > mcpMaxBytes) {
          return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Payload Too Large (max 512KB)" } }, 413);
        }

        let rpcReq;
        try {
          const rawText = await request.text();
          if (new TextEncoder().encode(rawText).byteLength > mcpMaxBytes) {
            return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Payload Too Large (max 512KB)" } }, 413);
          }
          rpcReq = JSON.parse(rawText);
        } catch {
          return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: invalid JSON" } }, 400);
        }

        const helpers = {
          sanitizeChannel,
          checkKeyAuthorization: (authObj, perm, ch) => checkTripMemberAccess(env, authObj, ch, perm),
          allowedItemTypes: ALLOWED_ITEM_TYPES,
          summarizePayload: summarizeIngestPayload,
          listChannels: async () => {
            if (!env.TRIPS_DB) return [];
            // M2：非管理員一般用戶直接走單次租戶 SQL JOIN，避免全表掃描撞 Workers 50 子請求上限
            if (auth.role === "user" && auth.userId) {
              return d1ListChannelsForUser(env, auth.userId);
            }
            return d1ListChannels(env);
          },
          listChannelsWithMeta: async (onlyChannels = null) => (env.TRIPS_DB ? d1ListChannelsWithMeta(env, onlyChannels) : []),
          readChannel: async (ch) => {
            if (env.TRIPS_DB) return d1ReadChannel(env, ch);
            return replayChannelInbox(env.SHARED_TRIPS, ch);
          },
          writeChannel: async (ch, payload) => {
            const updatedAt = new Date().toISOString();
            const actor = `mcp:${auth.label || auth.keyId}`;
            if (env.TRIPS_DB) {
              let res = null;
              for (let attempt = 0; attempt < 3; attempt++) {
                res = await d1WriteChannel(env, {
                  channel: ch,
                  normalizedInput: payload,
                  mode: "merge",
                  idempotencyKey: null,
                  snapshotId: null,
                  updatedAt,
                  baseRevision: null,
                  actor,
                  ownerId: auth.userId || auth.sessionUserId || null,
                });
                if (!res?.conflict) break;
              }
              if (res?.conflict) {
                const conflictErr = new Error("資料寫入發生並發衝突，請重試 (409)");
                conflictErr.status = 409;
                throw conflictErr;
              }
              if (Array.isArray(res.appliedOps) && res.appliedOps.length > 0 && res.appliedOps.length <= 50) {
                await notifyTripRoomOps(env, ctx, ch, res.nextRevision, res.appliedOps, actor);
              } else {
                await notifyTripRoomRevision(env, ctx, ch, res.nextRevision, actor);
              }
              dispatchChannelWebhooks(env, ctx, ch, "trip.updated", { revision: res.nextRevision, summary: `MCP 更新頻道 ${ch} (v${res.nextRevision})` });
              if (payload?.expense || (Array.isArray(payload?.expenses) && payload.expenses.length > 0)) {
                dispatchChannelWebhooks(env, ctx, ch, "expense.added", { revision: res.nextRevision, summary: `MCP 於 ${ch} 新增支出` });
              }
              if (res.meetingPointAdded) {
                dispatchChannelWebhooks(env, ctx, ch, "meeting_point.shared", { revision: res.nextRevision, summary: `MCP 於 ${ch} 分享集合點` });
              }
              if (payload?.todo?.bookingOpensAt || (Array.isArray(payload?.todos) && payload.todos.some((td) => td?.bookingOpensAt))) {
                dispatchChannelWebhooks(env, ctx, ch, "booking.countdown", { revision: res.nextRevision, summary: `MCP 於 ${ch} 新增搶票倒數提醒` });
              }
              return { revision: res.nextRevision, summary: summarizeIngestPayload(res.mergedPayload || {}) };
            }
          const eventId = uuid();
          await env.SHARED_TRIPS.put(nextMonotonicInboxKey(ch, eventId), JSON.stringify({
            id: eventId, channel: ch, mode: "merge", createdAt: updatedAt, author: `mcp:${auth.keyId}`, payload,
          }), { expirationTtl: API_KV_TTL_SECONDS });
          const replayed = await replayChannelInbox(env.SHARED_TRIPS, ch);
          await notifyTripRoomRevision(env, ctx, ch, replayed.revision || 1, actor);
          return { revision: replayed.revision || 1, summary: summarizeIngestPayload(replayed.payload || {}) };
        },
        deleteItem: async (ch, targetType, targetId) => {
          const deletedAt = new Date().toISOString();
          const actor = `mcp:${auth.label || auth.keyId}`;
          if (env.TRIPS_DB) {
            const res = await d1DeleteItem(env, { channel: ch, targetType, targetId, deletedAt, actor });
            if (res?.conflict) {
              const err = new Error("刪除失敗或發生並發衝突 (409)");
              err.status = 409;
              throw err;
            }
            if (Array.isArray(res.appliedOps) && res.appliedOps.length > 0) {
              await notifyTripRoomOps(env, ctx, ch, res.revision, res.appliedOps, actor);
            } else {
              await notifyTripRoomRevision(env, ctx, ch, res.revision, actor);
            }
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

      const mcpOut = await handleMcpRpc(rpcReq, { auth, env, helpers });
      const incomingProto = String(request.headers.get("MCP-Protocol-Version") || "").trim();
      const negotiatedProto = mcpOut.protocolVersion
        || (MCP_SUPPORTED_PROTOCOL_VERSIONS.includes(incomingProto) ? incomingProto : MCP_PROTOCOL_VERSION);
      auditLog("mcp_rpc", { requestId, method: rpcReq?.method, tool: rpcReq?.params?.name || null, keyId: auth.keyId, status: mcpOut.status, protocolVersion: negotiatedProto });
      if (mcpOut.isNotification && mcpOut.body === null) {
        return new Response(null, { status: 202, headers: { ...corsHeaders, "MCP-Protocol-Version": negotiatedProto } });
      }
      return json(mcpOut.body, mcpOut.status, { "MCP-Protocol-Version": negotiatedProto });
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


    // ── Phase 3 SRE：前端錯誤遙測上報端點 (POST /api/v1/telemetry/client-error) ──
    if (url.pathname === "/api/v1/telemetry/client-error" && request.method === "POST") {
      const telRl = await checkNativeRateLimit(env, "API_RATE_LIMITER", `telemetry:${getClientIp(request)}`);
      if (!telRl.allowed) {
        return json({ error: "Too many error reports (429)" }, 429, { "Retry-After": "60" });
      }
      try {
        const contentLen = Number(request.headers.get("Content-Length") || 0);
        if (contentLen > 4096) {
          return json({ error: "Payload Too Large (max 4KB)" }, 413);
        }
        const raw = await request.text();
        if (new TextEncoder().encode(raw).length > 4096) {
          return json({ error: "Payload Too Large (max 4KB)" }, 413);
        }
        const body = JSON.parse(raw);
        auditLog("client_error_reported", {
          source: String(body?.source || "runtime").slice(0, 40),
          message: String(body?.message || "").slice(0, 300),
          path: String(body?.path || "/").slice(0, 120),
        });
        return json({ accepted: true }, 202);
      } catch {
        return json({ error: "Invalid JSON" }, 400);
      }
    }

    const routeCtx = { request, env, ctx, url, corsHeaders, json, apiType, rawFlightNo, requestId };

      const realtimeOrMediaRes = await handleRealtimeAndMediaRoutes(routeCtx);
      if (realtimeOrMediaRes) return realtimeOrMediaRes;

      const aiRes = await handleAiRoutes(routeCtx);
      if (aiRes) return aiRes;

      const authOrTripsRes = await handleAuthAndTripsRoutes(routeCtx);
      if (authOrTripsRes) return authOrTripsRes;

      const mapsProxyRes = await handleMapsProxyRoutes(routeCtx);
      if (mapsProxyRes) return mapsProxyRes;

      const recapRes = await handleRecapRoutes(routeCtx);
      if (recapRes) return recapRes;

      const communityRes = await handleCommunityAndWebhookRoutes(routeCtx);
      if (communityRes) return communityRes;

      return await handleIngestAndKeysRoutes(routeCtx);
    } catch (err) {
      const isUriErr = err instanceof URIError;
      auditLog("worker_unhandled_error", {
        requestId,
        path: url.pathname,
        method: request.method,
        errorName: err?.name || "Error",
        error: String(err?.message || err || "").slice(0, 200),
      });
      if (isUriErr) {
        return json({ error: "無效的網址編碼格式 (400 Bad Request)", code: "INVALID_URI_ENCODING", requestId }, 400);
      }
      return json({ error: "伺服器發生非預期錯誤，請稍後再試 (500)", code: "INTERNAL_ERROR", requestId }, 500);
    }
  },

  async scheduled(event, env, ctx) {
    return handleScheduled(event, env, ctx);
  },

  async email(message, env, ctx) {
    return handleEmail(message, env, ctx);
  },
};
