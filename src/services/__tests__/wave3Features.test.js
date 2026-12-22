import { describe, it, expect, beforeEach } from 'vitest';
import { applyIntraDayDelayShift } from '../trips/delayDominoService';
import {
    getEmergencyPresetForTrip,
    loadEmergencyCardVault,
    saveEmergencyCardVault,
} from '../trips/emergencyInfoService';
import { STARTER_TEMPLATES } from '../trips/starterTemplatesService';
import { getTripActivityFeed, recordTripActivity } from '../sync/activityFeedService';

describe('Wave 3 High-Value Traveler & PO Features', () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it('TR-04: applyIntraDayDelayShift cascades unlocked stops, preserves locked reservations, and detects collisions/closing warnings', () => {
        const places = [
            { id: 'p1', name: '淺草寺', time: '14:00', durationMin: 90, isLocked: false },
            { id: 'p2', name: '美術館', time: '16:00', durationMin: 60, isLocked: false, openingHours: { open: '09:00', close: '17:00' } },
            { id: 'p3', name: '預約燒肉晚餐', time: '17:30', durationMin: 90, isLocked: true },
        ];

        const res = applyIntraDayDelayShift(places, 0, 120, '2026-12-24');
        expect(res.changedIds).toEqual(['p1', 'p2']);
        expect(res.updatedPlaces[0].time).toBe('16:00');
        expect(res.updatedPlaces[1].time).toBe('18:00');
        // 鎖定餐廳保留原時間 17:30 並回報撞期衝突
        expect(res.updatedPlaces[2].time).toBe('17:30');
        expect(res.lockedCollisions).toHaveLength(1);
        expect(res.lockedCollisions[0].placeName).toBe('預約燒肉晚餐');
        // 美術館 18:00 超過 17:00 打烊時間
        expect(res.closingWarnings.length).toBeGreaterThanOrEqual(1);
        expect(res.closingWarnings[0].placeName).toBe('美術館');

        // 深夜景點順延跨午夜須回報警示（不靜默截斷）
        const lateRes = applyIntraDayDelayShift(
            [{ id: 'late1', name: '深夜拉麵', time: '22:30', durationMin: 60, isLocked: false }],
            0,
            120,
            '2026-12-24'
        );
        expect(lateRes.updatedPlaces[0].time).toBe('23:55');
        expect(lateRes.closingWarnings.some((w) => w.reason.includes('午夜'))).toBe(true);
    });

    it('TR-05: infers destination emergency hotlines and persists offline insurance vault locally', () => {
        expect(getEmergencyPresetForTrip({ title: '2026 首爾跨年' }).code).toBe('KR');
        expect(getEmergencyPresetForTrip({ title: '曼谷美食自由行' }).code).toBe('TH');
        expect(getEmergencyPresetForTrip({ title: '巴黎倫敦雙城' }).code).toBe('EU');

        const saved = saveEmergencyCardVault({
            insuranceCompany: '富邦產險',
            policyNumber: 'POL-2026-888',
            assistancePhone: '+886227551234',
            bloodTypeAndAllergies: 'O型 / 無藥物過敏',
        });
        expect(saved.updatedAt).toBeTypeOf('number');
        const loaded = loadEmergencyCardVault();
        expect(loaded.policyNumber).toBe('POL-2026-888');
        expect(loaded.bloodTypeAndAllergies).toContain('O型');
    });

    it('UX-05 & PO-03: STARTER_TEMPLATES provide valid multi-day itineraries and activityFeed isolates & caps at 50', () => {
        expect(STARTER_TEMPLATES.length).toBeGreaterThanOrEqual(3);
        for (const tpl of STARTER_TEMPLATES) {
            expect(tpl.daysCount).toBeGreaterThanOrEqual(4);
            expect(tpl.days.length).toBeGreaterThanOrEqual(2);
            expect(tpl.todos.length).toBeGreaterThanOrEqual(2);
            for (const td of tpl.todos) {
                expect(['low', 'medium', 'high']).toContain(td.priority);
            }
        }

        for (let i = 0; i < 60; i += 1) {
            recordTripActivity({ tripId: 'trip_a', actor: 'Alice', summary: `變更 #${i}` });
        }
        recordTripActivity({ tripId: 'trip_b', actor: 'Bob', summary: '另一趟旅程變更' });

        const feedA = getTripActivityFeed('trip_a');
        const feedB = getTripActivityFeed('trip_b');
        expect(feedA).toHaveLength(50);
        expect(feedA[0].summary).toBe('變更 #59');
        expect(feedB).toHaveLength(1);
        expect(feedB[0].actor).toBe('Bob');
    });
});
