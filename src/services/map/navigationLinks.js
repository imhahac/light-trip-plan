/**
 * navigationLinks.js
 * Multi-navigation-app deep links for single places (7 apps) and full-day routes (Google Maps & CoMaps).
 */

import { SAFE_GOOGLE_MAPS_URI_RE, haversineMeters } from '@shared';
import { isValidCoordPair, parseValidCoordPair } from '../../utils/geoUtils';
import { buildPlaceSearchQuery, cleanPlaceQueryText, isCancelledPlace, parseRouteEndpoints } from './transitousService';

function isValidCoord(lat, lng) {
    return isValidCoordPair(lat, lng);
}

const SAFE_PLACE_ID_RE = /^[a-zA-Z0-9_-]{8,128}$/;
const TRANSIT_KEYWORD_RE = /(新幹線|JR|電車|地鐵|地鉄|捷運|火車|特急|快線|巴士|公車|纜車|渡輪|郵輪|船|廣域券|周遊券|Pass|Express|Shinkansen|Line|Train|Subway|Metro|Bus)/i;

const TRAVEL_MODE_MAP = {
    driving: 'driving',
    walking: 'walking',
    transit: 'transit',
    bicycling: 'bicycling',
    cycling: 'bicycling',
};

const APPLE_DIRFLG_MAP = {
    driving: 'd',
    walking: 'w',
    transit: 'r',
    bicycling: 'd',
};

