import { describe, it, expect } from 'vitest';
import { appendSystemLinkedExpenses, filterScopedTripItems } from '../unifiedExpenseAggregator';
import { calculateNetBalances, calculatePerPersonSummary } from '../splitCalculator';
import { calculateSettleUpReport } from '../settleUpService';
import { parseUnifiedJsonInput } from '../../import/jsonTripImportService';

describe('Financial Calculation Audit Regressions', () => {
    it('backfills missing/empty shares so single-member and MCP expenses produce zero imbalance', () => {
        const rawExpenses = [
            { id: 'exp_mcp_1', title: '拉麵', amount: 1500, currency: 'JPY', paidBy: '我', participants: ['我'] },
            { id: 'exp_legacy_empty', title: '地鐵卡', amount: 3000, currency: 'JPY', baseAmount: 630, rateToTripBase: 0.21, paidBy: '我', participants: ['我'], shares: {} },
        ];

        const unified = appendSystemLinkedExpenses({
            baseList: rawExpenses,
            tripBaseCurrency: 'TWD',
        });

        expect(unified).toHaveLength(2);
        // JPY 1500 * 0.21 = 315 TWD (integer, not .45 float noise)
        expect(unified[0].baseAmount).toBe(315);
        expect(unified[0].shares).toEqual({ '我': 315 });
        expect(unified[1].shares).toEqual({ '我': 630 });

        const summary = calculatePerPersonSummary(unified);
        expect(summary).toHaveLength(1);
        expect(summary[0].totalPaid).toBe(945);
        expect(summary[0].totalShare).toBe(945);
        expect(summary[0].netBalance).toBe(0);

        const netBalances = calculateNetBalances(rawExpenses);
        const report = calculateSettleUpReport(netBalances, '我', { decimals: 0 });
        expect(report.hasUnresolvedImbalance).toBe(false);
        expect(report.imbalance).toBe(0);
    });

    it('converts foreign-currency tickets, hotels, activities, and expenses and heals corrupted 1:1 records', () => {
        const unified = appendSystemLinkedExpenses({
            baseList: [
                {
                    id: 'exp_corrupt',
                    title: '藥妝',
                    amount: 10000,
                    currency: 'JPY',
                    baseCurrency: 'TWD',
                    baseAmount: 10000,
                    rateToTripBase: 1,
                    paidBy: '我',
                    participants: ['我'],
                    shares: { '我': 10000 },
                },
            ],
            scopedTickets: [
                {
                    id: 't1',
                    airline: 'JAL',
                    currency: 'JPY',
                    price: 50000,
                    outboundDate: '2026-12-23',
                },
            ],
            scopedHotels: [
                {
                    id: 'h1',
                    name: '東橫INN',
                    currency: 'JPY',
                    priceTotal: 20000,
                    priceTWD: 20000,
                    exchangeRate: 1,
                    checkIn: '2026-12-23',
                    checkOut: '2026-12-25',
                },
            ],
            scopedActivities: [
                {
                    id: 'a1',
                    title: 'SHIBUYA SKY',
                    currency: 'JPY',
                    price: 2500,
                    startDate: '2026-12-24',
                },
            ],
            tripBaseCurrency: 'TWD',
        });

        const byId = Object.fromEntries(unified.map((e) => [e.id, e]));
        expect(byId.exp_corrupt.baseAmount).toBe(2100);
        expect(byId.exp_corrupt.shares).toEqual({ '我': 2100 });
        expect(byId.ticket_t1.baseAmount).toBe(10500);
        expect(byId.hotel_h1.baseAmount).toBe(4200);
        expect(byId.hotel_h1.rateToTripBase).toBeCloseTo(0.21, 4);
        expect(byId.act_a1.baseAmount).toBe(525);
        expect(byId.act_a1.rateToTripBase).toBeCloseTo(0.21, 4);
    });

    it('excludes cancelled bookings across expenses, activities, tickets, hotels, and reservations', () => {
        const unified = appendSystemLinkedExpenses({
            baseList: [
                { id: 'e_ok', title: '午餐', amount: 300, currency: 'TWD', baseAmount: 300 },
                { id: 'e_cancel_title', title: '已取消：領取 JR Pass', amount: 15000, currency: 'JPY', baseAmount: 3150 },
                { id: 'e_cancel_status', title: '預約餐廳', status: 'cancelled', amount: 1000, currency: 'TWD', baseAmount: 1000 },
            ],
            scopedTickets: [
                { id: 't_cancel', airline: 'Peach', cancelled: true, priceTWD: 9000, outboundDate: '2026-12-23' },
            ],
            scopedHotels: [
                { id: 'h_cancel', name: '[已取消] 舊飯店', priceTWD: 12000, checkIn: '2026-12-23', checkOut: '2026-12-24' },
            ],
            reservations: [
                { id: 'r_cancel', title: '備案巴士', status: 'canceled', cost: 2000, currency: 'TWD', startDate: '2026-12-25' },
            ],
            tripBaseCurrency: 'TWD',
        });

        expect(unified.map((e) => e.id)).toEqual(['e_ok']);
    });

    it('deduplicates reservations matching hotels/tickets/activities by confirmation code or title+date', () => {
        const unified = appendSystemLinkedExpenses({
            scopedHotels: [
                {
                    id: 'h1',
                    name: '東橫INN 東京日本橋',
                    confirmationNo: '5431565',
                    priceTWD: 12000,
                    checkIn: '2026-12-23',
                    checkOut: '2026-12-28',
                },
            ],
            scopedActivities: [
                {
                    id: 'a1',
                    title: 'SHIBUYA SKY',
                    priceTWD: 600,
                    startDate: '2026-12-24',
                },
            ],
            reservations: [
                { id: 'r_dup_code', title: '飯店訂房', confirmationCode: '5431565', cost: 12000, currency: 'TWD', startDate: '2026-12-23' },
                { id: 'r_dup_title', title: 'SHIBUYA SKY', cost: 600, currency: 'TWD', startDate: '2026-12-24' },
                { id: 'r_unique', title: '成田特快 N’EX', confirmationCode: 'NEX999', cost: 1000, currency: 'TWD', startDate: '2026-12-23' },
            ],
            tripBaseCurrency: 'TWD',
        });

        expect(unified.map((e) => e.id).sort()).toEqual(['act_a1', 'hotel_h1', 'res_r_unique']);
    });

    it('filterScopedTripItems excludes other trips, dateless globals, and reverse-ticket mid-gap false positives', () => {
        const activeTrip = { id: 'trip_tokyo', startDate: '2026-12-23', endDate: '2027-01-03' };

        const { scopedTickets, scopedHotels, scopedActivities } = filterScopedTripItems({
            activeTrip,
            tickets: [
                { id: 't_match', outboundDate: '2026-12-23', inboundDate: '2027-01-03' },
                { id: 't_reverse_gap', outboundDate: '2026-10-01', inboundDate: '2027-03-01' },
                { id: 't_other_trip', tripId: 'trip_osaka', outboundDate: '2026-12-25' },
                { id: 't_dateless' },
            ],
            hotels: [
                { id: 'h_match', checkIn: '2026-12-23', checkOut: '2026-12-28' },
                { id: 'h_other_trip', tripId: 'trip_osaka', checkIn: '2026-12-24', checkOut: '2026-12-25' },
                { id: 'h_dateless' },
            ],
            activities: [
                { id: 'a_match', startDate: '2026-12-26' },
                { id: 'a_dateless' },
            ],
            scope: 'trip',
        });

        expect(scopedTickets.map((t) => t.id)).toEqual(['t_match']);
        expect(scopedHotels.map((h) => h.id)).toEqual(['h_match']);
        expect(scopedActivities.map((a) => a.id)).toEqual(['a_match']);
    });

    it('parseUnifiedJsonInput converts JPY items without exchangeRate and fills empty shares', () => {
        const parsed = parseUnifiedJsonInput(JSON.stringify({
            trip: { title: 'Tokyo', baseCurrency: 'TWD', startDate: '2026-12-23', endDate: '2026-12-27' },
            tickets: [{ id: 'tk1', airline: 'JAL', currency: 'JPY', price: 40000, outboundDate: '2026-12-23' }],
            hotels: [{ id: 'ht1', name: 'Hotel', currency: 'JPY', priceTotal: 20000, priceTWD: 20000, exchangeRate: 1, checkIn: '2026-12-23', checkOut: '2026-12-25' }],
            expenses: [{ id: 'ex1', title: '壽司', currency: 'JPY', amount: 10000, paidBy: '我', participants: ['我', 'Alice'], shares: {} }],
        }));

        expect(parsed.normalized.tickets[0].priceTWD).toBe(8400);
        expect(parsed.normalized.hotels[0].priceTWD).toBe(4200);
        expect(parsed.normalized.expenses[0].baseAmount).toBe(2100);
        expect(parsed.normalized.expenses[0].shares).toEqual({ '我': 1050, Alice: 1050 });
    });
});
