import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getOSRMRoute, getGoogleMapsRouteUrl, getCoMapsRouteUrl, getTransitousItinerary } from '../routeService';
import { queryPublicTransitRoute, isValidRouteCoord } from '../transitousService';

vi.mock('../../sync/offlineModeService', () => ({
    isEffectivelyOffline: vi.fn(() => false),
}));

import { isEffectivelyOffline } from '../../sync/offlineModeService';

describe('routeService & transitousService', () => {
    const origFetch = globalThis.fetch;

    beforeEach(() => {
        vi.clearAllMocks();
        isEffectivelyOffline.mockReturnValue(false);
    });

    afterEach(() => {
        globalThis.fetch = origFetch;
    });

    it('validates coordinates strictly and blocks null-island/blank values', () => {
        expect(isValidRouteCoord({ lat: 35.68, lng: 139.76 })).toBe(true);
        expect(isValidRouteCoord({ lat: null, lng: 139.76 })).toBe(false);
        expect(isValidRouteCoord({ lat: 35.68, lng: '' })).toBe(false);
        expect(isValidRouteCoord({ lat: 0, lng: 0 })).toBe(false);
        expect(isValidRouteCoord({ lat: 35.68, lng: undefined })).toBe(false);

        expect(getCoMapsRouteUrl([{ lat: null, lng: null }, { lat: 35.7, lng: 139.8 }]))
            .toBe('https://comaps.app/#map=14/35.7/139.8');
        expect(getCoMapsRouteUrl([{ lat: null, lng: null }])).toBe('https://comaps.app');
        expect(getGoogleMapsRouteUrl([{ lat: 35.7, lng: 139.8 }, { lat: null, lng: null }]))
            .toBe('https://www.google.com/maps/search/?api=1&query=35.7,139.8');
    });

    it('returns offline Haversine fallback and delegates getTransitousItinerary to MOTIS v1', async () => {
        isEffectivelyOffline.mockReturnValue(true);
        const fb = await getOSRMRoute([
            { id: 'a', lat: 35.7148, lng: 139.7967 },
            { id: 'b', lat: 35.7101, lng: 139.8107 },
        ], 'walking');
        expect(fb?.estimated).toBe(true);
        expect(fb?.distanceKm).toBeGreaterThan(0);

        isEffectivelyOffline.mockReturnValue(false);
        globalThis.fetch = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                itineraries: [{
                    duration: 900,
                    transfers: 0,
                    legs: [{ mode: 'SUBWAY', routeShortName: 'Ginza', duration: 900, from: { name: 'A' }, to: { name: 'B' } }],
                }],
            }),
        });
        const tRes = await getTransitousItinerary({ lat: 35.71, lng: 139.79 }, { lat: 35.68, lng: 139.76 });
        expect(tRes?.ok).toBe(true);
        expect(globalThis.fetch.mock.calls[0][0]).toContain('/api/v1/plan?');

        const bad = await queryPublicTransitRoute({ lat: 35.71, lng: null }, { lat: 35.68, lng: 139.76 });
        expect(bad.ok).toBe(false);
    });
});
