import { describe, it, expect, vi } from 'vitest';
import {
    isSafeInlineMediaMime,
    downloadOfflinePack,
    readOfflineCachedMediaUrl,
} from '../../services/offline/offlinePackService';
import { freezeExchangeRate } from '../../services/costs/currencyService';
import { appendSystemLinkedExpenses } from '../../services/costs/unifiedExpenseAggregator';
import { runTripHealthCheck } from '../../services/trips/tripHealthCheckService';
import { fetchOsmOpeningHours } from '../../services/places/openingHoursService';
import { searchNearbyPlaces } from '../../services/map/exploreNearbyService';
import { buildFilteredShareSnapshot, fetchShareSnapshot } from '../../services/shareService';

function createMemoryCacheStorage() {
    const store = new Map();
    return {
        async open() {
            return {
                async put(key, response) {
                    store.set(key, response);
                },
                async match(key) {
                    return store.get(key) || null;
                },
                async delete(key) {
                    return store.delete(key);
                },
            };
        },
        _store: store,
    };
}

describe('Deep Project Code Review — Frontend Regression Suite', () => {
    it('P0-1: sanitizes HTML/SVG media MIME types to application/octet-stream (blocks same-origin blob XSS)', async () => {
        expect(isSafeInlineMediaMime('image/jpeg')).toBe(true);
        expect(isSafeInlineMediaMime('application/pdf')).toBe(true);
        expect(isSafeInlineMediaMime('text/html')).toBe(false);
        expect(isSafeInlineMediaMime('image/svg+xml')).toBe(false);
        expect(isSafeInlineMediaMime('text/html; charset=utf-8')).toBe(false);

        const memCache = createMemoryCacheStorage();
        const fetchMock = vi.fn(async () => new Response('<svg onload=alert(1)></svg>', {
            status: 200,
            headers: { 'Content-Type': 'image/svg+xml' },
        }));

        const manifest = await downloadOfflinePack({
            trip: { id: 't_xss', title: 'XSS Test' },
            mediaItems: [{ id: 'm_svg', filename: 'evil.svg', signedUrl: 'https://api.example.com/media/m_svg' }],
            fetchImpl: fetchMock,
            cacheStorage: memCache,
        });
        expect(manifest.mediaCount).toBe(1);
        expect(manifest.mediaEntries[0].mimeType).toBe('application/octet-stream');

        const cached = await readOfflineCachedMediaUrl('m_svg', memCache);
        expect(cached).toBeTruthy();
        expect(cached.mimeType).toBe('application/octet-stream');
        expect(cached.isInlineSafe).toBe(false);
        if (cached?.url) URL.revokeObjectURL(cached.url);
    });

    it('P0-2 & P1-7: deduplicates exp_res_*, res_*, and reservationId, and converts system items for non-TWD base currency', () => {
        const result = appendSystemLinkedExpenses({
            baseList: [
                {
                    id: 'exp_res_r1',
                    reservationId: 'r1',
                    title: '預訂：JR Pass',
                    amount: 10000,
                    currency: 'JPY',
                    baseCurrency: 'TWD',
                    baseAmount: 2100,
                },
            ],
            scopedTickets: [
                { id: 'tk1', airline: 'BR', priceTWD: 32000, currency: 'TWD', price: 32000, outboundDate: '2026-12-23' },
            ],
            reservations: [
                { id: 'r1', title: 'JR Pass', cost: 10000, currency: 'JPY', type: 'train' },
            ],
            activeTripId: 't_usd',
            tripBaseCurrency: 'USD',
        });

        // r1 不可重複計入（應只有 exp_res_r1 + ticket_tk1 共 2 筆）
        expect(result.length).toBe(2);
        expect(result.some((e) => e.id === 'res_r1')).toBe(false);

        // 機票 32,000 TWD 在 USD 基準幣別下應換算為 ~1,000 USD 而非直接存 32,000
        const ticketExp = result.find((e) => e.id === 'ticket_tk1');
        expect(ticketExp.baseCurrency).toBe('USD');
        expect(ticketExp.baseAmount).toBeLessThan(2000);
        expect(ticketExp.baseAmount).toBeGreaterThan(500);
    });

    it('P0-3: freezeExchangeRate ignores customRate when fromCurrency === baseCurrency', async () => {
        const res = await freezeExchangeRate(1000, 'TWD', 'twd', '0.215');
        expect(res.rateToTripBase).toBe(1);
        expect(res.baseAmount).toBe(1000);
        expect(res.rateSource).not.toBe('custom');
    });

    it('P1-6: runTripHealthCheck detects closed-day conflicts on structured openingHours objects', () => {
        // 2026-12-28 is Monday (weekday === 1)
        const report = runTripHealthCheck({
            trip: { id: 't_hc', title: 'Tokyo', startDate: '2026-12-28', endDate: '2026-12-28' },
            dayPlans: [{ dayIndex: 0, date: '2026-12-28' }],
            places: [
                {
                    id: 'p_closed',
                    dayIndex: 0,
                    name: 'Tokyo National Museum',
                    lat: 35.7188,
                    lng: 139.7765,
                    openingHours: { open: '09:30', close: '17:00', closedDays: [1] },
                },
            ],
            reservations: [],
            packingItems: [],
        });
        expect(
            report.issues.some(
                (i) =>
                    i.category === 'opening_hours' &&
                    i.title.includes('Tokyo National Museum') &&
                    i.title.includes('週一')
            )
        ).toBe(true);
    });

    it('P1-10: openingHoursService and exploreNearbyService reject null/partial-null coordinates instead of hitting (0,0)', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        const oh1 = await fetchOsmOpeningHours(null, null, 'No Coord');
        const oh2 = await fetchOsmOpeningHours(35.68, null, 'Partial Null');
        expect(oh1).toBeNull();
        expect(oh2).toBeNull();
        expect(fetchSpy).not.toHaveBeenCalled();

        await expect(searchNearbyPlaces({ lat: null, lng: null })).rejects.toThrow('無效的地圖座標');
        await expect(searchNearbyPlaces({ lat: 35.68, lng: '' })).rejects.toThrow('無效的地圖座標');
        expect(fetchSpy).not.toHaveBeenCalled();
        fetchSpy.mockRestore();
    });

    it('P0-4 & P2-14: buildFilteredShareSnapshot strips nested prices when includeCosts=false and rejects invalid share IDs', async () => {
        const snap = buildFilteredShareSnapshot(
            {
                trip: { id: 't1', title: 'Tokyo', budget: 80000, memberProfiles: [{ email: 'a@b.com' }] },
                hotels: [{ id: 'h1', name: 'Hotel', priceTotal: 20000, costPerNight: 5000, priceTWD: 20000 }],
                itinerary: [
                    {
                        id: 'it1',
                        totalHotelCostTWD: 20000,
                        costPerDay: 5000,
                        segments: [{ id: 's1', ticket: { airline: 'BR', price: 15000, priceTWD: 15000 } }],
                        matchedHotels: [{ id: 'h1', priceTotal: 20000, priceTWD: 20000, costPerNight: 5000 }],
                        matchedActivities: [{ id: 'a1', price: 3000, priceTWD: 3000, cost: 3000 }],
                    },
                ],
                reservations: [{ id: 'r1', title: 'JR Pass', cost: 10000, costTWD: 2100, originalCost: 10000 }],
            },
            { includeMap: true, includeBookings: true, includeCosts: false }
        );
        expect(snap.trip.budget).toBeUndefined();
        expect(snap.trip.memberProfiles).toBeUndefined();
        expect(snap.hotels[0].costPerNight).toBeUndefined();
        expect(snap.itinerary[0].totalHotelCostTWD).toBeUndefined();
        expect(snap.itinerary[0].costPerDay).toBeUndefined();
        expect(snap.itinerary[0].segments[0].ticket.price).toBeUndefined();
        expect(snap.itinerary[0].segments[0].ticket.priceTWD).toBeUndefined();
        expect(snap.itinerary[0].matchedHotels[0].costPerNight).toBeUndefined();
        expect(snap.itinerary[0].matchedActivities[0].price).toBeUndefined();
        expect(snap.reservations[0].costTWD).toBeUndefined();
        expect(snap.reservations[0].originalCost).toBeUndefined();

        await expect(fetchShareSnapshot('../api/v1/health')).rejects.toThrow('無效的分享識別碼');
    });
});
