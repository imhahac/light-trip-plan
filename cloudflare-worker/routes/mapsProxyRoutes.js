/**
 * mapsProxyRoutes.js
 * Google Maps Platform 省錢按需代理（Pay-as-you-go 零帳單防爆版）：
 * - GET  /api/v1/maps/quota           查詢本月／今日各 SKU 免費配額用量
 * - POST /api/v1/maps/places/search   Places API (New) Text Search (Pro SKU · 月上限 4,000 / 日上限 150)
 * - POST /api/v1/maps/places/enrich   Places API (New) 單點營業＋評價富化 (Enterprise SKU · 月上限 850 / 日上限 30)
 * - POST /api/v1/maps/routes/transit  Routes API (Transit · 月上限 8,000 / 日上限 300)
 *
 * 安全與防爆護欄：
 * 1. 嚴格要求登入認證（authenticateApiRequest）＋ API_RATE_LIMITER，拒絕匿名呼叫
 * 2. Edge Cache (caches.default) 優先命中（Cache HIT 不扣配額）
 * 3. D1 原子「月＋日雙層硬上限」Fail-Closed 保護（無法寫入計數時回 503 絕不放行打上游）
 * 4. 嚴格 X-Goog-FieldMask 鎖定最小必要欄位，絕不觸發高價 reviews / photos SKU
 */

import { authenticateApiRequest } from "../lib/auth.js";
import {
  auditLog,
  checkNativeRateLimit,
  fetchWithTimeout,
  getClientIp,
  recordAuthFailure,
  readJsonBodyWithLimit,
} from "../lib/sharedUtils.js";

const PLACES_SEARCH_URL = "https://places.googleapis.com/v1/places:searchText";
const PLACES_DETAILS_BASE = "https://places.googleapis.com/v1/places";
const ROUTES_COMPUTE_URL = "https://routes.googleapis.com/directions/v2:computeRoutes";

const PRO_SEARCH_FIELD_MASK = [
  "places.id",
  "places.displayName",
  "places.formattedAddress",
  "places.location",
  "places.googleMapsUri",
  "places.primaryTypeDisplayName",
].join(",");

const ENT_DETAILS_FIELD_MASK = [
  "id",
  "displayName",
  "formattedAddress",
  "location",
  "regularOpeningHours.weekdayDescriptions",
  "regularOpeningHours.periods",
  "rating",
  "userRatingCount",
  "googleMapsUri",
  "primaryTypeDisplayName",
].join(",");

const ENT_SEARCH_FIELD_MASK = [
  "places.id",
  "places.displayName",
  "places.formattedAddress",
  "places.location",
  "places.regularOpeningHours.weekdayDescriptions",
  "places.regularOpeningHours.periods",
  "places.rating",
  "places.userRatingCount",
  "places.googleMapsUri",
  "places.primaryTypeDisplayName",
].join(",");

const ROUTES_TRANSIT_FIELD_MASK = [
  "routes.duration",
  "routes.distanceMeters",
  "routes.travelAdvisory.transitFare",
  "routes.legs.steps.travelMode",
  "routes.legs.steps.staticDuration",
  "routes.legs.steps.transitDetails",
].join(",");

const PLACES_CACHE_TTL_SEC = 24 * 60 * 60;
const ROUTES_CACHE_TTL_SEC = 15 * 60;

function getQuotaCaps(env) {
  const num = (v, fallback) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
  };
  return {
    places_pro: {
      dayLimit: num(env.GOOGLE_MAPS_PRO_DAILY_CAP, 150),
      monthLimit: num(env.GOOGLE_MAPS_PRO_MONTHLY_CAP, 4000),
    },
    places_enterprise: {
      dayLimit: num(env.GOOGLE_MAPS_ENT_DAILY_CAP, 30),
      monthLimit: num(env.GOOGLE_MAPS_ENT_MONTHLY_CAP, 850),
    },
    routes_transit: {
      dayLimit: num(env.GOOGLE_MAPS_ROUTES_DAILY_CAP, 300),
      monthLimit: num(env.GOOGLE_MAPS_ROUTES_MONTHLY_CAP, 8000),
    },
  };
}

function getPeriodKeys(now = new Date()) {
  const iso = now.toISOString();
  return {
    dayKey: iso.slice(0, 10),
    monthKey: iso.slice(0, 7),
  };
}

const initializedQuotaDbs = new WeakSet();

async function ensureQuotaTable(env) {
  if (!env?.TRIPS_DB || initializedQuotaDbs.has(env.TRIPS_DB)) return;
  await env.TRIPS_DB.prepare(
    `CREATE TABLE IF NOT EXISTS maps_quota_usage (
       period TEXT NOT NULL,
       bucket TEXT NOT NULL,
       count INTEGER NOT NULL DEFAULT 0,
       PRIMARY KEY (period, bucket)
     )`
  ).run();
  initializedQuotaDbs.add(env.TRIPS_DB);
}