function normalizePlaceId(rawId) {
    const cleaned = String(rawId || '').trim().replace(/^places\//, '');
    return SAFE_PLACE_ID_RE.test(cleaned) ? cleaned : '';
}

function inferNavigationMode(place, { isRoute = false, fallbackMode = '' } = {}) {
    if (isRoute && place) {
        const combined = `${place.name || ''} ${place.address || ''}`;
        if (String(place.category || '').toLowerCase() === 'transport' || TRANSIT_KEYWORD_RE.test(combined)) {
            return 'transit';
        }
    }
    return TRAVEL_MODE_MAP[String(fallbackMode || '').toLowerCase()] || '';
}

function formatGooglePlaceEndpoint(place, idParamName, valueParamName) {
    if (!place) return '';
    const coords = parseValidCoordPair(place.lat, place.lng);
    const placeId = normalizePlaceId(place.googlePlaceId);
    const queryText = buildPlaceSearchQuery(place);

    if (placeId) {
        const label = queryText || (coords ? `${coords.lat.toFixed(6)},${coords.lng.toFixed(6)}` : placeId);
        return `${valueParamName}=${encodeURIComponent(label)}&${idParamName}=${encodeURIComponent(placeId)}`;
    }
    if (coords) {
        return `${valueParamName}=${coords.lat.toFixed(6)},${coords.lng.toFixed(6)}`;
    }
    if (queryText) {
        return `${valueParamName}=${encodeURIComponent(queryText)}`;
    }
    return '';
}

function resolveOriginPlaceForPrev(prevPlace) {
    if (!prevPlace) return null;
    if (isValidCoord(prevPlace.lat, prevPlace.lng) || normalizePlaceId(prevPlace.googlePlaceId)) {
        return prevPlace;
    }
    const route = parseRouteEndpoints(prevPlace);
    if (route?.destination) {
        return { ...prevPlace, name: route.destination, address: '' };
    }
    return prevPlace;
}

function isSameNavigationSpot(a, b) {
    if (!a || !b) return false;
    if (a.id && b.id && String(a.id) === String(b.id)) return true;
    const ca = parseValidCoordPair(a.lat, a.lng);
    const cb = parseValidCoordPair(b.lat, b.lng);
    if (ca && cb && haversineMeters(ca.lat, ca.lng, cb.lat, cb.lng) < 120) return true;
    const na = String(cleanPlaceQueryText(a.name || '') || '').trim().toLowerCase();
    const nb = String(cleanPlaceQueryText(b.name || '') || '').trim().toLowerCase();
    if (!na || !nb) return false;
    if (na === nb) return true;
    if (Math.min(na.length, nb.length) >= 5 && (na.includes(nb) || nb.includes(na))) return true;
    return false;
}

function hasUsableEndpoint(place) {
    if (!place) return false;
    return isValidCoord(place.lat, place.lng)
        || Boolean(normalizePlaceId(place.googlePlaceId))
        || Boolean(buildPlaceSearchQuery(place));
}

function formatApplePlaceEndpoint(place) {
    if (!place) return '';
    const coords = parseValidCoordPair(place.lat, place.lng);
    if (coords) {
        return `${coords.lat.toFixed(6)},${coords.lng.toFixed(6)}`;
    }
    const queryText = buildPlaceSearchQuery(place);
    return queryText ? encodeURIComponent(queryText) : '';
}

/**
 * 產生單一地點的 Google Maps 開啟連結（查看地點詳情／圖釘）：
 * 優先順序：安全 googleMapsUri → googlePlaceId → 精準經緯度座標 → 清洗後地址／名稱搜尋
 * @param {{ name?: string, address?: string, lat?: number|string|null, lng?: number|string|null, googlePlaceId?: string, googleMapsUri?: string }} place
 * @returns {string | null}
 */
export function getGoogleMapsPlaceUrl(place) {
    if (!place) return null;
    const rawUri = String(place.googleMapsUri || '').trim();
    if (rawUri && SAFE_GOOGLE_MAPS_URI_RE.test(rawUri)) {
        return rawUri;
    }
    const coords = parseValidCoordPair(place.lat, place.lng);
    const placeId = normalizePlaceId(place.googlePlaceId);
    const queryText = buildPlaceSearchQuery(place);

    if (placeId) {
        const q = queryText || (coords ? `${coords.lat.toFixed(6)},${coords.lng.toFixed(6)}` : placeId);
        return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}&query_place_id=${encodeURIComponent(placeId)}`;
    }
    if (coords) {
        return `https://www.google.com/maps/search/?api=1&query=${coords.lat.toFixed(6)},${coords.lng.toFixed(6)}`;
    }
    if (queryText) {
        return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(queryText)}`;
    }
    return null;
}

/**
 * 產生真正的路線導航連結（起點 → 目的地；單點時刻意省略 origin 讓 App 從「目前位置」出發）：
 * - 起迄路線卡（如「JR 東京站 → JR 越後湯澤站」）：origin=起點, destination=目的地（自動推斷 transit）
 * - 指定 originPlace（如「從上一站出發」）：origin=上一站, destination=此站
 * - 單一目的地：省略 origin / saddr → 手機即時 GPS 目前位置 → 目的地
 * @param {Object} place
 * @param {{ originPlace?: Object|null, mode?: string, provider?: 'google'|'apple', ignoreEmbeddedRoute?: boolean }} [options]
 * @returns {string | null}
 */
export function getPlaceDirectionsUrl(place, options = {}) {
    if (!place) return null;
    const {
        originPlace = null,
        mode = '',
        provider = 'google',
        ignoreEmbeddedRoute = false,
    } = options;

    const embeddedRoute = (!originPlace && !ignoreEmbeddedRoute) ? parseRouteEndpoints(place) : null;
    const navMode = inferNavigationMode(place, { isRoute: Boolean(embeddedRoute), fallbackMode: mode });

    if (provider === 'apple') {
        const dirflg = navMode ? `&dirflg=${APPLE_DIRFLG_MAP[navMode] || 'd'}` : '';
        if (embeddedRoute) {
            return `https://maps.apple.com/?saddr=${encodeURIComponent(embeddedRoute.origin)}&daddr=${encodeURIComponent(embeddedRoute.destination)}${dirflg}`;
        }
        const daddr = formatApplePlaceEndpoint(place);
        if (!daddr) return null;
        if (originPlace) {
            const saddr = formatApplePlaceEndpoint(originPlace);
            if (saddr) {
                return `https://maps.apple.com/?saddr=${saddr}&daddr=${daddr}${dirflg}`;
            }
        }
        const cleanLabel = cleanPlaceQueryText(place.name || '');
        const labelParam = cleanLabel ? `&q=${encodeURIComponent(cleanLabel)}` : '';
        return `https://maps.apple.com/?daddr=${daddr}${labelParam}${dirflg}`;
    }

    const modeParam = navMode ? `&travelmode=${navMode}` : '';
    if (embeddedRoute) {
        return `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(embeddedRoute.origin)}&destination=${encodeURIComponent(embeddedRoute.destination)}${modeParam}`;
    }
    const destPart = formatGooglePlaceEndpoint(place, 'destination_place_id', 'destination');
    if (!destPart) return null;
    if (originPlace) {
        const originPart = formatGooglePlaceEndpoint(originPlace, 'origin_place_id', 'origin');
        if (originPart) {
            return `https://www.google.com/maps/dir/?api=1&${originPart}&${destPart}${modeParam}`;
        }
    }
    return `https://www.google.com/maps/dir/?api=1&${destPart}${modeParam}`;
}

