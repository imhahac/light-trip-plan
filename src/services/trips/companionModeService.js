/**
 * companionModeService.js
 * ⭐1 旅途進行中「今日隨身卡片模式」純邏輯引擎：
 * - 判斷旅程是否進行中（ongoing）
 * - 依目前時刻推算 NOW / NEXT 站點與倒數分鐘數
 * - 依站點類別與旅程目標城市推導 3 秒快記花費預設值
 */

import { parseTimeToMinutes } from '../../utils/dateHelpers';

const DESTINATION_TZ_RULES = [
    { re: /東京|大阪|京都|日本|福岡|札幌|北海道|沖繩|名古屋|湯澤|Tokyo|Japan|Osaka|Kyoto|Sapporo|Okinawa/i, tz: 'Asia/Tokyo' },
    { re: /首爾|釜山|韓國|濟州|Seoul|Korea|Busan/i, tz: 'Asia/Seoul' },
    { re: /曼谷|清邁|泰國|普吉|Bangkok|Thailand|Phuket/i, tz: 'Asia/Bangkok' },
    { re: /新加坡|Singapore/i, tz: 'Asia/Singapore' },
    { re: /香港|澳門|Hong Kong|Macau/i, tz: 'Asia/Hong_Kong' },
    { re: /倫敦|英國|London|UK|Britain/i, tz: 'Europe/London' },
    { re: /巴黎|法國|德國|義大利|瑞士|西班牙|荷蘭|歐洲|Paris|France|Germany|Italy|Switzerland|Spain|Europe/i, tz: 'Europe/Paris' },
    { re: /紐約|波士頓|New York|Boston/i, tz: 'America/New_York' },
    { re: /洛杉磯|舊金山|西雅圖|Los Angeles|San Francisco|Seattle/i, tz: 'America/Los_Angeles' },
    { re: /雪梨|墨爾本|澳洲|Sydney|Melbourne|Australia/i, tz: 'Australia/Sydney' },
];

export function inferDestinationTimeZone(trip) {
    if (trip?.timeZone && typeof trip.timeZone === 'string') return trip.timeZone;
    const hint = `${trip?.title || ''} ${trip?.destination || ''}`;
    for (const rule of DESTINATION_TZ_RULES) {
        if (rule.re.test(hint)) return rule.tz;
    }
    return '';
}