async function readQuotaSnapshot(env) {
  const { dayKey, monthKey } = getPeriodKeys();
  const caps = getQuotaCaps(env);
  const buckets = {};
  for (const [bucket, lim] of Object.entries(caps)) {
    buckets[bucket] = {
      dayUsed: 0,
      dayLimit: lim.dayLimit,
      monthUsed: 0,
      monthLimit: lim.monthLimit,
    };
  }

  if (env?.TRIPS_DB) {
    try {
      await ensureQuotaTable(env);
      const res = await env.TRIPS_DB.prepare(
        "SELECT period, bucket, count FROM maps_quota_usage WHERE period IN (?, ?)"
      ).bind(dayKey, monthKey).all();
      for (const row of res?.results || []) {
        const b = buckets[row?.bucket];
        if (!b) continue;
        if (row.period === dayKey) b.dayUsed = Number(row.count) || 0;
        if (row.period === monthKey) b.monthUsed = Number(row.count) || 0;
      }
    } catch {
      // 忽略讀取異常，回傳預設 0
    }
  } else if (env?.SHARED_TRIPS) {
    for (const bucket of Object.keys(buckets)) {
      try {
        const [dRaw, mRaw] = await Promise.all([
          env.SHARED_TRIPS.get(`gmaps_q:${dayKey}:${bucket}`),
          env.SHARED_TRIPS.get(`gmaps_q:${monthKey}:${bucket}`),
        ]);
        buckets[bucket].dayUsed = Number(dRaw) || 0;
        buckets[bucket].monthUsed = Number(mRaw) || 0;
      } catch {
        // ignore
      }
    }
  }

  return { dayKey, monthKey, buckets };
}

/**
 * Fail-Closed 三層（月＋日＋單一用戶日上限）原子配額預檢與扣次 + 80% 成本預警
 */
