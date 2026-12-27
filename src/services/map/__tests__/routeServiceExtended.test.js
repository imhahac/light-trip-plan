import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const mockOffline = { value: false };
vi.mock('../../sync/offlineModeService', () => ({
    isEffectivelyOffline: () => mockOffline.value,
}));

const mockQueryPublicTransitRoute = vi.fn();
vi.mock('../transitousService', async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...actual,
        queryPublicTransitRoute: (...args) => mockQueryPublicTransitRoute(...args),
    };
});

import {
    buildOsrmEndpointUrl,
    getOSRMRoute,
    getMultiLegRoute,
    getGoogleMapsRouteUrl,
    getCoMapsRouteUrl,
    getTransitousItinerary,
} from '../routeService.js';

const TOKYO = { id: 'p1', lat: 35.6812, lng: 139.7671, travelModeToNext: 'driving' };
const SHINJUKU = { id: 'p2', lat: 35.6896, lng: 139.7006, travelModeToNext: 'walking' };
const SHIBUYA = { id: 'p3', lat: 35.658, lng: 139.7016, travelModeToNext: 'transit' };
const ASAKUSA = { id: 'p4', lat: 35.7148, lng: 139.7967 };

describe('routeService extended coverage', () => {
    let originalFetch;

    beforeEach(() => {
        mockOffline.value = false;
        mockQueryPublicTransitRoute.mockReset();
        originalFetch = global.fetch;
        global.fetch = vi.fn();
    });

    afterEach(() => {
        global.fetch = originalFetch;
        vi.restoreAllMocks();
    });

    it('builds OSRM endpoint URLs per profile', () => {
        expect(buildOsrmEndpointUrl('139.7,35.6;139.8,35.7', 'driving')).toContain('router.project-osrm.org');
        expect(buildOsrmEndpointUrl('139.7,35.6;139.8,35.7', 'walking')).toContain('routing.openstreetmap.de/routed-foot');
        expect(buildOsrmEndpointUrl('139.7,35.6;139.8,35.7', 'cycling')).toContain('routing.openstreetmap.de/routed-bike');
    });

    it('handles getOSRMRoute invalid, offline, online ok, HTTP error, non-Ok code, and fetch rejection', async () => {
        expect(await getOSRMRoute([TOKYO])).toBeNull();
        expect(await getOSRMRoute([])).toBeNull();

        // Offline fallback
        mockOffline.value = true;
        const offRoute = await getOSRMRoute([TOKYO, SHINJUKU], 'walking');
        expect(offRoute.estimated).toBe(true);
        expect(offRoute.profile).toBe('walking');
        expect(offRoute.legs).toHaveLength(1);
        expect(offRoute.geometry.type).toBe('LineString');
        expect(global.fetch).not.toHaveBeenCalled();

        // Online success
        mockOffline.value = false;
        global.fetch.mockResolvedValueOnce(new Response(JSON.stringify({
            code: 'Ok',
            routes: [{
                distance: 7200,
                duration: 1200,
                legs: [{ distance: 7200, duration: 1200 }],
                geometry: { type: 'LineString', coordinates: [[139.7671, 35.6812], [139.7006, 35.6896]] },
            }],
        }), { status: 200 }));
        const okRoute = await getOSRMRoute([TOKYO, SHINJUKU], 'driving');
        expect(okRoute.estimated).toBe(false);
        expect(okRoute.distanceKm).toBe(7.2);
        expect(okRoute.durationMinutes).toBe(20);
        expect(okRoute.legs).toEqual([
            { fromId: 'p1', toId: 'p2', distanceKm: 7.2, durationMinutes: 20, mode: 'driving', estimated: false },
        ]);

        // HTTP 500 fallback
        global.fetch.mockResolvedValueOnce(new Response('error', { status: 500 }));
        expect((await getOSRMRoute([TOKYO, SHINJUKU], 'driving')).estimated).toBe(true);

        // Non-Ok code fallback
        global.fetch.mockResolvedValueOnce(new Response(JSON.stringify({ code: 'NoRoute', routes: [] }), { status: 200 }));
        expect((await getOSRMRoute([TOKYO, SHINJUKU], 'cycling')).estimated).toBe(true);

        // Fetch rejection fallback
        global.fetch.mockRejectedValueOnce(new Error('network down'));
        expect((await getOSRMRoute([TOKYO, SHINJUKU], 'driving')).estimated).toBe(true);
    });

    it('calculates mixed multi-leg routes including transit hit and fallback', async () => {
        expect(await getMultiLegRoute([TOKYO])).toBeNull();

        global.fetch
            .mockResolvedValueOnce(new Response(JSON.stringify({
                code: 'Ok',
                routes: [{
                    distance: 7000,
                    duration: 1080,
                    geometry: { type: 'LineString', coordinates: [[139.7671, 35.6812], [139.73, 35.685], [139.7006, 35.6896]] },
                }],
            }), { status: 200 }))
            .mockResolvedValueOnce(new Response(JSON.stringify({
                code: 'Ok',
                routes: [{
                    distance: 4000,
                    duration: 3000,
                    geometry: { type: 'LineString', coordinates: [[139.7006, 35.6896], [139.7016, 35.658]] },
                }],
            }), { status: 200 }));

        mockQueryPublicTransitRoute.mockResolvedValueOnce({
            ok: true,
            fallbackUrl: 'https://maps.google.com/transit',
            itineraries: [{
                durationMin: 35,
                transfers: 1,
                legs: [
                    { mode: 'WALK', routeShortName: '' },
                    { mode: 'SUBWAY', routeShortName: 'G' },
                    { mode: 'RAIL', routeShortName: 'JY' },
                ],
            }],
        });

        const multi = await getMultiLegRoute([TOKYO, SHINJUKU, SHIBUYA, ASAKUSA]);
        expect(multi.legs).toHaveLength(3);
        expect(multi.legs[2].transitSummary).toBe('G → JY');
        expect(multi.legs[2].transfers).toBe(1);
        expect(multi.legs[2].estimated).toBe(false);
        expect(multi.durationMinutes).toBe(18 + 50 + 35);
        // Merged coords deduplicate shared junction points: 3 + (2-1) + (2-1) = 5
        expect(multi.geometry.coordinates).toHaveLength(5);

        // Transit fallback when no GTFS itinerary is returned
        mockQueryPublicTransitRoute.mockResolvedValueOnce({ ok: false, itineraries: [] });
        const transitFallback = await getMultiLegRoute([
            { id: 't1', lat: 35.658, lng: 139.7016, travelModeToNext: 'transit' },
            { id: 't2', lat: 35.7148, lng: 139.7967 },
        ]);
        expect(transitFallback.legs[0].estimated).toBe(true);
        expect(transitFallback.legs[0].transitUrl).toContain('google.com/maps');
    });

    it('formats Google Maps route URLs and caps waypoints at 9', () => {
        expect(getGoogleMapsRouteUrl([])).toBe('https://www.google.com/maps');
        expect(getGoogleMapsRouteUrl([TOKYO])).toBe('https://www.google.com/maps/search/?api=1&query=35.6812,139.7671');
        const twoStop = getGoogleMapsRouteUrl([TOKYO, SHINJUKU]);
        expect(twoStop).toContain('https://www.google.com/maps/dir/?api=1&origin=');
        expect(twoStop).not.toContain('waypoints=');

        const manyStops = Array.from({ length: 13 }, (_, i) => ({ lat: 35.6 + i * 0.01, lng: 139.7 }));
        const multiUrl = getGoogleMapsRouteUrl(manyStops);
        const decodedWaypoints = decodeURIComponent(multiUrl.split('waypoints=')[1] || '');
        expect(decodedWaypoints.split('|')).toHaveLength(9);
    });

    it('formats CoMaps URLs and delegates getTransitousItinerary', async () => {
        expect(getCoMapsRouteUrl([])).toBe('https://comaps.app');
        expect(getCoMapsRouteUrl([TOKYO])).toBe('https://comaps.app/#map=14/35.6812/139.7671');

        expect(await getTransitousItinerary({ lat: null, lng: 139 }, TOKYO)).toBeNull();
        mockQueryPublicTransitRoute.mockResolvedValueOnce({ ok: true, itineraries: [{}] });
        expect(await getTransitousItinerary(TOKYO, SHINJUKU)).toEqual({ ok: true, itineraries: [{}] });
        mockQueryPublicTransitRoute.mockResolvedValueOnce({ ok: false });
        expect(await getTransitousItinerary(TOKYO, SHINJUKU)).toBeNull();
    });
});
