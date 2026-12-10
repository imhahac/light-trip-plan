/**
 * channelSlug.js
 * 旅程與 Cloudflare 雲端頻道 (syncChannel) 智慧推導與正規化工具
 * - 與後端 worker.js sanitizeChannel 規則 100% 一致：/^[a-zA-Z0-9_-]{1,64}$/ 且不以 "_" 開頭
 */

const CITY_SLUG_MAP = [
    // 日本
    ['東京', 'tokyo'], ['大阪', 'osaka'], ['京都', 'kyoto'], ['沖繩', 'okinawa'], ['沖縄', 'okinawa'],
    ['北海道', 'hokkaido'], ['札幌', 'sapporo'], ['函館', 'hakodate'], ['九州', 'kyushu'], ['福岡', 'fukuoka'],
    ['名古屋', 'nagoya'], ['神戶', 'kobe'], ['奈良', 'nara'], ['橫濱', 'yokohama'], ['鎌倉', 'kamakura'],
    ['箱根', 'hakone'], ['河口湖', 'kawaguchiko'], ['富士山', 'fuji'], ['輕井澤', 'karuizawa'], ['日光', 'nikko'],
    ['金澤', 'kanazawa'], ['廣島', 'hiroshima'], ['仙台', 'sendai'], ['東北', 'tohoku'], ['四國', 'shikoku'],
    ['熊本', 'kumamoto'], ['鹿兒島', 'kagoshima'], ['長崎', 'nagasaki'], ['湯澤', 'yuzawa'], ['日本', 'japan'],
    // 韓國
    ['首爾', 'seoul'], ['釜山', 'busan'], ['濟州', 'jeju'], ['大邱', 'daegu'], ['韓國', 'korea'],
    // 台灣 / 港澳 / 中國
    ['台北', 'taipei'], ['台中', 'taichung'], ['台南', 'tainan'], ['高雄', 'kaohsiung'], ['花蓮', 'hualien'],
    ['台東', 'taitung'], ['澎湖', 'penghu'], ['台灣', 'taiwan'], ['香港', 'hongkong'], ['澳門', 'macau'],
    ['上海', 'shanghai'], ['北京', 'beijing'], ['成都', 'chengdu'], ['深圳', 'shenzhen'],
    // 東南亞
    ['曼谷', 'bangkok'], ['清邁', 'chiangmai'], ['普吉', 'phuket'], ['泰國', 'thailand'],
    ['新加坡', 'singapore'], ['吉隆坡', 'kualalumpur'], ['檳城', 'penang'], ['馬來西亞', 'malaysia'],
    ['峇里', 'bali'], ['胡志明', 'hochiminh'], ['河內', 'hanoi'], ['峴港', 'danang'], ['富國島', 'phuquoc'], ['越南', 'vietnam'],
    ['宿霧', 'cebu'], ['馬尼拉', 'manila'],
    // 歐洲 / 美洲 / 紐澳
    ['倫敦', 'london'], ['英國', 'uk'], ['巴黎', 'paris'], ['法國', 'france'], ['瑞士', 'switzerland'],
    ['蘇黎世', 'zurich'], ['義大利', 'italy'], ['羅馬', 'rome'], ['米蘭', 'milan'], ['威尼斯', 'venice'],
    ['德國', 'germany'], ['慕尼黑', 'munich'], ['柏林', 'berlin'], ['法蘭克福', 'frankfurt'],
    ['荷蘭', 'netherlands'], ['阿姆斯特丹', 'amsterdam'], ['奧地利', 'austria'], ['維也納', 'vienna'],
    ['捷克', 'czech'], ['布拉格', 'prague'], ['西班牙', 'spain'], ['巴塞隆納', 'barcelona'], ['馬德里', 'madrid'],
    ['葡萄牙', 'portugal'], ['冰島', 'iceland'], ['北歐', 'nordic'], ['歐洲', 'europe'],
    ['紐約', 'newyork'], ['洛杉磯', 'losangeles'], ['舊金山', 'sf'], ['西雅圖', 'seattle'], ['夏威夷', 'hawaii'],
    ['溫哥華', 'vancouver'], ['多倫多', 'toronto'], ['加拿大', 'canada'], ['美國', 'usa'],
    ['雪梨', 'sydney'], ['墨爾本', 'melbourne'], ['澳洲', 'australia'], ['紐西蘭', 'nz'], ['奧克蘭', 'auckland'],
    ['杜拜', 'dubai'], ['土耳其', 'turkey'],
];

/**
 * 將任意字串淨化為合法的雲端頻道代碼（不可為 "_" 開頭，長度 1-64）
 * 回傳空字串代表無效
 */
