import { describe, it, expect } from 'vitest';
import {
    classifyMapPlaces,
    applyOverlapMicroOffsets,
    groupPlacesByScreenProximity,
    clusterGeographicZones,
} from '../mapMarkerLayout';

describe('mapMarkerLayout — missing coordinates, cross-region span & micro-spiderfy', () => {
    it('classifies valid vs missing-coord places (including null/empty/0,0) and computes cross-region span', () => {
        const places = [
            { id: 'p1', name: '東京車站出發', lat: null, lng: null },
            { id: 'p2', name: '越後湯澤滑雪場', lat: 36.9355, lng: 138.8095 },
            { id: 'p3', name: '溫泉午餐', lat: '', lng: '' },
            { id: 'p4', name: '無效零座標', lat: 0, lng: 0 },
            { id: 'p5', name: '東京飯店入住', lat: 35.6915, lng: 139.7824 },
            { id: 'p6', name: '超界經緯度反置', lat: 139.7824, lng: 35.6915 },
        ];

        const { validPlaces, missingCoordPlaces, maxSpanKm } = classifyMapPlaces(places);
        expect(validPlaces.map((p) => p._idx)).toEqual([2, 5]);
        expect(missingCoordPlaces.map((p) => p._idx)).toEqual([1, 3, 4, 6]);
        // 越後湯澤 ↔ 東京約 160+ km
        expect(maxSpanKm).toBeGreaterThan(140);
    });

    it('applies radial micro-offsets to overlapping markers so they never 100% stack', () => {
        const valid = [
            { id: 'a', lat: 35.6915, lng: 139.7824, _idx: 1 },
            { id: 'b', lat: 35.6915, lng: 139.7824, _idx: 6 },
            { id: 'c', lat: 36.9355, lng: 138.8095, _idx: 2 },
        ];
        const laidOut = applyOverlapMicroOffsets(valid);
        expect(laidOut[0].overlapGroupSize).toBe(2);
        expect(laidOut[1].overlapGroupSize).toBe(2);
        expect(laidOut[2].overlapGroupSize).toBe(1);
        // 兩顆同點標記經偏移後座標不再完全相同
        expect(laidOut[0].displayLng).not.toBe(laidOut[1].displayLng);
        // 獨立點維持原座標
        expect(laidOut[2].displayLat).toBe(36.9355);
        expect(laidOut[2].displayLng).toBe(138.8095);
    });

    it('groups overlapping markers by projected screen pixels at Zoom 7 and splits them when zoomed in', () => {
        const places = [
            { id: 'p1', _idx: 1, name: '東京站', lat: 35.6812, lng: 139.7671, displayLat: 35.6812, displayLng: 139.7671 },
            { id: 'p2', _idx: 2, name: '湯澤高原纜車', lat: 36.9355, lng: 138.8095, displayLat: 36.9355, displayLng: 138.8095 },
            { id: 'p3', _idx: 3, name: '雪上樂園', lat: 36.9370, lng: 138.8110, displayLat: 36.9370, displayLng: 138.8110 },
            { id: 'p4', _idx: 4, name: '湯澤溫泉街', lat: 36.9362, lng: 138.8102, displayLat: 36.9362, displayLng: 138.8102 },
            { id: 'p6', _idx: 6, name: '越後湯澤站', lat: 36.9358, lng: 138.8098, displayLat: 36.9358, displayLng: 138.8098 },
            { id: 'p7', _idx: 7, name: '東京飯店', lat: 35.6915, lng: 139.7824, displayLat: 35.6915, displayLng: 139.7824 },
        ];

        // 模擬 Zoom 7：1 度 ≈ 100px（湯澤 4 站彼此 < 1px、東京 2 站約 2px）
        const zoomOutGroups = groupPlacesByScreenProximity(places, ([lng, lat]) => ({ x: lng * 100, y: -lat * 100 }), 28);
        expect(zoomOutGroups.length).toBe(2);
        const labels = zoomOutGroups.map((g) => g.label).sort();
        expect(labels).toEqual(['1·7', '2·3·4·6']);

        // 模擬近景 Zoom 16+：1 度 ≈ 100,000px（所有站點間距 > 28px，全部分開）
        const zoomInGroups = groupPlacesByScreenProximity(places, ([lng, lat]) => ({ x: lng * 100000, y: -lat * 100000 }), 28);
        expect(zoomInGroups.length).toBe(6);
        expect(zoomInGroups.every((g) => g.count === 1)).toBe(true);
    });

    it('clusters cross-region stops into largest-first geographic zones with clean labels', () => {
        const places = [
            { id: 'p1', _idx: 1, name: 'JR 東京站', address: '東京都千代田區丸之內', lat: 35.6812, lng: 139.7671 },
            { id: 'p2', _idx: 2, name: '湯澤高原纜車', address: '新潟縣越後湯澤', lat: 36.9355, lng: 138.8095 },
            { id: 'p3', _idx: 3, name: '雪上樂園', address: '越後湯澤溫泉', lat: 36.9370, lng: 138.8110 },
            { id: 'p4', _idx: 4, name: '溫泉街', address: '越後湯澤', lat: 36.9362, lng: 138.8102 },
            { id: 'p6', _idx: 6, name: '越後湯澤站', address: '越後湯澤', lat: 36.9358, lng: 138.8098 },
            { id: 'p7', _idx: 7, name: '東橫INN 東京日本橋', address: '東京都中央區', lat: 35.6915, lng: 139.7824 },
        ];
        const zones = clusterGeographicZones(places, 25);
        expect(zones.length).toBe(2);
        expect(zones[0].count).toBe(4);
        expect(zones[1].count).toBe(2);
        expect(zones[0].label).toContain('湯澤');
        expect(zones[1].label).toContain('東京');
    });
});
