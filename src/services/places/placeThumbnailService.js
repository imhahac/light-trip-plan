/**
 * placeThumbnailService.js
 * F13：景點「零成本四層瀑布縮圖」解析器（100% 離線可用分類插畫底圖兜底）
 * Layer 1: customPhotoUrl (使用者自傳 R2)
 * Layer 2: enrichment.thumbnailUrl (維基/快取)
 * Layer 3: 精製分類漸層底圖與圖示（零網路請求、零 Google API 費用）
 */

import { sanitizeSafeHref } from '../../utils/imageSafety';

const CATEGORY_VISUALS = {
    food: { id: 'food', emoji: '🍜', gradient: 'from-amber-400 via-orange-400 to-rose-500', label: '美食' },
    restaurant: { id: 'food', emoji: '🍽️', gradient: 'from-amber-400 via-orange-400 to-rose-500', label: '餐廳' },
    cafe: { id: 'cafe', emoji: '☕', gradient: 'from-amber-300 via-stone-400 to-amber-700', label: '咖啡' },
    shopping: { id: 'shopping', emoji: '🛍️', gradient: 'from-pink-400 via-fuchsia-500 to-indigo-500', label: '購物' },
    transport: { id: 'transport', emoji: '🚄', gradient: 'from-sky-400 via-blue-500 to-indigo-600', label: '交通' },
    lodging: { id: 'lodging', emoji: '🏨', gradient: 'from-violet-400 via-purple-500 to-indigo-700', label: '住宿' },
    hotel: { id: 'lodging', emoji: '🏨', gradient: 'from-violet-400 via-purple-500 to-indigo-700', label: '住宿' },
    onsen: { id: 'onsen', emoji: '♨️', gradient: 'from-rose-400 via-orange-400 to-amber-500', label: '溫泉' },
    sightseeing: { id: 'sightseeing', emoji: '⛩️', gradient: 'from-emerald-400 via-teal-500 to-cyan-600', label: '景點' },
    default: { id: 'default', emoji: '📍', gradient: 'from-indigo-400 via-blue-500 to-sky-500', label: '站點' },
};

export function resolvePlaceThumbnail(place = {}) {
    const customUrl = String(place?.customPhotoUrl || '').trim();
    if (customUrl && (customUrl.startsWith('data:image/') || sanitizeSafeHref(customUrl))) {
        return { layer: 'custom_photo', url: customUrl, visual: null };
    }
    const wikiUrl = String(place?.enrichment?.thumbnailUrl || '').trim();
    if (wikiUrl && sanitizeSafeHref(wikiUrl)) {
        return { layer: 'enrichment_thumb', url: wikiUrl, visual: null };
    }
    const rawCat = String(place?.category || '').toLowerCase();
    const nameHint = String(place?.name || '');
    let visual = CATEGORY_VISUALS[rawCat] || null;
    if (!visual) {
        if (/溫泉|温泉|風呂|onsen/i.test(nameHint)) visual = CATEGORY_VISUALS.onsen;
        else if (/拉麵|壽司|燒肉|晚餐|午餐|早餐|餐廳|市場|食堂|ramen|sushi/i.test(nameHint)) visual = CATEGORY_VISUALS.food;
        else if (/咖啡|cafe|coffee|茶/i.test(nameHint)) visual = CATEGORY_VISUALS.cafe;
        else if (/飯店|酒店|旅館|inn|hotel/i.test(nameHint)) visual = CATEGORY_VISUALS.lodging;
        else if (/新幹線|JR|地鐵|機場|巴士|車站|station|airport/i.test(nameHint)) visual = CATEGORY_VISUALS.transport;
        else if (/百貨|藥妝|唐吉訶德|購物|mall|outlet/i.test(nameHint)) visual = CATEGORY_VISUALS.shopping;
        else visual = CATEGORY_VISUALS.sightseeing;
    }
    return { layer: 'category_visual', url: '', visual };
}