export function sanitizeChannelSlug(raw) {
    const cleaned = String(raw || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .replace(/^_+/g, '')
        .slice(0, 64);
    if (!cleaned || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(cleaned)) {
        return '';
    }
    return cleaned;
}

/**
 * 檢查是否為有效且非系統保留之頻道代碼
 */
export function isValidSyncChannel(raw) {
    const s = String(raw || '').trim();
    if (!s || s.startsWith('_')) return false;
    return /^[a-zA-Z0-9_-]{1,64}$/.test(s);
}

/**
 * 從團隊登入帳號推導擁有者前綴 slug（最長 20 字元，僅含小寫英數與 -）
 * 優先順序：email `@` 前綴 > displayName ASCII；未登入或無可用 ASCII 時回傳空字串
 */
export function deriveOwnerSlug(teamUser) {
    if (!teamUser || typeof teamUser !== 'object') return '';
    const emailRaw = String(teamUser.email || '').trim();
    const emailLocal = emailRaw.includes('@') ? emailRaw.split('@')[0] : '';
    const candidates = [emailLocal, String(teamUser.displayName || teamUser.display_name || '').trim()];

    for (const raw of candidates) {
        if (!raw) continue;
        const cleaned = raw
            .toLowerCase()
            .replace(/[^a-z0-9-]+/g, '-')
            .replace(/-{2,}/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 20)
            .replace(/-+$/g, '');
        if (cleaned && /^[a-z0-9][a-z0-9-]{0,19}$/.test(cleaned)) {
            return cleaned;
        }
    }
    return '';
}

/**
 * 組合 `<ownerSlug>-<tripSuffix>`，自動防重複前綴並確保總長 ≤ 64 字元且符合頻道規範
 */
export function composeOwnerChannel(ownerSlug, tripSuffix) {
    const cleanOwner = deriveOwnerSlug({ displayName: ownerSlug });
    const cleanSuffix = sanitizeChannelSlug(tripSuffix);
    if (!cleanOwner) return cleanSuffix;
    if (!cleanSuffix) return '';

    const prefix = `${cleanOwner}-`;
    if (cleanSuffix === cleanOwner || cleanSuffix.startsWith(prefix)) {
        return cleanSuffix.slice(0, 64).replace(/-+$/g, '');
    }
    const maxSuffixLen = Math.max(1, 64 - prefix.length);
    const trimmedSuffix = cleanSuffix.slice(0, maxSuffixLen).replace(/-+$/g, '');
    return trimmedSuffix ? `${prefix}${trimmedSuffix}` : '';
}

/**
 * 若頻道代碼已含 `${ownerSlug}-` 前綴，回傳去除前綴後的後半段（供 UI 編輯輸入框使用）
 */
export function stripOwnerPrefix(channel, ownerSlug) {
    const cleanChannel = sanitizeChannelSlug(channel);
    const cleanOwner = deriveOwnerSlug({ displayName: ownerSlug });
    if (!cleanChannel || !cleanOwner) return cleanChannel;
    const prefix = `${cleanOwner}-`;
    if (cleanChannel.startsWith(prefix)) {
        return cleanChannel.slice(prefix.length);
    }
    return cleanChannel;
}

/**
 * 依據旅程標題與出發日期智慧推導 syncChannel，並自動避開現有碰撞
 * 若傳入 ownerSlug，將自動加上 `<ownerSlug>-` 前綴
 */
export function suggestSyncChannel({
    title = '',
    startDate = '',
    existingChannels = [],
    ownerSlug = '',
    fallbackSeed = '',
} = {}) {
    const rawTitle = String(title || '').trim();
    const yearFromDate = /^\d{4}/.test(String(startDate || '')) ? String(startDate).slice(0, 4) : '';
    const yearFromTitle = (rawTitle.match(/\b(20[2-3]\d)\b/) || [])[1] || '';
    const year = yearFromDate || yearFromTitle || String(new Date().getFullYear());

    // 1. 優先抽取標題中的英文單字（排除純年份）
    const latinWords = (rawTitle.match(/[A-Za-z][A-Za-z0-9]{1,20}/g) || [])
        .map((w) => w.toLowerCase())
        .filter((w) => !['trip', 'plan', 'travel', 'tour', 'day', 'days'].includes(w));

    let baseSlug = '';
    if (latinWords.length > 0) {
        baseSlug = sanitizeChannelSlug(`${latinWords.slice(0, 2).join('-')}-${year}`);
    } else {
        // 2. 常見中文城市／國家對照表
        for (const [zh, en] of CITY_SLUG_MAP) {
            if (rawTitle.includes(zh)) {
                baseSlug = sanitizeChannelSlug(`${en}-${year}`);
                break;
            }
        }
    }

    // 3. Fallback：安全短 ID
    if (!baseSlug) {
        const suffix = (String(fallbackSeed || '').replace(/[^a-z0-9]/gi, '').slice(0, 4)
            || Math.random().toString(36).slice(2, 6)).toLowerCase();
        baseSlug = sanitizeChannelSlug(`trip-${year}-${suffix}`);
    }

    // 3.5 套用擁有者前綴（若有）
    const cleanOwner = deriveOwnerSlug({ displayName: ownerSlug });
    if (cleanOwner) {
        baseSlug = composeOwnerChannel(cleanOwner, baseSlug) || baseSlug;
    }

    // 4. 避免與既有頻道衝突（加 -2, -3...）
    const used = new Set(
        (existingChannels || [])
            .map((c) => String(c || '').trim().toLowerCase())
            .filter(Boolean)
    );
    if (!used.has(baseSlug.toLowerCase())) {
        return baseSlug;
    }
    for (let i = 2; i <= 99; i++) {
        const candidate = `${baseSlug.slice(0, 60).replace(/-+$/g, '')}-${i}`;
        if (!used.has(candidate.toLowerCase())) {
            return candidate;
        }
    }
    return `${baseSlug.slice(0, 56).replace(/-+$/g, '')}-${Date.now().toString(36).slice(-4)}`;
}
