import { describe, it, expect } from 'vitest';
import { generateTripIcs } from '../icsExportService';

describe('F1: generateTripIcs per-member perspective export', () => {
    const trip = { id: 't1', title: '東京自由行', startDate: '2026-12-23', endDate: '2026-12-25' };
    const dayPlans = [
        {
            id: 'd1',
            date: '2026-12-23',
            places: [
                { id: 'p_shared', name: '淺草寺', members: [] },
                { id: 'p_ming', name: '秋葉原模型店', members: ['小明'] },
                { id: 'p_mom', name: '銀座百貨', members: ['媽媽'] },
            ],
        },
    ];
    const reservations = [
        { id: 'r_shared', type: 'hotel', hotelName: '東橫INN', checkInDate: '2026-12-23', checkOutDate: '2026-12-25', members: [] },
        { id: 'r_ming', type: 'flight', airline: 'JX', flightNumber: '800', date: '2026-12-23', members: ['小明'] },
        { id: 'r_mom', type: 'flight', airline: 'BR', flightNumber: '198', date: '2026-12-23', members: ['媽媽'] },
    ];

    it('exports only shared + target member places and reservations when memberFilter is set', () => {
        const ics = generateTripIcs(trip, dayPlans, reservations, [], { memberFilter: '小明' });
        expect(ics).toContain('X-WR-CALNAME:東京自由行 (小明)');
        expect(ics).toContain('淺草寺');
        expect(ics).toContain('秋葉原模型店');
        expect(ics).not.toContain('銀座百貨');
        expect(ics).toContain('JX 800');
        expect(ics).not.toContain('BR 198');
        expect(ics).toContain('東橫INN');
    });
});
