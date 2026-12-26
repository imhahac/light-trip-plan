import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getOSRMRoute, getGoogleMapsRouteUrl, getCoMapsRouteUrl, getTransitousItinerary } from '../routeService';
import { getGoogleMapsPlaceUrl } from '../navigationLinks';
import {
    queryPublicTransitRoute,
    isValidRouteCoord,
    cleanPlaceQueryText,
    isCancelledPlace,
    isNonStopTransportNote,
    resolvePlannedDepartureIso,
} from '../transitousService';
import { parseValidCoordPair, isValidCoordPair } from '../../../utils/geoUtils';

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

        expect(parseValidCoordPair('35.6812', '139.7671')).toEqual({ lat: 35.6812, lng: 139.7671 });
        expect(parseValidCoordPair(null, null)).toBeNull();
        expect(parseValidCoordPair(undefined, 139.7)).toBeNull();
        expect(parseValidCoordPair('', '139.7')).toBeNull();
        expect(parseValidCoordPair('   ', 139.7)).toBeNull();
        expect(parseValidCoordPair(0, 0)).toBeNull();
        expect(parseValidCoordPair(95, 139.7)).toBeNull();
        expect(parseValidCoordPair(false, true)).toBeNull();
        expect(isValidCoordPair({ lat: null, lng: null })).toBe(false);
        expect(isValidCoordPair({ lat: 35.68, lng: 139.76 })).toBe(true);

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

    it('sorts Transitous itineraries fastest-first and drops extreme overnight outliers', async () => {
        globalThis.fetch = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                itineraries: [
                    { duration: 286 * 60, transfers: 2, legs: [{ mode: 'RAIL', duration: 1200 }] },
                    { duration: 85 * 60, transfers: 1, legs: [{ mode: 'RAIL', duration: 1200 }] },
                    { duration: 71 * 60, transfers: 1, legs: [{ mode: 'RAIL', duration: 1200 }] },
                ],
            }),
        });
        const res = await queryPublicTransitRoute(
            { lat: 35.6812, lng: 139.7671 },
            { lat: 35.4437, lng: 139.6380 },
        );
        expect(res.ok).toBe(true);
        expect(res.itineraries.map((i) => i.durationMin)).toEqual([71, 85]);
    });

    it('cleans place query labels, detects cancelled/transport-note items, and resolves planned departure ISO', () => {
        expect(cleanPlaceQueryText('🍜 午餐：重慶飯店本館 (橫濱中華街)')).toBe('重慶飯店本館 (橫濱中華街)');
        expect(cleanPlaceQueryText('已取消：12/25 領取 JR Pass')).toBe('12/25 領取 JR Pass');
        expect(cleanPlaceQueryText('[去程] 橫濱→熱海 JR 東海道線')).toBe('橫濱→熱海 JR 東海道線');

        expect(isCancelledPlace({ name: '已取消：12/25 領取 JR Pass' })).toBe(true);
        expect(isCancelledPlace({ name: '淺草寺', status: 'cancelled' })).toBe(true);
        expect(isCancelledPlace({ name: '橫濱中華街' })).toBe(false);

        expect(isNonStopTransportNote({ name: '[去程] 橫濱→熱海 JR 東海道線', lat: null, lng: null })).toBe(true);
        expect(isNonStopTransportNote({ name: '移動備註', category: 'transport', lat: null, lng: null })).toBe(true);
        expect(isNonStopTransportNote({ name: '東京車站', category: 'transport', lat: 35.6812, lng: 139.7671 })).toBe(false);

        const nowMs = new Date('2026-12-25T23:50:00').getTime();
        const futureIso = resolvePlannedDepartureIso('2026-12-25', '09:30', { requireFuture: true, nowMs });
        expect(futureIso).not.toBeNull();
        const futureDate = new Date(futureIso);
        expect(futureDate.getTime()).toBeGreaterThan(nowMs + 60_000);
        expect(futureDate.getHours()).toBe(9);
        expect(futureDate.getMinutes()).toBe(30);

        const fallbackNine = resolvePlannedDepartureIso('2026-12-20', '', { requireFuture: false, nowMs });
        const fallbackDate = new Date(fallbackNine);
        expect(fallbackDate.getHours()).toBe(9);
        expect(fallbackDate.getMinutes()).toBe(0);
    });

    it('builds safe Google Maps place URL from googleMapsUri, placeId, coords, or cleaned address', () => {
        expect(getGoogleMapsPlaceUrl({ googleMapsUri: 'https://maps.google.com/?cid=12345', lat: 35.68, lng: 139.76 }))
            .toBe('https://maps.google.com/?cid=12345');
        expect(getGoogleMapsPlaceUrl({ googleMapsUri: 'javascript:alert(1)', lat: 35.6812, lng: 139.7671 }))
            .toBe('https://www.google.com/maps/search/?api=1&query=35.681200,139.767100');
        expect(getGoogleMapsPlaceUrl({ googlePlaceId: 'ChIJ51cu8IcbXWARiRtXIothAS4', lat: 35.6812, lng: 139.7671 }))
            .toContain('query_place_id=ChIJ51cu8IcbXWARiRtXIothAS4');
        expect(getGoogleMapsPlaceUrl({ address: '🍜 午餐：JR 東京站 旅行服務中心', lat: null, lng: null }))
            .toBe(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent('JR 東京站 旅行服務中心')}`);
        expect(getGoogleMapsPlaceUrl({ lat: null, lng: null })).toBeNull();
    });
});
