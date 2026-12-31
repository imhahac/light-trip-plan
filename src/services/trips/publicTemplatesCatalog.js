/**
 * publicTemplatesCatalog.js
 * F19：內建 10 大亞洲／日本深度精選公開路線範本（100% 離線可瀏覽、可篩選）
 */

export const PUBLIC_TEMPLATE_CATALOG = [
    { id: 'tokyo-classic-5d', region: 'japan', season: 'all', days: 5, title: '東京 5 日經典必訪', destination: 'Tokyo', tags: ['新手首選', '美食', '購物'] },
    { id: 'tokyo-snow-5d', region: 'japan', season: 'winter', days: 5, title: '東京近郊雪景（越後湯澤＋日光）', destination: 'Tokyo / Niigata', tags: ['雪景', '溫泉', 'JR 廣域券'] },
    { id: 'kansai-6d', region: 'japan', season: 'autumn', days: 6, title: '京阪神 6 日古都與美食', destination: 'Kyoto / Osaka / Kobe', tags: ['神社', '楓葉', '小吃'] },
    { id: 'hokkaido-winter-5d', region: 'japan', season: 'winter', days: 5, title: '北海道札幌・小樽雪國 5 日', destination: 'Sapporo / Otaru', tags: ['雪祭', '海鮮', '溫泉'] },
    { id: 'kyushu-drive-5d', region: 'japan', season: 'spring', days: 5, title: '北九州福岡・由布院自駕 5 日', destination: 'Fukuoka / Yufuin', tags: ['自駕', '溫泉', '自然'] },
    { id: 'okinawa-family-4d', region: 'japan', season: 'summer', days: 4, title: '沖繩親子海島慢旅 4 日', destination: 'Okinawa', tags: ['親子', '海景', '自駕'] },
    { id: 'fuji-hakone-3d', region: 'japan', season: 'autumn', days: 3, title: '富士山河口湖＋箱根 3 日', destination: 'Hakone / Kawaguchiko', tags: ['富士山', '溫泉', '週末'] },
    { id: 'seoul-4d', region: 'korea', season: 'autumn', days: 4, title: '首爾 4 日咖啡廳與時尚購物', destination: 'Seoul', tags: ['咖啡廳', '韓屋', '購物'] },
    { id: 'bangkok-5d', region: 'sea', season: 'winter', days: 5, title: '曼谷 5 日米其林・市集・按摩', destination: 'Bangkok', tags: ['夜市', 'SPA', '文青'] },
    { id: 'taipei-4d', region: 'taiwan', season: 'all', days: 4, title: '台北・九份・淡水經典 4 日', destination: 'Taipei', tags: ['夜市', '山海', '大眾運輸'] },
];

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