async function consumeQuotaFailClosed(env, bucket, subjectId = "", isAdmin = true) {
  const caps = getQuotaCaps(env);
  const lim = caps[bucket];
  if (!lim) {
    return { ok: false, status: 500, error: `未知的配額桶：${bucket}` };
  }
  const { dayKey, monthKey } = getPeriodKeys();
  const perUserDayLimit = Math.max(1, Math.min(lim.dayLimit, Number(env?.MAPS_PER_USER_DAILY_LIMIT) || 15));
  const checkUserCap = !isAdmin && Boolean(subjectId);
  const userBucket = checkUserCap ? `${bucket}:u:${String(subjectId).slice(0, 60)}` : "";

  if (env?.TRIPS_DB) {
    try {
      await ensureQuotaTable(env);
      const cur = checkUserCap
        ? await env.TRIPS_DB.prepare(
            "SELECT period, bucket, count FROM maps_quota_usage WHERE (bucket = ? AND period IN (?, ?)) OR (bucket = ? AND period = ?)"
          ).bind(bucket, dayKey, monthKey, userBucket, dayKey).all()
        : await env.TRIPS_DB.prepare(
            "SELECT period, bucket, count FROM maps_quota_usage WHERE bucket = ? AND period IN (?, ?)"
          ).bind(bucket, dayKey, monthKey).all();
      let dayUsed = 0;
      let monthUsed = 0;
      let userDayUsed = 0;
      for (const r of cur?.results || []) {
        if (r.bucket === userBucket && r.period === dayKey) userDayUsed = Number(r.count) || 0;
        else if (r.period === dayKey) dayUsed = Number(r.count) || 0;
        else if (r.period === monthKey) monthUsed = Number(r.count) || 0;
      }
      if (checkUserCap && userDayUsed >= perUserDayLimit) {
        return {
          ok: false,
          status: 429,
          error: `您今日的 Google Maps 個人配額已達上限 (${userDayUsed}/${perUserDayLimit})，明日 UTC 00:00 自動重設`,
          quota: { bucket, userDayUsed, userDayLimit: perUserDayLimit, dayUsed, dayLimit: lim.dayLimit, monthUsed, monthLimit: lim.monthLimit },
        };
      }
      if (monthUsed >= lim.monthLimit) {
        return {
          ok: false,
          status: 429,
          error: `本月 Google Maps 免費保護上限已達 (${monthUsed}/${lim.monthLimit})，為避免 Pay-as-you-go 產生費用已暫停呼叫，下月 1 日自動重設`,
          quota: { bucket, dayUsed, dayLimit: lim.dayLimit, monthUsed, monthLimit: lim.monthLimit },
        };
      }
      if (dayUsed >= lim.dayLimit) {
        return {
          ok: false,
          status: 429,
          error: `今日 Google Maps 配額上限已達 (${dayUsed}/${lim.dayLimit})，明日 UTC 00:00 自動重設`,
          quota: { bucket, dayUsed, dayLimit: lim.dayLimit, monthUsed, monthLimit: lim.monthLimit },
        };
      }

      // CR-P1-8：先原子驗證／遞增單用戶每日配額，避免個人超限併發時灌水全站 day/month 計數器
      if (checkUserCap) {
        const userRes = await env.TRIPS_DB.prepare(
          `INSERT INTO maps_quota_usage (period, bucket, count) VALUES (?, ?, 1)
           ON CONFLICT(period, bucket) DO UPDATE SET count = count + 1
           WHERE count < ?`
        ).bind(dayKey, userBucket, perUserDayLimit).run();
        if (Number(userRes?.meta?.changes ?? 1) === 0) {
          return {
            ok: false,
            status: 429,
            error: `您今日的 Google Maps 個人配額已達上限 (${perUserDayLimit}/${perUserDayLimit})，明日 UTC 00:00 自動重設`,
            quota: { bucket, userDayLimit: perUserDayLimit, dayUsed, dayLimit: lim.dayLimit, monthUsed, monthLimit: lim.monthLimit },
          };
        }
      }

      const stmts = [
        env.TRIPS_DB.prepare(
          `INSERT INTO maps_quota_usage (period, bucket, count) VALUES (?, ?, 1)
           ON CONFLICT(period, bucket) DO UPDATE SET count = count + 1
           WHERE count < ?`
        ).bind(dayKey, bucket, lim.dayLimit),
        env.TRIPS_DB.prepare(
          `INSERT INTO maps_quota_usage (period, bucket, count) VALUES (?, ?, 1)
           ON CONFLICT(period, bucket) DO UPDATE SET count = count + 1
           WHERE count < ?`
        ).bind(monthKey, bucket, lim.monthLimit),
      ];
      const batchRes = await env.TRIPS_DB.batch(stmts);
      const dayChanged = Number(batchRes?.[0]?.meta?.changes ?? 1);
      const monthChanged = Number(batchRes?.[1]?.meta?.changes ?? 1);
      if (monthChanged === 0 || dayChanged === 0) {
        // 回補本次已遞增卻未成交的配額桶，避免月/日/個人配額長期漂移
        const rollbacks = [];
        if (dayChanged > 0) {
          rollbacks.push(
            env.TRIPS_DB.prepare("UPDATE maps_quota_usage SET count = MAX(0, count - 1) WHERE period = ? AND bucket = ?")
              .bind(dayKey, bucket).run().catch(() => {})
          );
        }
        if (monthChanged > 0) {
          rollbacks.push(
            env.TRIPS_DB.prepare("UPDATE maps_quota_usage SET count = MAX(0, count - 1) WHERE period = ? AND bucket = ?")
              .bind(monthKey, bucket).run().catch(() => {})
          );
        }
        if (checkUserCap) {
          rollbacks.push(
            env.TRIPS_DB.prepare("UPDATE maps_quota_usage SET count = MAX(0, count - 1) WHERE period = ? AND bucket = ?")
              .bind(dayKey, userBucket).run().catch(() => {})
          );
        }
        await Promise.all(rollbacks);
        if (monthChanged === 0) {
          return {
            ok: false,
            status: 429,
            error: `本月 Google Maps 免費保護上限已達 (${lim.monthLimit}/${lim.monthLimit})，為避免 Pay-as-you-go 產生費用已暫停呼叫，下月 1 日自動重設`,
            quota: { bucket, dayUsed, dayLimit: lim.dayLimit, monthUsed: lim.monthLimit, monthLimit: lim.monthLimit },
          };
        }
        return {
          ok: false,
          status: 429,
          error: `今日 Google Maps 配額上限已達 (${lim.dayLimit}/${lim.dayLimit})，明日 UTC 00:00 自動重設`,
          quota: { bucket, dayUsed: lim.dayLimit, dayLimit: lim.dayLimit, monthUsed, monthLimit: lim.monthLimit },
        };
      }
      const nextMonthUsed = monthUsed + 1;
      const nextDayUsed = dayUsed + 1;
      if (nextMonthUsed === Math.ceil(lim.monthLimit * 0.8) || nextDayUsed === Math.ceil(lim.dayLimit * 0.8)) {
        auditLog("finops_quota_80pct_alert", { bucket, dayUsed: nextDayUsed, dayLimit: lim.dayLimit, monthUsed: nextMonthUsed, monthLimit: lim.monthLimit });
      }
      return {
        ok: true,
        quota: {
          bucket,
          dayUsed: nextDayUsed,
          dayLimit: lim.dayLimit,
          monthUsed: nextMonthUsed,
          monthLimit: lim.monthLimit,
        },
      };
    } catch (err) {
      auditLog("gmaps_quota_fail_closed", { bucket, error: err?.message || String(err) });
      return {
        ok: false,
        status: 503,
        error: "配額保護機制暫時無法寫入用量，基於 Pay-as-you-go 防爆原則已中止呼叫 Google Maps API",
      };
    }
  }

  if (env?.SHARED_TRIPS) {
    try {
      const dKey = `gmaps_q:${dayKey}:${bucket}`;
      const mKey = `gmaps_q:${monthKey}:${bucket}`;
      const uKey = checkUserCap ? `gmaps_q:${dayKey}:${userBucket}` : null;
      const [dRaw, mRaw, uRaw] = await Promise.all([
        env.SHARED_TRIPS.get(dKey),
        env.SHARED_TRIPS.get(mKey),
        uKey ? env.SHARED_TRIPS.get(uKey) : Promise.resolve(null),
      ]);
      const dayUsed = Number(dRaw) || 0;
      const monthUsed = Number(mRaw) || 0;
      const userDayUsed = Number(uRaw) || 0;
      if (checkUserCap && userDayUsed >= perUserDayLimit) {
        return {
          ok: false,
          status: 429,
          error: `您今日的 Google Maps 個人配額已達上限 (${userDayUsed}/${perUserDayLimit})，明日 UTC 00:00 自動重設`,
        };
      }
      if (monthUsed >= lim.monthLimit) {
        return {
          ok: false,
          status: 429,
          error: `本月 Google Maps 免費保護上限已達 (${monthUsed}/${lim.monthLimit})，已暫停呼叫`,
        };
      }
      if (dayUsed >= lim.dayLimit) {
        return {
          ok: false,
          status: 429,
          error: `今日 Google Maps 配額上限已達 (${dayUsed}/${lim.dayLimit})`,
        };
      }
      const puts = [
        env.SHARED_TRIPS.put(dKey, String(dayUsed + 1), { expirationTtl: 60 * 60 * 48 }),
        env.SHARED_TRIPS.put(mKey, String(monthUsed + 1), { expirationTtl: 60 * 60 * 24 * 35 }),
      ];
      if (uKey) {
        puts.push(env.SHARED_TRIPS.put(uKey, String(userDayUsed + 1), { expirationTtl: 60 * 60 * 48 }));
      }
      await Promise.all(puts);
      return {
        ok: true,
        quota: {
          bucket,
          dayUsed: dayUsed + 1,
          dayLimit: lim.dayLimit,
          monthUsed: monthUsed + 1,
          monthLimit: lim.monthLimit,
        },
      };
    } catch (err) {
      auditLog("gmaps_quota_fail_closed_kv", { bucket, error: err?.message || String(err) });
      return {
        ok: false,
        status: 503,
        error: "配額保護機制暫時無法驗證用量，基於 Pay-as-you-go 防爆原則已中止呼叫 Google Maps API",
      };
    }
  }

  return {
    ok: false,
    status: 503,
    error: "未綁定 D1/KV 儲存層，無法執行 Pay-as-you-go 配額保護，已拒絕呼叫 Google Maps API",
  };
}

