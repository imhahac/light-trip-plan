/**
 * nearbyRadarService.js
 * F17：「下一站順路雷達」（500m 內超商／藥妝／廁所／投幣寄物櫃／咖啡廳）
 * - 零成本：透過 Google Maps 深連結備援 + OSM Overpass 免費查詢（離線自動短路、15 分鐘快取）
 */

import { parseValidCoordPair } from '../../utils/geoUtils';
import { isEffectivelyOffline } from '../sync/offlineModeService';

export const RADAR_CATEGORIES = [
    { id: 'convenience', label: '超商', emoji: '🏪', osmFilter: 'node["shop"="convenience"]', gmapsQuery: 'convenience store' },
    { id: 'pharmacy', label: '藥妝', emoji: '💊', osmFilter: 'node["amenity"="pharmacy"]', gmapsQuery: 'pharmacy drugstore' },
    { id: 'toilet', label: '廁所', emoji: '🚻', osmFilter: 'node["amenity"="toilets"]', gmapsQuery: 'public toilet' },
    { id: 'locker', label: '寄物櫃', emoji: '🧳', osmFilter: 'node["amenity"="luggage_locker"]', gmapsQuery: 'coin locker luggage' },
    { id: 'cafe', label: '咖啡', emoji: '☕', osmFilter: 'node["amenity"="cafe"]', gmapsQuery: 'cafe' },
];

const radarCache = new Map();
const CACHE_TTL_MS = 15 * 60 * 1000;

export function getNearbyGoogleMapsUrl(lat, lng, categoryId = 'convenience') {
    const coords = parseValidCoordPair(lat, lng);
    const cat = RADAR_CATEGORIES.find((c) => c.id === categoryId) || RADAR_CATEGORIES[0];
    if (!coords) {
        return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(cat.gmapsQuery)}`;
    }
    return `https://www.google.com/maps/search/${encodeURIComponent(cat.gmapsQuery)}/@${coords.lat.toFixed(5)},${coords.lng.toFixed(5)},16z`;
}

export async function fetchNearbyPlaces(lat, lng, categoryId = 'convenience', radiusMeters = 500) {
    const coords = parseValidCoordPair(lat, lng);
    if (!coords) return { items: [], source: 'invalid_coords' };
    if (isEffectivelyOffline()) return { items: [], source: 'offline' };

    const cat = RADAR_CATEGORIES.find((c) => c.id === categoryId) || RADAR_CATEGORIES[0];
    const cacheKey = `${coords.lat.toFixed(3)},${coords.lng.toFixed(3)}:${cat.id}:${radiusMeters}`;
    const hit = radarCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < CACHE_TTL_MS) {
        return { items: hit.items, source: 'cache' };
    }

    const query = `[out:json][timeout:6];${cat.osmFilter}(around:${radiusMeters},${coords.lat},${coords.lng});out 12;`;
    try {
        const res = await fetch('https://overpass-api.de/api/interpreter', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
            body: `data=${encodeURIComponent(query)}`,
        });
        if (!res.ok) return { items: [], source: 'http_error' };
        const data = await res.json();
        const items = (Array.isArray(data?.elements) ? data.elements : [])
            .map((el) => ({
                id: String(el.id),
                name: el.tags?.name || el.tags?.['name:ja'] || el.tags?.['name:en'] || cat.label,
                lat: el.lat,
                lng: el.lon,
                category: cat.id,
            }))
            .filter((x) => parseValidCoordPair(x.lat, x.lng));
        radarCache.set(cacheKey, { ts: Date.now(), items });
        return { items, source: 'overpass' };
    } catch {
        return { items: [], source: 'network_error' };
    }
}
