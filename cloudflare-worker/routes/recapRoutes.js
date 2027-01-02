/**
 * recapRoutes.js
 * ⭐4「互動式旅途回顧頁（?recap=）」嚴格白名單公開路由：
 * - POST   /api/v1/trips/:channel/recap          建立／更新白名單公開回顧連結（Owner/Admin 認證）
 * - DELETE /api/v1/trips/:channel/recap/:token   立即撤銷公開回顧連結（Owner/Admin 認證）
 * - GET    /api/v1/recap/:token                  公開唯讀取得清洗後回顧資料與動態續簽圖片 URL
 *
 * 安全護欄：
 * 1. A-01 IDOR 鎖定：建立與讀取時皆以 SQL 強制校驗 media_files.channel = ? AND content_type LIKE 'image/%'
 * 2. 硬拒所有 application/pdf、護照、財務費用、訂位確認號、memberProfiles 與 Email 個資
 * 3. 撤銷後立即回傳 410 Gone
 */

import { authenticateApiRequest } from "../lib/auth.js";
import { checkTripMemberAccess } from "../lib/authGuard.js";
import { d1ReadChannel } from "../lib/d1Storage.js";
import { signMediaUrl } from "../lib/mediaAndAi.js";
import {
  auditLog,
  checkNativeRateLimit,
  getClientIp,
  recordAuthFailure,
  sanitizeChannel,
  readJsonBodyWithLimit,
} from "../lib/sharedUtils.js";
import { isCancelledItem, parseOptionalDayIndex } from "../lib/sharedPure.js";

const initializedRecapDbs = new WeakSet();

async function ensureRecapTable(env) {
  if (!env?.TRIPS_DB || initializedRecapDbs.has(env.TRIPS_DB)) return;
  await env.TRIPS_DB.prepare(
    `CREATE TABLE IF NOT EXISTS trip_recap_links (
      token TEXT PRIMARY KEY,
      channel TEXT NOT NULL,
      owner_user_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      allowed_journal_ids TEXT NOT NULL DEFAULT '[]',
      allowed_media_ids TEXT NOT NULL DEFAULT '[]',
      show_flight_map INTEGER NOT NULL DEFAULT 1,
      show_place_timeline INTEGER NOT NULL DEFAULT 1,
      revoked INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`
  ).run();
  initializedRecapDbs.add(env.TRIPS_DB);
}

function generateRecapToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function safeParseIdList(raw, maxLen = 100) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const s = String(item || "").trim();
    if (!s || s.length > 120 || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= maxLen) break;
  }
  return out;
}

/**
 * A-01 IDOR 鎖定：僅允許屬於指定 channel 且為 image/* 的 media_files ID
 */
async function filterWhitelistedChannelImages(env, channel, candidateIds) {
  if (!env?.TRIPS_DB || !candidateIds.length) return [];
  const placeholders = candidateIds.map(() => "?").join(",");
  const res = await env.TRIPS_DB.prepare(
    `SELECT id, content_type FROM media_files
     WHERE channel = ? AND id IN (${placeholders}) AND LOWER(COALESCE(content_type, '')) LIKE 'image/%'`
  ).bind(channel, ...candidateIds).all();
  return (res?.results || []).map((r) => String(r.id));
}

const IATA_STOPWORDS = new Set(["NEW", "SAN", "LOS", "THE", "AND", "FOR", "AIR", "INT", "ONE", "WAY", "DAY", "EST", "UTC", "GMT"]);

