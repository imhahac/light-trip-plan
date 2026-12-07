import { describe, it, expect } from 'vitest';
import { runTripHealthCheck, buildHealthCheckAiPrompt } from '../tripHealthCheckService';

describe('F6: tripHealthCheckService (local 0-cost itinerary health check)', () => {
    it('detects missing hotel nights, >15 km zigzag, time inversion, closed-day conflict, and overdue todos', () => {
        const report = runTripHealthCheck({
            trip: { id: 't1', title: '東京自由行', startDate: '2026-12-21', endDate: '2026-12-23' }, // 2026-12-21 is Monday
            dayPlans: [
                { id: 'd1', dayIndex: 0, date: '2026-12-21' },
                { id: 'd2', dayIndex: 1, date: '2026-12-22' },
            ],
            hotels: [
                { id: 'h1', name: '東橫INN', checkIn: '2026-12-21', checkOut: '2026-12-22' }, // 12/22 night missing!
            ],
            places: [
                {
                    id: 'p1',
                    dayIndex: 0,
                    orderIndex: 0,
                    name: '東京國立博物館',
                    time: '11:00',
                    lat: 35.7188,
                    lng: 139.7765,
                    notes: '週一公休（月曜定休）',
                },
                {
                    id: 'p2',
                    dayIndex: 0,
                    orderIndex: 1,
                    name: '羽田機場觀景台',
                    time: '10:00', // time inversion!
                    lat: 35.5494,
                    lng: 139.7798, // ~18.8 km away from Ueno
                },
            ],
            todos: [
                { id: 'td1', title: '換日幣', dueDate: '2026-12-01', completed: false },
                { id: 'td2', title: '已完成待辦', dueDate: '2026-11-01', completed: true },
            ],
            todayStr: '2026-12-07',
        });

        const categories = report.issues.map((i) => i.category);
        expect(categories).toContain('hotel');
        expect(categories).toContain('opening_hours');
        expect(categories).toContain('distance');
        expect(categories).toContain('time');
        expect(categories).toContain('todo');
        expect(report.redCount).toBe(3); // missing hotel + time inversion + overdue todo
        expect(report.yellowCount).toBe(2); // closed day + >15 km zigzag
        expect(report.score).toBeLessThan(100);

        const aiPrompt = buildHealthCheckAiPrompt({ title: '東京自由行' }, report);
        expect(aiPrompt).toContain('東京自由行');
        expect(aiPrompt).toContain('尚未安排住宿'.slice(2));
    });

    it('ignores distance zigzag and time overlap between disjoint member subgroups', () => {
        const report = runTripHealthCheck({
            trip: { id: 't2', title: '分組行程', startDate: '2026-12-21', endDate: '2026-12-22' },
            dayPlans: [{ id: 'd1', dayIndex: 0, date: '2026-12-21' }],
            hotels: [{ id: 'h1', name: 'Hotel', checkIn: '2026-12-21', checkOut: '2026-12-22' }],
            places: [
                {
                    id: 'p_a',
                    dayIndex: 0,
                    orderIndex: 0,
                    name: '迪士尼海洋',
                    time: '14:00',
                    lat: 35.6267,
                    lng: 139.8851,
                    members: ['小明'],
                },
                {
                    id: 'p_b',
                    dayIndex: 0,
                    orderIndex: 1,
                    name: '三鷹吉卜力美術館',
                    time: '13:00',
                    lat: 35.6962,
                    lng: 139.5704,
                    members: ['媽媽'],
                },
            ],
            todos: [],
            todayStr: '2026-12-07',
        });

        expect(report.issues).toHaveLength(0);
        expect(report.score).toBe(100);
    });

    it('detects compound weekday closures like 週一、二公休 and 月・火定休', () => {
        const report = runTripHealthCheck({
            trip: { id: 't3', title: '京都', startDate: '2026-12-21', endDate: '2026-12-23' }, // 21=Mon, 22=Tue
            dayPlans: [
                { id: 'd1', dayIndex: 0, date: '2026-12-21' },
                { id: 'd2', dayIndex: 1, date: '2026-12-22' },
            ],
            hotels: [{ id: 'h1', name: 'Hotel', checkIn: '2026-12-21', checkOut: '2026-12-23' }],
            places: [
                { id: 'p1', dayIndex: 0, orderIndex: 0, name: '抹茶老舖', notes: '週一、二公休' },
                { id: 'p2', dayIndex: 1, orderIndex: 0, name: '京都美術館', notes: '月・火定休' },
            ],
            todos: [],
            todayStr: '2026-12-07',
        });

        const ohIssues = report.issues.filter((i) => i.category === 'opening_hours');
        expect(ohIssues).toHaveLength(2);
    });
});
