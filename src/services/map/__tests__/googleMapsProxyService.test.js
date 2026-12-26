import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
    buildCompactLegTransitSummary,
    parseFareText,
    saveTransitCache,
    loadTransitCache,
    queryGoogleTransitRoute,
    searchPlacesWithGoogle,
    enrichPlaceWithGoogle,
} from '../googleMapsProxyService';
import { validateEnv } from '../../../config/env';

vi.mock('../../auth/teamAuthService', () => ({
    resolveSyncAuthContext: () => ({
        endpointUrl: 'https://trip-api.example.com',
        apiToken: 'tok_test',
        storedApiToken: 'tok_test',
        hasTeamSession: false,
        hasAuth: true,
    }),
    fetchWithTeamAuthRetry: (url, opts) => globalThis.fetch(url, opts),
    getStoredTeamJwt: () => '',
}));

vi.mock('../../sync/offlineModeService', () => ({
    isEffectivelyOffline: () => false,
}));

describe('googleMapsProxyService transit persistence & fare helpers', () => {
    const origFetch = globalThis.fetch;

    beforeEach(() => {
        window.localStorage.clear();
        globalThis.fetch = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ ok: true, itineraries: [], places: [], found: false }),
        });
    });

    afterEach(() => {
        globalThis.fetch = origFetch;
    });

    it('builds compact legTransitSummary strictly under 200 bytes for D1 safety', () => {
        const summary = buildCompactLegTransitSummary({
            durationMin: 28,
            transfers: 1,
            fareText: '¥210',
            legs: [
                { mode: 'WALK', durationMin: 4 },
                { mode: 'SUBWAY', routeShortName: '銀座線', durationMin: 14 },
                { mode: 'RAIL', routeShortName: 'JR山手線', durationMin: 10 },
            ],
        });
        expect(summary.durationMin).toBe(28);
        expect(summary.transfers).toBe(1);
        expect(summary.fareText).toBe('¥210');
        expect(summary.summary).toBe('銀座線 → JR山手線');
        expect(JSON.stringify(summary).length).toBeLessThan(200);
    });

    it('parses JPY, TWD, USD, EUR fareText accurately for expense logging', () => {
        expect(parseFareText('¥210')).toEqual({ amount: 210, currency: 'JPY' });
        expect(parseFareText('JPY 1,450')).toEqual({ amount: 1450, currency: 'JPY' });
        expect(parseFareText('NT$35')).toEqual({ amount: 35, currency: 'TWD' });
        expect(parseFareText('$2.90')).toEqual({ amount: 2.9, currency: 'USD' });
        expect(parseFareText('€4.50')).toEqual({ amount: 4.5, currency: 'EUR' });
        expect(parseFareText('')).toBeNull();
    });

    it('persists and loads 24h transit itineraries in localStorage', () => {
        const itins = [{ durationMin: 22, transfers: 0, fareText: '¥180', legs: [] }];
        saveTransitCache('p1', 'p2', itins);
        const loaded = loadTransitCache('p1', 'p2');
        expect(loaded).toEqual(itins);
        expect(loadTransitCache('p1', 'p3')).toBeNull();
    });

    it('validateEnv no longer flags missing VITE_GOOGLE_MAPS_API_KEY as an error or warning', () => {
        const res = validateEnv();
        expect(res.valid).toBe(true);
        expect((res.warnings || []).some((w) => w.includes('VITE_GOOGLE_MAPS_API_KEY'))).toBe(false);
    });

    it('queryGoogleTransitRoute falls back to cleaned address instead of sending (0,0) when coords are null', async () => {
        await queryGoogleTransitRoute({
            from: { name: '🍜 午餐：重慶飯店本館', lat: null, lng: null },
            to: { name: '熱海海上花火大會', address: '熱海サンビーチ', lat: '', lng: undefined },
        });
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        const body = JSON.parse(globalThis.fetch.mock.calls[0][1].body);
        expect(body.origin).toEqual({ address: '重慶飯店本館' });
        expect(body.destination).toEqual({ address: '熱海サンビーチ' });
        expect(body.origin.lat).toBeUndefined();
        expect(body.destination.lat).toBeUndefined();

        await expect(
            queryGoogleTransitRoute({ from: { lat: null, lng: null }, to: { name: '東京駅', lat: 35.68, lng: 139.76 } })
        ).rejects.toThrow(/缺少有效座標或地點名稱/);
    });

    it('searchPlacesWithGoogle and enrichPlaceWithGoogle omit lat/lng when null or empty instead of coercing to 0', async () => {
        await searchPlacesWithGoogle({ query: '橫濱中華街', biasLat: null, biasLng: '' });
        const searchBody = JSON.parse(globalThis.fetch.mock.calls[0][1].body);
        expect('lat' in searchBody).toBe(false);
        expect('lng' in searchBody).toBe(false);

        await enrichPlaceWithGoogle({ name: '淺草寺', lat: null, lng: '' });
        const enrichBody = JSON.parse(globalThis.fetch.mock.calls[1][1].body);
        expect('lat' in enrichBody).toBe(false);
        expect('lng' in enrichBody).toBe(false);
    });
});
