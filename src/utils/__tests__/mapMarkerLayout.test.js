import { describe, it, expect } from 'vitest';
import { classifyMapPlaces, applyOverlapMicroOffsets } from '../mapMarkerLayout';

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
});
