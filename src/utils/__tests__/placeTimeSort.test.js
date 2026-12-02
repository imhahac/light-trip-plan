import { describe, it, expect } from 'vitest';
import { hasTimeInversion, sortPlacesByTime, insertPlaceByTime } from '../placeTimeSort';

describe('placeTimeSort', () => {
    it('detects adjacent time inversion (20:00 -> 09:30)', () => {
        const day2 = [
            { id: '1', name: '皇居外苑晨跑 5K', time: '07:00', orderIndex: 0 },
            { id: '2', name: '六本木櫸坂通點燈', time: '16:30', orderIndex: 1 },
            { id: '3', name: '丸之內點燈', time: '20:00', orderIndex: 2 },
            { id: '4', name: '淺草寺雷門', time: '09:30', orderIndex: 3 },
            { id: '5', name: '東京晴空塔', time: '12:00', orderIndex: 4 },
        ];
        expect(hasTimeInversion(day2)).toBe(true);

        const sorted = sortPlacesByTime(day2);
        expect(hasTimeInversion(sorted)).toBe(false);
        expect(sorted.map((p) => p.time)).toEqual(['07:00', '09:30', '12:00', '16:30', '20:00']);
        expect(sorted.map((p) => p.orderIndex)).toEqual([0, 1, 2, 3, 4]);
    });

    it('keeps untimed items after timed items in their original relative order', () => {
        const list = [
            { id: 'a', name: '備案 A', time: '', orderIndex: 0 },
            { id: 'b', name: '晚餐', time: '18:30', orderIndex: 1 },
            { id: 'c', name: '備案 B', orderIndex: 2 },
            { id: 'd', name: '早餐', time: '08:00', orderIndex: 3 },
        ];
        const sorted = sortPlacesByTime(list);
        expect(sorted.map((p) => p.id)).toEqual(['d', 'b', 'a', 'c']);
        expect(sorted.map((p) => p.orderIndex)).toEqual([0, 1, 2, 3]);
    });

    it('inserts moved/new timed places into chronological position', () => {
        const existing = [
            { id: '1', name: '皇居', time: '07:00', orderIndex: 0 },
            { id: '2', name: '六本木', time: '16:30', orderIndex: 1 },
            { id: '3', name: '丸之內', time: '20:00', orderIndex: 2 },
        ];
        const after1 = insertPlaceByTime(existing, { id: '4', name: '淺草寺', time: '09:30' });
        expect(after1.map((p) => p.id)).toEqual(['1', '4', '2', '3']);
        expect(after1.map((p) => p.orderIndex)).toEqual([0, 1, 2, 3]);

        const after2 = insertPlaceByTime(after1, { id: '5', name: '晴空塔', time: '12:00' });
        expect(after2.map((p) => p.id)).toEqual(['1', '4', '5', '2', '3']);
        expect(hasTimeInversion(after2)).toBe(false);
    });

    it('inserts earliest timed place before existing timed places and appends untimed places', () => {
        const existing = [
            { id: '2', name: '六本木', time: '16:30', orderIndex: 0 },
            { id: '3', name: '丸之內', time: '20:00', orderIndex: 1 },
        ];
        const withMorning = insertPlaceByTime(existing, { id: '1', name: '晨跑', time: '07:00' });
        expect(withMorning.map((p) => p.id)).toEqual(['1', '2', '3']);

        const withUntimed = insertPlaceByTime(withMorning, { id: '6', name: '彈性逛街', time: '' });
        expect(withUntimed.map((p) => p.id)).toEqual(['1', '2', '3', '6']);
    });
});
