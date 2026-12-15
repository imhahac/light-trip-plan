import { describe, it, expect, beforeEach } from 'vitest';
import {
    buildCompactLegTransitSummary,
    parseFareText,
    saveTransitCache,
    loadTransitCache,
} from '../googleMapsProxyService';
import { validateEnv } from '../../../config/env';

describe('googleMapsProxyService transit persistence & fare helpers', () => {
    beforeEach(() => {
        window.localStorage.clear();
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
});
