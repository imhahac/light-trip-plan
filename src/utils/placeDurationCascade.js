/**
 * placeDurationCascade.js
 * v0.5.0 功能 #1：停留時間（Duration）連動骨牌式時間軸重算引擎
 *
 * 規則（R-08）：
 * 1. 若第 1 站無預計時間，預設以 fallbackStartTime（09:00）起算。
 * 2. 遇 isLocked === true 站點時「絕對不改動」其時間；若前站推算抵達時間 > 鎖定站時間，
 *    回報 lockedCollisionWarning，並以該鎖定站時間重新作為後續站點的錨點。
 * 3. 推算時間超過 23:55（1435 分）時截斷至 23:55 並標註 overflowWarning。
 */

import { parseTimeToMinutes } from './dateHelpers';
import { getDistanceFromLatLonInKm } from './geoUtils';

const MAX_TIME_MINUTES = 23 * 60 + 55; // 23:55
const URBAN_TRANSIT_FALLBACK_KMH = 18; // 市區大眾運輸含步行轉乘均速估算

function hasValidCoord(p) {
    if (!p || p.lat === null || p.lat === undefined || p.lat === '' || p.lng === null || p.lng === undefined || p.lng === '') return false;
    const lat = Number(p.lat);
    const lng = Number(p.lng);
    return Number.isFinite(lat) && Number.isFinite(lng) && !(Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001);
}

/**
 * 將分鐘數格式化為 HH:mm
 */
export function formatMinutesToHHmm(totalMinutes) {
    const clamped = Math.max(0, Math.min(MAX_TIME_MINUTES, Math.round(totalMinutes)));
    const h = Math.floor(clamped / 60);
    const m = clamped % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * 依當日景點順序、各自停留時間（durationMin）與站間交通時間（legStatsMap），
 * 骨牌式重算未鎖定景點的開始時間。
 *
 * @param {Array<object>} places - 當日已排序景點陣列
 * @param {Record<string, { durationMinutes?: number }>} [legStatsMap={}] - 以 place.id 為鍵的往下一站交通資訊
 * @param {{ defaultDwellMin?: number, defaultTransitMin?: number, fallbackStartTime?: string, startIndex?: number }} [options={}]
 * @returns {{
 *   places: Array<object>,
 *   changedCount: number,
 *   warnings: Array<{ placeId: string, placeName: string, type: 'locked_collision' | 'overflow', delayMin?: number, expectedTime?: string, lockedTime?: string }>,
 *   usedFallbackStart: boolean
 * }}
 */
export function recalculateDayTimeline(places, legStatsMap = {}, options = {}) {
    if (!Array.isArray(places) || places.length === 0) {
        return { places: [], changedCount: 0, warnings: [], usedFallbackStart: false };
    }

    const defaultDwellMin = Number.isFinite(Number(options.defaultDwellMin)) ? Math.max(0, Number(options.defaultDwellMin)) : 60;
    const defaultTransitMin = Number.isFinite(Number(options.defaultTransitMin)) ? Math.max(0, Number(options.defaultTransitMin)) : 15;
    const fallbackStartMin = parseTimeToMinutes(options.fallbackStartTime || '09:00') ?? (9 * 60);
    const startIndex = Number.isInteger(options.startIndex) ? Math.max(0, Math.min(places.length - 1, options.startIndex)) : 0;

    const result = places.map((p) => ({ ...p }));
    const warnings = [];
    let changedCount = 0;
    let usedFallbackStart = false;

    // 決定起始錨點時間
    const anchorPlace = result[startIndex];
    let currentStartMin = parseTimeToMinutes(anchorPlace?.time);
    if (currentStartMin === null) {
        currentStartMin = fallbackStartMin;
        usedFallbackStart = true;
        if (!anchorPlace.isLocked) {
            const nextTime = formatMinutesToHHmm(currentStartMin);
            if (anchorPlace.time !== nextTime) {
                anchorPlace.time = nextTime;
                changedCount += 1;
            }
        }
    }

    for (let i = startIndex; i < result.length - 1; i++) {
        const cur = result[i];
        const next = result[i + 1];

        const curDwell = cur.durationMin !== null && cur.durationMin !== undefined && Number.isFinite(Number(cur.durationMin)) && Number(cur.durationMin) > 0
            ? Number(cur.durationMin)
            : defaultDwellMin;

        // 交通時間優先順序：1) 已實測持久化之大眾運輸摘要 → 2) legStatsMap 實測段間時間 → 3) 兩點座標市區均速估算 → 4) defaultTransitMin
        const persistedTransitMin = Number(next?.legTransitSummary?.durationMin);
        const legStat = legStatsMap?.[cur.id];
        let transitMin = defaultTransitMin;
        if (Number.isFinite(persistedTransitMin) && persistedTransitMin > 0) {
            transitMin = Math.round(persistedTransitMin);
        } else if (legStat && Number.isFinite(Number(legStat.durationMinutes)) && Number(legStat.durationMinutes) > 0) {
            transitMin = Math.round(Number(legStat.durationMinutes));
        } else if (hasValidCoord(cur) && hasValidCoord(next)) {
            const km = getDistanceFromLatLonInKm(Number(cur.lat), Number(cur.lng), Number(next.lat), Number(next.lng));
            if (Number.isFinite(km) && km > 0) {
                transitMin = Math.max(8, Math.round(((km * 1.3) / URBAN_TRANSIT_FALLBACK_KMH) * 60));
            }
        }

        const rawArrivalMin = currentStartMin + curDwell + transitMin;

        if (next.isLocked) {
            const lockedMin = parseTimeToMinutes(next.time);
            if (lockedMin !== null) {
                if (rawArrivalMin > lockedMin) {
                    warnings.push({
                        placeId: next.id,
                        placeName: next.name || '',
                        type: 'locked_collision',
                        delayMin: Math.round(rawArrivalMin - lockedMin),
                        expectedTime: formatMinutesToHHmm(Math.min(rawArrivalMin, MAX_TIME_MINUTES)),
                        lockedTime: next.time,
                    });
                }
                // R-08：鎖定點重置為下一段骨牌的新錨點
                currentStartMin = lockedMin;
            } else {
                // 鎖定站本身無時間，保留不改寫但順延游標
                currentStartMin = Math.min(rawArrivalMin, MAX_TIME_MINUTES);
            }
            continue;
        }

        const isOverflow = rawArrivalMin > MAX_TIME_MINUTES;
        const nextMin = isOverflow ? MAX_TIME_MINUTES : rawArrivalMin;
        const nextTimeStr = formatMinutesToHHmm(nextMin);

        if (isOverflow) {
            warnings.push({
                placeId: next.id,
                placeName: next.name || '',
                type: 'overflow',
                expectedTime: nextTimeStr,
            });
        }

        if (next.time !== nextTimeStr) {
            next.time = nextTimeStr;
            changedCount += 1;
        }
        currentStartMin = nextMin;
    }

    return {
        places: result,
        changedCount,
        warnings,
        usedFallbackStart,
    };
}
