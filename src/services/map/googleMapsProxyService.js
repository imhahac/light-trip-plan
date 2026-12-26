/**
 * googleMapsProxyService.js
 * 前端呼叫 Cloudflare Worker Google Maps 省錢按需代理之統一服務層：
 * - 絕不於前端暴露 Google API Key，100% 經 Worker 登入認證與月／日 Fail-Closed 硬配額控管
 * - 僅於使用者明確點擊按需按鈕時呼叫（Pro 精準搜尋 / Enterprise 單點營業評價 / Routes 單段轉乘）
 */

import { resolveSyncAuthContext, fetchWithTeamAuthRetry, getStoredTeamJwt } from '../auth/teamAuthService';
import { isEffectivelyOffline } from '../sync/offlineModeService';
import { parseValidCoordPair } from '../../utils/geoUtils';
import { cleanPlaceQueryText } from './transitousService';

const HEALTH_CACHE_TTL_MS = 5 * 60 * 1000;
let healthCache = { endpoint: '', ts: 0, configured: false };

function buildHeaders(apiToken) {
    const headers = { 'Content-Type': 'application/json' };
    if (apiToken) {
        headers.Authorization = `Bearer ${apiToken}`;
    }
    return headers;
}

async function postMapsProxy(path, payload) {
    if (isEffectivelyOffline()) {
        throw new Error('目前為離線模式，無法使用 Google Maps 線上強化功能');
    }
    const { endpointUrl, apiToken, storedApiToken, hasTeamSession, hasAuth } = resolveSyncAuthContext();
    if (!endpointUrl || !hasAuth) {
        throw new Error('請先登入團隊帳號或設定雲端同步端點後方可使用 Google Maps 強化查詢');
    }
    const base = endpointUrl.replace(/\/+$/, '');
    const doFetch = (token) => {
        const clean = String(token || '').trim();
        const isManualApiToken = Boolean(clean && clean !== getStoredTeamJwt());
        return fetchWithTeamAuthRetry(`${base}${path}`, {
            method: 'POST',
            credentials: 'include',
            headers: buildHeaders(token),
            body: JSON.stringify(payload),
        }, { endpointUrl: base, isManualApiToken });
    };

    let res = await doFetch(apiToken);
    if (res.status === 401 && storedApiToken && hasTeamSession) {
        res = await doFetch('');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        const err = new Error(data?.error || `Google Maps 代理查詢失敗 (HTTP ${res.status})`);
        err.status = res.status;
        if (data?.quota) err.quota = data.quota;
        if (data?.notConfigured) err.notConfigured = true;
        throw err;
    }
    return data;
}

/**
 * 檢查目前同步端點是否已啟用 GOOGLE_MAPS_SERVER_KEY（5 分鐘快取，無額外負擔）
 */
export async function checkGoogleMapsProxyAvailable({ force = false } = {}) {
    if (isEffectivelyOffline()) return false;
    const { endpointUrl, hasAuth } = resolveSyncAuthContext();
    if (!endpointUrl || !hasAuth) return false;
    const base = endpointUrl.replace(/\/+$/, '');
    const now = Date.now();
    if (!force && healthCache.endpoint === base && now - healthCache.ts < HEALTH_CACHE_TTL_MS) {
        return healthCache.configured;
    }
    try {
        const res = await fetch(`${base}/api/v1/health`, { method: 'GET' });
        if (!res.ok) return false;
        const data = await res.json().catch(() => ({}));
        const configured = Boolean(data?.googleMapsProxyConfigured);
        healthCache = { endpoint: base, ts: Date.now(), configured };
        return configured;
    } catch {
        return false;
    }
}

export function clearGoogleMapsProxyCache() {
    healthCache = { endpoint: '', ts: 0, configured: false };
}

/**
 * 按需呼叫 Google Places API (New) Pro 精準搜尋（5,000 次/月免費額度，Worker 月硬上限 4,000）
 */
