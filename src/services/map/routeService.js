/**
 * routeService.js
 * 路線導航與轉向幾何服務：
 * 1. OSRM 駕車、步行、自行車路線計算 (免 Key，回傳 GeoJSON LineString 與耗時)
 * 2. Transitous 門到門大眾運輸行程
 * 3. 外部地圖 (Google Maps / CoMaps / Apple Maps) 一鍵導航深度連結
 */

import { logger } from '../../utils/logger';
import { isEffectivelyOffline } from '../sync/offlineModeService';
import { queryPublicTransitRoute, getGoogleMapsTransitUrl } from './transitousService';

const OSRM_TIMEOUT_MS = 8000;
const FALLBACK_SPEED_KMH = {
    walking: 4.5,
    cycling: 15,
    driving: 35,
    transit: 28,
};

function haversineKm(a, b) {
    const toRad = (deg) => (deg * Math.PI) / 180;
    const R = 6371;
    const dLat = toRad(Number(b.lat) - Number(a.lat));
    const dLng = toRad(Number(b.lng) - Number(a.lng));
    const s =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(Number(a.lat))) * Math.cos(toRad(Number(b.lat))) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

function buildFallbackRoute(coordinates, profile = 'driving') {
    const speed = FALLBACK_SPEED_KMH[profile] || 35;
    let dist = 0;
    const legs = [];
    for (let i = 1; i < coordinates.length; i++) {
        const segKm = haversineKm(coordinates[i - 1], coordinates[i]) * 1.22;
        dist += segKm;
        const segMin = Math.max(1, Math.round((segKm / speed) * 60));
        if (coordinates[i - 1]?.id) {
            legs.push({
                fromId: coordinates[i - 1].id,
                toId: coordinates[i]?.id || null,
                distanceKm: Math.round(segKm * 10) / 10,
                durationMinutes: segMin,
                mode: profile,
                estimated: true,
            });
        }
    }
    const totalMinutes = legs.length > 0
        ? legs.reduce((s, l) => s + l.durationMinutes, 0)
        : Math.max(1, Math.round((dist / speed) * 60));
    return {
        distanceKm: Math.round(dist * 10) / 10,
        durationMinutes: totalMinutes,
        legs,
        geometry: {
            type: 'LineString',
            coordinates: coordinates.map((c) => [Number(c.lng), Number(c.lat)]),
        },
        estimated: true,
        profile,
    };
}

/**
 * 依交通模式選擇對應的免費 OSRM 路網節點：
 * - walking -> routing.openstreetmap.de/routed-foot
 * - cycling -> routing.openstreetmap.de/routed-bike
 * - driving -> router.project-osrm.org (car)
 */
export function buildOsrmEndpointUrl(coordString, profile = 'driving') {
    if (profile === 'walking') {
        return `https://routing.openstreetmap.de/routed-foot/route/v1/driving/${coordString}?overview=full&geometries=geojson`;
    }
    if (profile === 'cycling') {
        return `https://routing.openstreetmap.de/routed-bike/route/v1/driving/${coordString}?overview=full&geometries=geojson`;
    }
    return `https://router.project-osrm.org/route/v1/driving/${coordString}?overview=full&geometries=geojson`;
}

/**
 * 透過 OSRM 計算實際道路行車/步行/自行車線段（含 8s Timeout、離線短路與自動均速降級）
 * @param {Array<{lat: number, lng: number}>} coordinates - 順序經緯度
 * @param {'driving' | 'walking' | 'cycling'} profile
 * @returns {Promise<{distanceKm: number, durationMinutes: number, geometry: Object, estimated?: boolean, profile: string}|null>}
 */
