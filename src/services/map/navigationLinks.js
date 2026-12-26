/**
 * navigationLinks.js
 * Multi-navigation-app deep links for single places (7 apps) and full-day routes (Google Maps & CoMaps).
 */

import { isValidCoordPair, parseValidCoordPair } from '../../utils/geoUtils';
import { buildPlaceSearchQuery, cleanPlaceQueryText, isCancelledPlace } from './transitousService';

function isValidCoord(lat, lng) {
    return isValidCoordPair(lat, lng);
}

const SAFE_GOOGLE_MAPS_URI_RE = /^https:\/\/(maps\.google\.com|www\.google\.com\/maps|maps\.app\.goo\.gl)\//i;

/**
 * 產生單一地點的 Google Maps 開啟連結：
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
    const placeId = String(place.googlePlaceId || '').trim().replace(/^places\//, '');
    const queryText = buildPlaceSearchQuery(place);

    if (placeId && /^[a-zA-Z0-9_-]{8,128}$/.test(placeId)) {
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
 * Generate deep links for a single place across 7 navigation apps.
 * @param {{ name?: string, lat: number, lng: number }} place
 * @returns {Array<{ id: string, label: string, url: string }>}
 */
export function getPlaceNavigationLinks(place) {
    if (!place || !isValidCoord(place.lat, place.lng)) return [];
    const lat = Number(place.lat).toFixed(6);
    const lng = Number(place.lng).toFixed(6);
    const cleanLabel = cleanPlaceQueryText(place.name || '');
    const encodedName = encodeURIComponent(cleanLabel || `${lat},${lng}`);
    const googleUrl = getGoogleMapsPlaceUrl(place) || `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;

    return [
        {
            id: 'google',
            label: 'Google Maps',
            url: googleUrl,
        },
        {
            id: 'apple',
            label: 'Apple Maps',
            url: `https://maps.apple.com/?ll=${lat},${lng}&q=${encodedName}`,
        },
        {
            id: 'comaps',
            label: 'CoMaps',
            url: `comaps://map?v=1&ll=${lat},${lng}&n=${encodedName}`,
        },
        {
            id: 'organic',
            label: 'Organic Maps',
            url: `om://map?v=1&ll=${lat},${lng}&n=${encodedName}`,
        },
        {
            id: 'osmand',
            label: 'OsmAnd',
            url: `https://osmand.net/go?lat=${lat}&lon=${lng}&z=16`,
        },
        {
            id: 'waze',
            label: 'Waze',
            url: `https://waze.com/ul?ll=${lat},${lng}&navigate=yes`,
        },
        {
            id: 'osm',
            label: 'OpenStreetMap',
            url: `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=16/${lat}/${lng}`,
        },
    ];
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
