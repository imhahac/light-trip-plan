/**
 * ingestAndKeysRoutes.js
 * 匯出 (ICS/GPX/CSV/JSON)、子金鑰管理 (/keys)、整包與單筆寫入 (/ingest)、/share、短網址還原與航班 API 代理
 */

import { checkTripMemberAccess } from "../lib/authGuard.js";
import { dispatchChannelWebhooks } from "../lib/webhookService.js";
import {
  uuid,
  nextMonotonicInboxKey,
  MAX_PAYLOAD_BYTES,
  API_KV_TTL_SECONDS,
  UPSTREAM_TIMEOUT_MS,
  MAX_REDIRECT_HOPS,
  auditLog,
  validateSafePublicUrl,
  fetchWithTimeout,
  ALLOWED_ITEM_TYPES,
  getClientIp,
  recordAuthFailure,
  summarizeIngestPayload,
  filterIngestPayload,
  timingSafeEqualStr,
  sha256Hex,
  generateSubKeyToken,
  maskToken,
  hasApiStorage,
  sanitizeChannel,
  readJsonBodyWithLimit,
  mergeIngestPayload,
  verifyTurnstileToken,
  checkNativeRateLimit,
  buildWeakEtag,
  isEtagMatch,
} from "../lib/sharedUtils.js";
import {
  buildCsvExport,
  buildGpxExport,
  buildIcsExport,
} from "../lib/openapiSpec.js";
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
} from "../lib/d1Storage.js";
import {
  authenticateApiRequest,
  extractAuthToken,
  extractCookie,
} from "../lib/auth.js";
import { notifyTripRoomRevision, notifyTripRoomOps } from "../lib/notifyAndDurable.js";

