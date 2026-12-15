/**
 * googleMapsProxyService.js
 * 前端呼叫 Cloudflare Worker Google Maps 省錢按需代理之統一服務層：
 * - 絕不於前端暴露 Google API Key，100% 經 Worker 登入認證與月／日 Fail-Closed 硬配額控管
 * - 僅於使用者明確點擊按需按鈕時呼叫（Pro 精準搜尋 / Enterprise 單點營業評價 / Routes 單段轉乘）
 */

import { resolveSyncAuthContext } from '../auth/teamAuthService';
import { isEffectivelyOffline } from '../sync/offlineModeService';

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
    const doFetch = (token) => fetch(`${base}${path}`, {
        method: 'POST',
        credentials: 'include',
        headers: buildHeaders(token),
        body: JSON.stringify(payload),
    });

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
    const data = await postMapsProxy('/api/v1/maps/places/search', {
        query: q,
        lat: Number.isFinite(Number(biasLat)) ? Number(biasLat) : undefined,
        lng: Number.isFinite(Number(biasLng)) ? Number(biasLng) : undefined,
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
    const data = await postMapsProxy('/api/v1/maps/places/enrich', {
        googlePlaceId: googlePlaceId || undefined,
        name: String(name || '').trim() || undefined,
        lat: Number.isFinite(Number(lat)) ? Number(lat) : undefined,
        lng: Number.isFinite(Number(lng)) ? Number(lng) : undefined,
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
export async function queryGoogleTransitRoute({
    from,
    to,
    departureIso = null,
    lang = 'zh-TW',
} = {}) {
    const oLat = Number(from?.lat);
    const oLng = Number(from?.lng);
    const dLat = Number(to?.lat);
    const dLng = Number(to?.lng);
    if (!Number.isFinite(oLat) || !Number.isFinite(oLng) || !Number.isFinite(dLat) || !Number.isFinite(dLng)) {
        throw new Error('起點或終點缺少有效座標，無法查詢 Google 轉乘路線');
    }
    const data = await postMapsProxy('/api/v1/maps/routes/transit', {
        origin: { lat: oLat, lng: oLng },
        destination: { lat: dLat, lng: dLng },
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