export async function searchPlacesWithGoogle({
    query,
    biasLat = null,
    biasLng = null,
    lang = 'zh-TW',
    maxResultCount = 5,
} = {}) {
    const q = String(query || '').trim();
    if (q.length < 2) return { places: [], quota: null };
    const bias = parseValidCoordPair(biasLat, biasLng);
    const data = await postMapsProxy('/api/v1/maps/places/search', {
        query: q,
        ...(bias ? { lat: bias.lat, lng: bias.lng } : {}),
        languageCode: lang,
        maxResultCount,
    });
    return {
        places: Array.isArray(data?.places) ? data.places : [],
        quota: data?.quota || null,
        cached: Boolean(data?.cached),
    };
}

/**
 * 按需呼叫 Google Places API (New) Enterprise 單點營業時間＋評價富化（1,000 次/月免費，Worker 月硬上限 850 / 日 30）
 */
export async function enrichPlaceWithGoogle({
    googlePlaceId = '',
    name = '',
    lat = null,
    lng = null,
    address = '',
    lang = 'zh-TW',
} = {}) {
    const coords = parseValidCoordPair(lat, lng);
    const data = await postMapsProxy('/api/v1/maps/places/enrich', {
        googlePlaceId: googlePlaceId || undefined,
        name: String(name || '').trim() || undefined,
        ...(coords ? { lat: coords.lat, lng: coords.lng } : {}),
        address: String(address || '').trim() || undefined,
        languageCode: lang,
    });
    return {
        found: Boolean(data?.found && data?.enriched),
        enriched: data?.enriched || null,
        quota: data?.quota || null,
        cached: Boolean(data?.cached),
    };
}

/**
 * 按需呼叫 Google Routes API (Transit) 單段日本／全球大眾運輸轉乘估算（10,000 次/月免費，Worker 月硬上限 8,000）
 */
function buildEndpointPayload(place) {
    if (!place) return null;
    const coords = parseValidCoordPair(place.lat, place.lng);
    if (coords) {
        return { lat: coords.lat, lng: coords.lng };
    }
    const placeId = String(place.googlePlaceId || '').trim().replace(/^places\//, '');
    const address = cleanPlaceQueryText(place.address || place.name || '');
    if (placeId || address) {
        return {
            ...(placeId ? { placeId } : {}),
            ...(address ? { address } : {}),
        };
    }
    return null;
}

export async function queryGoogleTransitRoute({
    from,
    to,
    departureIso = null,
    lang = 'zh-TW',
} = {}) {
    const origin = buildEndpointPayload(from);
    const destination = buildEndpointPayload(to);
    if (!origin || !destination) {
        throw new Error('起點或終點缺少有效座標或地點名稱，無法查詢 Google 轉乘路線');
    }
    const data = await postMapsProxy('/api/v1/maps/routes/transit', {
        origin,
        destination,
        ...(departureIso ? { departureTime: departureIso } : {}),
        languageCode: lang,
    });
    return {
        ok: Boolean(data?.ok && Array.isArray(data?.itineraries) && data.itineraries.length > 0),
        source: 'google',
        itineraries: Array.isArray(data?.itineraries) ? data.itineraries : [],
        quota: data?.quota || null,
        cached: Boolean(data?.cached),
    };
}

/**
 * 查詢本月／今日各 SKU 配額用量
 */
export async function fetchGoogleMapsQuota() {
    if (isEffectivelyOffline()) return null;
    const { endpointUrl, apiToken, storedApiToken, hasTeamSession, hasAuth } = resolveSyncAuthContext();
    if (!endpointUrl || !hasAuth) return null;
    const base = endpointUrl.replace(/\/+$/, '');
    const doFetch = (token) => fetch(`${base}/api/v1/maps/quota`, {
        method: 'GET',
        credentials: 'include',
        headers: buildHeaders(token),
    });
    let res = await doFetch(apiToken);
    if (res.status === 401 && storedApiToken && hasTeamSession) {
        res = await doFetch('');
    }
    if (!res.ok) return null;
    return res.json().catch(() => null);
}

// ── 24h 本機轉乘詳細路線快取 + 精簡 D1 摘要 (< 200 bytes) + 車資解析 ──────────────
import { STORAGE_KEYS } from '../../constants/storageKeys';

const TRANSIT_CACHE_KEY = STORAGE_KEYS.GOOGLE_TRANSIT_CACHE;
const TRANSIT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_TRANSIT_CACHE_ENTRIES = 30;

function makeTransitCacheKey(fromId, toId) {
    return `${String(fromId || '')}__${String(toId || '')}`;
}

export function saveTransitCache(fromId, toId, itineraries) {
    if (!fromId || !toId || !Array.isArray(itineraries) || itineraries.length === 0) return;
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
        const raw = window.localStorage.getItem(TRANSIT_CACHE_KEY);
        const store = raw ? JSON.parse(raw) : {};
        const now = Date.now();
        // 清理過期項目
        for (const k of Object.keys(store)) {
            if (!store[k] || now - (store[k].savedAt || 0) > TRANSIT_CACHE_TTL_MS) {
                delete store[k];
            }
        }
        store[makeTransitCacheKey(fromId, toId)] = {
            savedAt: now,
            itineraries: itineraries.slice(0, 2),
        };
        const keys = Object.keys(store);
        if (keys.length > MAX_TRANSIT_CACHE_ENTRIES) {
            keys
                .sort((a, b) => (store[a]?.savedAt || 0) - (store[b]?.savedAt || 0))
                .slice(0, keys.length - MAX_TRANSIT_CACHE_ENTRIES)
                .forEach((k) => delete store[k]);
        }
        window.localStorage.setItem(TRANSIT_CACHE_KEY, JSON.stringify(store));
    } catch {
        // localStorage 滿或無權限時靜默忽略
    }
}

