/**
 * mapMarkerLayout.js
 * 地圖標記分類、缺座標偵測、跨區跨距計算與同點微偏移（Micro-Spiderfy）純函式工具。
 */
import { getDistanceFromLatLonInKm } from './geoUtils';

const EXACT_OVERLAP_CELL_DEG = 0.0002; // ~22m
const MICRO_OFFSET_RADIUS_DEG = 0.00018; // ~18m 輕微展開防 100% 疊死

/**
 * 將當日景點拆分為「有效座標」與「缺座標」並計算最大跨距（公里）
 */
export function classifyMapPlaces(places = []) {
    const validPlaces = [];
    const missingCoordPlaces = [];
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;

    (Array.isArray(places) ? places : []).forEach((place, index) => {
        if (!place) return;
        const _idx = index + 1;
        const hasLat = place.lat !== '' && place.lat !== null && place.lat !== undefined;
        const hasLng = place.lng !== '' && place.lng !== null && place.lng !== undefined;
        const lat = Number(place.lat);
        const lng = Number(place.lng);
        if (
            !hasLat || !hasLng
            || !Number.isFinite(lat) || !Number.isFinite(lng)
            || Math.abs(lat) > 90 || Math.abs(lng) > 180
            || (lat === 0 && lng === 0)
        ) {
            missingCoordPlaces.push({ ...place, _idx });
            return;
        }
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
        validPlaces.push({ ...place, lat, lng, _idx });
    });

    const maxSpanKm = validPlaces.length >= 2
        ? (getDistanceFromLatLonInKm(minLat, minLng, maxLat, maxLng) || 0)
        : 0;

    return { validPlaces, missingCoordPlaces, maxSpanKm };
}

/**
 * 針對同座標或距離 < 22m 的重疊站點套用微小環形偏移，避免編號標記 100% 互相蓋死
 */
export function applyOverlapMicroOffsets(validPlaces = []) {
    const groups = new Map();
    validPlaces.forEach((p, i) => {
        const cellLat = Math.round(p.lat / EXACT_OVERLAP_CELL_DEG);
        const cellLng = Math.round(p.lng / EXACT_OVERLAP_CELL_DEG);
        const key = `${cellLat}:${cellLng}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(i);
    });

    const result = validPlaces.map((p) => ({
        ...p,
        displayLat: p.lat,
        displayLng: p.lng,
        overlapGroupSize: 1,
    }));

    for (const indices of groups.values()) {
        if (indices.length <= 1) continue;
        const n = indices.length;
        indices.forEach((placeIdx, k) => {
            const angle = (2 * Math.PI * k) / n;
            const p = result[placeIdx];
            result[placeIdx] = {
                ...p,
                displayLat: p.lat + Math.sin(angle) * MICRO_OFFSET_RADIUS_DEG,
                displayLng: p.lng + Math.cos(angle) * MICRO_OFFSET_RADIUS_DEG,
                overlapGroupSize: n,
            };
        });
    }

    return result;
}
