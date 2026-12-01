import { describe, it, expect } from 'vitest';
import { fetchPublicHolidays, computeBridgeSuggestions } from '../holidayService';

describe('holidayService - Vacay Taiwan built-in holidays & bridge suggestions', () => {
    it('returns built-in Taiwan 2026 public holidays offline without hitting Nager.Date', async () => {
        const holidays = await fetchPublicHolidays(2026, 'TW');
        expect(holidays.length).toBeGreaterThanOrEqual(15);
        expect(holidays.some((h) => h.date === '2026-12-25')).toBe(true);
    });

    it('computes bridge-leave suggestions (請 X 休 Y) with >= 4 consecutive off days', async () => {
        const holidays = await fetchPublicHolidays(2026, 'TW');
        const suggestions = computeBridgeSuggestions(2026, holidays);
        expect(suggestions.length).toBeGreaterThan(0);
        for (const s of suggestions) {
            expect(s.totalDays).toBeGreaterThanOrEqual(4);
            expect(s.leaveNeeded).toBeLessThanOrEqual(4);
        }
    });
});