export async function handleIngestAndKeysRoutes({ request, env, ctx, url, corsHeaders, json, apiType, rawFlightNo }) {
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
      const exportEtag = buildWeakEtag(["export", channel, `r${replayed.revision || 0}`, format]);
      if (isEtagMatch(request, exportEtag)) {
        return new Response(null, { status: 304, headers: { "ETag": exportEtag, ...corsHeaders } });
      }

      if (format === "csv") {
        return new Response(buildCsvExport(payload), {
          status: 200,
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="${channel}-expenses.csv"`,
            "ETag": exportEtag,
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
            "ETag": exportEtag,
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
            "ETag": exportEtag,
            ...corsHeaders,
          },
        });
      }
      return new Response(JSON.stringify(payload, null, 2), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": `attachment; filename="${channel}.json"`,
          "ETag": exportEtag,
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
        if (auth.status === 401) recordAuthFailure(request);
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
        const parsedKey = await readJsonBodyWithLimit(request, 32 * 1024);
        if (!parsedKey.ok) {
          return json({ error: parsedKey.status === 413 ? parsedKey.error : "無效的 JSON 請求內容" }, parsedKey.status);
        }
        const body = parsedKey.data || {};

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
          const parsedDel = await readJsonBodyWithLimit(request, 16 * 1024);
          keyId = parsedDel.ok ? (parsedDel.data?.id || "") : "";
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
        const summaryOnly = url.searchParams.get("summaryOnly") === "true";
        const typeParam = (url.searchParams.get("type") || "").trim();
        const dateParam = (url.searchParams.get("date") || "").trim();
        const ingestEtag = buildWeakEtag([
          "ingest",
          channel,
          `r${currentRevision}`,
          summaryOnly ? "sum" : "full",
          typeParam || "all",
          dateParam || "any",
          `s${sinceRevision}`,
        ]);

        if (isEtagMatch(request, ingestEtag)) {
          return new Response(null, { status: 304, headers: { "ETag": ingestEtag, ...corsHeaders } });
        }

        if (sinceRevision >= currentRevision) {
          return json({
            success: true,
            channel,
            revision: currentRevision,
            updatedAt: replayed.updatedAt,
            snapshotId: replayed.snapshotId,
            hasUpdate: false,
          }, 200, { "ETag": ingestEtag });
        }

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
          }, 200, { "ETag": ingestEtag });
        }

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
        }, 200, { "ETag": ingestEtag });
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
          const actor = auth.label || auth.keyId || "ingest";
          let d1Res;
          try {
            d1Res = await d1WriteChannel(env, {
              channel,
              normalizedInput,
              mode,
              idempotencyKey,
              snapshotId,
              updatedAt,
              baseRevision,
              actor,
              ownerId: auth.userId || auth.sessionUserId || null,
            });
          } catch (writeErr) {
            if (writeErr?.status === 413) {
              return json({ error: writeErr.message || "Payload Too Large (413)" }, 413);
            }
            throw writeErr;
          }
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

          if (Array.isArray(d1Res.appliedOps) && d1Res.appliedOps.length > 0 && d1Res.appliedOps.length <= 50) {
            await notifyTripRoomOps(env, ctx, channel, d1Res.nextRevision, d1Res.appliedOps, actor);
          } else {
            await notifyTripRoomRevision(env, ctx, channel, d1Res.nextRevision, actor);
          }
          dispatchChannelWebhooks(env, ctx, channel, "trip.updated", { revision: d1Res.nextRevision, summary: `頻道 ${channel} 已更新 (v${d1Res.nextRevision})` });
          if (normalizedInput?.expense || (Array.isArray(normalizedInput?.expenses) && normalizedInput.expenses.length > 0)) {
            dispatchChannelWebhooks(env, ctx, channel, "expense.added", { revision: d1Res.nextRevision, summary: `頻道 ${channel} 新增支出紀錄` });
          }
          if (d1Res.meetingPointAdded) {
            dispatchChannelWebhooks(env, ctx, channel, "meeting_point.shared", { revision: d1Res.nextRevision, summary: `頻道 ${channel} 分享新集合點` });
          }
          if (normalizedInput?.todo?.bookingOpensAt || (Array.isArray(normalizedInput?.todos) && normalizedInput.todos.some((td) => td?.bookingOpensAt))) {
            dispatchChannelWebhooks(env, ctx, channel, "booking.countdown", { revision: d1Res.nextRevision, summary: `頻道 ${channel} 新增搶票倒數提醒` });
          }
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
            const actor = auth.label || auth.keyId || "ingest_delete";
            const d1Del = await d1DeleteItem(env, { channel, targetType, targetId, deletedAt, actor });
            if (d1Del.conflict) {
              return json({ error: "併發衝突 (409 Conflict)：頻道版本已更新，請重試單筆刪除" }, 409);
            }
            auditLog("ingest_item_deleted", { storageEngine: "d1-hybrid", channel, targetType, targetId, revision: d1Del.revision, keyId: auth.keyId });
            if (Array.isArray(d1Del.appliedOps) && d1Del.appliedOps.length > 0) {
              await notifyTripRoomOps(env, ctx, channel, d1Del.revision, d1Del.appliedOps, actor);
            } else {
              await notifyTripRoomRevision(env, ctx, channel, d1Del.revision, actor);
            }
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

      // BE-P0-6：強制邊緣限流保護 KV 寫入配額
      const shareRl = await checkNativeRateLimit(env, "API_RATE_LIMITER", `share:${getClientIp(request)}`);
      if (!shareRl.allowed) {
        return json({ error: "分享建立過於頻繁，請於 1 分鐘後再試 (429)" }, 429, { "Retry-After": "60" });
      }

      // 1. 驗證 Authorization（支援 SHARE_SECRET_TOKEN、Master/Sub-Key 或登入 Cookie）
      let hasValidToken = false;
      const rawToken = extractAuthToken(request);
      if (env.SHARE_SECRET_TOKEN && rawToken && timingSafeEqualStr(rawToken, env.SHARE_SECRET_TOKEN)) {
        hasValidToken = true;
      } else if (rawToken || extractCookie(request, "ltp_session")) {
        const maybeAuth = await authenticateApiRequest(request, env);
        if (maybeAuth.ok) {
          if (maybeAuth.role === "subkey") {
            const perms = Array.isArray(maybeAuth.permissions) ? maybeAuth.permissions : [];
            if (perms.includes("write")) hasValidToken = true;
          } else {
            hasValidToken = true;
          }
        }
      }
      if (env.SHARE_SECRET_TOKEN && !hasValidToken) {
        auditLog("share_auth_failed", { path: "/share" });
        return json({ error: "未授權存取：缺少有效的分享金鑰或登入憑證" }, 401);
      }
      if (!hasValidToken && !env.TURNSTILE_SECRET_KEY && env.ALLOW_ANONYMOUS_SHARE !== "true") {
        // BE-P0-6：未設定 Turnstile 且未帶有效認證憑證時 fail-closed，防範匿名 KV 寫入耗盡
        return json({ error: "未授權存取：請先登入或啟用 Turnstile 驗證後再建立分享快照 (401)" }, 401);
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
      const shareReadRl = await checkNativeRateLimit(env, "API_RATE_LIMITER", `share_get:${getClientIp(request)}`);
      if (!shareReadRl.allowed) {
        return json({ error: "讀取分享過於頻繁，請稍後再試 (429)" }, 429, { "Retry-After": "60" });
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

    // ── 功能一：短網址邊緣還原代理 (BE-P0-5：強制認證＋限流＋逐跳 SSRF 驗證) ──
    if (apiType === 'unshorten') {
      const proxyRl = await checkNativeRateLimit(env, "API_RATE_LIMITER", `unshorten:${getClientIp(request)}`);
      if (!proxyRl.allowed) {
        return json({ error: "短網址還原請求過於頻繁，請稍後再試 (429)" }, 429, { "Retry-After": "60" });
      }
      if (env.REQUIRE_PROXY_AUTH !== "false") {
        const unshortenAuth = await authenticateApiRequest(request, env);
        if (!unshortenAuth.ok) {
          auditLog("proxy_auth_failed", { apiType: "unshorten", status: unshortenAuth.status });
          return json({ error: unshortenAuth.error }, unshortenAuth.status);
        }
      }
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
            try { await resp.body?.cancel(); } catch { /* ignore */ }
            if (!location) {
              return respondUnshorten(check.url);
            }
            // 解析相對或絕對轉址目標，並於下一跳重新驗證 SSRF
            currentUrl = new URL(location, check.url).toString();
            continue;
          }
          try { await resp.body?.cancel(); } catch { /* ignore */ }
          return respondUnshorten(resp.url || check.url);
        }
        return json({ error: "轉址次數過多，已中止還原" }, 400);
      } catch (error) {
        auditLog("unshorten_error", { error: String(error?.message || error || "").slice(0, 200) });
        return json({ error: "短網址還原失敗，請稍後再試 (502)" }, 502);
      }
    }

    // ── CR-P2-5：非代理請求且為未知路徑直接回 404，不誤落入航班代理回 401/400 ──
    if (!apiType && url.pathname !== "/") {
      return json({ error: "Not Found" }, 404);
    }

    // ── 功能二：航班 API 代理 (BE-P0-5：預設 fail-closed 強制認證＋邊緣限流，防付費 API 成本炸彈) ──
    const flightRl = await checkNativeRateLimit(env, "API_RATE_LIMITER", `flight:${getClientIp(request)}`);
    if (!flightRl.allowed) {
      return json({ error: "航班查詢過於頻繁，請稍後再試 (429)" }, 429, { "Retry-After": "60" });
    }
    if (env.REQUIRE_PROXY_AUTH !== "false") {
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
      if (response.status === 200 && !data?.error && edgeCache && flightCacheKey) {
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
      auditLog("flight_proxy_error", { apiType, error: String(error?.message || error || "").slice(0, 200) });
      return json({ error: "航班查詢服務暫時無法回應，請稍後再試 (502)" }, 502);
    }
}
