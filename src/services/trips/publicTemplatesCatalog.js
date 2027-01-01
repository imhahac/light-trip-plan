/**
 * publicTemplatesCatalog.js
 * F19：內建 10 大亞洲／日本深度精選公開路線範本（100% 離線可瀏覽、可篩選、附真實可匯入之多日景點座標與時間）
 */

const RAW_TEMPLATES = [
    {
        id: 'tokyo-classic-5d', region: 'japan', season: 'all', days: 5, title: '東京 5 日經典必訪', destination: 'Tokyo', tags: ['新手首選', '美食', '購物'],
        itinerary: [
            { theme: '淺草・晴空塔', places: [{ name: '淺草寺 雷門', time: '09:30', durationMin: 90, lat: 35.7148, lng: 139.7967 }, { name: '東京晴空塔', time: '14:00', durationMin: 120, lat: 35.7101, lng: 139.8107 }] },
            { theme: '明治神宮・澀谷', places: [{ name: '明治神宮', time: '09:30', durationMin: 90, lat: 35.6764, lng: 139.6993 }, { name: 'SHIBUYA SKY', time: '16:30', durationMin: 90, lat: 35.6584, lng: 139.7022 }] },
            { theme: '築地・銀座', places: [{ name: '築地場外市場', time: '08:30', durationMin: 90, lat: 35.6655, lng: 139.7707 }, { name: '銀座中央通', time: '13:00', durationMin: 150, lat: 35.6719, lng: 139.7650 }] },
            { theme: '新宿・東京鐵塔', places: [{ name: '新宿御苑', time: '10:00', durationMin: 90, lat: 35.6852, lng: 139.7101 }, { name: '東京鐵塔', time: '17:30', durationMin: 90, lat: 35.6586, lng: 139.7454 }] },
            { theme: '上野・返程', places: [{ name: '上野恩賜公園', time: '09:30', durationMin: 90, lat: 35.7140, lng: 139.7741 }, { name: '阿美橫丁採買', time: '11:30', durationMin: 90, lat: 35.7091, lng: 139.7746 }] },
        ],
    },
    {
        id: 'tokyo-snow-5d', region: 'japan', season: 'winter', days: 5, title: '東京近郊雪景（越後湯澤＋日光）', destination: 'Tokyo / Niigata', tags: ['雪景', '溫泉', 'JR 廣域券'],
        itinerary: [
            { theme: '東京抵達・東京站', places: [{ name: 'JR 東京站', time: '15:00', durationMin: 60, lat: 35.6812, lng: 139.7671 }, { name: '東京拉麵街', time: '18:00', durationMin: 60, lat: 35.6810, lng: 139.7681 }] },
            { theme: '越後湯澤雪國', places: [{ name: '越後湯澤站', time: '09:45', durationMin: 30, lat: 36.9361, lng: 138.8097 }, { name: '湯澤高原纜車', time: '10:20', durationMin: 120, lat: 36.9324, lng: 138.8012 }] },
            { theme: '日光東照宮・奧日光', places: [{ name: '日光東照宮', time: '09:30', durationMin: 120, lat: 36.7581, lng: 139.5989 }, { name: '華嚴瀑布', time: '13:30', durationMin: 90, lat: 36.7380, lng: 139.5019 }] },
            { theme: '鎌倉・江之島', places: [{ name: '鶴岡八幡宮', time: '10:00', durationMin: 90, lat: 35.3261, lng: 139.5564 }, { name: '江之島', time: '14:00', durationMin: 120, lat: 35.2999, lng: 139.4801 }] },
            { theme: '橫濱・返程', places: [{ name: '橫濱紅磚倉庫', time: '10:30', durationMin: 120, lat: 35.4526, lng: 139.6429 }] },
        ],
    },
    {
        id: 'kansai-6d', region: 'japan', season: 'autumn', days: 6, title: '京阪神 6 日古都與美食', destination: 'Kyoto / Osaka / Kobe', tags: ['神社', '楓葉', '小吃'],
        itinerary: [
            { theme: '京都清水寺', places: [{ name: '清水寺', time: '09:00', durationMin: 120, lat: 34.9949, lng: 135.7850 }, { name: '花見小路', time: '15:00', durationMin: 90, lat: 35.0037, lng: 135.7751 }] },
            { theme: '嵐山竹林', places: [{ name: '嵐山竹林之道', time: '09:00', durationMin: 90, lat: 35.0170, lng: 135.6713 }, { name: '渡月橋', time: '11:30', durationMin: 60, lat: 35.0129, lng: 135.6777 }] },
            { theme: '伏見稻荷・宇治', places: [{ name: '伏見稻荷大社', time: '08:30', durationMin: 120, lat: 34.9671, lng: 135.7727 }, { name: '平等院鳳凰堂', time: '13:30', durationMin: 90, lat: 34.8893, lng: 135.8077 }] },
            { theme: '大阪城・道頓堀', places: [{ name: '大阪城天守閣', time: '09:30', durationMin: 120, lat: 34.6873, lng: 135.5262 }, { name: '道頓堀', time: '18:00', durationMin: 120, lat: 34.6687, lng: 135.5013 }] },
            { theme: '神戶港・北野異人館', places: [{ name: '北野異人館街', time: '10:00', durationMin: 120, lat: 34.7014, lng: 135.1897 }, { name: '神戶港塔', time: '17:00', durationMin: 90, lat: 34.6826, lng: 135.1867 }] },
            { theme: '黑門市場・返程', places: [{ name: '黑門市場', time: '09:30', durationMin: 90, lat: 34.6653, lng: 135.5063 }] },
        ],
    },
    {
        id: 'hokkaido-winter-5d', region: 'japan', season: 'winter', days: 5, title: '北海道札幌・小樽雪國 5 日', destination: 'Sapporo / Otaru', tags: ['雪祭', '海鮮', '溫泉'],
        itinerary: [
            { theme: '札幌市區', places: [{ name: '大通公園', time: '14:00', durationMin: 90, lat: 43.0598, lng: 141.3469 }, { name: '札幌時計台', time: '16:00', durationMin: 45, lat: 43.0626, lng: 141.3536 }] },
            { theme: '小樽運河', places: [{ name: '小樽運河', time: '10:30', durationMin: 90, lat: 43.1995, lng: 141.0014 }, { name: '堺町通商店街', time: '13:00', durationMin: 120, lat: 43.1920, lng: 141.0056 }] },
            { theme: '定山溪溫泉', places: [{ name: '定山溪溫泉', time: '11:00', durationMin: 240, lat: 42.9675, lng: 141.1636 }] },
            { theme: '白色戀人・藻岩山', places: [{ name: '白色戀人公園', time: '10:00', durationMin: 120, lat: 43.0886, lng: 141.2711 }, { name: '藻岩山纜車', time: '17:00', durationMin: 120, lat: 43.0355, lng: 141.3318 }] },
            { theme: '二條市場・返程', places: [{ name: '二條市場', time: '08:30', durationMin: 90, lat: 43.0586, lng: 141.3586 }] },
        ],
    },
    {
        id: 'kyushu-drive-5d', region: 'japan', season: 'spring', days: 5, title: '北九州福岡・由布院自駕 5 日', destination: 'Fukuoka / Yufuin', tags: ['自駕', '溫泉', '自然'],
        itinerary: [
            { theme: '福岡市區', places: [{ name: '博多運河城', time: '14:00', durationMin: 120, lat: 33.5898, lng: 130.4108 }] },
            { theme: '太宰府天滿宮', places: [{ name: '太宰府天滿宮', time: '09:30', durationMin: 120, lat: 33.5215, lng: 130.5349 }] },
            { theme: '由布院溫泉', places: [{ name: '金鱗湖', time: '10:30', durationMin: 90, lat: 33.2665, lng: 131.3694 }, { name: '湯之坪街道', time: '13:00', durationMin: 120, lat: 33.2647, lng: 131.3589 }] },
            { theme: '別府地獄溫泉', places: [{ name: '海地獄', time: '10:00', durationMin: 90, lat: 33.3164, lng: 131.4694 }] },
            { theme: '天神採買・返程', places: [{ name: '天神地下街', time: '10:00', durationMin: 120, lat: 33.5902, lng: 130.3989 }] },
        ],
    },
    {
        id: 'okinawa-family-4d', region: 'japan', season: 'summer', days: 4, title: '沖繩親子海島慢旅 4 日', destination: 'Okinawa', tags: ['親子', '海景', '自駕'],
        itinerary: [
            { theme: '國際通', places: [{ name: '那霸國際通', time: '15:00', durationMin: 120, lat: 26.2144, lng: 127.6845 }] },
            { theme: '美麗海水族館', places: [{ name: '沖繩美麗海水族館', time: '09:30', durationMin: 180, lat: 26.6943, lng: 127.8779 }, { name: '古宇利大橋', time: '14:30', durationMin: 90, lat: 26.6967, lng: 128.0189 }] },
            { theme: '美國村・萬座毛', places: [{ name: '萬座毛', time: '10:00', durationMin: 60, lat: 26.5049, lng: 127.8502 }, { name: '美濱美國村', time: '15:30', durationMin: 150, lat: 26.3165, lng: 127.7577 }] },
            { theme: '首里城・返程', places: [{ name: '首里城公園', time: '09:30', durationMin: 90, lat: 26.2170, lng: 127.7195 }] },
        ],
    },
    {
        id: 'fuji-hakone-3d', region: 'japan', season: 'autumn', days: 3, title: '富士山河口湖＋箱根 3 日', destination: 'Hakone / Kawaguchiko', tags: ['富士山', '溫泉', '週末'],
        itinerary: [
            { theme: '箱根雕刻之森・強羅', places: [{ name: '箱根雕刻之森美術館', time: '10:30', durationMin: 120, lat: 35.2449, lng: 139.0513 }, { name: '大涌谷', time: '14:00', durationMin: 90, lat: 35.2423, lng: 139.0199 }] },
            { theme: '蘆之湖・河口湖', places: [{ name: '箱根神社和平鳥居', time: '09:30', durationMin: 90, lat: 35.2049, lng: 139.0254 }, { name: '河口湖大石公園', time: '15:00', durationMin: 90, lat: 35.5228, lng: 138.7453 }] },
            { theme: '新倉山淺間公園', places: [{ name: '新倉山淺間公園', time: '08:30', durationMin: 120, lat: 35.5013, lng: 138.8014 }] },
        ],
    },
    {
        id: 'seoul-4d', region: 'korea', season: 'autumn', days: 4, title: '首爾 4 日咖啡廳與時尚購物', destination: 'Seoul', tags: ['咖啡廳', '韓屋', '購物'],
        itinerary: [
            { theme: '景福宮・北村', places: [{ name: '景福宮', time: '09:30', durationMin: 120, lat: 37.5796, lng: 126.9770 }, { name: '北村韓屋村', time: '13:00', durationMin: 90, lat: 37.5826, lng: 126.9830 }] },
            { theme: '聖水洞・漢江', places: [{ name: '聖水洞咖啡街', time: '11:00', durationMin: 150, lat: 37.5446, lng: 127.0560 }] },
            { theme: '弘大・明洞', places: [{ name: '弘大商圈', time: '12:00', durationMin: 180, lat: 37.5563, lng: 126.9237 }, { name: '明洞夜市', time: '18:00', durationMin: 120, lat: 37.5636, lng: 126.9826 }] },
            { theme: '廣藏市場・返程', places: [{ name: '廣藏市場', time: '09:30', durationMin: 90, lat: 37.5701, lng: 126.9997 }] },
        ],
    },
    {
        id: 'bangkok-5d', region: 'sea', season: 'winter', days: 5, title: '曼谷 5 日米其林・市集・按摩', destination: 'Bangkok', tags: ['夜市', 'SPA', '文青'],
        itinerary: [
            { theme: '大皇宮・鄭王廟', places: [{ name: '曼谷大皇宮', time: '09:00', durationMin: 120, lat: 13.7500, lng: 100.4914 }, { name: '鄭王廟', time: '15:00', durationMin: 90, lat: 13.7437, lng: 100.4889 }] },
            { theme: '洽圖洽市集', places: [{ name: '恰圖恰週末市集', time: '10:00', durationMin: 210, lat: 13.7999, lng: 100.5502 }] },
            { theme: 'ICONSIAM・河岸夜市', places: [{ name: 'ICONSIAM', time: '13:00', durationMin: 150, lat: 13.7267, lng: 100.5105 }] },
            { theme: '四面佛・暹羅商圈', places: [{ name: '四面佛', time: '10:30', durationMin: 60, lat: 13.7444, lng: 100.5404 }, { name: 'Siam Paragon', time: '13:00', durationMin: 150, lat: 13.7462, lng: 100.5347 }] },
            { theme: '唐人街・返程', places: [{ name: '耀華力路唐人街', time: '11:00', durationMin: 120, lat: 13.7413, lng: 100.5082 }] },
        ],
    },
    {
        id: 'taipei-4d', region: 'taiwan', season: 'all', days: 4, title: '台北・九份・淡水經典 4 日', destination: 'Taipei', tags: ['夜市', '山海', '大眾運輸'],
        itinerary: [
            { theme: '台北 101・象山', places: [{ name: '台北 101 觀景台', time: '10:30', durationMin: 120, lat: 25.0339, lng: 121.5645 }, { name: '象山步道', time: '16:30', durationMin: 90, lat: 25.0273, lng: 121.5762 }] },
            { theme: '九份・十分', places: [{ name: '十分老街', time: '10:30', durationMin: 90, lat: 25.0427, lng: 121.7768 }, { name: '九份老街', time: '15:00', durationMin: 150, lat: 25.1099, lng: 121.8452 }] },
            { theme: '故宮・淡水夕陽', places: [{ name: '國立故宮博物院', time: '09:30', durationMin: 150, lat: 25.1024, lng: 121.5485 }, { name: '淡水漁人碼頭', time: '16:30', durationMin: 90, lat: 25.1835, lng: 121.4105 }] },
            { theme: '大稻埕・返程', places: [{ name: '迪化街永樂市場', time: '10:00', durationMin: 120, lat: 25.0558, lng: 121.5101 }] },
        ],
    },
];

