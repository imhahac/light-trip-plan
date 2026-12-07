import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    cleanAiReplyText,
    buildCompactTripContext,
    buildTransitGroundingHint,
    verifyAiProposalsWithOsm,
} from '../tripAssistantService';
import * as transitous from '../../map/transitousService';
import * as placeSearch from '../../places/placeSearchService';

describe('tripAssistantService - reply cleaning, context, transit & OSM grounding', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('strips leftover truncated {"reply": "... wrapper and unescapes newlines', () => {
        const raw = '{"reply": "建議路線如下：\\n1. 搭 JR 總武線直達大久保站\\n2. 步行 6 分鐘';
        const res = cleanAiReplyText(raw);
        expect(res).toBe('建議路線如下：\n1. 搭 JR 總武線直達大久保站\n2. 步行 6 分鐘');
    });

    it('truncates repetitive numbered loops beyond 8 items', () => {
        const items = Array.from({ length: 15 }, (_, i) => `${i + 1}. 路線方案 ${i + 1}：秋葉原 -> 中野 -> 東京`);
        const res = cleanAiReplyText(items.join('\n'));
        expect(res).toContain('8. 路線方案 8');
        expect(res).not.toContain('9. 路線方案 9');
        expect(res).toContain('已自動精簡');
    });

    it('includes address, notes, todos, and dayIndex-matched places in buildCompactTripContext', () => {
        const ctx = buildCompactTripContext({
            activeTrip: { title: '東京跨年', startDate: '2026-12-23', endDate: '2026-12-27', budget: 80000 },
            dayPlans: [{ id: 'dp_5', dayIndex: 4, date: '2026-12-27' }],
            todos: [{ id: 't1', title: '確認 JR 廣域券劃位', completed: false, dueDate: '2026-12-06' }],
            places: [
                {
                    id: 'p1',
                    dayIndex: 4,
                    orderIndex: 0,
                    time: '14:00',
                    name: 'Yohan Tokyo Christ Church',
                    address: 'JR 大久保站北口步行約 6 分',
                    notes: '由秋葉原搭中央・總武線各停直達',
                },
            ],
        });
        expect(ctx).toContain('行前待辦事項 (共 1 筆)');
        expect(ctx).toContain('確認 JR 廣域券劃位');
        expect(ctx).toContain('Day 5 (2026-12-27)');
        expect(ctx).toContain('Yohan Tokyo Christ Church');
        expect(ctx).toContain('JR 大久保站北口步行約 6 分');
    });

    it('builds distance + Transitous grounding hint for matched transit query', async () => {
        vi.spyOn(transitous, 'queryPublicTransitRoute').mockResolvedValue({
            ok: true,
            itineraries: [
                {
                    durationMin: 24,
                    transfers: 0,
                    legs: [
                        { mode: 'SUBWAY', routeShortName: 'JR總武線', durationMin: 18 },
                        { mode: 'WALK', routeShortName: '', durationMin: 6 },
                    ],
                },
            ],
        });

        const places = [
            { id: 'p_akiba', dayIndex: 4, name: '秋葉原電器街', lat: 35.6984, lng: 139.7731 },
            { id: 'p_yohan', dayIndex: 4, name: 'Yohan Tokyo Christ Church', lat: 35.7025, lng: 139.6962 },
        ];
        const hint = await buildTransitGroundingHint('12/27 從秋葉原到 Yohan Tokyo Church 交通規劃', places, [
            { id: 'dp5', dayIndex: 4, date: '2026-12-27' },
        ]);

        expect(hint).toContain('[實查交通參考] 秋葉原電器街 → Yohan Tokyo Christ Church');
        expect(hint).toContain('直線距離：約');
        expect(hint).toContain('Transitous 實查方案 1：總計約 24 分鐘（轉乘 0 次）：SUBWAY JR總武線(18m) → WALK(6m)');
    });

    it('dynamically geocodes unknown places in a new trip transit question via OSM before querying Transitous', async () => {
        vi.spyOn(placeSearch, 'searchPlaces')
            .mockResolvedValueOnce([{ name: '東京鐵塔', cleanAddress: 'Minato, Tokyo', lat: 35.6586, lng: 139.7454 }])
            .mockResolvedValueOnce([{ name: '東京晴空塔', cleanAddress: 'Sumida, Tokyo', lat: 35.7101, lng: 139.8107 }]);

        vi.spyOn(transitous, 'queryPublicTransitRoute').mockResolvedValue({
            ok: true,
            itineraries: [{ durationMin: 32, transfers: 1, legs: [{ mode: 'SUBWAY', routeShortName: '淺草線', durationMin: 20 }] }],
        });

        const hint = await buildTransitGroundingHint('從東京鐵塔到晴空塔怎麼搭車？', [], [], { title: '東京自由行' });
        expect(hint).toContain('[實查交通參考] 東京鐵塔 → 東京晴空塔');
        expect(hint).toContain('Transitous 實查方案 1：總計約 32 分鐘');
    });

    it('verifies AI add_place proposals against OSM and flags unverified fake places', async () => {
        vi.spyOn(placeSearch, 'searchPlaces')
            .mockResolvedValueOnce([{ name: '淺草寺雷門', cleanAddress: 'Taito, Tokyo', lat: 35.7111, lng: 139.7963 }])
            .mockResolvedValueOnce([]);

        const verified = await verifyAiProposalsWithOsm([
            { id: '1', action: 'add_place', summary: '淺草寺雷門', payload: { dayIndex: 0, name: '淺草寺雷門' } },
            { id: '2', action: 'add_place', summary: '幻想不存在餐廳', payload: { dayIndex: 0, name: '幻想不存在餐廳' } },
        ], { lat: 35.68, lng: 139.76 });

        expect(verified[0].osmVerified).toBe(true);
        expect(verified[0].payload.lat).toBe(35.7111);
        expect(verified[0].payload.address).toBe('Taito, Tokyo');
        expect(verified[1].osmVerified).toBe(false);
    });
});