export function loadTransitCache(fromId, toId) {
    if (!fromId || !toId) return null;
    if (typeof window === 'undefined' || !window.localStorage) return null;
    try {
        const raw = window.localStorage.getItem(TRANSIT_CACHE_KEY);
        if (!raw) return null;
        const store = JSON.parse(raw);
        const entry = store?.[makeTransitCacheKey(fromId, toId)];
        if (!entry || !Array.isArray(entry.itineraries)) return null;
        if (Date.now() - (entry.savedAt || 0) > TRANSIT_CACHE_TTL_MS) return null;
        return entry.itineraries;
    } catch {
        return null;
    }
}

/**
 * 產出 < 200 bytes 的精簡轉乘摘要，安全寫入 D1 trip_items（不碰觸 90KB 單筆上限）
 */
export function buildCompactLegTransitSummary(itinerary) {
    if (!itinerary) return null;
    const lineNames = Array.isArray(itinerary.legs)
        ? itinerary.legs
            .filter((l) => l.routeShortName && l.mode !== 'WALK')
            .map((l) => l.routeShortName)
            .slice(0, 3)
            .join(' → ')
        : '';
    return {
        durationMin: Number(itinerary.durationMin) || 0,
        transfers: Number(itinerary.transfers) || 0,
        fareText: String(itinerary.fareText || '').slice(0, 24),
        summary: lineNames.slice(0, 60),
        updatedAt: Date.now(),
    };
}

/**
 * 從 Google Routes fareText（如 "¥210"、"JPY 320"、"NT$35"、"$2.90"）解析金額與幣別供記帳
 */
export function parseFareText(fareText) {
    const raw = String(fareText || '').trim();
    if (!raw) return null;
    const numMatch = raw.replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
    if (!numMatch) return null;
    const amount = Number(numMatch[1]);
    if (!Number.isFinite(amount) || amount <= 0) return null;

    let currency = 'JPY';
    const upper = raw.toUpperCase();
    if (/NT\$|TWD/.test(upper)) currency = 'TWD';
    else if (/JPY|¥|￥|円/.test(upper)) currency = 'JPY';
    else if (/KRW|₩/.test(upper)) currency = 'KRW';
    else if (/EUR|€/.test(upper)) currency = 'EUR';
    else if (/GBP|£/.test(upper)) currency = 'GBP';
    else if (/HKD|HK\$/.test(upper)) currency = 'HKD';
    else if (/SGD|S\$/.test(upper)) currency = 'SGD';
    else if (/THB|฿/.test(upper)) currency = 'THB';
    else if (/USD|\$/.test(upper)) currency = 'USD';

    return { amount, currency };
}
