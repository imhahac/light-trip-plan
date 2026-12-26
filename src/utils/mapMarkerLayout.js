/**
 * mapMarkerLayout.js
 * 地圖標記分類、缺座標偵測、跨區跨距計算與同點微偏移（Micro-Spiderfy）純函式工具。
 */
import { getDistanceFromLatLonInKm, extractRegionName } from './geoUtils';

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

/**
 * 依當前地圖縮放層級的螢幕像素距離（預設 28px）群組視覺重疊站點，
 * 避免遠景 Zoom 7 下多站 100% 互相蓋死（例如 #6 蓋死 #2/#3/#4）。
 * @param {Array<Object>} laidOutPlaces
 * @param {(lngLat: [number, number]) => { x: number, y: number } | null} projectFn
 * @param {number} [pixelThreshold=28]
 */
export function groupPlacesByScreenProximity(laidOutPlaces = [], projectFn = null, pixelThreshold = 28) {
    const sorted = (Array.isArray(laidOutPlaces) ? laidOutPlaces : [])
        .slice()
        .sort((a, b) => (a._idx || 0) - (b._idx || 0));

    if (sorted.length === 0) return [];

    // 無投影函式時退化為逐點獨立渲染
    if (typeof projectFn !== 'function') {
        return sorted.map((p) => ({
            places: [p],
            count: 1,
            lat: p.displayLat ?? p.lat,
            lng: p.displayLng ?? p.lng,
            label: '',
        }));
    }

    const groups = [];
    for (const p of sorted) {
        const pLat = p.displayLat ?? p.lat;
        const pLng = p.displayLng ?? p.lng;
        let pt = null;
        try {
            pt = projectFn([pLng, pLat]);
        } catch {
            pt = null;
        }
        if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
            groups.push({
                places: [p],
                count: 1,
                latSum: pLat,
                lngSum: pLng,
                xSum: 0,
                ySum: 0,
                hasScreenPt: false,
            });
            continue;
        }

        let matched = null;
        let bestDist = Infinity;
        for (const g of groups) {
            if (!g.hasScreenPt) continue;
            const cx = g.xSum / g.count;
            const cy = g.ySum / g.count;
            const dist = Math.hypot(pt.x - cx, pt.y - cy);
            if (dist <= pixelThreshold && dist < bestDist) {
                bestDist = dist;
                matched = g;
            }
        }

        if (matched) {
            matched.places.push(p);
            matched.count += 1;
            matched.latSum += pLat;
            matched.lngSum += pLng;
            matched.xSum += pt.x;
            matched.ySum += pt.y;
        } else {
            groups.push({
                places: [p],
                count: 1,
                latSum: pLat,
                lngSum: pLng,
                xSum: pt.x,
                ySum: pt.y,
                hasScreenPt: true,
            });
        }
    }

    return groups.map((g) => {
        const ordered = g.places.slice().sort((a, b) => (a._idx || 0) - (b._idx || 0));
        const count = ordered.length;
        let label = '';
        if (count > 1 && count <= 4) {
            label = ordered
                .map((p) => (p.isAnchorStart || p.isAnchorEnd || p.category === 'hotel' ? '🏨' : String(p._idx)))
                .join('·');
        } else if (count > 4) {
            const firstToken = ordered[0].isAnchorStart || ordered[0].isAnchorEnd || ordered[0].category === 'hotel'
                ? '🏨'
                : String(ordered[0]._idx);
            label = `${firstToken}…+${count - 1}`;
        }
        return {
            places: ordered,
            count,
            lat: count === 1 ? (ordered[0].displayLat ?? ordered[0].lat) : g.latSum / count,
            lng: count === 1 ? (ordered[0].displayLng ?? ordered[0].lng) : g.lngSum / count,
            label,
        };
    });
}

function inferZoneLabel(places = [], fallbackIndex = 1) {
    const counts = new Map();
    const bump = (raw) => {
        const clean = String(raw || '').trim();
        if (!clean || clean.length < 2) return;
        counts.set(clean, (counts.get(clean) || 0) + 1);
    };

    for (const p of places) {
        const text = `${p.address || ''} ${p.name || ''}`;
        const jpStation = text.match(/(越後湯澤|湯澤|箱根|河口湖|熱海|鎌倉|江之島|橫濱|横浜|東京|新宿|澀谷|淺草|上野|京都|大阪|名古屋|札幌|福岡|沖縄|沖繩|那霸)/);
        if (jpStation) {
            bump(jpStation[1]);
            continue;
        }
        const reg = extractRegionName(p.address || '');
        if (reg) {
            bump(reg.replace(/(?:市區|市|區|都|縣|府)$/, '').trim() || reg);
            continue;
        }
        const nameReg = extractRegionName(p.name || '');
        if (nameReg) {
            bump(nameReg.replace(/(?:市區|市|區|都|縣|府)$/, '').trim() || nameReg);
        }
    }

    let best = '';
    let bestCount = 0;
    for (const [label, c] of counts.entries()) {
        if (c > bestCount) {
            best = label;
            bestCount = c;
        }
    }
    return best || `區域 ${fallbackIndex}`;
}

/**
 * 將跨區行程的座標站點依地理半徑（預設 25 km）分為多個區域，供一鍵快速聚焦切換
 */
export function clusterGeographicZones(validPlaces = [], radiusKm = 25) {
    const zones = [];
    for (const p of Array.isArray(validPlaces) ? validPlaces : []) {
        const lat = Number(p?.lat);
        const lng = Number(p?.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

        let matched = null;
        let bestDist = Infinity;
        for (const z of zones) {
            const d = getDistanceFromLatLonInKm(lat, lng, z.latSum / z.places.length, z.lngSum / z.places.length) || 0;
            if (d <= radiusKm && d < bestDist) {
                bestDist = d;
                matched = z;
            }
        }
        if (matched) {
            matched.places.push(p);
            matched.latSum += lat;
            matched.lngSum += lng;
            matched.minLat = Math.min(matched.minLat, lat);
            matched.maxLat = Math.max(matched.maxLat, lat);
            matched.minLng = Math.min(matched.minLng, lng);
            matched.maxLng = Math.max(matched.maxLng, lng);
        } else {
            zones.push({
                places: [p],
                latSum: lat,
                lngSum: lng,
                minLat: lat,
                maxLat: lat,
                minLng: lng,
                maxLng: lng,
            });
        }
    }

    zones.sort((a, b) => b.places.length - a.places.length);

    return zones.map((z, idx) => ({
        id: `zone_${idx}`,
        label: inferZoneLabel(z.places, idx + 1),
        places: z.places,
        count: z.places.length,
        center: { lat: z.latSum / z.places.length, lng: z.lngSum / z.places.length },
        bounds: {
            minLat: z.minLat,
            maxLat: z.maxLat,
            minLng: z.minLng,
            maxLng: z.maxLng,
        },
    }));
}
