/**
 * outfitAdvisorService.js
 * v0.5.0 功能 #8：離線天氣穿搭建議與行李清單連動引擎
 * 對齊 weatherService.js 真實回傳欄位：{ tempMin, tempMax, rainProb, wmoCode, isHistoricalEstimate }
 */

const SNOW_WMO_CODES = new Set([71, 73, 75, 77, 85, 86]);
const RAIN_WMO_CODES = new Set([51, 53, 55, 61, 63, 65, 80, 81, 82, 95, 96, 99]);

/**
 * 依當日天氣資料產出分層穿搭建議與推薦行李項目
 * @param {{ tempMin?: number, tempMax?: number, rainProb?: number, wmoCode?: number, isHistoricalEstimate?: boolean } | null} weather
 */
export function getOutfitAdvice(weather) {
    if (!weather || typeof weather !== 'object') return null;

    const tempMin = Number.isFinite(Number(weather.tempMin)) ? Number(weather.tempMin) : null;
    const tempMax = Number.isFinite(Number(weather.tempMax)) ? Number(weather.tempMax) : null;
    if (tempMin === null && tempMax === null) return null;

    const minT = tempMin ?? tempMax;
    const maxT = tempMax ?? tempMin;
    const avgT = (minT + maxT) / 2;
    const diurnalGap = maxT - minT;
    const rainProb = Number.isFinite(Number(weather.rainProb)) ? Number(weather.rainProb) : 0;
    const wmoCode = Number.isFinite(Number(weather.wmoCode)) ? Number(weather.wmoCode) : null;
    const isHistoricalEstimate = Boolean(weather.isHistoricalEstimate);

    const isSnowy = wmoCode !== null && SNOW_WMO_CODES.has(wmoCode);
    // 歷史氣候回溯的 rainProb 固定為 20%，不誤報高降雨警報（R-02）
    const isRainy = (wmoCode !== null && RAIN_WMO_CODES.has(wmoCode))
        || (!isHistoricalEstimate && rainProb >= 40);
    const isSunnyHot = maxT >= 24 && !isRainy && !isSnowy;

    let tier = 'mild';
    let badge = '🌤️ 舒適微涼';
    let summary = '薄長袖搭輕便防風外套，適合洋蔥式穿搭。';
    const layers = [];
    const suggestedPacking = [];

    if (avgT <= 5 || minT <= 2) {
        tier = 'freezing';
        badge = '🥶 嚴寒保暖';
        summary = '氣溫偏低，建議發熱衣＋刷毛中層＋防風羽絨大衣，並加強頭頸手部保暖。';
        layers.push('發熱衣 / 保暖內搭', '針織毛衣或刷毛中層', '防風羽絨外套 / 厚大衣');
        suggestedPacking.push(
            { itemName: '發熱衣', category: 'clothes', weightGrams: 180, notes: '低溫天必備貼身保暖層' },
            { itemName: '圍巾與保暖手套', category: 'clothes', weightGrams: 160, notes: '早晚防風抗寒' },
            { itemName: '暖暖包', category: 'activity', weightGrams: 120, notes: '戶外賞景與排隊保暖' },
        );
    } else if (avgT <= 14) {
        tier = 'chilly';
        badge = '🧥 涼冷洋蔥式';
        summary = '偏涼氣候，建議長袖上衣搭配針織衫與防風大衣／夾克，室內外溫差大方便穿脫。';
        layers.push('透氣長袖內搭', '針織衫或薄大學T', '防風外套 / 毛呢大衣');
        suggestedPacking.push(
            { itemName: '防風外套', category: 'clothes', weightGrams: 450, notes: '涼冷早晚保暖防風' },
            { itemName: '輕薄圍巾', category: 'clothes', weightGrams: 100, notes: '室內外溫差調節' },
        );
    } else if (avgT <= 22) {
        tier = 'mild';
        badge = '🌤️ 舒適好走';
        summary = '體感舒適，建議短袖或薄長袖搭配輕便薄外套，早晚微涼時可披上。';
        layers.push('透氣短袖或薄長袖', '輕便薄外套 / 襯衫');
        suggestedPacking.push(
            { itemName: '輕薄防風外套', category: 'clothes', weightGrams: 260, notes: '早晚與冷氣房備用' },
        );
    } else {
        tier = 'hot';
        badge = '☀️ 炎熱防曬';
        summary = '氣溫較高，建議透氣排汗短袖與輕薄下著，注意補水與紫外線防護。';
        layers.push('排汗透氣短袖', '輕薄長褲或短褲', '防曬薄罩衫');
        suggestedPacking.push(
            { itemName: '防曬乳', category: 'toiletries', weightGrams: 120, notes: '高溫晴朗防曬補擦' },
            { itemName: '太陽眼鏡', category: 'activity', weightGrams: 60, notes: '強光遮陽護眼' },
        );
    }

    if (diurnalGap >= 9) {
        layers.push(`日夜溫差達 ${Math.round(diurnalGap)}°C，晚間務必多帶一件保暖外層`);
    }

    if (isSnowy) {
        layers.push('降雪路面易滑，建議穿防水防滑鞋');
        suggestedPacking.push(
            { itemName: '防滑鞋墊／簡易冰爪', category: 'activity', weightGrams: 220, notes: '雪地與結冰路面防滑' },
            { itemName: '防水保暖靴', category: 'clothes', weightGrams: 800, notes: '雪地防水保暖' },
        );
    } else if (isRainy) {
        layers.push('有降雨機率，建議攜帶摺疊傘並穿防潑水鞋');
        suggestedPacking.push(
            { itemName: '摺疊傘', category: 'activity', weightGrams: 240, notes: '預報降雨必備' },
            { itemName: '防水鞋套／防潑水鞋', category: 'clothes', weightGrams: 150, notes: '雨天步行防濕' },
        );
    } else if (isSunnyHot) {
        suggestedPacking.push(
            { itemName: '遮陽帽', category: 'clothes', weightGrams: 90, notes: '戶外行走防曬降溫' },
        );
    }

    // 依 itemName 去重
    const seen = new Set();
    const dedupedPacking = suggestedPacking.filter((item) => {
        const key = item.itemName.trim().toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });

    return {
        tier,
        badge,
        summary,
        layers,
        isRainy,
        isSnowy,
        isHistoricalEstimate,
        diurnalGap: Math.round(diurnalGap),
        suggestedPacking: dedupedPacking,
    };
}

/**
 * 比對現有 packingItems（依 itemName 去空白不分大小寫），回傳是否已存在
 */
export function isPackingItemDuplicate(existingItems = [], candidateName = '') {
    const norm = String(candidateName || '').replace(/\s+/g, '').toLowerCase();
    if (!norm) return true;
    return existingItems.some((item) => {
        const existingNorm = String(item?.itemName || item?.name || '').replace(/\s+/g, '').toLowerCase();
        return existingNorm === norm;
    });
}