/**
 * 取得完整智慧導航上下文（供 DayPlaceCard 桌面選單與手機 Bottom Sheet 共用）
 * 優先順序：
 * 1. route: 路線卡 (A → B) 預設 A → B（副選項：目前位置 → A）
 * 2. from_prev: 第 2 站起預設 上一站 → 本站（副選項：改從目前位置出發）
 * 3. from_hotel: 第 1 站且當日有早晨出發飯店，預設 飯店 → 本站（副選項：改從目前位置出發）
 * 4. single: 無可用起點時，預設 目前位置 → 本站
 * @param {Object} place
 * @param {{ prevPlace?: Object|null, dayHotel?: Object|null, mode?: string }} [options]
 */
export function getPlaceNavigationContext(place, { prevPlace = null, dayHotel = null, mode = '' } = {}) {
    if (!place) {
        return {
            kind: 'single',
            routeEndpoints: null,
            originLabel: '',
            destLabel: '',
            travelMode: '',
            primaryUrl: null,
            secondaryAction: null,
            links: [],
        };
    }

    const cleanDest = cleanPlaceQueryText(place.name || '') || place.name || '';
    const routeEndpoints = parseRouteEndpoints(place);
    const effectiveFallbackMode = mode || prevPlace?.travelModeToNext || '';
    const travelMode = inferNavigationMode(place, { isRoute: Boolean(routeEndpoints), fallbackMode: effectiveFallbackMode });

    let kind = 'single';
    let originObj = null;
    let originLabel = '';
    let destLabel = cleanDest;

    if (routeEndpoints) {
        kind = 'route';
        originLabel = routeEndpoints.origin;
        destLabel = routeEndpoints.destination;
    } else if (prevPlace && !isCancelledPlace(prevPlace) && !isSameNavigationSpot(prevPlace, place)) {
        const candidatePrev = resolveOriginPlaceForPrev(prevPlace);
        if (candidatePrev && hasUsableEndpoint(candidatePrev)) {
            kind = 'from_prev';
            originObj = candidatePrev;
            originLabel = cleanPlaceQueryText(candidatePrev.name || '') || candidatePrev.name || '';
        }
    } else if (dayHotel && !isCancelledPlace(dayHotel) && !isSameNavigationSpot(dayHotel, place) && hasUsableEndpoint(dayHotel)) {
        kind = 'from_hotel';
        originObj = dayHotel;
        originLabel = cleanPlaceQueryText(dayHotel.name || '') || dayHotel.name || '';
    }

    const primaryUrl = kind === 'route'
        ? getPlaceDirectionsUrl(place, { mode: effectiveFallbackMode })
        : getPlaceDirectionsUrl(place, {
            originPlace: originObj,
            mode: effectiveFallbackMode,
            ignoreEmbeddedRoute: Boolean(originObj),
        });
    const appleUrl = kind === 'route'
        ? getPlaceDirectionsUrl(place, { mode: effectiveFallbackMode, provider: 'apple' })
        : getPlaceDirectionsUrl(place, {
            originPlace: originObj,
            mode: effectiveFallbackMode,
            provider: 'apple',
            ignoreEmbeddedRoute: Boolean(originObj),
        });

    let secondaryAction = null;
    if (kind === 'route' && routeEndpoints) {
        secondaryAction = {
            type: 'to_origin',
            originLabel: '',
            destLabel: routeEndpoints.origin,
            url: `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(routeEndpoints.origin)}`,
        };
    } else if ((kind === 'from_prev' || kind === 'from_hotel') && originObj) {
        const currentUrl = getPlaceDirectionsUrl(place, {
            mode: effectiveFallbackMode,
            ignoreEmbeddedRoute: true,
        });
        if (currentUrl) {
            secondaryAction = {
                type: 'from_current',
                originLabel: '',
                destLabel: cleanDest,
                url: currentUrl,
            };
        }
    }

    const links = [];
    if (primaryUrl) {
        links.push({ id: 'google', label: 'Google Maps', url: primaryUrl });
    }
    if (appleUrl) {
        links.push({ id: 'apple', label: 'Apple Maps', url: appleUrl });
    }

    if (isValidCoord(place.lat, place.lng)) {
        const lat = Number(place.lat).toFixed(6);
        const lng = Number(place.lng).toFixed(6);
        const encodedName = encodeURIComponent(cleanDest || `${lat},${lng}`);
        links.push(
            { id: 'comaps', label: 'CoMaps', url: `comaps://map?v=1&ll=${lat},${lng}&n=${encodedName}` },
            { id: 'organic', label: 'Organic Maps', url: `om://map?v=1&ll=${lat},${lng}&n=${encodedName}` },
            { id: 'osmand', label: 'OsmAnd', url: `https://osmand.net/go?lat=${lat}&lon=${lng}&z=16` },
            { id: 'waze', label: 'Waze', url: `https://waze.com/ul?ll=${lat},${lng}&navigate=yes` },
            { id: 'osm', label: 'OpenStreetMap', url: `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=16/${lat}/${lng}` }
        );
    }

    return {
        kind,
        routeEndpoints,
        originLabel,
        destLabel,
        travelMode,
        primaryUrl,
        secondaryAction,
        links,
    };
}

