/**
 * realtimeAndMediaRoutes.js
 * Realtime WebSocket Ticket / Upgrade / Viewer Ticket + R2 媒體上傳／簽名／讀取／刪除路由
 */

import { checkTripMemberAccess } from "../lib/authGuard.js";
import {
  uuid,
  auditLog,
  getClientIp,
  recordAuthFailure,
  timingSafeEqualStr,
  trackMetric,
  sanitizeChannel,
  checkNativeRateLimit,
  readJsonBodyWithLimit,
} from "../lib/sharedUtils.js";
import {
  authenticateApiRequest,
} from "../lib/auth.js";
import {
  MAX_MEDIA_BYTES,
  MEDIA_SIGN_TTL_SECONDS,
  ALLOWED_MEDIA_MIME,
  DEFAULT_MEDIA_QUOTA_BYTES,
  validateMediaMagicBytes,
  importHmacKey,
  hmacSha256HexWithKey,
  getMediaSigningSecrets,
  signMediaUrl,
  verifyMediaSignature,
} from "../lib/mediaAndAi.js";
import { WS_TICKET_TTL_MS } from "../lib/notifyAndDurable.js";

export async function handleRealtimeAndMediaRoutes({ request, env, url, corsHeaders, json }) {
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
      // BE-P0-7 + CR-P1-1：區分唯讀成員／唯讀子金鑰與可編輯成員，同時保留原始 userId 供精準撤銷踢除
      const isReadOnlySubkey = auth.role === "subkey" && !(Array.isArray(auth.permissions) && auth.permissions.includes("write"));
      const isMemberViewer = access.memberRole === "viewer" || isReadOnlySubkey;
      const rawKeyId = auth.userId || auth.keyId || "master";
      const keyId = isMemberViewer ? `viewer:1:${rawKeyId}` : rawKeyId;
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
      const rawTicketKeyId = String(ticketRow.key_id || "");
      const isViewer = rawTicketKeyId.startsWith("viewer:");
      const isLiveShare = rawTicketKeyId === "viewer:0" || rawTicketKeyId === "viewer:1";
      const resolvedUserId = rawTicketKeyId.startsWith("viewer:0:") || rawTicketKeyId.startsWith("viewer:1:")
        ? rawTicketKeyId.slice("viewer:0:".length)
        : (isLiveShare ? "" : rawTicketKeyId);
      const viewerIncludeCosts = rawTicketKeyId === "viewer:1" || rawTicketKeyId.startsWith("viewer:1:") ? "1" : "0";
      const id = env.TRIP_ROOMS.idFromName(channel);
      const stub = env.TRIP_ROOMS.get(id);
      const connectUrl = `https://trip-room.internal/connect?channel=${encodeURIComponent(channel)}&label=${encodeURIComponent(ticketRow.label || "member")}&keyId=${encodeURIComponent(ticketRow.key_id || "master")}&userId=${encodeURIComponent(resolvedUserId)}&role=${isViewer ? "viewer" : "editor"}&isLiveShare=${isLiveShare ? "1" : "0"}&includeCosts=${isViewer ? viewerIncludeCosts : "1"}`;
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
      const rl = await checkNativeRateLimit(env, "API_RATE_LIMITER", `viewer:${getClientIp(request)}`);
      if (!rl.allowed) {
        return json({ error: "請求過於頻繁，請稍後再試 (429)" }, 429, { "Retry-After": "60" });
      }
      const channel = sanitizeChannel(url.searchParams.get("channel"));
      const liveToken = String(url.searchParams.get("token") || "").trim();
      if (!liveToken || liveToken.length < 16) {
        recordAuthFailure(request);
        return json({ error: "缺少有效的 Live 觀看金鑰 (401)" }, 401);
      }
      const tripRow = await env.TRIPS_DB.prepare(
        "SELECT id, revision, live_share_token, live_share_include_costs FROM trips WHERE id = ?"
      ).bind(channel).first();
      if (!tripRow?.live_share_token || !timingSafeEqualStr(tripRow.live_share_token, liveToken)) {
        recordAuthFailure(request);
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

    // ── Phase CF-2 路由：列出頻道內 R2 媒體與附件清單 (GET /api/v1/media?channel=...) ──
    if (url.pathname === "/api/v1/media" && request.method === "GET") {
      if (!env.TRIPS_DB) {
        return json({ error: "D1 (TRIPS_DB) 尚未綁定" }, 503);
      }
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      const channel = sanitizeChannel(url.searchParams.get("channel"));
      const access = await checkTripMemberAccess(env, auth, channel, "read");
      if (!access.allowed) return json({ error: access.error }, access.status);

      let rows = [];
      try {
        const res = await env.TRIPS_DB.prepare(
          "SELECT id, channel, r2_key, content_type, size_bytes, created_at FROM media_files WHERE channel = ? ORDER BY created_at DESC LIMIT 100"
        ).bind(channel).all();
        rows = res?.results || [];
      } catch {
        rows = [];
      }

      const items = [];
      for (const row of rows) {
        const signed = await signMediaUrl(url.origin, row.id, env);
        const basename = String(row.r2_key || row.id).split("/").pop() || row.id;
        items.push({
          id: row.id,
          channel: row.channel,
          r2Key: row.r2_key,
          fileName: basename,
          contentType: row.content_type || "application/octet-stream",
          sizeBytes: Number(row.size_bytes || 0),
          createdAt: row.created_at || null,
          signedUrl: signed?.signedUrl || null,
          expiresAt: signed?.expiresAt || null,
        });
      }
      return json({ success: true, channel, items });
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

      const mediaRl = await checkNativeRateLimit(env, "API_RATE_LIMITER", `media:${auth.userId || auth.keyId || getClientIp(request)}`);
      if (!mediaRl.allowed) {
        return json({ error: "上傳請求過於頻繁，請稍後再試 (429)" }, 429, { "Retry-After": "60" });
      }
      // CR-P1-5：讀入 Body 前先檢核 Content-Length，杜絕超大請求導致 Worker OOM
      const declaredLen = Number(request.headers.get("Content-Length") || 0);
      if (Number.isFinite(declaredLen) && declaredLen > MAX_MEDIA_BYTES + 256 * 1024) {
        return json({ error: "檔案大小須介於 1 Byte 至 10 MB 之間 (413)" }, 413);
      }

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
          // 同步累加旅程擁有者（或上傳者）之 storage_used_bytes 配額
          try {
            const tripOwner = await env.TRIPS_DB.prepare(
              "SELECT owner_id FROM trips WHERE id = ? OR legacy_channel = ?"
            ).bind(channel, channel).first();
            const quotaUserId = tripOwner?.owner_id || auth.userId || null;
            if (quotaUserId && quotaUserId !== "master") {
              await env.TRIPS_DB.prepare(
                "UPDATE users SET storage_used_bytes = COALESCE(storage_used_bytes, 0) + ? WHERE id = ?"
              ).bind(bytes.byteLength, quotaUserId).run();
            }
          } catch {
            // 舊 schema 無 storage_used_bytes 時略過
          }
        } catch (dbErr) {
          const msg = String(dbErr?.message || "");
          // 若非「表不存在」而是實質寫入失敗，主動刪除 R2 物件防止產生孤兒檔 (TD-08)
          if (!msg.includes("no such table")) {
            await env.TRIP_MEDIA.delete(r2Key).catch(() => {});
            return json({ error: "媒體索引寫入失敗，請重試" }, 500);
          }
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
      const parsedSign = await readJsonBodyWithLimit(request, 64 * 1024);
      if (!parsedSign.ok) {
        return json({ error: parsedSign.status === 413 ? parsedSign.error : "無效的 JSON 請求內容" }, parsedSign.status);
      }
      const body = parsedSign.data || {};
      const rawIds = Array.isArray(body.ids) ? body.ids : [];
      const cleanIds = Array.from(new Set(
        rawIds.map((x) => String(x || "").trim()).filter((id) => /^[a-zA-Z0-9._-]{4,80}$/.test(id))
      )).slice(0, 50);

      const urls = {};
      if (cleanIds.length > 0) {
        // M1：與 verifyMediaSignature 共用 getMediaSigningSecrets，強制正式環境密鑰隔離
        const signingSecret = getMediaSigningSecrets(env)[0] || "";
        if (signingSecret) {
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
            const hmacKey = await importHmacKey(signingSecret);
            const exp = Math.floor(Date.now() / 1000) + MEDIA_SIGN_TTL_SECONDS;
            const expiresAt = new Date(exp * 1000).toISOString();
            const accessCache = new Map();
            for (const row of rows) {
              if (!row?.id || !row?.r2_key) continue;
              const rowCh = row.channel || "default";
              let access = accessCache.get(rowCh);
              if (!access) {
                access = await checkTripMemberAccess(env, auth, rowCh, "read");
                accessCache.set(rowCh, access);
              }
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
          row = await env.TRIPS_DB.prepare("SELECT channel, r2_key, size_bytes FROM media_files WHERE id = ?").bind(mediaId).first();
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
        const freed = Number(row.size_bytes || 0);
        if (freed > 0) {
          try {
            const tripOwner = await env.TRIPS_DB.prepare(
              "SELECT owner_id FROM trips WHERE id = ? OR legacy_channel = ?"
            ).bind(row.channel, row.channel).first();
            const quotaUserId = tripOwner?.owner_id || auth.userId || null;
            if (quotaUserId && quotaUserId !== "master") {
              await env.TRIPS_DB.prepare(
                "UPDATE users SET storage_used_bytes = MAX(0, COALESCE(storage_used_bytes, 0) - ?) WHERE id = ?"
              ).bind(freed, quotaUserId).run();
            }
          } catch {
            // 舊 schema 安全略過
          }
        }
      }
      auditLog("media_deleted", { id: mediaId, channel: row.channel, keyId: auth.keyId });
      return json({ success: true, deletedId: mediaId });
    }


  return null;
}