export function buildOfficialTemplatePayload(tpl) {
    return {
        schemaVersion: 2,
        isPublicTemplate: true,
        trip: {
            title: tpl.title,
            destination: tpl.destination,
            baseCurrency: tpl.region === 'japan' ? 'JPY' : tpl.region === 'korea' ? 'KRW' : tpl.region === 'sea' ? 'THB' : 'TWD',
            totalDays: tpl.days,
        },
        days: (tpl.itinerary || []).map((day, dIdx) => ({
            dayIndex: dIdx,
            theme: day.theme || '',
            places: (day.places || []).map((p, pIdx) => ({
                id: `${tpl.id}_d${dIdx}_p${pIdx}`,
                name: p.name,
                time: p.time || '',
                durationMin: p.durationMin || 60,
                lat: p.lat ?? null,
                lng: p.lng ?? null,
                orderIndex: pIdx,
                notes: p.notes || '',
            })),
        })),
    };
}

export const PUBLIC_TEMPLATE_CATALOG = RAW_TEMPLATES.map(({ itinerary, ...meta }) => ({
    ...meta,
    payload: buildOfficialTemplatePayload({ ...meta, itinerary }),
}));

export function filterPublicTemplates({ region = 'all', season = 'all', maxDays = 0, query = '' } = {}) {
    const q = String(query || '').trim().toLowerCase();
    return PUBLIC_TEMPLATE_CATALOG.filter((tpl) => {
        if (region !== 'all' && tpl.region !== region) return false;
        if (season !== 'all' && tpl.season !== 'all' && tpl.season !== season) return false;
        if (maxDays > 0 && tpl.days > maxDays) return false;
        if (q) {
            const hay = `${tpl.title} ${tpl.destination} ${tpl.tags.join(' ')}`.toLowerCase();
            if (!hay.includes(q)) return false;
        }
        return true;
    });
}
