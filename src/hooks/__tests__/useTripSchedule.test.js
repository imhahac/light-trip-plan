import { describe, it, expect } from 'vitest';
import {
    buildTripSchedule,
    parseIsoDateUtc,
    formatIsoDateUtc,
    diffDaysUtc,
} from '../useTripSchedule';

describe('useTripSchedule / buildTripSchedule', () => {
    it('expands intermediate days with stayingHotels and excludes check-out day from staying', () => {
        const segments = [
            { id: 's1', date: '2026-04-01', from: 'TPE', to: 'NRT' },
            { id: 's2', date: '2026-04-05', from: 'NRT', to: 'TPE' },
        ];
        const hotels = [
            { id: 'h1', name: 'Shinjuku Hotel', checkIn: '2026-04-01', checkOut: '2026-04-05' },
        ];

        const schedule = buildTripSchedule(segments, hotels, []);
        expect(schedule).toHaveLength(5);
        expect(schedule.map((d) => `${d.dayNum}:${d.dateStr}`)).toEqual([
            '1:2026-04-01',
            '2:2026-04-02',
            '3:2026-04-03',
            '4:2026-04-04',
            '5:2026-04-05',
        ]);

        // Day 1: check-in, not staying
        expect(schedule[0].checkIns).toHaveLength(1);
        expect(schedule[0].stayingHotels).toHaveLength(0);

        // Day 2~4: intermediate free days with stayingHotels
        expect(schedule[1].isIntermediate).toBe(true);
        expect(schedule[1].isFreeDay).toBe(true);
        expect(schedule[1].stayingHotels.map((h) => h.id)).toEqual(['h1']);
        expect(schedule[3].stayingHotels.map((h) => h.id)).toEqual(['h1']);

        // Day 5: check-out, not staying
        expect(schedule[4].checkOuts).toHaveLength(1);
        expect(schedule[4].stayingHotels).toHaveLength(0);
    });

    it('folds long gaps (> 7 days or > 45 day span) into a single gap marker to prevent DOM explosion', () => {
        const segments = [
            { id: 's1', date: '2026-01-01', from: 'TPE', to: 'NRT' },
            { id: 's2', date: '2026-05-01', from: 'NRT', to: 'TPE' },
        ];

        const schedule = buildTripSchedule(segments, [], []);
        expect(schedule).toHaveLength(3);
        expect(schedule[0].type).toBe('day');
        expect(schedule[1].type).toBe('gap');
        expect(schedule[1].gapDays).toBe(119);
        expect(schedule[1].fromDate).toBe('2026-01-02');
        expect(schedule[1].toDate).toBe('2026-04-30');
        expect(schedule[2].type).toBe('day');
        expect(schedule[2].dayNum).toBe(121);
    });

    it('handles leap year UTC date progression accurately', () => {
        const segments = [
            { id: 's1', date: '2024-02-28', from: 'TPE', to: 'KIX' },
            { id: 's2', date: '2024-03-01', from: 'KIX', to: 'TPE' },
        ];
        const schedule = buildTripSchedule(segments, [], []);
        expect(schedule.map((d) => d.dateStr)).toEqual([
            '2024-02-28',
            '2024-02-29',
            '2024-03-01',
        ]);
        expect(diffDaysUtc(parseIsoDateUtc('2024-02-28'), parseIsoDateUtc('2024-03-01'))).toBe(2);
        expect(formatIsoDateUtc(parseIsoDateUtc('2024-02-29'))).toBe('2024-02-29');
    });

    it('only attaches placesByDateMap entries matching dates inside the trip range', () => {
        const segments = [
            { id: 's1', date: '2026-04-01', from: 'TPE', to: 'NRT' },
            { id: 's2', date: '2026-04-03', from: 'NRT', to: 'TPE' },
        ];
        const placesByDateMap = {
            '2026-04-02': { dayIndex: 1, places: [{ id: 'p1', name: '淺草寺' }] },
            '2025-12-25': { dayIndex: 0, places: [{ id: 'p_other', name: '他趟景點' }] },
        };

        const schedule = buildTripSchedule(segments, [], [], { placesByDateMap });
        expect(schedule.map((d) => d.dateStr)).toEqual(['2026-04-01', '2026-04-02', '2026-04-03']);
        expect(schedule[1].dayPlaces).toHaveLength(1);
        expect(schedule[1].dayPlaces[0].name).toBe('淺草寺');
        expect(schedule[1].dayPlacesIndex).toBe(1);
        expect(schedule[1].isFreeDay).toBe(false);
    });
});