function safeParseJsonArray(raw) {
  try {
    const parsed = JSON.parse(raw || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function extractIataCode(raw) {
  const s = String(raw || "").trim().toUpperCase();
  if (!s) return "";
  // 優先擷取括號內機場代碼，如 "New York (JFK)" -> "JFK"
  const paren = s.match(/\(([A-Z]{3})\)/);
  if (paren && !IATA_STOPWORDS.has(paren[1])) return paren[1];
  // 其次掃描單詞邊界 3 碼並排除英文常見詞（如 NEW / SAN / LOS）
  const matches = s.matchAll(/\b([A-Z]{3})\b/g);
  for (const m of matches) {
    if (!IATA_STOPWORDS.has(m[1])) return m[1];
  }
  return "";
}

export async function handleRecapRoutes({ request, env, url, json }) {
  const pathname = url.pathname;

  // ── 1. GET /api/v1/recap/:token (公開唯讀 + 動態續簽白名單圖片) ──────────
  const publicMatch = pathname.match(/^\/api\/v1\/recap\/([a-f0-9]{16,96})$/i);
  if (publicMatch && request.method === "GET") {
    const rl = await checkNativeRateLimit(env, "API_RATE_LIMITER", `recap:${getClientIp(request)}`);
    if (!rl.allowed) {
      return json({ error: "請求過於頻繁，請稍後再試 (429)" }, 429, { "Retry-After": "60" });
    }
    if (!env?.TRIPS_DB) {
      return json({ error: "伺服器未啟用 D1 儲存引擎，無法讀取回顧頁" }, 503);
    }
    await ensureRecapTable(env);
    const token = publicMatch[1];
    const link = await env.TRIPS_DB.prepare(
      "SELECT token, channel, title, allowed_journal_ids, allowed_media_ids, show_flight_map, show_place_timeline, revoked, created_at FROM trip_recap_links WHERE token = ?"
    ).bind(token).first();

    if (!link) {
      return json({ error: "找不到此旅途回顧連結" }, 404);
    }
    if (Number(link.revoked) === 1) {
      return json({ error: "此旅途回顧連結已被擁有者撤銷", revoked: true }, 410);
    }

    const allowedJournalIds = new Set(safeParseJsonArray(link.allowed_journal_ids));
    const requestedMediaIds = safeParseIdList(safeParseJsonArray(link.allowed_media_ids), 90);
    // 讀取時再次 SQL 雙重校驗 channel 歸屬與 image/* 類型（A-01）
    const verifiedImageIds = await filterWhitelistedChannelImages(env, link.channel, requestedMediaIds);
    const verifiedImageSet = new Set(verifiedImageIds);

    const signedMediaMap = {};
    for (const mid of verifiedImageIds) {
      // 縮短公開回顧圖片 HMAC 效期為 1 小時，降低撤銷後殘留暴露視窗
      const signed = await signMediaUrl(url.origin, mid, env, 3600);
      if (signed?.signedUrl) {
        signedMediaMap[mid] = signed.signedUrl;
      }
    }

    const channelData = await d1ReadChannel(env, link.channel);
    const payload = channelData?.payload || channelData?.data || {};
    const trip = payload.trip || {};

    // 清洗景點（優先讀取 SSOT payload.places，再相容舊版 payload.days[].places 並去重；嚴格剝離確認號、憑證綁定、成員）
    const rawDays = Array.isArray(payload.days) ? payload.days : [];
    const rawTopPlaces = Array.isArray(payload.places) ? payload.places : [];
    const publicPlaces = [];
    const parseWorkerCoordPair = (latVal, lngVal) => {
      if (latVal === null || latVal === undefined || lngVal === null || lngVal === undefined) return null;
      if (typeof latVal === "string" && latVal.trim() === "") return null;
      if (typeof lngVal === "string" && lngVal.trim() === "") return null;
      if (typeof latVal === "boolean" || typeof lngVal === "boolean") return null;
      const lat = Number(latVal);
      const lng = Number(lngVal);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
      if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
      if (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001) return null;
      return { lat, lng };
    };
    const seenPlaceIds = new Set();
    if (Number(link.show_place_timeline) === 1) {
      for (const p of rawTopPlaces) {
        if (!p?.name || isCancelledItem(p)) continue;
        const pid = String(p.id || "");
        if (pid) seenPlaceIds.add(pid);
        const parsedDay = parseOptionalDayIndex(p.dayIndex);
        if (parsedDay === null) continue;
        const coords = parseWorkerCoordPair(p.lat, p.lng);
        publicPlaces.push({
          id: pid,
          dayIndex: parsedDay,
          date: p.sourceDate || p.date || "",
          name: String(p.name),
          lat: coords ? coords.lat : null,
          lng: coords ? coords.lng : null,
          category: p.category || "",
          // P1-13：公開回顧預設不輸出 place.notes，避免同步過來的訂位代號／門鎖密碼等私密備註外洩
          notes: "",
        });
      }
      rawDays.forEach((d, idx) => {
        const parsedD = parseOptionalDayIndex(d?.dayIndex);
        const dIdx = parsedD !== null ? parsedD : idx;
        (d?.places || []).forEach((p) => {
          if (!p?.name || isCancelledItem(p)) return;
          const pid = String(p.id || "");
          if (pid && seenPlaceIds.has(pid)) return;
          if (pid) seenPlaceIds.add(pid);
          const coords = parseWorkerCoordPair(p.lat, p.lng);
          publicPlaces.push({
            id: pid,
            dayIndex: dIdx,
            date: d?.date || "",
            name: String(p.name),
            lat: coords ? coords.lat : null,
            lng: coords ? coords.lng : null,
            category: p.category || "",
            notes: "",
          });
        });
      });
      publicPlaces.sort((a, b) => a.dayIndex - b.dayIndex);
    }

    let computedDaysCount = rawDays.length;
    if (computedDaysCount === 0 && trip.startDate && trip.endDate) {
      const diffMs = Date.parse(trip.endDate) - Date.parse(trip.startDate);
      if (Number.isFinite(diffMs) && diffMs >= 0) {
        computedDaysCount = Math.floor(diffMs / 86400000) + 1;
      }
    }
    if (computedDaysCount === 0 && publicPlaces.length > 0) {
      computedDaysCount = publicPlaces.reduce((m, p) => Math.max(m, p.dayIndex + 1), 1);
    }

    // 清洗白名單日誌（僅輸出 allowed_journal_ids 內項目與白名單已續簽圖片）
    const rawJournals = Array.isArray(payload.journalEntries)
      ? payload.journalEntries
      : (Array.isArray(payload.journals) ? payload.journals : []);
    const publicJournals = rawJournals
      .filter((j) => j?.id && allowedJournalIds.has(String(j.id)))
      .map((j) => ({
        id: String(j.id),
        date: j.date || "",
        title: String(j.title || ""),
        mood: j.mood || "",
        bodyMarkdown: String(j.bodyMarkdown || ""),
        photos: (Array.isArray(j.photos) ? j.photos : [])
          .filter((ph) => {
            const rid = String(ph?.r2Id || ph?.mediaId || "");
            return rid && verifiedImageSet.has(rid) && signedMediaMap[rid];
          })
          .map((ph) => {
            const rid = String(ph.r2Id || ph.mediaId);
            return {
              id: rid,
              url: signedMediaMap[rid],
              caption: ph.caption ? String(ph.caption).slice(0, 120) : "",
            };
          }),
      }));

    // 清洗飛行航線（僅起訖 IATA 代碼供畫弧線，絕不含 PNR／訂位代號／乘客姓名）
    const flightRoutes = [];
    if (Number(link.show_flight_map) === 1) {
      const seenPairs = new Set();
      const pushPair = (rawFrom, rawTo) => {
        const from = extractIataCode(rawFrom);
        const to = extractIataCode(rawTo);
        if (from && to && from !== to) {
          const pairKey = `${from}-${to}`;
          if (!seenPairs.has(pairKey)) {
            seenPairs.add(pairKey);
            flightRoutes.push({ from, to });
          }
        }
      };
      if (Array.isArray(payload.tickets)) {
        for (const tk of payload.tickets) {
          if (isCancelledItem(tk)) continue;
          pushPair(tk?.departAirport || tk?.originIata || tk?.departRegion, tk?.returnAirport || tk?.destIata || tk?.returnRegion);
        }
      }
      if (Array.isArray(payload.reservations)) {
        for (const r of payload.reservations) {
          if (isCancelledItem(r) || String(r?.type || "").toLowerCase() !== "flight") continue;
          const fd = r.flightDetails || {};
          pushPair(fd.from || r.departureAirport, fd.to || r.arrivalAirport);
        }
      }
    }

    return json({
      success: true,
      recap: {
        token: link.token,
        title: link.title || trip.title || "旅途回顧",
        destination: trip.destination || "",
        startDate: trip.startDate || "",
        endDate: trip.endDate || "",
        showFlightMap: Number(link.show_flight_map) === 1,
        showPlaceTimeline: Number(link.show_place_timeline) === 1,
        places: publicPlaces,
        journals: publicJournals,
        flightRoutes,
        galleryPhotos: verifiedImageIds
          .filter((id) => signedMediaMap[id])
          .map((id) => ({ id, url: signedMediaMap[id] })),
        stats: {
          daysCount: computedDaysCount || 0,
          placesCount: publicPlaces.length,
          journalsCount: publicJournals.length,
          photosCount: Object.keys(signedMediaMap).length,
          flightsCount: flightRoutes.length,
        },
      },
    });
  }

  // ── 1.5 GET /api/v1/trips/:channel/recap (列出頻道公開回顧連結) ──────────
  const listMatch = pathname.match(/^\/api\/v1\/trips\/([^/]+)\/recap$/);
  if (listMatch && request.method === "GET") {
    const auth = await authenticateApiRequest(request, env);
    if (!auth.ok) {
      if (auth.status === 401) recordAuthFailure(request);
      return json({ error: auth.error }, auth.status);
    }
    const channel = sanitizeChannel(decodeURIComponent(listMatch[1]));
    const access = await checkTripMemberAccess(env, auth, channel, "admin");
    if (!access.allowed) {
      return json({ error: access.error || "僅旅程擁有者或管理員可檢視公開回顧連結" }, access.status || 403);
    }
    if (!env?.TRIPS_DB) {
      return json({ error: "伺服器未啟用 D1 儲存引擎" }, 503);
    }
    await ensureRecapTable(env);
    const res = await env.TRIPS_DB.prepare(
      "SELECT token, title, show_flight_map, show_place_timeline, revoked, created_at, updated_at FROM trip_recap_links WHERE channel = ? ORDER BY created_at DESC LIMIT 20"
    ).bind(channel).all();
    return json({ success: true, channel, links: res?.results || [] });
  }

  // ── 2. POST /api/v1/trips/:channel/recap (建立／更新白名單回顧) ──────────
  const createMatch = pathname.match(/^\/api\/v1\/trips\/([^/]+)\/recap$/);
  if (createMatch && request.method === "POST") {
    const rl = await checkNativeRateLimit(env, "API_RATE_LIMITER", `recap-create:${getClientIp(request)}`);
    if (!rl.allowed) {
      return json({ error: "請求過於頻繁，請稍後再試 (429)" }, 429, { "Retry-After": "60" });
    }
    const auth = await authenticateApiRequest(request, env);
    if (!auth.ok) {
      if (auth.status === 401) recordAuthFailure(request);
      return json({ error: auth.error }, auth.status);
    }
    const channel = sanitizeChannel(decodeURIComponent(createMatch[1]));
    const access = await checkTripMemberAccess(env, auth, channel, "admin");
    if (!access.allowed) {
      return json({ error: access.error || "僅旅程擁有者或管理員可發佈公開回顧連結" }, access.status || 403);
    }
    if (!env?.TRIPS_DB) {
      return json({ error: "伺服器未啟用 D1 儲存引擎" }, 503);
    }
    await ensureRecapTable(env);

    const parsedRecap = await readJsonBodyWithLimit(request, 64 * 1024);
    if (!parsedRecap.ok) {
      return json({ error: parsedRecap.status === 413 ? parsedRecap.error : "無效的 JSON 請求內容" }, parsedRecap.status);
    }
    const body = parsedRecap.data || {};

    const title = String(body.title || "").trim().slice(0, 120);
    const allowedJournalIds = safeParseIdList(body.allowedJournalIds, 200);
    // P1-13：限制上限為 90 筆，避免 (channel + 100 ids = 101) 超過 Cloudflare D1 單次查詢 100 綁定參數上限
    const candidateMediaIds = safeParseIdList(body.allowedMediaIds, 90);
    // A-01 IDOR 校驗：僅保留確實屬於此 channel 且為 image/* 的媒體 ID
    const verifiedMediaIds = await filterWhitelistedChannelImages(env, channel, candidateMediaIds);
    const showFlightMap = body.showFlightMap !== false ? 1 : 0;
    const showPlaceTimeline = body.showPlaceTimeline !== false ? 1 : 0;
    const nowIso = new Date().toISOString();
    const token = generateRecapToken();
    const ownerUserId = String(auth.userId || auth.keyId || "master");

    // 防止重複發佈孤兒化舊連結：預設檢查單頻道活躍數上限並支援 replacePrevious 自動撤銷舊連結
    if (body.replacePrevious === true) {
      await env.TRIPS_DB.prepare(
        "UPDATE trip_recap_links SET revoked = 1, updated_at = ? WHERE channel = ? AND revoked = 0"
      ).bind(nowIso, channel).run();
    } else {
      const cntRow = await env.TRIPS_DB.prepare(
        "SELECT COUNT(*) AS cnt FROM trip_recap_links WHERE channel = ? AND revoked = 0"
      ).bind(channel).first().catch(() => null);
      if (Number(cntRow?.cnt || 0) >= 10) {
        return json({ error: "單一行程最多保留 10 個活躍回顧連結，請先撤銷舊連結 (429)" }, 429);
      }
    }

    await env.TRIPS_DB.prepare(
      `INSERT INTO trip_recap_links
       (token, channel, owner_user_id, title, allowed_journal_ids, allowed_media_ids, show_flight_map, show_place_timeline, revoked, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    ).bind(
      token,
      channel,
      ownerUserId,
      title,
      JSON.stringify(allowedJournalIds),
      JSON.stringify(verifiedMediaIds),
      showFlightMap,
      showPlaceTimeline,
      nowIso,
      nowIso
    ).run();

    auditLog("recap_link_created", {
      channel,
      ownerUserId,
      journalsCount: allowedJournalIds.length,
      verifiedImagesCount: verifiedMediaIds.length,
      rejectedMediaCount: candidateMediaIds.length - verifiedMediaIds.length,
    });

    return json({
      success: true,
      token,
      channel,
      verifiedMediaIds,
      rejectedMediaCount: candidateMediaIds.length - verifiedMediaIds.length,
    }, 201);
  }

  // ── 3. DELETE /api/v1/trips/:channel/recap/:token (即時撤銷) ─────────────
  const revokeMatch = pathname.match(/^\/api\/v1\/trips\/([^/]+)\/recap\/([a-f0-9]{16,96})$/i);
  if (revokeMatch && request.method === "DELETE") {
    const rl = await checkNativeRateLimit(env, "API_RATE_LIMITER", `recap-revoke:${getClientIp(request)}`);
    if (!rl.allowed) {
      return json({ error: "請求過於頻繁，請稍後再試 (429)" }, 429, { "Retry-After": "60" });
    }
    const auth = await authenticateApiRequest(request, env);
    if (!auth.ok) {
      if (auth.status === 401) recordAuthFailure(request);
      return json({ error: auth.error }, auth.status);
    }
    const channel = sanitizeChannel(decodeURIComponent(revokeMatch[1]));
    const token = revokeMatch[2];
    const access = await checkTripMemberAccess(env, auth, channel, "admin");
    if (!access.allowed) {
      return json({ error: access.error || "僅旅程擁有者或管理員可撤銷公開回顧連結" }, access.status || 403);
    }
    if (!env?.TRIPS_DB) {
      return json({ error: "伺服器未啟用 D1 儲存引擎" }, 503);
    }
    await ensureRecapTable(env);

    const res = await env.TRIPS_DB.prepare(
      "UPDATE trip_recap_links SET revoked = 1, updated_at = ? WHERE token = ? AND channel = ?"
    ).bind(new Date().toISOString(), token, channel).run();

    const changed = Number(res?.meta?.changes || 0);
    if (changed === 0) {
      return json({ error: "找不到對應的公開回顧連結" }, 404);
    }
    auditLog("recap_link_revoked", { channel, tokenPrefix: token.slice(0, 8) });
    return json({ success: true, revoked: true, token });
  }

  return null;
}
