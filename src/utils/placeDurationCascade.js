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

const MAX_TIME_MINUTES = 23 * 60 + 55; // 23:55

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

        const legStat = legStatsMap?.[cur.id];
        const transitMin = legStat && Number.isFinite(Number(legStat.durationMinutes)) && Number(legStat.durationMinutes) > 0
            ? Math.round(Number(legStat.durationMinutes))
            : defaultTransitMin;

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