/**
 * Generate deep links for a place (Google/Apple now open true Directions; supports coordinate-less route/address fallback).
 * @param {{ name?: string, address?: string, lat?: number|null, lng?: number|null }} place
 * @param {{ prevPlace?: Object|null, mode?: string }} [options]
 * @returns {Array<{ id: string, label: string, url: string }>}
 */
export function getPlaceNavigationLinks(place, options = {}) {
    return getPlaceNavigationContext(place, options).links;
}

/**
 * Generate a multi-stop day route URL for Google Maps or CoMaps.
 * @param {Array<{ lat: number, lng: number, name?: string }>} places
 * @param {'driving' | 'walking' | 'transit' | 'bicycling'} [mode='driving']
 */
export function getDayNavigationLinks(places = [], mode = 'driving') {
    const nonCancelled = (places || []).filter((p) => p && !isCancelledPlace(p));
    const valid = nonCancelled.filter((p) => isValidCoord(p?.lat, p?.lng));
    if (valid.length === 0) {
        const firstSearchable = nonCancelled.find((p) => getGoogleMapsPlaceUrl(p));
        return {
            googleMapsUrl: firstSearchable ? getGoogleMapsPlaceUrl(firstSearchable) : null,
            coMapsUrl: null,
        };
    }

    if (valid.length === 1) {
        const p = valid[0];
        const label = cleanPlaceQueryText(p.name || '') || 'Stop';
        return {
            googleMapsUrl: getGoogleMapsPlaceUrl(p) || `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`,
            coMapsUrl: `comaps://map?v=1&ll=${p.lat},${p.lng}&n=${encodeURIComponent(label)}`,
        };
    }

    const origin = `${valid[0].lat},${valid[0].lng}`;
    const dest = `${valid[valid.length - 1].lat},${valid[valid.length - 1].lng}`;
    // Google Maps URLs 最多支援 9 個中途停留點
    const waypoints = valid.slice(1, -1).slice(0, 9).map((p) => `${p.lat},${p.lng}`).join('|');

    const travelModeMap = {
        driving: 'driving',
        walking: 'walking',
        transit: 'transit',
        bicycling: 'bicycling',
        cycling: 'bicycling',
    };
    const gMode = travelModeMap[mode] || 'driving';

    const googleMapsUrl = waypoints
        ? `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${dest}&waypoints=${encodeURIComponent(waypoints)}&travelmode=${gMode}`
        : `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${dest}&travelmode=${gMode}`;

    const coMapsType = gMode === 'walking' ? 'pedestrian' : gMode === 'bicycling' ? 'bicycle' : gMode === 'transit' ? 'transit' : 'vehicle';
    const startLabel = cleanPlaceQueryText(valid[0].name || '') || 'Start';
    const endLabel = cleanPlaceQueryText(valid[valid.length - 1].name || '') || 'End';
    const coMapsUrl = `comaps://route?sll=${valid[0].lat},${valid[0].lng}&saddr=${encodeURIComponent(startLabel)}&dll=${valid[valid.length - 1].lat},${valid[valid.length - 1].lng}&daddr=${encodeURIComponent(endLabel)}&type=${coMapsType}`;

    return { googleMapsUrl, coMapsUrl };
}
