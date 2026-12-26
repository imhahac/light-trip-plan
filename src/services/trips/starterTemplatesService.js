/**
 * starterTemplatesService.js
 * UX-05 / PO-03：精選離線行程範本市集（1-Click Starter Template Gallery）
 * 讓新用戶首次開啟即可 3 秒一鍵載入完整多日行程、座標景點、行前待辦與行李清單。
 */
import { tripRepo, dayPlanRepo, placeItemRepo, packingRepo, todoRepo } from '../db';
import { addUtcDays } from '../../utils/googleSync/syncState';

export const STARTER_TEMPLATES = [
    {
        id: 'tokyo-classic-5d',
        emoji: '🗼',
        accentGradient: 'from-indigo-600 via-violet-500 to-sky-400',
        title: '東京經典 5 日自由行',
        subtitle: '淺草・澀谷・明治神宮・銀座・築地',
        daysCount: 5,
        baseCurrency: 'TWD',
        defaultCurrency: 'JPY',
        budget: 45000,
        timeZone: 'Asia/Tokyo',
        days: [
            {
                dayIndex: 0,
                theme: '抵達成田／羽田・淺草下町散步',
                places: [
                    { name: '淺草寺・雷門', time: '14:30', durationMin: 90, category: 'sightseeing', lat: 35.7148, lng: 139.7967, address: '東京都台東區淺草 2-3-1' },
                    { name: '東京晴空塔夜景', time: '18:00', durationMin: 120, category: 'sightseeing', lat: 35.7101, lng: 139.8107, address: '東京都墨田區押上 1-1-2' },
                ],
            },
            {
                dayIndex: 1,
                theme: '明治神宮・原宿表參道・澀谷',
                places: [
                    { name: '明治神宮', time: '09:30', durationMin: 90, category: 'sightseeing', lat: 35.6764, lng: 139.6993, address: '東京都澀谷區代代木神園町 1-1' },
                    { name: '表參道午餐與咖啡', time: '12:00', durationMin: 90, category: 'dining', lat: 35.6652, lng: 139.7125, address: '東京都港區北青山' },
                    { name: 'SHIBUYA SKY 展望台', time: '16:30', durationMin: 90, category: 'sightseeing', lat: 35.6584, lng: 139.7022, address: '東京都澀谷區澀谷 2-24-12', isLocked: true },
                ],
            },
            {
                dayIndex: 2,
                theme: '築地場外市場・銀座旗艦店巡禮',
                places: [
                    { name: '築地場外市場海鮮早午餐', time: '09:00', durationMin: 120, category: 'dining', lat: 35.6655, lng: 139.7707, address: '東京都中央區築地 4-16-2' },
                    { name: '銀座中央通免稅購物', time: '13:30', durationMin: 180, category: 'shopping', lat: 35.6717, lng: 139.7650, address: '東京都中央區銀座' },
                ],
            },
            {
                dayIndex: 3,
                theme: '台場海濱・豐洲 teamLab 藝術展',
                places: [
                    { name: 'teamLab Planets TOKYO', time: '10:00', durationMin: 120, category: 'sightseeing', lat: 35.6491, lng: 139.7898, address: '東京都江東區豐洲 6-1-16' },
                    { name: '台場海濱公園與鋼彈像', time: '15:00', durationMin: 150, category: 'sightseeing', lat: 35.6244, lng: 139.7755, address: '東京都港區台場 1-4' },
                ],
            },
        ],
        todos: [
            { title: '填寫 Visit Japan Web 入境與海關申報', priority: 'high', offsetDays: -7 },
            { title: '購買日本 eSIM 與加值手機 Suica', priority: 'high', offsetDays: -5 },
            { title: '預約 SHIBUYA SKY 日落場門票', priority: 'medium', offsetDays: -14 },
        ],
        packing: [
            { itemName: '護照與機票憑證', category: 'documents', weightGrams: 100 },
            { itemName: '行動電源 10000mAh', category: 'electronics', weightGrams: 220 },
            { itemName: '好走運動鞋', category: 'clothing', weightGrams: 700 },
        ],
    },
    {
        id: 'kansai-6d',
        emoji: '⛩️',
        accentGradient: 'from-rose-500 via-orange-400 to-amber-300',
        title: '京阪奈 6 日文化美食之旅',
        subtitle: '清水寺・嵐山・奈良公園・道頓堀',
        daysCount: 6,
        baseCurrency: 'TWD',
        defaultCurrency: 'JPY',
        budget: 52000,
        timeZone: 'Asia/Tokyo',
        days: [
            {
                dayIndex: 0,
                theme: '關西機場抵達・大阪道頓堀美食',
                places: [
                    { name: '道頓堀固力果跑跑人＆章魚燒', time: '18:00', durationMin: 120, category: 'dining', lat: 34.6687, lng: 135.5013, address: '大阪府大阪市中央區道頓堀' },
                ],
            },
            {
                dayIndex: 1,
                theme: '京都東山・清水寺・二年坂',
                places: [
                    { name: '清水寺', time: '08:30', durationMin: 120, category: 'sightseeing', lat: 34.9949, lng: 135.7850, address: '京都府京都市東山區清水 1-294' },
                    { name: '祇園花見小路晚餐', time: '17:30', durationMin: 90, category: 'dining', lat: 35.0037, lng: 135.7751, address: '京都府京都市東山區祇園町南側' },
                ],
            },
            {
                dayIndex: 2,
                theme: '嵐山竹林小徑・渡月橋散策',
                places: [
                    { name: '嵐山竹林小徑', time: '09:00', durationMin: 90, category: 'sightseeing', lat: 35.0170, lng: 135.6713, address: '京都府京都市右京區嵯峨小倉山田淵山町' },
                    { name: '渡月橋與阿拉比卡咖啡', time: '11:30', durationMin: 90, category: 'dining', lat: 35.0129, lng: 135.6777, address: '京都府京都市右京區嵯峨天龍寺芒ノ馬場町' },
                ],
            },
        ],
        todos: [
            { title: '預訂 HARUKA 關西機場特急車票', priority: 'high', offsetDays: -7 },
            { title: '購買日本網卡 / eSIM', priority: 'medium', offsetDays: -5 },
        ],
        packing: [
            { itemName: '護照與旅平險保單', category: 'documents', weightGrams: 100 },
            { itemName: '折疊雨傘', category: 'essentials', weightGrams: 250 },
        ],
    },
    {
        id: 'okinawa-4d',
        emoji: '🏝️',
        accentGradient: 'from-sky-500 via-cyan-400 to-emerald-400',
        title: '沖繩 4 日海島自駕輕旅行',
        subtitle: '國際通・美國村・美麗海水族館・古宇利島',
        daysCount: 4,
        baseCurrency: 'TWD',
        defaultCurrency: 'JPY',
        budget: 35000,
        timeZone: 'Asia/Tokyo',
        days: [
            {
                dayIndex: 0,
                theme: '那霸取車・美國村日落晚餐',
                places: [
                    { name: '北谷美國村日落海灘', time: '16:30', durationMin: 120, category: 'sightseeing', lat: 26.3164, lng: 127.7577, address: '沖繩縣中頭郡北谷町美濱' },
                ],
            },
            {
                dayIndex: 1,
                theme: '美麗海水族館・古宇利跨海大橋',
                places: [
                    { name: '沖繩美麗海水族館', time: '09:30', durationMin: 180, category: 'sightseeing', lat: 26.6943, lng: 127.8780, address: '沖繩縣國頭郡本部町石川 424' },
                    { name: '古宇利蝦蝦飯', time: '13:30', durationMin: 75, category: 'dining', lat: 26.7016, lng: 128.0209, address: '沖繩縣國頭郡今歸仁村古宇利' },
                ],
            },
        ],
        todos: [
            { title: '申請台灣駕照日文譯本（監理所）', priority: 'high', offsetDays: -14 },
            { title: '預約那霸機場租車含 NOC 全險', priority: 'high', offsetDays: -10 },
        ],
        packing: [
            { itemName: '台灣駕照正本 ＋ 日文譯本', category: 'documents', weightGrams: 50 },
            { itemName: '太陽眼鏡與防曬乳', category: 'essentials', weightGrams: 180 },
        ],
    },
    {
        id: 'seoul-4d',
        emoji: '🛍️',
        accentGradient: 'from-fuchsia-500 via-pink-500 to-rose-400',
        title: '首爾 4 日潮流美食之旅',
        subtitle: '景福宮・聖水洞・明洞・弘大夜市',
        daysCount: 4,
        baseCurrency: 'TWD',
        defaultCurrency: 'KRW',
        budget: 32000,
        timeZone: 'Asia/Seoul',
        days: [
            {
                dayIndex: 0,
                theme: '明洞換匯・南山首爾塔夜景',
                places: [
                    { name: '明洞商圈美食街', time: '15:00', durationMin: 120, category: 'shopping', lat: 37.5636, lng: 126.9827, address: 'Seoul Jung-gu Myeongdong' },
                    { name: 'N 首爾塔展望台', time: '18:30', durationMin: 90, category: 'sightseeing', lat: 37.5512, lng: 126.9882, address: 'Seoul Yongsan-gu Namsangongwon-gil 105' },
                ],
            },
            {
                dayIndex: 1,
                theme: '景福宮・北村韓屋・聖水洞咖啡',
                places: [
                    { name: '景福宮與光化門', time: '09:30', durationMin: 120, category: 'sightseeing', lat: 37.5796, lng: 126.9770, address: 'Seoul Jongno-gu Sajik-ro 161' },
                    { name: '聖水洞選物店與咖啡巡禮', time: '14:30', durationMin: 150, category: 'dining', lat: 37.5446, lng: 127.0560, address: 'Seoul Seongdong-gu Seongsu-dong' },
                ],
            },
        ],
        todos: [
            { title: '購買 T-money / Climate Card 交通卡', priority: 'high', offsetDays: -5 },
            { title: '下載 Naver Map 並儲存景點清單', priority: 'high', offsetDays: -3 },
        ],
        packing: [
            { itemName: '韓國轉接頭 (圓孔雙腳)', category: 'electronics', weightGrams: 80 },
            { itemName: '護照與保濕乳液', category: 'documents', weightGrams: 120 },
        ],
    },
];