/**
 * 將 Google Places API (New) regularOpeningHours 轉為與前端 openingHoursService.js 相容之結構化物件
 */
export function convertGoogleOpeningHours(regularOpeningHours) {
  if (!regularOpeningHours || typeof regularOpeningHours !== "object") return null;
  const weekdayDescriptions = Array.isArray(regularOpeningHours.weekdayDescriptions)
    ? regularOpeningHours.weekdayDescriptions.map((s) => String(s || "").trim()).filter(Boolean)
    : [];
  const periods = Array.isArray(regularOpeningHours.periods) ? regularOpeningHours.periods : [];

  if (periods.length === 0 && weekdayDescriptions.length === 0) return null;

  // 24 小時營業（Google 格式：單筆 open.day=0, hour=0, minute=0 且無 close）
  if (periods.length === 1 && periods[0]?.open && !periods[0]?.close) {
    return {
      open: "00:00",
      close: "23:59",
      ranges: [{ open: "00:00", close: "23:59" }],
      closedDays: [],
      is24h: true,
      weekdayDescriptions,
      source: "google",
    };
  }

  const pad2 = (n) => String(Math.max(0, Number(n) || 0)).padStart(2, "0");
  const openDays = new Set();
  const ranges = [];

  for (const p of periods) {
    if (!p?.open) continue;
    const d = Number(p.open.day);
    if (Number.isInteger(d) && d >= 0 && d <= 6) openDays.add(d);
    const openStr = `${pad2(p.open.hour)}:${pad2(p.open.minute)}`;
    const closeStr = p.close
      ? `${pad2(p.close.hour)}:${pad2(p.close.minute)}`
      : "23:59";
    if (!ranges.some((r) => r.open === openStr && r.close === closeStr)) {
      ranges.push({ open: openStr, close: closeStr });
    }
  }

  const closedDays = [];
  if (openDays.size > 0 && openDays.size < 7) {
    for (let d = 0; d < 7; d++) {
      if (!openDays.has(d)) closedDays.push(d);
    }
  }

  return {
    open: ranges[0]?.open || "",
    close: ranges[ranges.length - 1]?.close || "",
    ranges,
    closedDays,
    is24h: false,
    weekdayDescriptions,
    source: "google",
  };
}

function parseStrictCoord(latVal, lngVal) {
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
}

