import { describe, it, expect } from 'vitest';
import {
    isTripOngoing,
    resolveCompanionStops,
    inferQuickExpenseDefaults,
} from '../trips/companionModeService';
import { calculateJapanTaxFreeProgress } from '../finance/taxFreeCalculator';
import { calculateBaggageAllowance, classifyBagBucket } from '../packing/baggageAllowanceService';
import { buildForkedTripBundle } from '../trips/tripTemplateService';

describe('Phase A & B High-Value Differentiating Features', () => {
    it('⭐1 companionModeService resolves ongoing status, NOW/NEXT stops, and quick expense defaults', () => {
        const trip = { title: '2026 東京自由行', startDate: '2026-12-23', endDate: '2026-12-28' };
        expect(isTripOngoing(trip, '2026-12-25')).toBe(true);
        expect(isTripOngoing(trip, '2026-12-20')).toBe(false);

        const places = [
            { id: 'p1', name: '淺草寺', time: '09:00' },
            { id: 'p2', name: '一蘭拉麵', time: '12:00' },
            { id: 'p3', name: '東京晴空塔', time: '15:30' },
        ];
        const stops = resolveCompanionStops(places, 12 * 60 + 30);
        expect(stops.currentPlace.id).toBe('p2');
        expect(stops.nextPlace.id).toBe('p3');
        expect(stops.minutesUntilNext).toBe(180);

        const def = inferQuickExpenseDefaults({ name: '唐吉訶德 新宿店' }, trip);
        expect(def.currency).toBe('JPY');
        expect(def.category).toBe('shopping');
    });

    it('⭐6.1 taxFreeCalculator strictly counts JPY shopping only and computes ¥5,500 threshold & refund', () => {
        const report = calculateJapanTaxFreeProgress([
            { id: '1', title: 'Donki', taxFreeStore: '唐吉訶德', amount: 3000, currency: 'JPY', category: 'shopping', date: '2026-12-24' },
            { id: '2', title: 'Donki 2', taxFreeStore: '唐吉訶德', amount: 3600, currency: 'JPY', category: 'shopping', date: '2026-12-24' },
            { id: '3', title: '台灣機場買伴手禮', amount: 8000, currency: 'TWD', category: 'shopping', date: '2026-12-23' },
            { id: '4', title: 'BicCamera', amount: 4000, currency: 'JPY', category: 'shopping', date: '2026-12-25' },
        ]);
        expect(report.groups).toHaveLength(2);
        const donki = report.groups.find((g) => g.storeName === '唐吉訶德');
        expect(donki.reached).toBe(true);
        expect(donki.totalJpy).toBe(6600);
        expect(donki.estimatedRefundJpy).toBe(600);

        const bic = report.groups.find((g) => g.storeName === 'BicCamera');
        expect(bic.reached).toBe(false);
        expect(bic.remainingJpy).toBe(1500);
    });

    it('⭐6.3 baggageAllowanceService classifies carry-on vs checked bags and calculates souvenir allowance', () => {
        expect(classifyBagBucket('隨身背包')).toBe('carryOn');
        expect(classifyBagBucket('29吋託運行李箱')).toBe('checked');

        const res = calculateBaggageAllowance(
            [
                { itemName: '相機', bagName: '隨身背包', weightGrams: 2500 },
                { itemName: '大衣與雪靴', bagName: '託運箱', weightGrams: 12000 },
            ],
            { checkedKg: 23, carryOnKg: 7 }
        );
        expect(res.checkedKg).toBe(12);
        expect(res.checkedRemainingKg).toBe(11);
        expect(res.carryOnKg).toBe(2.5);
        expect(res.carryOnOverweight).toBe(false);
    });

    it('⭐5 tripTemplateService forks with fresh UUIDs, strips PII/tickets/members, shifts dates, and checks closed days', () => {
        const sourceBundle = {
            trip: {
                id: 'orig_trip_1',
                title: '2026 東京',
                startDate: '2026-12-23', // Wed
                endDate: '2026-12-24',
                syncChannel: 'haha-tokyo-2026',
                members: ['Alice', 'Bob'],
                memberProfiles: [{ name: 'Alice', email: 'alice@example.com' }],
            },
            places: [
                {
                    id: 'orig_p1',
                    tripId: 'orig_trip_1',
                    dayIndex: 0,
                    name: '東京國立博物館',
                    notes: '週一休館',
                    openingHours: { open: '09:30', close: '17:00', closedDays: [1] }, // Closed Monday (1)
                    linkedReservationIds: ['res_secret_1'],
                    linkedMediaIds: ['med_passport_1'],
                    members: ['Alice'],
                },
            ],
        };

        // Shift from Wed 2026-12-23 to Mon 2026-12-28 (+5 days) -> collides with Monday closed day!
        const forked = buildForkedTripBundle({
            sourceBundle,
            newStartDate: '2026-12-28',
            newTitle: '2027 我的東京範本',
        });

        expect(forked.trip.id).not.toBe('orig_trip_1');
        expect(forked.trip.syncChannel).toBe('');
        expect(forked.trip.members).toEqual([]);
        expect(forked.trip.memberProfiles).toEqual([]);
        expect(forked.trip.startDate).toBe('2026-12-28');
        expect(forked.trip.endDate).toBe('2026-12-29');

        expect(forked.places).toHaveLength(1);
        expect(forked.places[0].id).not.toBe('orig_p1');
        expect(forked.places[0].tripId).toBe(forked.trip.id);
        expect(forked.places[0].linkedReservationIds).toEqual([]);
        expect(forked.places[0].linkedMediaIds).toEqual([]);
        expect(forked.places[0].members).toEqual([]);
        expect(forked.closedDayIssues.length).toBeGreaterThanOrEqual(1);
    });
});