export async function getOSRMRoute(coordinates, profile = 'driving') {
    const valid = (coordinates || []).filter(
        (c) => c && c.lat !== null && c.lat !== undefined && c.lat !== '' &&
               c.lng !== null && c.lng !== undefined && c.lng !== '' &&
               Number.isFinite(Number(c.lat)) && Number.isFinite(Number(c.lng)) &&
               !(Math.abs(Number(c.lat)) < 0.0001 && Math.abs(Number(c.lng)) < 0.0001)
    );
    if (valid.length < 2) return null;

    if (isEffectivelyOffline()) {
        return buildFallbackRoute(valid, profile);
    }

    // OSRM 格式為: lng,lat;lng,lat;...
    const coordString = valid
        .map(c => `${Number(c.lng).toFixed(5)},${Number(c.lat).toFixed(5)}`)
        .join(';');

    const url = buildOsrmEndpointUrl(coordString, profile);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), OSRM_TIMEOUT_MS);

    try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) {
            logger.warn(`OSRM Route (${profile}) failed with status: ${res.status}, using fallback`);
            return buildFallbackRoute(valid, profile);
        }
        const data = await res.json();
        if (data.code !== 'Ok' || !data.routes || data.routes.length === 0) {
            return buildFallbackRoute(valid, profile);
        }

        const route = data.routes[0];
        const legs = Array.isArray(route.legs)
            ? route.legs.map((leg, idx) => ({
                fromId: valid[idx]?.id || null,
                toId: valid[idx + 1]?.id || null,
                distanceKm: Math.round(((Number(leg.distance) || 0) / 1000) * 10) / 10,
                durationMinutes: Math.max(1, Math.round((Number(leg.duration) || 0) / 60)),
                mode: profile,
                estimated: false,
            })).filter((l) => l.fromId)
            : [];
        return {
            distanceKm: Math.round((route.distance / 1000) * 10) / 10,
            durationMinutes: Math.max(1, Math.round(route.duration / 60)),
            legs,
            geometry: route.geometry,
            estimated: false,
            profile,
        };
    } catch (err) {
        logger.warn(`OSRM route (${profile}) error, using Haversine fallback:`, err);
        return buildFallbackRoute(valid, profile);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * 逐段依各景點的 travelModeToNext ('driving' | 'transit' | 'walking' | 'cycling') 計算多段路線並合併 GeoJSON
 * @param {Array<{ id: string, lat: number, lng: number, travelModeToNext?: string }>} places
 */
export async function getMultiLegRoute(places = []) {
    const valid = places.filter(
        (p) => Number.isFinite(Number(p?.lat)) && Number.isFinite(Number(p?.lng)) && !(Number(p.lat) === 0 && Number(p.lng) === 0)
    );
    if (valid.length < 2) return null;

    const legTasks = [];
    for (let i = 0; i < valid.length - 1; i++) {
        const from = valid[i];
        const to = valid[i + 1];
        const mode = from.travelModeToNext || 'driving';
        if (mode === 'transit') {
            legTasks.push(
                queryPublicTransitRoute(from, to).then((tRes) => {
                    const distKm = Math.round(haversineKm(from, to) * 1.2 * 10) / 10;
                    const best = tRes?.ok && tRes.itineraries?.[0] ? tRes.itineraries[0] : null;
                    if (best) {
                        const routeLabels = (best.legs || [])
                            .filter((l) => l.mode !== 'WALK' && l.routeShortName)
                            .map((l) => l.routeShortName)
                            .slice(0, 3);
                        return {
                            fromId: from.id,
                            toId: to.id,
                            mode: 'transit',
                            distanceKm: distKm,
                            durationMinutes: best.durationMin,
                            transfers: best.transfers ?? 0,
                            transitSummary: routeLabels.join(' → '),
                            transitUrl: tRes.fallbackUrl || getGoogleMapsTransitUrl(from, to),
                            estimated: false,
                            coordinates: [[Number(from.lng), Number(from.lat)], [Number(to.lng), Number(to.lat)]],
                        };
                    }
                    // 無即時 GTFS 覆蓋或離線時，依距離自動以鐵道/地鐵均速估算 + 候車緩衝
                    const speedKmh = distKm > 25 ? 55 : 24;
                    const estMinutes = Math.max(5, Math.round((distKm / speedKmh) * 60) + 6);
                    return {
                        fromId: from.id,
                        toId: to.id,
                        mode: 'transit',
                        distanceKm: distKm,
                        durationMinutes: estMinutes,
                        transitUrl: tRes?.fallbackUrl || getGoogleMapsTransitUrl(from, to),
                        estimated: true,
                        coordinates: [[Number(from.lng), Number(from.lat)], [Number(to.lng), Number(to.lat)]],
                    };
                })
            );
        } else {
            legTasks.push(
                getOSRMRoute([from, to], mode).then((res) => ({
                    fromId: from.id,
                    toId: to.id,
                    mode,
                    distanceKm: res?.distanceKm ?? 0,
                    durationMinutes: res?.durationMinutes ?? 0,
                    estimated: Boolean(res?.estimated),
                    coordinates: res?.geometry?.coordinates || [[Number(from.lng), Number(from.lat)], [Number(to.lng), Number(to.lat)]],
                }))
            );
        }
    }

    const legs = await Promise.all(legTasks);
    const mergedCoords = [];
    let totalDistanceKm = 0;
    let totalDurationMinutes = 0;

    legs.forEach((leg, idx) => {
        totalDistanceKm += leg.distanceKm;
        totalDurationMinutes += leg.durationMinutes;
        const pts = idx > 0 ? leg.coordinates.slice(1) : leg.coordinates;
        mergedCoords.push(...pts);
    });

    return {
        distanceKm: Math.round(totalDistanceKm * 10) / 10,
        durationMinutes: totalDurationMinutes,
        legs,
        geometry: {
            type: 'LineString',
            coordinates: mergedCoords,
        },
    };
}

/**
 * 產生 Google Maps 外部路徑規劃 URL (支援多中途點 waypoints)
 */
export function getGoogleMapsRouteUrl(places) {
    const valid = (Array.isArray(places) ? places : []).filter(
        (p) => p && p.lat !== null && p.lat !== undefined && p.lat !== '' &&
            p.lng !== null && p.lng !== undefined && p.lng !== '' &&
            Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng)) &&
            !(Number(p.lat) === 0 && Number(p.lng) === 0)
    );
    if (valid.length === 0) return 'https://www.google.com/maps';
    if (valid.length === 1) {
        return `https://www.google.com/maps/search/?api=1&query=${valid[0].lat},${valid[0].lng}`;
    }

    const origin = `${valid[0].lat},${valid[0].lng}`;
    const destination = `${valid[valid.length - 1].lat},${valid[valid.length - 1].lng}`;
    
    // 中途停靠點 (最多 9 個 waypoints)
    const waypoints = valid
        .slice(1, -1)
        .slice(0, 9)
        .map(p => `${p.lat},${p.lng}`)
        .join('|');

    let url = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(destination)}`;
    if (waypoints) {
        url += `&waypoints=${encodeURIComponent(waypoints)}`;
    }
    return url;
}

/**
 * 產生 CoMaps / Organic Maps 外部連結
 */
export function getCoMapsRouteUrl(places) {
    if (!places || places.length === 0) return 'https://comaps.app';
    const first = places[0];
    return `https://comaps.app/#map=14/${first.lat}/${first.lng}`;
}

/**
 * Transitous 大眾運輸行程查詢 (開放公車/鐵路/捷運)
 */
export async function getTransitousItinerary(fromCoord, toCoord, departureTime = null) {
    if (!fromCoord || !toCoord) return null;
    try {
        const timeParam = departureTime ? `&time=${encodeURIComponent(departureTime)}` : '';
        const url = `https://api.transitous.org/routing?from=${fromCoord.lat},${fromCoord.lng}&to=${toCoord.lat},${toCoord.lng}${timeParam}`;
        const res = await fetch(url);
        if (!res.ok) return null;
        return await res.json();
    } catch (e) {
        logger.warn('Transitous API unavailable, falling back:', e);
        return null;
    }
}