function buildGoogleTransitWaypoint(point) {
  if (!point || typeof point !== "object") return null;
  const coords = parseStrictCoord(point.lat, point.lng);
  if (coords) {
    return {
      waypoint: { location: { latLng: { latitude: coords.lat, longitude: coords.lng } } },
      cacheTag: `${coords.lat.toFixed(4)},${coords.lng.toFixed(4)}`,
    };
  }
  const pid = String(point.placeId || "").trim().replace(/^places\//, "");
  if (pid && /^[a-zA-Z0-9_-]{8,128}$/.test(pid)) {
    return {
      waypoint: { placeId: pid },
      cacheTag: `pid:${pid}`,
    };
  }
  const addr = String(point.address || point.name || "").trim().slice(0, 160);
  if (addr.length >= 2) {
    const lowerAddr = addr.toLowerCase();
    let hash = 5381;
    for (let i = 0; i < lowerAddr.length; i++) {
      hash = ((hash << 5) + hash + lowerAddr.charCodeAt(i)) | 0;
    }
    const cacheTag = lowerAddr.length > 80
      ? `addr:${lowerAddr.slice(0, 70)}#${(hash >>> 0).toString(36)}`
      : `addr:${lowerAddr}`;
    return {
      waypoint: { address: addr },
      cacheTag,
    };
  }
  return null;
}

function normalizeLanguageCode(raw) {
  const s = String(raw || "").trim();
  if (/^ja/i.test(s)) return "ja";
  if (/^en/i.test(s)) return "en";
  return "zh-TW";
}

function formatGooglePlacePro(p) {
  const lat = Number(p?.location?.latitude);
  const lng = Number(p?.location?.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const googlePlaceId = String(p?.id || "").trim();
  const name = String(p?.displayName?.text || "").trim();
  if (!name) return null;
  const address = String(p?.formattedAddress || "").trim();
  return {
    id: googlePlaceId ? `gplace_${googlePlaceId}` : `gplace_${lat.toFixed(4)}_${lng.toFixed(4)}`,
    googlePlaceId,
    name,
    address,
    cleanAddress: address,
    lat,
    lng,
    categoryLabel: String(p?.primaryTypeDisplayName?.text || "").trim(),
    categoryIcon: "📍",
    googleMapsUri: String(p?.googleMapsUri || "").trim(),
    source: "google",
  };
}

function parseDurationSec(durationStr) {
  const m = String(durationStr || "").match(/^(\d+(?:\.\d+)?)s$/);
  return m ? Math.round(Number(m[1])) : 0;
}

function formatTransitFare(fare) {
  if (!fare || typeof fare !== "object") return "";
  const currency = String(fare.currencyCode || "").toUpperCase();
  const units = Number(fare.units || 0);
  const nanos = Number(fare.nanos || 0);
  const amount = units + nanos / 1e9;
  if (!Number.isFinite(amount) || amount <= 0) return "";
  if (currency === "JPY") return `¥${Math.round(amount).toLocaleString("en-US")}`;
  if (currency === "TWD") return `NT$${Math.round(amount).toLocaleString("en-US")}`;
  if (currency === "USD") return `$${amount.toFixed(2)}`;
  if (currency === "EUR") return `€${amount.toFixed(2)}`;
  return `${currency} ${Math.round(amount)}`;
}

function normalizeGoogleTransitRoutes(data) {
  const routes = Array.isArray(data?.routes) ? data.routes : [];
  const itineraries = [];

  for (const route of routes.slice(0, 3)) {
    const totalSec = parseDurationSec(route?.duration);
    const durationMin = Math.max(1, Math.round(totalSec / 60));
    const fareText = formatTransitFare(route?.travelAdvisory?.transitFare);
    const legs = [];
    let transitLegCount = 0;

    for (const rLeg of Array.isArray(route?.legs) ? route.legs : []) {
      for (const step of Array.isArray(rLeg?.steps) ? rLeg.steps : []) {
        const stepSec = parseDurationSec(step?.staticDuration);
        const stepMin = Math.max(1, Math.round(stepSec / 60));
        if (step?.travelMode === "TRANSIT" && step?.transitDetails) {
          transitLegCount += 1;
          const td = step.transitDetails;
          const line = td.transitLine || {};
          const vehicleType = String(line?.vehicle?.type || "TRANSIT").toUpperCase();
          const routeShortName = String(line.nameShort || line.name || "").trim();
          const departureStop = String(td?.stopDetails?.departureStop?.name || "").trim();
          const arrivalStop = String(td?.stopDetails?.arrivalStop?.name || "").trim();
          const headsign = String(td?.headsign || "").trim();
          const numStops = Number(td?.stopCount) || 0;
          const rawColor = String(line?.color || "").trim();
          const lineColor = /^#[0-9a-fA-F]{3,8}$/.test(rawColor) ? rawColor : "";
          legs.push({
            mode: vehicleType,
            routeShortName,
            headsign,
            departureStop,
            arrivalStop,
            numStops,
            durationMin: stepMin,
            ...(lineColor ? { lineColor } : {}),
          });
        } else if (step?.travelMode === "WALK" && stepMin >= 2) {
          legs.push({
            mode: "WALK",
            routeShortName: "",
            durationMin: stepMin,
          });
        }
      }
    }

    itineraries.push({
      source: "google",
      durationMin,
      distanceMeters: Number(route?.distanceMeters) || 0,
      transfers: Math.max(0, transitLegCount - 1),
      ...(fareText ? { fareText } : {}),
      legs,
    });
  }

  itineraries.sort((a, b) => a.durationMin - b.durationMin);
  return itineraries;
}

async function readEdgeCache(edgeCache, cacheKey) {
  if (!edgeCache || !cacheKey) return null;
  try {
    const hit = await edgeCache.match(cacheKey);
    if (!hit) return null;
    const text = await hit.text();
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function writeEdgeCache(edgeCache, ctx, cacheKey, payload, ttlSec) {
  if (!edgeCache || !cacheKey) return;
  try {
    const putPromise = edgeCache.put(
      cacheKey,
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": `public, max-age=${ttlSec}`,
        },
      })
    ).catch(() => {});
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(putPromise);
    }
  } catch {
    // 忽略快取寫入異常
  }
}

