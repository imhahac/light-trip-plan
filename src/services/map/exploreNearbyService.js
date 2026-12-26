/**
 * exploreNearbyService.js
 * 免 API Key 地圖「探索周邊」服務：
 * - 透過 OpenStreetMap Overpass API 查詢地圖中心半徑內周邊設施（限制 ≤ 5km、6s 逾時、10 分鐘記憶體快取）
 * - Overpass 逾時或限流時自動優雅降級為 Nominatim 搜尋
 */

import { parseValidCoordPair } from '../../utils/geoUtils';

export const EXPLORE_CATEGORIES = [
    { id: 'restaurant', label: '🍽️ 餐廳', osmFilter: '["amenity"~"^(restaurant|fast_food)$"]', nominatimQuery: 'restaurant' },
    { id: 'cafe', label: '☕ 咖啡', osmFilter: '["amenity"="cafe"]', nominatimQuery: 'cafe' },
    { id: 'convenience', label: '🏪 超商', osmFilter: '["shop"="convenience"]', nominatimQuery: 'convenience store' },
    { id: 'station', label: '🚉 車站', osmFilter: '["railway"~"^(station|subway_entrance)$"]', nominatimQuery: 'station' },
    { id: 'pharmacy', label: '💊 藥妝', osmFilter: '["amenity"="pharmacy"]', nominatimQuery: 'pharmacy' },
    { id: 'attraction', label: '📸 景點', osmFilter: '["tourism"~"^(attraction|museum|viewpoint)$"]', nominatimQuery: 'attraction' },
    { id: 'toilets', label: '🚻 廁所', osmFilter: '["amenity"="toilets"]', nominatimQuery: 'toilets' },
];

const CACHE_TTL_MS = 10 * 60 * 1000;
const OVERPASS_TIMEOUT_MS = 6000;
const MAX_RADIUS_METERS = 5000;
const cache = new Map();

function buildCacheKey(lat, lng, radiusMeters, categoryId) {
    return `${categoryId}:${lat.toFixed(3)},${lng.toFixed(3)}:${Math.round(radiusMeters / 250) * 250}`;
}

async function fetchWithTimeout(url, init = {}, timeoutMs = OVERPASS_TIMEOUT_MS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...init, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

/**
 * 查詢地圖中心點周邊指定分類的 POI（最多回傳 30 筆）
 * @param {{ lat: number, lng: number, radiusMeters?: number, categoryId: string }} params
 * @returns {Promise<{ source: 'cache'|'overpass'|'nominatim', items: Array<Object> }>}
 */
export async function searchNearbyPlaces({ lat, lng, radiusMeters = 1200, categoryId = 'restaurant' }) {
    const coords = parseValidCoordPair(lat, lng);
    if (!coords) {
        throw new Error('無效的地圖座標');
    }
    const { lat: numLat, lng: numLng } = coords;
    const category = EXPLORE_CATEGORIES.find((c) => c.id === categoryId) || EXPLORE_CATEGORIES[0];
    const safeRadius = Math.max(300, Math.min(MAX_RADIUS_METERS, Number(radiusMeters) || 1200));
    const key = buildCacheKey(numLat, numLng, safeRadius, category.id);

    const cached = cache.get(key);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
        return { source: 'cache', items: cached.items };
    }

    // 1. 優先呼叫 Overpass API
    const query = `[out:json][timeout:5];(node${category.osmFilter}(around:${safeRadius},${numLat},${numLng});way${category.osmFilter}(around:${safeRadius},${numLat},${numLng}););out center 30;`;
    try {
        const res = await fetchWithTimeout('https://overpass-api.de/api/interpreter', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: `data=${encodeURIComponent(query)}`,
        });
        if (res.ok) {
            const data = await res.json();
            const seen = new Set();
            const items = [];
            for (const el of data?.elements || []) {
                const elLat = el.lat ?? el.center?.lat;
                const elLng = el.lon ?? el.center?.lon;
                if (!Number.isFinite(elLat) || !Number.isFinite(elLng)) continue;
                const tags = el.tags || {};
                const name = tags['name:zh'] || tags['name:zh-Hant'] || tags.name || tags['name:en'] || '';
                if (!name && category.id !== 'toilets') continue;
                const displayName = name || '公共廁所';
                const dedupKey = `${displayName}_${elLat.toFixed(4)}_${elLng.toFixed(4)}`;
                if (seen.has(dedupKey)) continue;
                seen.add(dedupKey);
                items.push({
                    id: `osm_${el.type}_${el.id}`,
                    name: displayName,
                    category: category.id,
                    lat: elLat,
                    lng: elLng,
                    address: [tags['addr:city'], tags['addr:suburb'], tags['addr:street'], tags['addr:housenumber']].filter(Boolean).join(' ') || '',
                    openingHours: tags.opening_hours || '',
                    website: tags.website || '',
                });
                if (items.length >= 30) break;
            }
            cache.set(key, { ts: Date.now(), items });
            return { source: 'overpass', items };
        }
    } catch {
        // 逾時或限流時自動降級 Nominatim
    }

    // 2. 降級 Nominatim viewbox 查詢
    const delta = safeRadius / 111000;
    const viewbox = `${(numLng - delta).toFixed(5)},${(numLat + delta).toFixed(5)},${(numLng + delta).toFixed(5)},${(numLat - delta).toFixed(5)}`;
    const nomUrl = `https://nominatim.openstreetmap.org/search?format=json&limit=20&bounded=1&viewbox=${encodeURIComponent(viewbox)}&q=${encodeURIComponent(category.nominatimQuery)}`;
    const nomRes = await fetchWithTimeout(nomUrl, { headers: { Accept: 'application/json' } });
    if (!nomRes.ok) {
        throw new Error(`周邊探索服務暫時忙碌 (HTTP ${nomRes.status})`);
    }
    const nomList = await nomRes.json();
    const items = (Array.isArray(nomList) ? nomList : [])
        .map((item, idx) => {
            const parsed = parseValidCoordPair(item?.lat, item?.lon);
            if (!parsed) return null;
            return {
                id: `nom_${item.place_id || idx}`,
                name: String(item.display_name || '').split(',')[0].trim() || category.label,
                category: category.id,
                lat: parsed.lat,
                lng: parsed.lng,
                address: String(item.display_name || '').slice(0, 120),
                openingHours: '',
                website: '',
            };
        })
        .filter(Boolean);

    cache.set(key, { ts: Date.now(), items });
    return { source: 'nominatim', items };
}
