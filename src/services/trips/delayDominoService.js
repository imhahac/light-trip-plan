/**
 * delayDominoService.js
 * TR-04：旅途現場「班機／交通延誤一鍵順延（+30m / +1h / +2h）」純邏輯引擎
 * - 從指定站點起向後順延所有未鎖定站點（保留 isLocked 預約站點不動）
 * - 自動偵測兩類衝突：
 *   1. lockedCollisions：順延後撞到已鎖定之預約餐廳／門票
 *   2. closingWarnings：順延後超過該景點營業時間或撞到公休日
 */
import { parseTimeToMinutes } from '../../utils/dateHelpers';
import { evaluateOpeningHours } from '../places/openingHoursService';

function formatMinutesToHHmm(totalMinutes) {
    const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMinutes)));
    const h = Math.floor(clamped / 60);
    const m = clamped % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * 將當日指定站點起的後續未鎖定行程往後順延 delayMinutes 分鐘
 * @param {Array<Object>} places
 * @param {number} startIndex
 * @param {number} delayMinutes
 * @param {string} [dayDate] YYYY-MM-DD
 */
export function applyIntraDayDelayShift(places = [], startIndex = 0, delayMinutes = 30, dayDate = '') {
    const list = Array.isArray(places) ? places : [];
    const shift = Number(delayMinutes) || 0;
    if (list.length === 0 || shift === 0) {
        return {
            updatedPlaces: list,
            changedIds: [],
            lockedCollisions: [],
            closingWarnings: [],
        };
    }

    const safeStart = Math.max(0, Math.min(list.length - 1, Number(startIndex) || 0));
    const updatedPlaces = list.map((p) => ({ ...p }));
    const changedIds = [];
    const lockedCollisions = [];
    const closingWarnings = [];

    let prevEndMin = null;

    for (let i = safeStart; i < updatedPlaces.length; i += 1) {
        const place = updatedPlaces[i];
        const origMin = parseTimeToMinutes(place.time || place.startTime);
        const duration = Math.max(15, Number(place.durationMin) || 60);

        if (place.isLocked && i > safeStart) {
            if (origMin !== null && prevEndMin !== null && prevEndMin > origMin) {
                lockedCollisions.push({
                    placeId: place.id,
                    placeName: place.name || '已鎖定站點',
                    lockedTime: place.time || place.startTime,
                    overlapMinutes: prevEndMin - origMin,
                });
            }
            if (origMin !== null) {
                prevEndMin = origMin + duration;
            }
            continue;
        }

        if (origMin !== null) {
            const rawShifted = origMin + shift;
            const shiftedMin = Math.min(23 * 60 + 55, rawShifted);
            const nextHHmm = formatMinutesToHHmm(shiftedMin);
            const nextPlace = {
                ...place,
                time: nextHHmm,
                ...(place.startTime ? { startTime: nextHHmm } : {}),
                updatedAt: Date.now(),
            };
            updatedPlaces[i] = nextPlace;
            changedIds.push(nextPlace.id);
            prevEndMin = shiftedMin + duration;

            if (rawShifted > 23 * 60 + 55) {
                closingWarnings.push({
                    placeId: nextPlace.id,
                    placeName: nextPlace.name || '景點',
                    newTime: nextHHmm,
                    reason: '順延後已跨午夜，暫定 23:55',
                });
            } else if (dayDate) {
                const status = evaluateOpeningHours(nextPlace, dayDate, nextHHmm);
                if (status && (status.severity === 'error' || status.severity === 'warning' || status.status === 'closed' || status.status === 'closing_soon')) {
                    closingWarnings.push({
                        placeId: nextPlace.id,
                        placeName: nextPlace.name || '景點',
                        newTime: nextHHmm,
                        reason: status.message || status.label || '可能超過營業時間',
                    });
                }
            }
        }
    }

    return {
        updatedPlaces,
        changedIds,
        lockedCollisions,
        closingWarnings,
    };
}
