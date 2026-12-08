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

    it('does NOT falsely report 14,000+ km for missing/null/empty/(0,0) coordinates', () => {
        const report = runTripHealthCheck({
            trip: { id: 't4', title: '東京幕張', startDate: '2026-12-23', endDate: '2026-12-24' },
            dayPlans: [{ id: 'd1', dayIndex: 0, date: '2026-12-23' }],
            hotels: [{ id: 'h1', name: 'Hotel', checkIn: '2026-12-23', checkOut: '2026-12-24' }],
            places: [
                { id: 'p1', dayIndex: 0, orderIndex: 0, name: '新宿商圈', lat: 35.6909, lng: 139.7003, time: '11:00' },
                { id: 'p2', dayIndex: 0, orderIndex: 1, name: '無座標活動', lat: null, lng: null, time: '13:00' },
                { id: 'p3', dayIndex: 0, orderIndex: 2, name: '空字串活動', lat: '', lng: '', time: '14:00' },
                { id: 'p4', dayIndex: 0, orderIndex: 3, name: '零座標景點', lat: 0, lng: 0, time: '15:00' },
                { id: 'p5', dayIndex: 0, orderIndex: 4, name: '台場海濱公園', lat: 35.6275, lng: 139.7756, time: '17:00' },
            ],
            todos: [],
            todayStr: '2026-12-07',
        });

        expect(report.issues.filter((i) => i.category === 'distance')).toHaveLength(0);
        expect(report.score).toBe(100);
    });

    it('does NOT falsely report >15 km zigzag for transit/train/pass items', () => {
        const report = runTripHealthCheck({
            trip: { id: 't5', title: '河口湖與熱海', startDate: '2026-12-25', endDate: '2026-12-26' },
            dayPlans: [{ id: 'd1', dayIndex: 0, date: '2026-12-25' }],
            hotels: [{ id: 'h1', name: 'Hotel', checkIn: '2026-12-25', checkOut: '2026-12-26' }],
            places: [
                { id: 'p1', dayIndex: 0, orderIndex: 0, name: '購買 JR TOKYO Wide Pass & 領指定席券', lat: 35.6812, lng: 139.7671, time: '09:00' },
                { id: 'p2', dayIndex: 0, orderIndex: 1, name: '橫濱中華街', lat: 35.4426, lng: 139.6455, time: '11:00' },
                { id: 'p3', dayIndex: 0, orderIndex: 2, name: '[去程] 橫濱→熱海 JR 東海道線', category: 'transport', lat: 35.1036, lng: 139.0777, time: '15:00' },
                { id: 'p4', dayIndex: 0, orderIndex: 3, name: '熱海海上花火大會', lat: 35.0956, lng: 139.0734, time: '20:00' },
                { id: 'p5', dayIndex: 0, orderIndex: 4, name: '[廣域券D2·回程] 特急富士回遊 44 號', lat: 35.6896, lng: 139.7006, time: '21:30' },
            ],
            todos: [],
            todayStr: '2026-12-07',
        });

        expect(report.issues.filter((i) => i.category === 'distance')).toHaveLength(0);
    });

    it('allows midnight wrap-around (23:30 -> 00:20), parses time ranges, and sorts red issues before yellow', () => {
        const report = runTripHealthCheck({
            trip: { id: 't6', title: '跨年夜', startDate: '2026-12-31', endDate: '2027-01-02' },
            dayPlans: [
                { id: 'd1', dayIndex: 0, date: '2026-12-31' },
                { id: 'd2', dayIndex: 1, date: '2027-01-01' },
            ],
            hotels: [{ id: 'h1', name: 'Hotel', checkIn: '2026-12-31', checkOut: '2027-01-02' }],
            places: [
                // Day 1: 跨午夜不誤報時間倒流
                { id: 'p1', dayIndex: 0, orderIndex: 0, name: '增上寺跨年倒數', time: '23:30', lat: 35.6574, lng: 139.7482 },
                { id: 'p2', dayIndex: 0, orderIndex: 1, name: '返回飯店休息', time: '00:20', lat: 35.661, lng: 139.752 },
                // Day 2: 先有黃燈距離警告，後面才有紅燈時間倒流（驗證紅燈排序置頂 + 支援時間區間字串）
                { id: 'p3', dayIndex: 1, orderIndex: 0, name: '東京國立博物館', time: '10:00-11:30', lat: 35.7188, lng: 139.7765 },
                { id: 'p4', dayIndex: 1, orderIndex: 1, name: '羽田機場觀景台', time: '13:30-14:30', lat: 35.5494, lng: 139.7798 },
                { id: 'p5', dayIndex: 1, orderIndex: 2, name: '河口湖大石公園', time: '12:00', lat: 35.5494, lng: 139.7798 },
            ],
            todos: [],
            todayStr: '2026-12-07',
        });

        // Day 1 跨午夜不應有時間倒流
        expect(report.issues.filter((i) => i.dayIndex === 0 && i.category === 'time')).toHaveLength(0);
        // Day 2 應有 1 紅燈（13:30 -> 12:00）+ 1 黃燈（>15 km），且紅燈必須排在最前面
        expect(report.redCount).toBe(1);
        expect(report.yellowCount).toBe(1);
        expect(report.issues[0].severity).toBe('red');
        expect(report.issues[1].severity).toBe('yellow');
    });
});
