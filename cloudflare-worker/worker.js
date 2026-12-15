/**
 * Cloudflare Worker Entrypoint (Light Trip Plan v0.5.1 Beta)
 * 模組化分層架構：
 * - ./lib/*    共用工具、認證與 RBAC、D1 儲存層、R2/AI、推播與 Durable Object / Workflow
 * - ./routes/* 依領域切分之 HTTP 路由模組與 Cron / Email 處理器
 */

import { handleMcpRpc } from "./lib/mcpHandler.js";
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
} from "./lib/sharedUtils.js";
import { buildOpenApiSpec } from "./lib/openapiSpec.js";
import {
  replayChannelInbox,
  d1ReadChannel,
  d1WriteChannel,
  d1DeleteItem,
  d1ListChannels,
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
        listChannelsWithMeta: async () => (env.TRIPS_DB ? d1ListChannelsWithMeta(env) : []),
        readChannel: async (ch) => {
          if (env.TRIPS_DB) return d1ReadChannel(env, ch);
          return replayChannelInbox(env.SHARED_TRIPS, ch);
        },
        writeChannel: async (ch, payload) => {
          const updatedAt = new Date().toISOString();
          const actor = `mcp:${auth.label || auth.keyId}`;
          if (env.TRIPS_DB) {
            const res = await d1WriteChannel(env, {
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
            if (Array.isArray(res.appliedOps) && res.appliedOps.length > 0 && res.appliedOps.length <= 50) {
              await notifyTripRoomOps(env, ctx, ch, res.nextRevision, res.appliedOps, actor);
            } else {
              await notifyTripRoomRevision(env, ctx, ch, res.nextRevision, actor);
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


    const routeCtx = { request, env, ctx, url, corsHeaders, json, apiType, rawFlightNo };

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

    return handleIngestAndKeysRoutes(routeCtx);
  },

  async scheduled(event, env, ctx) {
    return handleScheduled(event, env, ctx);
  },

  async email(message, env, ctx) {
    return handleEmail(message, env, ctx);
  },
};
