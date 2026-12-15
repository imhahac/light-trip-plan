import { describe, it, expect } from 'vitest';
import {
    parseOsmOpeningHours,
    normalizeOpeningHours,
    evaluateOpeningHours,
} from '../openingHoursService';

describe('openingHoursService', () => {
    it('parses OSM opening_hours strings including 24/7, closed days, and overnight ranges', () => {
        expect(parseOsmOpeningHours('24/7')).toMatchObject({ is24h: true, closedDays: [] });

        const museum = parseOsmOpeningHours('Tu-Su 09:30-17:30; Mo off');
        expect(museum).toMatchObject({
            open: '09:30',
            close: '17:30',
            closedDays: [1],
            is24h: false,
        });

        const izakaya = parseOsmOpeningHours('Mo-Sa 18:00-02:00');
        expect(izakaya).toMatchObject({
            open: '18:00',
            close: '02:00',
            closedDays: [0],
        });
    });

    it('handles dual-mode openingHours (legacy OSM string + structured object, R-01)', () => {
        // 2026-12-28 is Monday (dayOfWeek = 1)
        const legacyPlace = { name: '美術館', time: '11:00', openingHours: 'Tu-Su 09:30-17:30; Mo off' };
        const res = evaluateOpeningHours(legacyPlace, '2026-12-28');
        expect(res?.status).toBe('CLOSED_TODAY');

        const structured = normalizeOpeningHours({ open: '10:00', close: '20:00', closedDays: [2] });
        expect(structured).toMatchObject({ open: '10:00', close: '20:00', closedDays: [2] });
    });

    it('evaluates OUTSIDE_HOURS, CLOSING_SOON, overnight hours (R-09), and 24/7 without false positives', () => {
        // 2026-12-24 is Thursday (dayOfWeek = 4)
        const shop = { name: '百貨', time: '20:30', openingHours: { open: '10:00', close: '20:00', closedDays: [] } };
        expect(evaluateOpeningHours(shop, '2026-12-24')?.status).toBe('OUTSIDE_HOURS');

        const soon = { name: '百貨', time: '19:40', openingHours: { open: '10:00', close: '20:00', closedDays: [] } };
        expect(evaluateOpeningHours(soon, '2026-12-24')?.status).toBe('CLOSING_SOON');

        const dwellOverflow = { name: '美術館', time: '16:30', durationMin: 90, openingHours: { open: '09:00', close: '17:30', closedDays: [] } };
        expect(evaluateOpeningHours(dwellOverflow, '2026-12-24')?.status).toBe('CLOSING_SOON');

        // Overnight izakaya 18:00-02:00: 21:00 should be OPEN (no warning), 01:40 should be CLOSING_SOON
        const ramenOk = { name: '拉麵', time: '21:00', openingHours: { open: '18:00', close: '02:00', closedDays: [] } };
        expect(evaluateOpeningHours(ramenOk, '2026-12-24')).toBeNull();

        const ramenLate = { name: '拉麵', time: '01:40', openingHours: { open: '18:00', close: '02:00', closedDays: [] } };
        expect(evaluateOpeningHours(ramenLate, '2026-12-24')?.status).toBe('CLOSING_SOON');

        // 24/7 never warns
        const donki = { name: '唐吉訶德', time: '03:00', openingHours: '24/7' };
        expect(evaluateOpeningHours(donki, '2026-12-24')).toBeNull();

        // Unparseable complex OSM string never false-warns
        const complex = { name: '神社', time: '14:00', openingHours: 'sunrise-sunset' };
        expect(evaluateOpeningHours(complex, '2026-12-24')).toBeNull();

        // BUG-03: 00:00-24:00 is 24h (never false-warns) and split lunch/dinner hours work for dinner
        const fullDay = { name: '24H超商', time: '15:00', openingHours: 'Mo-Su 00:00-24:00' };
        expect(evaluateOpeningHours(fullDay, '2026-12-24')).toBeNull();

        const splitRamen = { name: '拉麵名店', time: '19:00', openingHours: 'Mo-Su 11:00-14:30, 17:30-22:00' };
        expect(evaluateOpeningHours(splitRamen, '2026-12-24')).toBeNull();
        const splitClosed = { name: '拉麵名店', time: '15:30', openingHours: 'Mo-Su 11:00-14:30, 17:30-22:00' };
        expect(evaluateOpeningHours(splitClosed, '2026-12-24')?.status).toBe('OUTSIDE_HOURS');
    });

    it('preserves Google weekdayDescriptions and source metadata in normalizeOpeningHours', () => {
        const googleOh = normalizeOpeningHours({
            open: '10:00',
            close: '21:00',
            closedDays: [2],
            is24h: false,
            weekdayDescriptions: ['星期一: 10:00 – 21:00', '星期二: 公休'],
            source: 'google',
        });
        expect(googleOh).toMatchObject({
            open: '10:00',
            close: '21:00',
            closedDays: [2],
            source: 'google',
            weekdayDescriptions: ['星期一: 10:00 – 21:00', '星期二: 公休'],
        });
    });
});
