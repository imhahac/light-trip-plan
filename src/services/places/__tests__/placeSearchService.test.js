import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    searchPlaces,
    normalizeSearchVariants,
    buildGeocodeQueryQueue,
    parseDirectLocationInput,
    classifyPlaceCategory,
    clearSearchCache,
} from '../placeSearchService';

vi.mock('../../sync/offlineModeService', () => ({
    isEffectivelyOffline: vi.fn(() => false),
}));

import { isEffectivelyOffline } from '../../sync/offlineModeService';

describe('placeSearchService (Dual-Engine Fusion & Re-ranking)', () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        clearSearchCache();
        vi.mocked(isEffectivelyOffline).mockReturnValue(false);
    });

    afterEach(() => {
        global.fetch = originalFetch;
        vi.restoreAllMocks();
    });

    it('P-01 & P-02: converts 東京車站 -> 東京駅 for Japan queries while preserving 台北車站 in Taiwan', () => {
        const jp = normalizeSearchVariants('東京車站');
        expect(jp.jaVariant).toBe('東京駅');
        expect(jp.nominatimQuery).toBe('東京駅');

        const jpMulti = normalizeSearchVariants('新宿車站 東口');
        expect(jpMulti.jaVariant).toBe('新宿駅 東口');
        expect(jpMulti.nominatimQuery).toBe('新宿駅 東口');

        const tw = normalizeSearchVariants('台北車站');
        expect(tw.jaVariant).toBeNull();
        expect(tw.nominatimQuery).toBe('台北車站');

        const twByBias = normalizeSearchVariants('桃園機場', { biasLat: 25.04, biasLng: 121.51 });
        expect(twByBias.jaVariant).toBeNull();
        expect(twByBias.nominatimQuery).toBe('桃園機場');

        // 單字「站」＋ 繁體→日文新字體轉換
        const yuzawa = normalizeSearchVariants('JR 越後湯澤站');
        expect(yuzawa.jaVariant).toBe('JR 越後湯沢駅');
        expect(yuzawa.nominatimQuery).toBe('JR 越後湯沢駅');

        const atami = normalizeSearchVariants('熱海站');
        expect(atami.jaVariant).toBe('熱海駅');

        // 台灣座標偏置下不誤轉單字「站」
        const twSingleChar = normalizeSearchVariants('淡水站', { biasLat: 25.16, biasLng: 121.44 });
        expect(twSingleChar.jaVariant).toBeNull();
    });

    it('builds deduplicated multi-stage geocode query queue for route cards (destination & origin)', () => {
        const destQueue = buildGeocodeQueryQueue({
            name: '[廣域券D1 · 去程] 上越新幹線 Tanigawa 81 號',
            address: 'JR 東京站 → JR 越後湯澤站',
            targetEndpoint: 'destination',
        });
        expect(destQueue[0]).toBe('JR 越後湯澤站');
        expect(destQueue[1]).toBe('越後湯澤站');
        expect(destQueue).toContain('上越新幹線 Tanigawa 81 號');
        expect(destQueue.some((q) => q.includes('→'))).toBe(false);

        const originQueue = buildGeocodeQueryQueue({
            name: '[廣域券D1 · 去程] 上越新幹線 Tanigawa 81 號',
            address: 'JR 東京站 → JR 越後湯澤站',
            targetEndpoint: 'origin',
        });
        expect(originQueue[0]).toBe('JR 東京站');
        expect(originQueue[1]).toBe('東京站');
    });

    it('ranks 東京駅 #1 ahead of hotel, used car lot, and footpath, calling Nominatim at most once', async () => {
        let nominatimCalls = 0;
        let photonCalls = 0;

        global.fetch = vi.fn(async (url) => {
            const u = String(url);
            if (u.includes('nominatim.openstreetmap.org')) {
                nominatimCalls += 1;
                return {
                    ok: true,
                    json: async () => [
                        {
                            place_id: 101,
                            name: '東京車站大飯店',
                            display_name: '東京車站大飯店, 丸之內, 千代田區, 東京都',
                            lat: '35.6812',
                            lon: '139.7660',
                            class: 'tourism',
                            type: 'hotel',
                            importance: 0.5,
                        },
                        {
                            place_id: 102,
                            name: 'ダイハツ東京販売 小作店 中古車展示場',
                            display_name: 'ダイハツ東京販売, 羽村市, 東京都',
                            lat: '35.7750',
                            lon: '139.3100',
                            class: 'shop',
                            type: 'car',
                            importance: 0.3,
                        },
                        {
                            place_id: 103,
                            name: 'Oneryokudo Footpath',
                            display_name: 'Oneryokudo Footpath, 町田市, 東京都',
                            lat: '35.6050',
                            lon: '139.3800',
                            class: 'highway',
                            type: 'footway',
                            importance: 0.4,
                        },
                    ],
                };
            }
            if (u.includes('photon.komoot.io')) {
                photonCalls += 1;
                return {
                    ok: true,
                    json: async () => ({
                        features: [
                            {
                                geometry: { coordinates: [139.7671, 35.6812] },
                                properties: {
                                    osm_type: 'N',
                                    osm_id: 999,
                                    name: '東京駅',
                                    city: '千代田区',
                                    state: '東京都',
                                    country: '日本',
                                    osm_key: 'railway',
                                    osm_value: 'station',
                                },
                            },
                            // 80m 內的重複東京駅應被去重
                            {
                                geometry: { coordinates: [139.7672, 35.6813] },
                                properties: {
                                    osm_type: 'W',
                                    osm_id: 1000,
                                    name: '東京駅',
                                    city: '千代田区',
                                    osm_key: 'railway',
                                    osm_value: 'station',
                                },
                            },
                        ],
                    }),
                };
            }
            return { ok: false, json: async () => ({}) };
        });

        const results = await searchPlaces('東京車站', { biasLat: 35.681, biasLng: 139.767 });

        // P-01：Nominatim 嚴格最多 1 筆請求
        expect(nominatimCalls).toBe(1);
        expect(photonCalls).toBe(2); // 原詞 + 東京駅

        // 第一名必為真正的東京駅
        expect(results[0].name).toBe('東京駅');
        expect(results[0].categoryIcon).toBe('🚉');
        expect(results[0].categoryLabel).toBe('車站');
        expect(typeof results[0].distanceKm).toBe('number');

        // 80m 內的重複東京駅只保留 1 筆
        expect(results.filter((r) => r.name === '東京駅')).toHaveLength(1);

        // 飯店排在中古車行與步道前面
        const hotelIdx = results.findIndex((r) => r.name === '東京車站大飯店');
        const carIdx = results.findIndex((r) => r.name.includes('中古車'));
        const footpathIdx = results.findIndex((r) => r.name.includes('Footpath'));
        expect(hotelIdx).toBeGreaterThan(0);
        expect(hotelIdx).toBeLessThan(carIdx);
        expect(hotelIdx).toBeLessThan(footpathIdx);

        // 5 分鐘快取命中，不再呼叫 fetch
        await searchPlaces('東京車站', { biasLat: 35.681, biasLng: 139.767 });
        expect(nominatimCalls).toBe(1);
    });

    it('P-06: keeps Exact Match (明治神宮) above station bonus (明治神宮前駅)', async () => {
        global.fetch = vi.fn(async (url) => {
            if (String(url).includes('nominatim')) {
                return {
                    ok: true,
                    json: async () => [
                        {
                            place_id: 201,
                            name: '明治神宮前駅',
                            display_name: '明治神宮前駅, 渋谷区, 東京都',
                            lat: '35.6689',
                            lon: '139.7054',
                            class: 'railway',
                            type: 'station',
                            importance: 0.6,
                        },
                        {
                            place_id: 202,
                            name: '明治神宮',
                            display_name: '明治神宮, 代々木神園町, 渋谷区, 東京都',
                            lat: '35.6764',
                            lon: '139.6993',
                            class: 'amenity',
                            type: 'place_of_worship',
                            importance: 0.7,
                        },
                    ],
                };
            }
            return { ok: false, json: async () => ({}) };
        });

        const results = await searchPlaces('明治神宮');
        expect(results[0].name).toBe('明治神宮');
        expect(results[0].categoryIcon).toBe('⛩️');
    });

    it('parses direct coordinates and Google Maps URLs immediately without calling network', async () => {
        const fetchSpy = vi.fn();
        global.fetch = fetchSpy;

        const coordRes = await searchPlaces('35.6812, 139.7671');
        expect(coordRes).toHaveLength(1);
        expect(coordRes[0].lat).toBeCloseTo(35.6812, 4);
        expect(coordRes[0].lng).toBeCloseTo(139.7671, 4);
        expect(coordRes[0].categoryIcon).toBe('🧭');

        const urlRes = await searchPlaces(
            'https://www.google.com/maps/place/Tokyo+Tower/@35.65858,139.74543,17z'
        );
        expect(urlRes).toHaveLength(1);
        expect(urlRes[0].name).toBe('Tokyo Tower');
        expect(urlRes[0].lat).toBeCloseTo(35.65858, 4);

        const shortParsed = parseDirectLocationInput('https://maps.app.goo.gl/abc123');
        expect(shortParsed?.kind).toBe('short_url');

        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('short-circuits gracefully when offline and classifies car shops negatively', async () => {
        vi.mocked(isEffectivelyOffline).mockReturnValue(true);
        const fetchSpy = vi.fn();
        global.fetch = fetchSpy;

        const res = await searchPlaces('淺草寺');
        expect(res).toEqual([]);
        expect(fetchSpy).not.toHaveBeenCalled();

        expect(classifyPlaceCategory('shop', 'car').categoryScore).toBeLessThan(0);
        expect(classifyPlaceCategory('highway', 'footway').categoryScore).toBeLessThan(0);
        expect(classifyPlaceCategory('railway', 'station').categoryScore).toBeGreaterThan(20);
    });
});