export function getClockInTimeZone(timeZone = '', now = new Date()) {
    const fallbackIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const fallbackHh = String(now.getHours()).padStart(2, '0');
    const fallbackMm = String(now.getMinutes()).padStart(2, '0');
    if (!timeZone) {
        return {
            isoDate: fallbackIso,
            minutesOfDay: now.getHours() * 60 + now.getMinutes(),
            hhmm: `${fallbackHh}:${fallbackMm}`,
            timeZone: '',
        };
    }
    try {
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
        }).formatToParts(now);
        const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
        const h = Number(map.hour) % 24;
        const m = Number(map.minute) || 0;
        return {
            isoDate: `${map.year}-${map.month}-${map.day}`,
            minutesOfDay: h * 60 + m,
            hhmm: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`,
            timeZone,
        };
    } catch {
        return {
            isoDate: fallbackIso,
            minutesOfDay: now.getHours() * 60 + now.getMinutes(),
            hhmm: `${fallbackHh}:${fallbackMm}`,
            timeZone: '',
        };
    }
}

export function getTodayIsoDate(now = new Date(), timeZone = '') {
    return getClockInTimeZone(timeZone, now).isoDate;
}

export function isTripOngoing(trip, todayStr = null) {
    if (!trip?.startDate) return false;
    const refDate = todayStr || getTodayIsoDate(new Date(), inferDestinationTimeZone(trip));
    const start = String(trip.startDate).slice(0, 10);
    const end = String(trip.endDate || trip.startDate).slice(0, 10);
    return refDate >= start && refDate <= end;
}

export function resolveTodayDayIndex(tripDays = [], todayStr = getTodayIsoDate()) {
    if (!Array.isArray(tripDays) || tripDays.length === 0) return 0;
    const idx = tripDays.findIndex((d) => String(d?.date || '').slice(0, 10) === todayStr);
    return idx >= 0 ? idx : 0;
}

/**
 * 依現在時間（分鐘數 0..1439，或目的地時區現在時刻）推算當日目前站點（NOW）與下一站（NEXT）
 */
export function resolveCompanionStops(places = [], nowMinutes = null, timeZone = '') {
    const list = Array.isArray(places) ? places : [];
    if (list.length === 0) {
        return { currentIndex: 0, currentPlace: null, nextPlace: null, minutesUntilNext: null };
    }
    const nowMin = Number.isFinite(Number(nowMinutes))
        ? Number(nowMinutes)
        : getClockInTimeZone(timeZone).minutesOfDay;

    let currentIndex = 0;
    for (let i = 0; i < list.length; i += 1) {
        const startMin = parseTimeToMinutes(list[i]?.time || list[i]?.startTime);
        if (startMin !== null && startMin <= nowMin) {
            currentIndex = i;
        }
    }

    const currentPlace = list[currentIndex] || null;
    const nextPlace = list[currentIndex + 1] || null;
    let minutesUntilNext = null;
    if (nextPlace) {
        const nextMin = parseTimeToMinutes(nextPlace.time || nextPlace.startTime);
        if (nextMin !== null) {
            minutesUntilNext = nextMin - nowMin;
        }
    }

    return { currentIndex, currentPlace, nextPlace, minutesUntilNext };
}

/**
 * 依站點名稱／分類與旅程目的地推導 3 秒快記花費預設值
 */
export function inferQuickExpenseDefaults(place, trip) {
    const rawName = String(place?.name || '').trim();
    const rawCat = String(place?.category || '').toLowerCase();
    const tripHint = `${trip?.title || ''} ${trip?.destination || ''} ${place?.address || ''}`;

    let currency = trip?.defaultCurrency || 'JPY';
    if (!trip?.defaultCurrency) {
        if (/東京|大阪|京都|日本|福岡|札幌|北海道|沖繩|湯澤|Tokyo|Japan|Osaka|Kyoto/i.test(tripHint)) currency = 'JPY';
        else if (/首爾|釜山|韓國|Seoul|Korea/i.test(tripHint)) currency = 'KRW';
        else if (/曼谷|清邁|泰國|Bangkok|Thailand/i.test(tripHint)) currency = 'THB';
        else if (/香港|Hong Kong/i.test(tripHint)) currency = 'HKD';
        else if (/新加坡|Singapore/i.test(tripHint)) currency = 'SGD';
        else if (/巴黎|倫敦|歐洲|德國|義大利|Europe|Paris/i.test(tripHint)) currency = 'EUR';
        else if (/美國|紐約|洛杉磯|舊金山|USA|New York/i.test(tripHint)) currency = 'USD';
        else if (/台北|臺北|高雄|台中|台灣|Taiwan/i.test(tripHint)) currency = 'TWD';
    }

    let category = 'food';
    if (/transport|train|subway|flight|bus/.test(rawCat) || /新幹線|車站|電車|地鐵|機場|巴士|計程車|Station|JR/i.test(rawName)) {
        category = 'transport';
    } else if (/shop|mall|market/.test(rawCat) || /百貨|藥妝|唐吉訶德|超市|伴手禮|Outlet|Shop/i.test(rawName)) {
        category = 'shopping';
    } else if (/museum|park|temple|ticket|attraction/.test(rawCat) || /門票|展望台|晴空塔|迪士尼|環球影城|博物館|美術館|纜車|滑雪/i.test(rawName)) {
        category = 'tickets';
    } else if (/hotel|lodging/.test(rawCat) || /飯店|旅館|Hotel|Inn/i.test(rawName)) {
        category = 'accommodation';
    }

    return {
        title: rawName || '旅途快記消費',
        currency,
        category,
    };
}
