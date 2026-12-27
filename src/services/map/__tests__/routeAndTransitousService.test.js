import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getOSRMRoute, getGoogleMapsRouteUrl, getCoMapsRouteUrl, getTransitousItinerary } from '../routeService';
import {
    getGoogleMapsPlaceUrl,
    getPlaceDirectionsUrl,
    getPlaceNavigationContext,
    getPlaceNavigationLinks,
    getDayNavigationLinks,
} from '../navigationLinks';
import {
    queryPublicTransitRoute,
    isValidRouteCoord,
    cleanPlaceQueryText,
    parseRouteEndpoints,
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
        expect(getGoogleMapsPlaceUrl({ name: '🍽️ 晚餐：米と魚 熱海店', address: '熱海站步行約3分', lat: null, lng: null }))
            .toBe(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent('米と魚 熱海店')}`);
        expect(getGoogleMapsPlaceUrl({ name: '🍜 午餐：一蘭拉麵', address: '澀谷站步行3分', lat: null, lng: null }))
            .toBe(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent('一蘭拉麵 澀谷站')}`);
        expect(getGoogleMapsPlaceUrl({ name: '熱海海上花火大會 2026 冬季場 (聖誕夜限定)', address: '熱海陽光沙灘 / 親水公園 (熱海灣)', lat: null, lng: null }))
            .toBe(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent('熱海陽光沙灘')}`);
        expect(getGoogleMapsPlaceUrl({ name: '重慶飯店本館', address: '横浜市中区山下町164', lat: null, lng: null }))
            .toBe(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent('重慶飯店本館 横浜市中区山下町164')}`);
        expect(getGoogleMapsPlaceUrl({ name: '淺草寺', address: '淺草站1號出口即達', lat: null, lng: null }))
            .toBe(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent('淺草寺')}`);
        expect(getGoogleMapsPlaceUrl({ name: '熱海プリン', address: '從熱海站步行約3分', lat: null, lng: null }))
            .toBe(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent('熱海プリン')}`);
        expect(getGoogleMapsPlaceUrl({ name: '米と魚 熱海店', address: '熱海駅より徒歩約3分', lat: null, lng: null }))
            .toBe(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent('米と魚 熱海店')}`);
        expect(getGoogleMapsPlaceUrl({ name: '東橫INN（確認碼#1234）', address: '熱海站前', lat: null, lng: null }))
            .toBe(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent('東橫INN 熱海站')}`);
        expect(getGoogleMapsPlaceUrl({ name: '橫濱中華街 & 港未來 + 紅磚倉庫聖誕市集 2026 (最終日)', address: '橫濱市中區', lat: null, lng: null }))
            .toBe(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent('橫濱中華街 橫濱市中區')}`);
        expect(getGoogleMapsPlaceUrl({ lat: null, lng: null })).toBeNull();
    });

    it('cleans labels in getPlaceNavigationLinks (Directions API) and filters cancelled places + caps 9 waypoints in getDayNavigationLinks', () => {
        const navs = getPlaceNavigationLinks({
            name: '🍽️ 晚餐：米と魚 熱海店',
            lat: 35.1037,
            lng: 139.0777,
            googlePlaceId: 'ChIJ51cu8IcbXWARiRtXIothAS4',
        });
        const google = navs.find((n) => n.id === 'google');
        const apple = navs.find((n) => n.id === 'apple');
        expect(google.url).toContain('google.com/maps/dir/?api=1');
        expect(google.url).not.toContain('origin=');
        expect(google.url).toContain('destination_place_id=ChIJ51cu8IcbXWARiRtXIothAS4');
        expect(google.url).toContain(encodeURIComponent('米と魚 熱海店'));
        expect(apple.url).toContain('daddr=35.103700,139.077700');
        expect(apple.url).toContain(encodeURIComponent('米と魚 熱海店'));
        expect(apple.url).not.toContain(encodeURIComponent('晚餐'));

        const stops = [
            { id: 'c1', name: '已取消：領票', status: 'cancelled', lat: 35.68, lng: 139.76 },
            ...Array.from({ length: 13 }, (_, i) => ({
                id: `s${i}`,
                name: `景點 ${i + 1}`,
                lat: 35.68 + i * 0.01,
                lng: 139.76 + i * 0.01,
            })),
        ];
        const day = getDayNavigationLinks(stops, 'transit');
        expect(day.googleMapsUrl).toContain('travelmode=transit');
        expect(day.googleMapsUrl).toContain('origin=35.68,139.76');
        const decodedWp = decodeURIComponent(day.googleMapsUrl.match(/waypoints=([^&]+)/)?.[1] || '');
        expect(decodedWp.split('|').length).toBe(9);
        expect(day.coMapsUrl).toContain('type=transit');
    });

    it('parses route endpoints across arrow variants including > and -> while rejecting false positives', () => {
        expect(cleanPlaceQueryText('[廣域券D1 · 去程] 上越新幹線 Tanigawa 81 號')).toBe('上越新幹線 Tanigawa 81 號');
        expect(parseRouteEndpoints({ address: 'JR 東京站 → JR 越後湯澤站' })).toEqual({
            origin: 'JR 東京站',
            destination: 'JR 越後湯澤站',
            rawSource: 'address',
            hopCount: 2,
        });
        expect(parseRouteEndpoints({ name: '[回程] 熱海→東京站→新日本橋 JR 東海道線' })).toEqual({
            origin: '熱海',
            destination: '新日本橋',
            rawSource: 'name',
            hopCount: 3,
        });
        expect(parseRouteEndpoints({ address: '新宿站 -> 河口湖站' })).toMatchObject({ origin: '新宿站', destination: '河口湖站' });
        expect(parseRouteEndpoints({ address: '台北車站 > 高雄車站' })).toMatchObject({ origin: '台北車站', destination: '高雄車站' });
        expect(parseRouteEndpoints({ address: '上野駅 ＞ 成田空港' })).toMatchObject({ origin: '上野駅', destination: '成田空港' });
        // 偽路線防呆
        expect(parseRouteEndpoints({ address: '08:30 → 09:44' })).toBeNull();
        expect(parseRouteEndpoints({ address: '12/25 → 12/27' })).toBeNull();
        expect(parseRouteEndpoints({ address: '營業時間 10:00至20:00' })).toBeNull();
        expect(parseRouteEndpoints({ address: '跨區 > 30 km' })).toBeNull();
    });

    it('builds smart route navigation context (route origin->dest; from_prev primary + from_current secondary; from_hotel primary; single fallback)', () => {
        const shinkansen = {
            id: 'p_shinkansen',
            name: '[廣域券D1 · 去程] 上越新幹線 Tanigawa 81 號',
            address: 'JR 東京站 → JR 越後湯澤站',
            lat: null,
            lng: null,
        };
        const routeCtx = getPlaceNavigationContext(shinkansen);
        expect(routeCtx.kind).toBe('route');
        expect(routeCtx.travelMode).toBe('transit');
        expect(routeCtx.originLabel).toBe('JR 東京站');
        expect(routeCtx.destLabel).toBe('JR 越後湯澤站');
        expect(routeCtx.primaryUrl).toContain(`origin=${encodeURIComponent('JR 東京站')}`);
        expect(routeCtx.primaryUrl).toContain(`destination=${encodeURIComponent('JR 越後湯澤站')}`);
        expect(routeCtx.primaryUrl).toContain('travelmode=transit');
        expect(routeCtx.secondaryAction?.type).toBe('to_origin');
        expect(routeCtx.secondaryAction?.url).toContain(`destination=${encodeURIComponent('JR 東京站')}`);
        expect(routeCtx.secondaryAction?.url).not.toContain('origin=');
        // 無座標但有起迄路線仍保留 Google + Apple
        expect(routeCtx.links.map((l) => l.id)).toEqual(['google', 'apple']);

        // 第 2 站起：預設「上一站 → 本站」，副選項「改從目前位置出發」
        const prev = { id: 'p1', name: '淺草寺', lat: 35.7148, lng: 139.7967, travelModeToNext: 'walking' };
        const dest = { id: 'p2', name: '東京晴空塔', lat: 35.7101, lng: 139.8107 };
        const prevCtx = getPlaceNavigationContext(dest, { prevPlace: prev });
        expect(prevCtx.kind).toBe('from_prev');
        expect(prevCtx.originLabel).toBe('淺草寺');
        expect(prevCtx.destLabel).toBe('東京晴空塔');
        expect(prevCtx.primaryUrl).toContain('origin=35.714800,139.796700');
        expect(prevCtx.primaryUrl).toContain('destination=35.710100,139.810700');
        expect(prevCtx.primaryUrl).toContain('travelmode=walking');
        expect(prevCtx.links.find((l) => l.id === 'apple')?.url).toContain('saddr=35.714800,139.796700');
        expect(prevCtx.secondaryAction?.type).toBe('from_current');
        expect(prevCtx.secondaryAction?.url).not.toContain('origin=');
        expect(prevCtx.secondaryAction?.url).toContain('destination=35.710100,139.810700');

        // 第 1 站且當日有早晨出發飯店：預設「飯店 → 第 1 站」，副選項「改從目前位置出發」
        const hotel = { id: 'h1', name: '東橫INN 東京日本橋稅務署前', lat: 35.6915, lng: 139.7825 };
        const hotelCtx = getPlaceNavigationContext(prev, { dayHotel: hotel });
        expect(hotelCtx.kind).toBe('from_hotel');
        expect(hotelCtx.originLabel).toBe('東橫INN 東京日本橋稅務署前');
        expect(hotelCtx.primaryUrl).toContain('origin=35.691500,139.782500');
        expect(hotelCtx.primaryUrl).toContain('destination=35.714800,139.796700');
        expect(hotelCtx.secondaryAction?.type).toBe('from_current');
        expect(hotelCtx.secondaryAction?.url).not.toContain('origin=');

        // 飯店與景點距離 < 120m（同點）→ 退回 single（目前位置 → 本站）
        const sameSpotCtx = getPlaceNavigationContext(
            { id: 'p_same', name: '返回飯店休息', lat: 35.6916, lng: 139.7826 },
            { dayHotel: hotel }
        );
        expect(sameSpotCtx.kind).toBe('single');
        expect(sameSpotCtx.primaryUrl).not.toContain('origin=');
        expect(sameSpotCtx.secondaryAction).toBeNull();

        // 無起點（單一站）：預設「目前位置 → 本站」
        const singleCtx = getPlaceNavigationContext(dest);
        expect(singleCtx.kind).toBe('single');
        expect(singleCtx.primaryUrl).not.toContain('origin=');
        expect(singleCtx.secondaryAction).toBeNull();
        expect(getPlaceDirectionsUrl(dest)).toBe('https://www.google.com/maps/dir/?api=1&destination=35.710100,139.810700');
    });
});
