import { parseTimeToMinutes } from './dateHelpers';

/**
 * 檢查景點清單是否存在「相鄰兩站時間順序倒掛」
 * （例如 20:00 排在 09:30 之前）。
 * @param {Array<{ time?: string }>} places
 * @returns {boolean}
 */
export function hasTimeInversion(places) {
    if (!Array.isArray(places) || places.length < 2) return false;
    for (let i = 0; i < places.length - 1; i++) {
        const curMin = parseTimeToMinutes(places[i]?.time);
        const nextMin = parseTimeToMinutes(places[i + 1]?.time);
        if (curMin !== null && nextMin !== null && nextMin < curMin) {
            return true;
        }
    }
    return false;
}

/**
 * 依景點預計時間（HH:mm）由早到晚穩定排序，並重新指派連續 orderIndex。
 * 未設定時間的景點保留原相對順序置於有時間景點之後。
 * @param {Array<object>} places
 * @returns {Array<object>}
 */
export function sortPlacesByTime(places) {
    if (!Array.isArray(places) || places.length === 0) return [];
    const indexed = places.map((place, idx) => ({
        place,
        idx,
        minutes: parseTimeToMinutes(place?.time),
    }));

    indexed.sort((a, b) => {
        const aHas = a.minutes !== null;
        const bHas = b.minutes !== null;
        if (aHas && bHas) {
            if (a.minutes !== b.minutes) return a.minutes - b.minutes;
            return a.idx - b.idx;
        }
        if (aHas && !bHas) return -1;
        if (!aHas && bHas) return 1;
        return a.idx - b.idx;
    });

    return indexed.map(({ place }, idx) => ({
        ...place,
        orderIndex: idx,
    }));
}

/**
 * 將單一景點插入目標日程的正確時間位置，並回傳重算 orderIndex 後的完整陣列。
 * - 若新景點有設定有效時間，且目標日程已有帶時間景點，會依時間先後插入適當位置。
 * - 若新景點無時間，或目標日程皆無時間，則附加至尾端。
 * @param {Array<object>} existingPlaces
 * @param {object} newPlace
 * @returns {Array<object>}
 */
export function insertPlaceByTime(existingPlaces, newPlace) {
    const base = [...(Array.isArray(existingPlaces) ? existingPlaces : [])]
        .filter((p) => p && p.id !== newPlace.id)
        .sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));

    const newMin = parseTimeToMinutes(newPlace?.time);
    let insertIdx = base.length;

    if (newMin !== null) {
        let lastLeqIdx = -1;
        let firstTimedIdx = -1;
        for (let i = 0; i < base.length; i++) {
            const m = parseTimeToMinutes(base[i]?.time);
            if (m !== null) {
                if (firstTimedIdx === -1) firstTimedIdx = i;
                if (m <= newMin) lastLeqIdx = i;
            }
        }
        if (lastLeqIdx !== -1) {
            insertIdx = lastLeqIdx + 1;
        } else if (firstTimedIdx !== -1) {
            insertIdx = firstTimedIdx;
        }
    }

    const merged = [...base];
    merged.splice(insertIdx, 0, newPlace);
    return merged.map((p, idx) => ({
        ...p,
        orderIndex: idx,
    }));
}
