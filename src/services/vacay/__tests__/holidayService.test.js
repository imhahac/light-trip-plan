import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    fetchPublicHolidays,
    computeBridgeSuggestions,
    parseTaiwanCalendarJson,
    getDefaultVacayYear,
    getVacayYearRange,
} from '../holidayService';

describe('holidayService - Vacay Taiwan auto-sync, offline fallback & dynamic years', () => {
    beforeEach(() => {
        window.localStorage.clear();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('falls back to built-in Taiwan 2026 public holidays when remote fetch fails/offline', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
        const holidays = await fetchPublicHolidays(2026, 'TW');
        expect(holidays.length).toBeGreaterThanOrEqual(15);
        expect(holidays.some((h) => h.date === '2026-12-25')).toBe(true);
        expect(holidays[0].source).toBe('builtin');
    });

    it('parses TaiwanCalendar JSON, excludes regular weekends and makeup workdays, and caches result', async () => {
        const sample = [
            { date: '20280101', week: '六', isHoliday: true, description: '開國紀念日' },
            { date: '20280102', week: '日', isHoliday: true, description: '' },
            { date: '20280122', week: '六', isHoliday: false, description: '補行上班' },
            { date: '20280126', week: '三', isHoliday: true, description: '春節初一' },
        ];
        expect(parseTaiwanCalendarJson(sample, 2028)).toEqual([
            { date: '2028-01-01', localName: '開國紀念日', name: '開國紀念日', countryCode: 'TW', source: 'taiwan-calendar' },
            { date: '2028-01-26', localName: '春節初一', name: '春節初一', countryCode: 'TW', source: 'taiwan-calendar' },
        ]);

        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => sample,
        });
        vi.stubGlobal('fetch', fetchMock);

        const first = await fetchPublicHolidays(2028, 'TW');
        expect(first).toHaveLength(2);
        expect(fetchMock).toHaveBeenCalledTimes(1);

        // Second call hits 30-day localStorage cache without extra fetch
        const second = await fetchPublicHolidays(2028, 'TW');
        expect(second).toHaveLength(2);
        expect(fetchMock).toHaveBeenCalledTimes(1);

        // forceRefresh bypasses cache
        const refreshed = await fetchPublicHolidays(2028, 'TW', { forceRefresh: true });
        expect(refreshed).toHaveLength(2);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('computes bridge-leave suggestions (請 X 休 Y) with >= 4 consecutive off days', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
        const holidays = await fetchPublicHolidays(2026, 'TW');
        const suggestions = computeBridgeSuggestions(2026, holidays);
        expect(suggestions.length).toBeGreaterThan(0);
        for (const s of suggestions) {
            expect(s.totalDays).toBeGreaterThanOrEqual(4);
            expect(s.leaveNeeded).toBeLessThanOrEqual(4);
        }
    });

    it('defaults Vacay year to current year and computes rolling quick-select range', () => {
        const defaultYear = getDefaultVacayYear(new Date('2028-03-15T00:00:00Z'));
        expect(defaultYear).toBe(2028);
        expect(getVacayYearRange(defaultYear)).toEqual({
            minYear: 2026,
            maxYear: 2031,
            quickYears: [2027, 2028, 2029],
        });
    });
});