function genId(prefix) {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * 依據精選範本一鍵建立完整純本地旅程（附日期、景點、待辦與行李）
 */
export async function createTripFromStarterTemplate(templateId, startDateStr = '') {
    const tpl = STARTER_TEMPLATES.find((t) => t.id === templateId) || STARTER_TEMPLATES[0];
    const startDate = /^\d{4}-\d{2}-\d{2}$/.test(String(startDateStr || '').trim())
        ? String(startDateStr).trim()
        : addUtcDays(new Date().toISOString().slice(0, 10), 14);
    const endDate = addUtcDays(startDate, Math.max(0, tpl.daysCount - 1));
    const tripId = genId('trip');
    const now = Date.now();

    const newTrip = {
        id: tripId,
        title: tpl.title,
        startDate,
        endDate,
        baseCurrency: tpl.baseCurrency || 'TWD',
        defaultCurrency: tpl.defaultCurrency || 'JPY',
        budget: tpl.budget || 40000,
        timeZone: tpl.timeZone || 'Asia/Tokyo',
        members: ['我'],
        syncChannel: '', // 純本地範本，不覆蓋任何雲端頻道
        createdAt: now,
        updatedAt: now,
    };

    await tripRepo.save(newTrip);

    const dayPlans = [];
    const placeItems = [];
    for (let i = 0; i < tpl.daysCount; i += 1) {
        const dayDate = addUtcDays(startDate, i);
        const tplDay = tpl.days.find((d) => d.dayIndex === i);
        const dayPlanId = genId('day');
        dayPlans.push({
            id: dayPlanId,
            tripId,
            dayIndex: i,
            date: dayDate,
            title: tplDay?.theme || `Day ${i + 1}`,
            createdAt: now,
            updatedAt: now,
        });
        for (let pIdx = 0; pIdx < (tplDay?.places || []).length; pIdx += 1) {
            const p = tplDay.places[pIdx];
            placeItems.push({
                id: genId('place'),
                tripId,
                dayPlanId,
                dayIndex: i,
                order: pIdx,
                orderIndex: pIdx,
                sourceDate: dayDate,
                name: p.name,
                time: p.time || '',
                durationMin: p.durationMin || 60,
                category: p.category || 'sightseeing',
                lat: p.lat,
                lng: p.lng,
                address: p.address || '',
                isLocked: Boolean(p.isLocked),
                createdAt: now,
                updatedAt: now,
            });
        }
    }

    if (dayPlans.length > 0) await dayPlanRepo.saveBatch(dayPlans);
    if (placeItems.length > 0) await placeItemRepo.saveBatch(placeItems);

    const todos = (tpl.todos || []).map((td) => ({
        id: genId('todo'),
        tripId,
        title: td.title,
        priority: td.priority || 'medium',
        dueDate: addUtcDays(startDate, td.offsetDays || -3),
        assignee: '我',
        completed: false,
        isDone: false,
        createdAt: now,
        updatedAt: now,
    }));
    if (todos.length > 0) await todoRepo.saveBatch(todos);

    const packing = (tpl.packing || []).map((pk) => ({
        id: genId('pack'),
        tripId,
        itemName: pk.itemName,
        category: pk.category || 'essentials',
        weightGrams: pk.weightGrams || 0,
        assignee: '全體',
        visibilityTier: 'all',
        bagName: '隨身背包',
        isPacked: false,
        createdAt: now,
        updatedAt: now,
    }));
    if (packing.length > 0) await packingRepo.saveBatch(packing);

    return { trip: newTrip, counts: { days: dayPlans.length, places: placeItems.length, todos: todos.length, packing: packing.length } };
}
