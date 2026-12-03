import { describe, it, expect } from 'vitest';
import { recalculateDayTimeline, formatMinutesToHHmm } from '../placeDurationCascade';

describe('placeDurationCascade', () => {
    it('formats minutes to HH:mm with 23:55 upper clamp', () => {
        expect(formatMinutesToHHmm(9 * 60 + 5)).toBe('09:05');
        expect(formatMinutesToHHmm(25 * 60)).toBe('23:55');
    });

    it('cascades unlocked stops using durationMin and real legStatsMap transit time', () => {
        const places = [
            { id: 'p1', name: '淺草寺', time: '09:00', durationMin: 90, isLocked: false },
            { id: 'p2', name: '晴空塔', time: '10:00', durationMin: 120, isLocked: false },
            { id: 'p3', name: '上野公園', time: '11:00', durationMin: 60, isLocked: false },
        ];
        const legStatsMap = {
            p1: { durationMinutes: 20 }, // 09:00 + 90 + 20 = 10:50
            p2: { durationMinutes: 25 }, // 10:50 + 120 + 25 = 13:15
        };

        const res = recalculateDayTimeline(places, legStatsMap);
        expect(res.places.map((p) => p.time)).toEqual(['09:00', '10:50', '13:15']);
        expect(res.changedCount).toBe(2);
        expect(res.warnings).toHaveLength(0);
    });

    it('never moves locked stops, emits collision warning, and resets anchor after locked stop (R-08)', () => {
        const places = [
            { id: 'p1', name: '咖啡廳', time: '10:00', durationMin: 90, isLocked: false },
            { id: 'p2', name: '預約燒肉', time: '11:30', durationMin: 90, isLocked: true },
            { id: 'p3', name: '展望台', time: '12:00', durationMin: 60, isLocked: false },
        ];
        // p1 -> p2: 10:00 + 90 + 20 = 11:50 (> 11:30 locked -> delay 20m)
        // p2 -> p3: anchor resets to 11:30 + 90 + 15 = 13:15
        const res = recalculateDayTimeline(places, { p1: { durationMinutes: 20 } });
        expect(res.places[1].time).toBe('11:30');
        expect(res.places[2].time).toBe('13:15');
        expect(res.warnings).toHaveLength(1);
        expect(res.warnings[0]).toMatchObject({
            placeId: 'p2',
            type: 'locked_collision',
            delayMin: 20,
            lockedTime: '11:30',
        });
    });

    it('uses 09:00 fallback when first stop has no time and clamps overflow at 23:55', () => {
        const noStart = recalculateDayTimeline([
            { id: 'a', name: '站1', time: '', durationMin: 60 },
            { id: 'b', name: '站2', time: '', durationMin: 60 },
        ]);
        expect(noStart.usedFallbackStart).toBe(true);
        expect(noStart.places.map((p) => p.time)).toEqual(['09:00', '10:15']);

        const late = recalculateDayTimeline([
            { id: 'x', name: '深夜場', time: '22:30', durationMin: 120 },
            { id: 'y', name: '宵夜', time: '23:00', durationMin: 60 },
        ]);
        expect(late.places[1].time).toBe('23:55');
        expect(late.warnings.some((w) => w.type === 'overflow')).toBe(true);
    });
});