export async function handleMapsProxyRoutes({ request, env, ctx, url, json }) {
  if (!url.pathname.startsWith("/api/v1/maps/")) {
    return null;
  }

  // 所有 Google Maps 代理端點一律強制登入認證（拒絕未登入匿名請求）
  const auth = await authenticateApiRequest(request, env);
  if (!auth.ok) {
    if (auth.status === 401) recordAuthFailure(request);
    auditLog("maps_proxy_auth_failed", { path: url.pathname, status: auth.status });
    return json({ error: auth.error }, auth.status);
  }
  if (auth.role === "subkey") {
    const perms = Array.isArray(auth.permissions) ? auth.permissions : [];
    if (!perms.includes("read") && !perms.includes("admin")) {
      return json({ error: "權限不足 (403 Forbidden)：此子金鑰未具備 read 權限" }, 403);
    }
  }

  // GET /api/v1/maps/quota — 查詢本月／今日各 SKU 配額用量
  if (url.pathname === "/api/v1/maps/quota" && request.method === "GET") {
    const snapshot = await readQuotaSnapshot(env);
    return json({
      success: true,
      configured: Boolean(env.GOOGLE_MAPS_SERVER_KEY),
      ...snapshot,
    });
  }

  if (request.method !== "POST") {
    return json({ error: `不支援的 HTTP 方法：${request.method}` }, 405);
  }

  if (!env.GOOGLE_MAPS_SERVER_KEY) {
    return json(
      { error: "伺服器尚未設定 GOOGLE_MAPS_SERVER_KEY，Google Maps 按需強化功能未啟用", notConfigured: true },
      503
    );
  }

  // 速率限制保護（BE-P0-1：正確傳遞 (env, "API_RATE_LIMITER", rlKey) 並檢查 rl.allowed）
  const rlKey = `maps:${auth.userId || auth.keyId || getClientIp(request)}`;
  const rl = await checkNativeRateLimit(env, "API_RATE_LIMITER", rlKey);
  if (!rl.allowed) {
    return json({ error: "請求過於頻繁，請稍後再試 (429 Too Many Requests)" }, 429, { "Retry-After": "60" });
  }

  const parsedMaps = await readJsonBodyWithLimit(request, 64 * 1024);
  if (!parsedMaps.ok) {
    return json({ error: parsedMaps.status === 413 ? parsedMaps.error : "無效的 JSON 請求內容" }, parsedMaps.status);
  }
  const body = parsedMaps.data || {};

  const edgeCache = typeof caches !== "undefined" && caches?.default ? caches.default : null;

  // ── 1. POST /api/v1/maps/places/search (Pro SKU · 月上限 4,000) ───────────
  if (url.pathname === "/api/v1/maps/places/search") {
    const query = String(body.query || "").trim();
    if (query.length < 2 || query.length > 120) {
      return json({ error: "搜尋關鍵字長度須為 2～120 字元" }, 400);
    }
    const languageCode = normalizeLanguageCode(body.languageCode);
    const maxResultCount = Math.min(8, Math.max(1, Math.floor(Number(body.maxResultCount) || 5)));
    const biasCoords = parseStrictCoord(body.lat, body.lng);
    const hasBias = Boolean(biasCoords);
    const lat = biasCoords?.lat;
    const lng = biasCoords?.lng;
    const radiusMeters = Math.min(50000, Math.max(500, Math.floor(Number(body.radiusMeters) || 15000)));

    const normQ = query.toLowerCase();
    const biasTag = hasBias ? `${lat.toFixed(4)},${lng.toFixed(4)},${radiusMeters}` : "none";
    const cacheKey = edgeCache
      ? new Request(`${url.origin}/__edge_cache/gmaps/search?q=${encodeURIComponent(normQ)}&lang=${languageCode}&b=${biasTag}&n=${maxResultCount}`, { method: "GET" })
      : null;

    const cached = await readEdgeCache(edgeCache, cacheKey);
    if (cached) {
      return json({ ...cached, cached: true }, 200, { "X-Edge-Cache": "HIT" });
    }

    const quotaRes = await consumeQuotaFailClosed(env, "places_pro", auth.userId || auth.keyId || "", auth.role === "admin");
    if (!quotaRes.ok) {
      return json({ error: quotaRes.error, ...(quotaRes.quota ? { quota: quotaRes.quota } : {}) }, quotaRes.status);
    }

    const upstreamBody = {
      textQuery: query,
      languageCode,
      pageSize: maxResultCount,
      ...(hasBias
        ? {
            locationBias: {
              circle: {
                center: { latitude: lat, longitude: lng },
                radius: radiusMeters,
              },
            },
          }
        : {}),
    };

    try {
      const upstream = await fetchWithTimeout(PLACES_SEARCH_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": env.GOOGLE_MAPS_SERVER_KEY,
          "X-Goog-FieldMask": PRO_SEARCH_FIELD_MASK,
        },
        body: JSON.stringify(upstreamBody),
      });
      const data = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        auditLog("gmaps_places_search_err", { status: upstream.status, msg: data?.error?.message || "" });
        return json({ error: data?.error?.message || `Google Places 搜尋失敗 (HTTP ${upstream.status})` }, 502);
      }
      const places = (Array.isArray(data?.places) ? data.places : [])
        .map(formatGooglePlacePro)
        .filter(Boolean);
      const out = { success: true, places, quota: quotaRes.quota };
      writeEdgeCache(edgeCache, ctx, cacheKey, { success: true, places }, PLACES_CACHE_TTL_SEC);
      return json(out);
    } catch (err) {
      return json({ error: `Google Places 連線逾時或失敗：${err?.message || "unknown"}` }, 502);
    }
  }

  // ── 2. POST /api/v1/maps/places/enrich (Enterprise SKU · 月上限 850) ──────
  if (url.pathname === "/api/v1/maps/places/enrich") {
    const googlePlaceId = String(body.googlePlaceId || "").trim().replace(/^places\//, "");
    const name = String(body.name || "").trim();
    const address = String(body.address || "").trim();
    const languageCode = normalizeLanguageCode(body.languageCode);
    const enrichCoords = parseStrictCoord(body.lat, body.lng);
    const hasCoords = Boolean(enrichCoords);
    const lat = enrichCoords?.lat;
    const lng = enrichCoords?.lng;

    const hasValidPlaceId = Boolean(googlePlaceId && /^[a-zA-Z0-9_-]{8,128}$/.test(googlePlaceId));
    if (!hasValidPlaceId && !name) {
      return json({ error: "請提供合法的 googlePlaceId 或景點名稱 (name)" }, 400);
    }

    const addrKey = address.toLowerCase().slice(0, 48);
    const cacheId = hasValidPlaceId
      ? `pid:${googlePlaceId}`
      : `q:${name.toLowerCase()}@${hasCoords ? `${lat.toFixed(4)},${lng.toFixed(4)}` : ""}|${addrKey}`;
    const cacheKey = edgeCache
      ? new Request(`${url.origin}/__edge_cache/gmaps/enrich?k=${encodeURIComponent(cacheId)}&lang=${languageCode}`, { method: "GET" })
      : null;

    const cached = await readEdgeCache(edgeCache, cacheKey);
    if (cached) {
      return json({ ...cached, cached: true }, 200, { "X-Edge-Cache": "HIT" });
    }

    const quotaRes = await consumeQuotaFailClosed(env, "places_enterprise", auth.userId || auth.keyId || "", auth.role === "admin");
    if (!quotaRes.ok) {
      return json({ error: quotaRes.error, ...(quotaRes.quota ? { quota: quotaRes.quota } : {}) }, quotaRes.status);
    }

    try {
      let placeObj = null;
      if (hasValidPlaceId) {
        const upstream = await fetchWithTimeout(
          `${PLACES_DETAILS_BASE}/${encodeURIComponent(googlePlaceId)}?languageCode=${encodeURIComponent(languageCode)}`,
          {
            method: "GET",
            headers: {
              "X-Goog-Api-Key": env.GOOGLE_MAPS_SERVER_KEY,
              "X-Goog-FieldMask": ENT_DETAILS_FIELD_MASK,
            },
          }
        );
        const data = await upstream.json().catch(() => ({}));
        if (!upstream.ok) {
          return json({ error: data?.error?.message || `Google Place Details 查詢失敗 (HTTP ${upstream.status})` }, 502);
        }
        placeObj = data;
      } else {
        const textQuery = address ? `${name} ${address}` : name;
        const upstream = await fetchWithTimeout(PLACES_SEARCH_URL, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Goog-Api-Key": env.GOOGLE_MAPS_SERVER_KEY,
            "X-Goog-FieldMask": ENT_SEARCH_FIELD_MASK,
          },
          body: JSON.stringify({
            textQuery: textQuery.slice(0, 160),
            languageCode,
            pageSize: 1,
            ...(hasCoords
              ? {
                  locationBias: {
                    circle: {
                      center: { latitude: lat, longitude: lng },
                      radius: 800,
                    },
                  },
                }
              : {}),
          }),
        });
        const data = await upstream.json().catch(() => ({}));
        if (!upstream.ok) {
          return json({ error: data?.error?.message || `Google Places 富化查詢失敗 (HTTP ${upstream.status})` }, 502);
        }
        placeObj = Array.isArray(data?.places) ? data.places[0] || null : null;
      }

      if (!placeObj) {
        return json({ success: true, found: false, enriched: null, quota: quotaRes.quota });
      }

      const openingHours = convertGoogleOpeningHours(placeObj.regularOpeningHours);
      const googleRating = Number.isFinite(Number(placeObj.rating)) ? Number(placeObj.rating) : null;
      const googleRatingCount = Number.isFinite(Number(placeObj.userRatingCount)) ? Number(placeObj.userRatingCount) : null;
      const enriched = {
        googlePlaceId: String(placeObj.id || googlePlaceId || "").trim(),
        displayName: String(placeObj.displayName?.text || "").trim(),
        formattedAddress: String(placeObj.formattedAddress || "").trim(),
        googleMapsUri: String(placeObj.googleMapsUri || "").trim(),
        googleRating,
        googleRatingCount,
        openingHours,
        googleEnrichedAt: new Date().toISOString(),
      };
      const out = { success: true, found: true, enriched, quota: quotaRes.quota };
      writeEdgeCache(edgeCache, ctx, cacheKey, { success: true, found: true, enriched }, PLACES_CACHE_TTL_SEC);
      return json(out);
    } catch (err) {
      return json({ error: `Google Places 富化連線失敗：${err?.message || "unknown"}` }, 502);
    }
  }

  // ── 3. POST /api/v1/maps/routes/transit (Routes Transit · 月上限 8,000) ──
  if (url.pathname === "/api/v1/maps/routes/transit") {
    const originWp = buildGoogleTransitWaypoint(body?.origin);
    const destWp = buildGoogleTransitWaypoint(body?.destination);
    if (!originWp || !destWp) {
      return json({ error: "起點或終點缺少有效座標或地址名稱" }, 400);
    }

    const languageCode = normalizeLanguageCode(body.languageCode);
    // 防呆：Google Routes API 嚴格拒絕過去時間（<= 現在 + 60s），不合法或已過期則安全省略改查即時班次
    let validDepartureTime = "";
    if (body.departureTime) {
      const parsedMs = Date.parse(String(body.departureTime));
      if (Number.isFinite(parsedMs) && parsedMs > Date.now() + 60_000) {
        validDepartureTime = new Date(parsedMs).toISOString();
      }
    }

    const depBucket = validDepartureTime ? validDepartureTime.slice(0, 15) : "now";
    const cacheKey = edgeCache
      ? new Request(
          `${url.origin}/__edge_cache/gmaps/transit?o=${encodeURIComponent(originWp.cacheTag)}&d=${encodeURIComponent(destWp.cacheTag)}&t=${encodeURIComponent(depBucket)}&lang=${languageCode}`,
          { method: "GET" }
        )
      : null;

    const cached = await readEdgeCache(edgeCache, cacheKey);
    if (cached) {
      return json({ ...cached, cached: true }, 200, { "X-Edge-Cache": "HIT" });
    }

    const quotaRes = await consumeQuotaFailClosed(env, "routes_transit", auth.userId || auth.keyId || "", auth.role === "admin");
    if (!quotaRes.ok) {
      return json({ error: quotaRes.error, ...(quotaRes.quota ? { quota: quotaRes.quota } : {}) }, quotaRes.status);
    }

    const upstreamBody = {
      origin: originWp.waypoint,
      destination: destWp.waypoint,
      travelMode: "TRANSIT",
      computeAlternativeRoutes: true,
      languageCode,
      ...(validDepartureTime ? { departureTime: validDepartureTime } : {}),
    };

    try {
      const upstream = await fetchWithTimeout(ROUTES_COMPUTE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": env.GOOGLE_MAPS_SERVER_KEY,
          "X-Goog-FieldMask": ROUTES_TRANSIT_FIELD_MASK,
        },
        body: JSON.stringify(upstreamBody),
      });
      const data = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        auditLog("gmaps_routes_transit_err", { status: upstream.status, msg: data?.error?.message || "" });
        return json({ error: data?.error?.message || `Google Routes 轉乘查詢失敗 (HTTP ${upstream.status})` }, 502);
      }

      const itineraries = normalizeGoogleTransitRoutes(data);
      const out = {
        success: true,
        ok: itineraries.length > 0,
        source: "google",
        itineraries,
        quota: quotaRes.quota,
      };
      writeEdgeCache(
        edgeCache,
        ctx,
        cacheKey,
        { success: true, ok: itineraries.length > 0, source: "google", itineraries },
        ROUTES_CACHE_TTL_SEC
      );
      return json(out);
    } catch (err) {
      return json({ error: `Google Routes 連線逾時或失敗：${err?.message || "unknown"}` }, 502);
    }
  }

  return json({ error: `找不到對應的 Google Maps 代理端點：${url.pathname}` }, 404);
}
