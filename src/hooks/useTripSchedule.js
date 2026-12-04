import { useMemo } from 'react';

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86400000;

export const DEFAULT_MAX_CONTINUOUS_DAYS = 45;
export const DEFAULT_MAX_INLINE_GAP_DAYS = 7;

export function parseIsoDateUtc(dateStr) {
    if (typeof dateStr !== 'string') return null;
    const match = ISO_DATE_RE.exec(dateStr.trim());
    if (!match) return null;
    const y = Number(match[1]);
    const m = Number(match[2]);
    const d = Number(match[3]);
    const ms = Date.UTC(y, m - 1, d);
    const check = new Date(ms);
    if (
        check.getUTCFullYear() !== y ||
        check.getUTCMonth() !== m - 1 ||
        check.getUTCDate() !== d
    ) {
        return null;
    }
    return ms;
}

export function formatIsoDateUtc(ms) {
    return new Date(ms).toISOString().slice(0, 10);
}

export function diffDaysUtc(startMs, endMs) {
    return Math.round((endMs - startMs) / MS_PER_DAY);
}

/**
 * 純函式版行程時間軸計算（方便直接進行單元測試）
 */
export function buildTripSchedule(
    segments = [],
    matchedHotels = [],
    matchedActivities = [],
    options = {}
) {
    const {
        includeIntermediateDays = true,
        maxContinuousDays = DEFAULT_MAX_CONTINUOUS_DAYS,
        maxInlineGapDays = DEFAULT_MAX_INLINE_GAP_DAYS,
        placesByDateMap = null,
    } = options;

    const safeSegments = Array.isArray(segments) ? segments : [];
    const safeHotels = Array.isArray(matchedHotels) ? matchedHotels : [];
    const safeActivities = Array.isArray(matchedActivities) ? matchedActivities : [];

    const rawDates = [
        ...safeSegments.map((s) => s?.date),
        ...safeSegments.map((s) => s?.arrivalDate),
        ...safeHotels.map((h) => h?.checkIn),
        ...safeHotels.map((h) => h?.checkOut),
        ...safeActivities
            .filter((a) => !a?.endDate || a.endDate === a.startDate)
            .map((a) => a?.startDate),
    ];

    const dateSet = new Set();
    for (const d of rawDates) {
        if (parseIsoDateUtc(d) !== null) dateSet.add(d.trim());
    }

    if (dateSet.size === 0) return [];

    const initialSorted = Array.from(dateSet).sort();
    const minDateStr = initialSorted[0];
    const maxDateStr = initialSorted[initialSorted.length - 1];

    // 僅納入落在此趟行程日期區間內的每日景點日期，避免跨趟污染
    if (placesByDateMap && typeof placesByDateMap === 'object') {
        for (const [dateStr, entry] of Object.entries(placesByDateMap)) {
            if (
                entry?.places?.length > 0 &&
                parseIsoDateUtc(dateStr) !== null &&
                dateStr >= minDateStr &&
                dateStr <= maxDateStr
            ) {
                dateSet.add(dateStr);
            }
        }
    }

    const sortedEventDates = Array.from(dateSet).sort();
    const minMs = parseIsoDateUtc(sortedEventDates[0]);
    const maxMs = parseIsoDateUtc(sortedEventDates[sortedEventDates.length - 1]);
    const totalSpanDays = diffDaysUtc(minMs, maxMs) + 1;

    const buildDayEntry = (dateStr, ms, isIntermediate = false) => {
        const dayNum = diffDaysUtc(minMs, ms) + 1;
        const flights = safeSegments.filter((s) => s?.date === dateStr);
        const checkIns = safeHotels.filter((h) => h?.checkIn === dateStr);
        const checkOuts = safeHotels.filter((h) => h?.checkOut === dateStr);
        const stayingHotels = safeHotels.filter(
            (h) => h?.checkIn && h?.checkOut && h.checkIn < dateStr && dateStr < h.checkOut
        );
        const activities = safeActivities.filter(
            (a) => a?.startDate === dateStr && (!a?.endDate || a.endDate === a.startDate)
        );
        const placesEntry = placesByDateMap?.[dateStr] || null;
        const dayPlaces = placesEntry?.places || [];
        const isFreeDay =
            flights.length === 0 &&
            checkIns.length === 0 &&
            checkOuts.length === 0 &&
            activities.length === 0 &&
            dayPlaces.length === 0;

        return {
            type: 'day',
            dateStr,
            dayNum,
            isIntermediate,
            isFreeDay,
            flights,
            checkIns,
            checkOuts,
            stayingHotels,
            activities,
            dayPlaces,
            dayPlacesIndex: placesEntry?.dayIndex ?? null,
        };
    };

    const result = [];

    for (let i = 0; i < sortedEventDates.length; i++) {
        const currDate = sortedEventDates[i];
        const currMs = parseIsoDateUtc(currDate);

        if (i > 0 && includeIntermediateDays) {
            const prevDate = sortedEventDates[i - 1];
            const prevMs = parseIsoDateUtc(prevDate);
            const gap = diffDaysUtc(prevMs, currMs) - 1;

            if (gap > 0) {
                if (totalSpanDays <= maxContinuousDays && gap <= maxInlineGapDays) {
                    for (let k = 1; k <= gap; k++) {
                        const midMs = prevMs + k * MS_PER_DAY;
                        const midDateStr = formatIsoDateUtc(midMs);
                        result.push(buildDayEntry(midDateStr, midMs, true));
                    }
                } else {
                    const fromDate = formatIsoDateUtc(prevMs + MS_PER_DAY);
                    const toDate = formatIsoDateUtc(currMs - MS_PER_DAY);
                    const gapStayingHotels = safeHotels.filter(
                        (h) => h?.checkIn && h?.checkOut && h.checkIn <= prevDate && currDate <= h.checkOut
                    );
                    result.push({
                        type: 'gap',
                        id: `gap-${prevDate}-${currDate}`,
                        fromDate,
                        toDate,
                        gapDays: gap,
                        stayingHotels: gapStayingHotels,
                    });
                }
            }
        }

        result.push(buildDayEntry(currDate, currMs, false));
    }

    return result;
}

/**
 * useTripSchedule.js ── 行程時間軸佈局 Hook (Timeline Layout)
 */
export const useTripSchedule = (
    segments,
    matchedHotels,
    matchedActivities,
    options = {}
) => {
    const {
        includeIntermediateDays = true,
        maxContinuousDays = DEFAULT_MAX_CONTINUOUS_DAYS,
        maxInlineGapDays = DEFAULT_MAX_INLINE_GAP_DAYS,
        placesByDateMap = null,
    } = options;

    return useMemo(
        () =>
            buildTripSchedule(segments, matchedHotels, matchedActivities, {
                includeIntermediateDays,
                maxContinuousDays,
                maxInlineGapDays,
                placesByDateMap,
            }),
        [
            segments,
            matchedHotels,
            matchedActivities,
            includeIntermediateDays,
            maxContinuousDays,
            maxInlineGapDays,
            placesByDateMap,
        ]
    );
};
