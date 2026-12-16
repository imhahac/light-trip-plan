import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import {
    getDB,
    STORES,
    tripRepo,
    dayPlanRepo,
    placeItemRepo,
    reservationRepo,
    expenseRepo,
    packingRepo,
    todoRepo,
    collabItemRepo,
} from '../../db';
import {
    parseUnifiedJsonInput,
    executeUnifiedJsonImport,
    buildFullJsonExport,
    getJsonImportTemplate,
} from '../jsonTripImportService';

describe('jsonTripImportService - 一次性 JSON 匯入／匯出', () => {
    beforeEach(async () => {
        const db = await getDB();
        const allStores = Object.values(STORES);
        const tx = db.transaction(allStores, 'readwrite');
        for (const store of allStores) {
            await tx.objectStore(store).clear();
        }
        await tx.done;
    });

    it('支援解析 Markdown ```json 圍欄並一次性匯入完整旅程 + 票券至當前旅程', async () => {
        const activeTrip = {
            id: 'trip_tokyo_2026',
            title: '2026 Tokyo 聖誕跨年',
            startDate: '2026-12-24',
            endDate: '2026-12-28',
            baseCurrency: 'TWD',
        };
        await tripRepo.save(activeTrip);

        const template = getJsonImportTemplate(activeTrip);
        const fenced = '```json\n' + JSON.stringify(template, null, 2) + '\n```';

        const parsed = parseUnifiedJsonInput(fenced, { activeTrip });
        expect(parsed.summary.daysCount).toBe(2);
        expect(parsed.summary.placesCount).toBe(4);
        expect(parsed.summary.ticketsCount).toBe(1);
        expect(parsed.summary.hotelsCount).toBe(1);
        expect(parsed.summary.activitiesCount).toBe(1);
        expect(parsed.summary.expensesCount).toBe(1);
        expect(parsed.summary.packingCount).toBe(2);
        expect(parsed.summary.todosCount).toBe(1);

        let ticketsState = [];
        let hotelsState = [];
        let activitiesState = [];

        const result = await executeUnifiedJsonImport({
            parsed,
            activeTrip,
            mode: 'merge',
            tripTarget: 'current',
            dataSetters: {
                setTickets: (updater) => { ticketsState = updater(ticketsState); },
                setHotels: (updater) => { hotelsState = updater(hotelsState); },
                setActivities: (updater) => { activitiesState = updater(activitiesState); },
            },
        });

        expect(result.targetTripId).toBe('trip_tokyo_2026');

        const savedPlaces = await placeItemRepo.getByTrip('trip_tokyo_2026');
        expect(savedPlaces).toHaveLength(4);
        expect(savedPlaces.filter((p) => p.dayIndex === 0)).toHaveLength(2);
        expect(savedPlaces.filter((p) => p.dayIndex === 1)).toHaveLength(2);

        const savedPlans = await dayPlanRepo.getByTrip('trip_tokyo_2026');
        expect(savedPlans).toHaveLength(2);
        expect(savedPlans.find((d) => d.dayIndex === 0)?.theme).toBe('抵達與市區散步');

        expect(await expenseRepo.getByTrip('trip_tokyo_2026')).toHaveLength(1);
        expect(await packingRepo.getByTrip('trip_tokyo_2026')).toHaveLength(2);
        expect(await todoRepo.getByTrip('trip_tokyo_2026')).toHaveLength(1);
        expect(ticketsState).toHaveLength(1);
        expect(hotelsState).toHaveLength(1);
        expect(activitiesState).toHaveLength(1);
    });

    it('支援扁平 places 陣列以 date 自動推算 dayIndex，並可建立為全新旅程', async () => {
        const raw = JSON.stringify({
            trip: {
                title: '2026 京都跨年',
                startDate: '2026-12-30',
                endDate: '2027-01-02',
                baseCurrency: 'TWD',
            },
            places: [
                { name: '伏見稻荷大社', date: '2026-12-30', lat: 34.9671, lng: 135.7727 },
                { name: '清水寺', date: '2027-01-01', lat: 34.9949, lng: 135.785 },
            ],
            reservations: [
                { type: 'restaurant', title: '菊乃井本店', confirmationCode: 'KK999', startDate: '2026-12-31' },
            ],
        });

        const parsed = parseUnifiedJsonInput(raw);
        const { targetTripId } = await executeUnifiedJsonImport({
            parsed,
            activeTrip: null,
            mode: 'merge',
            tripTarget: 'new',
        });

        const trip = await tripRepo.get(targetTripId);
        expect(trip.title).toBe('2026 京都跨年');

        const places = await placeItemRepo.getByTrip(targetTripId);
        expect(places.find((p) => p.name === '伏見稻荷大社')?.dayIndex).toBe(0);
        expect(places.find((p) => p.name === '清水寺')?.dayIndex).toBe(2);

        const res = await reservationRepo.getByTrip(targetTripId);
        expect(res).toHaveLength(1);
        expect(res[0].confirmationCode).toBe('KK999');
    });

    it('支援舊版純 tickets 陣列與完整匯出再匯入 Round-Trip', async () => {
        const legacyOnly = parseUnifiedJsonInput(JSON.stringify([
            {
                id: 'legacy-1',
                type: 'normal',
                airline: '華航',
                departRegion: 'TPE',
                returnRegion: 'NRT',
                outboundDate: '2026-06-01',
                price: 12000,
            },
        ]));
        expect(legacyOnly.summary.ticketsCount).toBe(1);
        expect(legacyOnly.normalized.tickets[0].priceTWD).toBe(12000);

        const exported = buildFullJsonExport({
            trip: { id: 't1', title: 'RoundTrip', startDate: '2026-07-01', endDate: '2026-07-02', baseCurrency: 'TWD' },
            places: [{ id: 'p1', dayIndex: 0, name: '台北 101', lat: 25.0339, lng: 121.5644, orderIndex: 0 }],
            tickets: legacyOnly.normalized.tickets,
            hotels: [],
            activities: [],
        });

        const reparsed = parseUnifiedJsonInput(JSON.stringify(exported));
        expect(reparsed.summary.tripTitle).toBe('RoundTrip');
        expect(reparsed.summary.placesCount).toBe(1);
        expect(reparsed.summary.ticketsCount).toBe(1);
    });

    it('無效 JSON 或無法識別結構時拋出清楚錯誤訊息', () => {
        expect(() => parseUnifiedJsonInput('')).toThrow(/為空/);
        expect(() => parseUnifiedJsonInput('{ invalid')).toThrow(/語法解析失敗/);
        expect(() => parseUnifiedJsonInput('{"foo": "bar"}')).toThrow(/無法識別的 JSON 結構/);
    });

    it('支援無頂層 trip/days 欄位之完整 2026-2027 東京跨年 12 日 JSON 自動推導旅程並同步轉入每日排程景點', async () => {
        const winterTokyoJson = JSON.stringify({
            tickets: [
                {
                    id: 'ticket-2026-tsa-hnd-winter',
                    type: 'normal',
                    airline: '中華航空',
                    departRegion: 'TSA (台北松山)',
                    returnRegion: 'HND (東京羽田)',
                    outboundDate: '2026-12-23',
                    outboundTime: '18:25',
                    outboundArrivalDate: '2026-12-23',
                    outboundArrivalTime: '22:15',
                    outboundFlightNo: 'CI222',
                    inboundDate: '2027-01-03',
                    inboundTime: '14:15',
                    inboundArrivalDate: '2027-01-03',
                    inboundArrivalTime: '17:15',
                    inboundFlightNo: 'CI221',
                    currency: 'TWD',
                    exchangeRate: 1,
                    price: 0,
                    priceTWD: 0,
                    isPaid: true
                }
            ],
            hotels: [
                {
                    id: 'hotel-2026-toyoko-bakurocho',
                    name: '東橫INN 東京日本橋馬喰町',
                    address: '東京都中央區日本橋大伝馬町14-16',
                    checkIn: '2026-12-23',
                    checkOut: '2027-01-03',
                    currency: 'JPY',
                    priceTotal: 107800,
                    priceTWD: 23716,
                    confirmationNo: '',
                    notes: '含免費早餐',
                    isPaid: false,
                    lat: 35.6923,
                    lng: 139.7825
                }
            ],
            activities: [
                {
                    id: 'act-2026-1223-01',
                    title: '羽田T3→東日本橋直通電車',
                    category: 'transport',
                    startDate: '2026-12-23',
                    endDate: '',
                    time: '23:18',
                    location: '羽田機場第3航廈 → 東日本橋站',
                    currency: 'JPY',
                    exchangeRate: 0.22,
                    price: 560,
                    priceTWD: 123,
                    notes: '京急空港線直通都營淺草線',
                    isPaid: false,
                    lat: 35.5446,
                    lng: 139.7681
                },
                {
                    id: 'act-2027-0103-01',
                    title: '東日本橋→羽田機場T3直通電車',
                    category: 'transport',
                    startDate: '2027-01-03',
                    endDate: '',
                    time: '10:40',
                    location: '東日本橋站 → 羽田機場第3航廈',
                    currency: 'JPY',
                    exchangeRate: 0.22,
                    price: 560,
                    priceTWD: 123,
                    notes: '10:00東橫INN退房',
                    isPaid: false,
                    lat: 35.5446,
                    lng: 139.7681
                }
            ],
            tripLabels: {
                'ticket-2026-tsa-hnd-winter-1': '2026–2027 東京冬季跨年 12 日（含聖誕點燈・滑雪・箱根驛傳）'
            },
            tripBudgets: {
                'ticket-2026-tsa-hnd-winter-1': 62000
            },
            tripOverrides: {
                version: 1,
                segTripId: {},
                removedSegIds: [],
                tripOrder: []
            }
        });

        const parsed = parseUnifiedJsonInput(winterTokyoJson);
        expect(parsed.summary.hasTripMeta).toBe(true);
        expect(parsed.summary.tripTitle).toBe('2026–2027 東京冬季跨年 12 日（含聖誕點燈・滑雪・箱根驛傳）');
        expect(parsed.normalized.trip.startDate).toBe('2026-12-23');
        expect(parsed.normalized.trip.endDate).toBe('2027-01-03');
        expect(parsed.normalized.trip.budget).toBe(62000);
        expect(parsed.summary.ticketsCount).toBe(1);
        expect(parsed.summary.hotelsCount).toBe(1);
        expect(parsed.summary.activitiesCount).toBe(2);
        expect(parsed.summary.placesCount).toBe(2);

        const { targetTripId } = await executeUnifiedJsonImport({
            parsed,
            activeTrip: null,
            mode: 'merge',
            tripTarget: 'new',
        });

        const savedTrip = await tripRepo.get(targetTripId);
        expect(savedTrip.title).toBe('2026–2027 東京冬季跨年 12 日（含聖誕點燈・滑雪・箱根驛傳）');
        expect(savedTrip.startDate).toBe('2026-12-23');
        expect(savedTrip.endDate).toBe('2027-01-03');
        expect(savedTrip.budget).toBe(62000);

        const savedPlaces = await placeItemRepo.getByTrip(targetTripId);
        expect(savedPlaces).toHaveLength(2);
        expect(savedPlaces.find(p => p.activityId === 'act-2026-1223-01')?.dayIndex).toBe(0);
        expect(savedPlaces.find(p => p.activityId === 'act-2027-0103-01')?.dayIndex).toBe(11);
    });

    it('merges updated cloud activities into existing DayPlanTimeline places by activityId or same-day name without duplicating or losing coordinates/Plan B', async () => {
        const trip = {
            id: 'trip_tokyo_sync',
            title: '2026 Tokyo',
            startDate: '2026-12-23',
            endDate: '2027-01-03',
        };
        await tripRepo.save(trip);
        await placeItemRepo.save({
            id: 'place_random_local_id',
            tripId: trip.id,
            dayIndex: 1,
            name: '丸之內點燈 2026',
            time: '20:15',
            notes: '舊備註',
            lat: 35.6812,
            lng: 139.7649,
            alternatives: [{ id: 'alt-1', name: '東京車站一番街' }],
            orderIndex: 0,
        });

        const parsed = parseUnifiedJsonInput(JSON.stringify({
            activities: [
                {
                    id: 'act-2026-1224-05',
                    title: '丸之內點燈 2026',
                    startDate: '2026-12-24',
                    time: '20:00',
                    location: '丸之內仲通',
                    notes: '補註：21:00–22:00 收攤',
                },
            ],
        }));

        await executeUnifiedJsonImport({
            parsed,
            activeTrip: trip,
            mode: 'merge',
            tripTarget: 'current',
        });

        const places = await placeItemRepo.getByTrip(trip.id);
        expect(places).toHaveLength(1);
        expect(places[0].id).toBe('place_random_local_id');
        expect(places[0].time).toBe('20:00');
        expect(places[0].notes).toBe('補註：21:00–22:00 收攤');
        // 保留既有座標與 Plan B 備案
        expect(places[0].lat).toBeCloseTo(35.6812, 4);
        expect(places[0].alternatives).toHaveLength(1);
    });

    it('propagates updated MCP activities onto linked place_<actId> even when payload already contains days[*].places', () => {
        const cloudWithBoth = JSON.stringify({
            trip: { title: '2026 Tokyo', startDate: '2026-12-23', endDate: '2027-01-03' },
            days: [
                {
                    day: 2,
                    dayIndex: 1,
                    date: '2026-12-24',
                    places: [
                        {
                            id: 'place_act-2026-1224-05',
                            name: '丸之內點燈 2026',
                            lat: 35.6812,
                            lng: 139.7649,
                            time: '20:15',
                            notes: '舊版備註',
                            orderIndex: 6,
                        },
                    ],
                },
            ],
            activities: [
                {
                    id: 'act-2026-1224-05',
                    title: '丸之內點燈 2026',
                    startDate: '2026-12-24',
                    time: '20:00',
                    location: '丸之內仲通',
                    notes: '新版備註：21:00–22:00 收攤',
                },
            ],
        });

        const parsed = parseUnifiedJsonInput(cloudWithBoth);
        expect(parsed.normalized.places).toHaveLength(1);
        expect(parsed.normalized.places[0].id).toBe('place_act-2026-1224-05');
        expect(parsed.normalized.places[0].time).toBe('20:00');
        expect(parsed.normalized.places[0].notes).toBe('新版備註：21:00–22:00 收攤');
        expect(parsed.normalized.places[0].lat).toBe(35.6812);
    });

    it('infers real startDate/endDate when D1 returns partial trip { title } without dates, and heals stale 1-day activeTrip', async () => {
        const d1PartialPayload = JSON.stringify({
            trip: { title: '2026 Tokyo 聖誕跨年' },
            tickets: [
                { id: 't1', airline: 'China Airlines', outboundDate: '2026-12-23', inboundDate: '2027-01-03', departRegion: 'TSA', returnRegion: 'HND' },
            ],
            hotels: [
                { id: 'h1', name: '東橫INN 馬喰町', checkIn: '2026-12-23', checkOut: '2026-12-24' },
            ],
            activities: [
                { id: 'act-1', title: '羽田T3→東日本橋直達電車', startDate: '2026-12-23', time: '22:30' },
                { id: 'act-2', title: '日本橋老舖 & 銀座旗艦店', startDate: '2026-12-24', time: '10:00' },
            ],
        });

        // 1. 新帳號首次匯入：自動推導 2026-12-23 ~ 2027-01-03，絕不退化成今日 1天0夜
        const parsedNew = parseUnifiedJsonInput(d1PartialPayload);
        expect(parsedNew.normalized.trip.title).toBe('2026 Tokyo 聖誕跨年');
        expect(parsedNew.normalized.trip.startDate).toBe('2026-12-23');
        expect(parsedNew.normalized.trip.endDate).toBe('2027-01-03');
        expect(parsedNew.normalized.places).toHaveLength(2);
        expect(parsedNew.normalized.places[0].dayIndex).toBe(0);
        expect(parsedNew.normalized.places[1].dayIndex).toBe(1);

        // 2. 已存在壞掉的 1天0夜 (2026-12-08 ~ 2026-12-08) activeTrip，再次拉取應自動自癒日期與正確 dayIndex
        const staleTrip = await tripRepo.save({
            id: 'trip_stale_1day',
            title: '2026 Tokyo 聖誕跨年',
            startDate: '2026-12-08',
            endDate: '2026-12-08',
            syncChannel: 'tokyo-2026',
            createdAt: Date.now(),
            updatedAt: Date.now(),
        });
        const parsedHeal = parseUnifiedJsonInput(d1PartialPayload, { activeTrip: staleTrip });
        await executeUnifiedJsonImport({
            parsed: parsedHeal,
            activeTrip: staleTrip,
            mode: 'merge',
            tripTarget: 'current',
        });

        const healedTrip = await tripRepo.get(staleTrip.id);
        expect(healedTrip.startDate).toBe('2026-12-23');
        expect(healedTrip.endDate).toBe('2027-01-03');
        const healedPlaces = await placeItemRepo.getByTrip(staleTrip.id);
        expect(healedPlaces).toHaveLength(2);
        expect(healedPlaces.find((p) => p.name.includes('羽田T3'))?.dayIndex).toBe(0);
        expect(healedPlaces.find((p) => p.name.includes('日本橋老舖'))?.dayIndex).toBe(1);

        // 3. 即使雲端 data.trip 本身被寫壞成單日 (2026-12-08 ~ 2026-12-08)，只要機票/飯店/活動跨多日仍應自動自癒
        const corruptedCloudPayload = JSON.stringify({
            trip: { title: '2026 Tokyo 聖誕跨年', startDate: '2026-12-08', endDate: '2026-12-08' },
            tickets: [
                { id: 't1', airline: 'China Airlines', outboundDate: '2026-12-23', inboundDate: '2027-01-03', departRegion: 'TSA', returnRegion: 'HND' },
            ],
            activities: [
                { id: 'act-1', title: '羽田T3→東日本橋直達電車', startDate: '2026-12-23', time: '22:30' },
                { id: 'act-2', title: '日本橋老舖 & 銀座旗艦店', startDate: '2026-12-24', time: '10:00' },
            ],
        });
        const parsedCorrupted = parseUnifiedJsonInput(corruptedCloudPayload, { activeTrip: staleTrip });
        expect(parsedCorrupted.normalized.trip.startDate).toBe('2026-12-23');
        expect(parsedCorrupted.normalized.trip.endDate).toBe('2027-01-03');
        expect(parsedCorrupted.normalized.places[0].dayIndex).toBe(0);
        expect(parsedCorrupted.normalized.places[1].dayIndex).toBe(1);

        // 4. 當全域 tickets/hotels 含多趟其他月份旅程 (2026-10-16 ~ 2027-03-14)，應優先使用本趟 dayPlans/activities (12/23~01/03) 不被拉成 150 天
        const multiTripGlobalPayload = JSON.stringify({
            trip: { title: '2026 Tokyo 聖誕跨年' },
            tickets: [
                { id: 't_oct', airline: 'BR', outboundDate: '2026-10-16', inboundDate: '2026-10-22', departRegion: 'TPE', returnRegion: 'NRT' },
                { id: 't_dec', airline: 'CI', outboundDate: '2026-12-23', inboundDate: '2027-01-03', departRegion: 'TSA', returnRegion: 'HND' },
                { id: 't_mar', airline: 'JL', outboundDate: '2027-03-10', inboundDate: '2027-03-14', departRegion: 'TSA', returnRegion: 'HND' },
            ],
            activities: [
                { id: 'act-1', title: '羽田T3→東日本橋', startDate: '2026-12-23', time: '22:30' },
                { id: 'act-2', title: '成田返台', startDate: '2027-01-03', time: '14:00' },
            ],
        });
        const parsedMulti = parseUnifiedJsonInput(multiTripGlobalPayload);
        expect(parsedMulti.normalized.trip.startDate).toBe('2026-12-23');
        expect(parsedMulti.normalized.trip.endDate).toBe('2027-01-03');
    });

    it('preserves todo/packing IDs on new trip import and self-heals renamed duplicate todos on merge', async () => {
        const cloudPayload = JSON.stringify({
            trip: { title: '2026 Tokyo 聖誕跨年', startDate: '2026-12-23', endDate: '2027-01-03' },
            todos: [
                { id: 'todo_cloud_1', title: '確認 JR 廣域券劃位', dueDate: '2026-12-06', priority: 'high' },
                { id: 'todo_cloud_2', title: '確認無印良品福缶中獎', dueDate: '2026-12-08', priority: 'low' },
            ],
            packingItems: [
                { id: 'pack_cloud_1', itemName: '護照與影本', category: 'essential' },
            ],
        });

        // 1. 首次匯入 (new) 保留雲端原 id
        const parsed1 = parseUnifiedJsonInput(cloudPayload);
        const { targetTripId } = await executeUnifiedJsonImport({
            parsed: parsed1,
            activeTrip: null,
            mode: 'merge',
            tripTarget: 'new',
        });
        const trip = await tripRepo.get(targetTripId);
        // 模擬舊版匯入產生的隨機改名重複待辦
        await todoRepo.save({
            id: 'todo_legacy_dup_999',
            tripId: targetTripId,
            title: '確認 JR 廣域券劃位',
            dueDate: '2026-12-06',
            priority: 'high',
            completed: false,
        });
        expect((await todoRepo.getByTrip(targetTripId))).toHaveLength(3);

        // 2. 再次 merge 拉取：應自動清除舊重複列，僅留 2 筆不重複待辦與 1 筆行李
        const parsed2 = parseUnifiedJsonInput(cloudPayload, { activeTrip: trip });
        await executeUnifiedJsonImport({
            parsed: parsed2,
            activeTrip: trip,
            mode: 'merge',
            tripTarget: 'current',
        });
        const finalTodos = await todoRepo.getByTrip(targetTripId);
        expect(finalTodos).toHaveLength(2);
        expect(finalTodos.map((t) => t.id).sort()).toEqual(['todo_cloud_1', 'todo_cloud_2']);
        const finalPacking = await packingRepo.getByTrip(targetTripId);
        expect(finalPacking).toHaveLength(1);
        expect(finalPacking[0].id).toBe('pack_cloud_1');
    });

    it('recalculates stale shifted dayIndex (e.g. 68..72) back to true dayIndex using date/sourceDate or matching activity title', async () => {
        const shiftedPayload = JSON.stringify({
            trip: {
                title: '2026 Tokyo 聖誕跨年',
                startDate: '2026-12-23',
                endDate: '2027-01-03',
            },
            days: [
                {
                    dayIndex: 68,
                    date: '2026-12-23',
                    places: [{ id: 'p_shifted_1', name: '羽田機場抵達', time: '22:00' }],
                },
            ],
            places: [
                { id: 'p_shifted_2', dayIndex: 72, name: '皇居晨跑 5K', time: '07:00' },
            ],
            activities: [
                { id: 'act_1227_1', title: '皇居晨跑 5K', startDate: '2026-12-27', time: '07:00' },
            ],
        });

        const parsed = parseUnifiedJsonInput(shiftedPayload);
        const p1 = parsed.normalized.places.find((p) => p.id === 'p_shifted_1');
        const p2 = parsed.normalized.places.find((p) => p.id === 'p_shifted_2');
        expect(p1?.dayIndex).toBe(0);
        expect(p1?.sourceDate).toBe('2026-12-23');
        expect(p2?.dayIndex).toBe(4);
        expect(p2?.sourceDate).toBe('2026-12-27');
    });

    it('treats top-level places as SSOT over stale days[].places and converts new MCP activities even on days with existing places', () => {
        const payload = JSON.stringify({
            schemaVersion: 2,
            trip: {
                title: '2026 Tokyo',
                startDate: '2026-12-23',
                endDate: '2026-12-30',
            },
            days: [
                {
                    dayIndex: 5,
                    date: '2026-12-28',
                    places: [
                        { id: 'p_deleted_by_mcp', name: '已被 MCP 刪除的舊景點', time: '09:00' },
                        { id: 'p_gala', name: '舊標題 GALA', time: '10:00' },
                    ],
                },
            ],
            places: [
                { id: 'p_gala', dayIndex: 5, name: 'GALA 湯澤滑雪場（MCP 已更新）', time: '10:00' },
            ],
            activities: [
                { id: 'act_mcp_1796800001', title: '越後湯澤清酒館', startDate: '2026-12-28', time: '16:30' },
            ],
        });

        const parsed = parseUnifiedJsonInput(payload);
        const ids = parsed.normalized.places.map((p) => p.id);
        expect(ids).not.toContain('p_deleted_by_mcp');
        expect(parsed.normalized.places.find((p) => p.id === 'p_gala')?.name).toBe('GALA 湯澤滑雪場（MCP 已更新）');
        const mcpPlace = parsed.normalized.places.find((p) => p.id === 'place_act_mcp_1796800001');
        expect(mcpPlace).toBeDefined();
        expect(mcpPlace?.dayIndex).toBe(5);
        expect(mcpPlace?.name).toBe('越後湯澤清酒館');
    });

    it('imports and exports collabItems across devices, rebinding tripId and deduplicating on re-import', async () => {
        const exported = buildFullJsonExport({
            trip: { id: 'trip_device_a', title: '2026 Tokyo', startDate: '2026-12-23', endDate: '2026-12-25' },
            collabItems: [
                { id: 'collab_1', tripId: 'trip_device_a', kind: 'note', title: '必買伴手禮清單', content: '東京香蕉', votes: 2 },
                { id: 'collab_2', tripId: 'trip_device_a', kind: 'link', title: '拉麵店名單', url: 'https://example.com/ramen', votes: 1 },
            ],
        });
        expect(exported.collabItems).toHaveLength(2);

        const parsed = parseUnifiedJsonInput(JSON.stringify(exported));
        expect(parsed.summary.collabCount).toBe(2);

        // New device creates its own local tripId when pulling from cloud
        const { targetTripId } = await executeUnifiedJsonImport({
            parsed,
            activeTrip: null,
            mode: 'merge',
            tripTarget: 'new',
        });
        const saved = await collabItemRepo.getByTrip(targetTripId);
        expect(saved).toHaveLength(2);
        expect(saved.every((c) => c.tripId === targetTripId)).toBe(true);

        // Re-importing the same payload merges cleanly without duplicates
        await executeUnifiedJsonImport({
            parsed,
            activeTrip: { id: targetTripId, startDate: '2026-12-23' },
            mode: 'merge',
            tripTarget: 'current',
        });
        expect(await collabItemRepo.getByTrip(targetTripId)).toHaveLength(2);
    });
});
