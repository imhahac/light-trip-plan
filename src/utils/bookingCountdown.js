/**
 * bookingCountdown.js
 * F06：行前「搶票／預約開搶倒數引擎」
 * - 內建 JR 新幹線（-30d 10:00 JST）、餐廳（-30d）、熱門博物館（-14d 10:00 JST）預設規則
 * - 嚴格以 UTC 偏移換算開搶時刻，避免跨時區誤差
 */

export const BOOKING_PRESET_RULES = [
    {
        id: 'jr_shinkansen',
        daysBefore: 30,
        hour: 10,
        minute: 0,
        utcOffsetMinutes: 540, // JST (UTC+9)
        labelKey: 'bookingCountdown.presetJr',
        defaultTitle: 'JR 新幹線／特急開放劃位',
    },
    {
        id: 'restaurant_30d',
        daysBefore: 30,
        hour: 0,
        minute: 0,
        utcOffsetMinutes: 540, // JST (UTC+9)
        labelKey: 'bookingCountdown.presetRestaurant',
        defaultTitle: '熱門餐廳開放訂位',
    },
    {
        id: 'museum_14d',
        daysBefore: 14,
        hour: 10,
        minute: 0,
        utcOffsetMinutes: 540, // JST (UTC+9)
        labelKey: 'bookingCountdown.presetMuseum',
        defaultTitle: '美術館／景點開放預約',
    },
];

/**
 * 依目標搭乘／造訪日與預設規則計算精準 UTC ISO 開搶時間
 */
export function computeBookingOpensAt(targetDateIso, rule) {
    const s = String(targetDateIso || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !rule) return '';
    const [y, m, d] = s.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
        return '';
    }
    const daysBefore = Math.max(0, Number(rule.daysBefore) || 0);
    const hour = Math.min(23, Math.max(0, Number(rule.hour) || 0));
    const minute = Math.min(59, Math.max(0, Number(rule.minute) || 0));
    const offsetMin = Number(rule.utcOffsetMinutes) || 0;

    // Local time in rule timezone -> UTC = localMs - offsetMin * 60_000
    const localMs = Date.UTC(y, m - 1, d - daysBefore, hour, minute, 0, 0);
    const utcMs = localMs - offsetMin * 60 * 1000;
    return new Date(utcMs).toISOString();
}

/**
 * 計算開搶倒數狀態（opened / imminent / upcoming）
 */
export function getBookingCountdownInfo(bookingOpensAt, nowMs = Date.now()) {
    const raw = String(bookingOpensAt || '').trim();
    const targetMs = raw ? Date.parse(raw) : NaN;
    if (!Number.isFinite(targetMs)) {
        return { isValid: false, status: 'invalid', diffMs: 0, days: 0, hours: 0, minutes: 0 };
    }
    const diffMs = targetMs - nowMs;
    if (diffMs <= 0) {
        return { isValid: true, status: 'opened', diffMs, days: 0, hours: 0, minutes: 0 };
    }
    const totalMinutes = Math.ceil(diffMs / 60000);
    const days = Math.floor(totalMinutes / (60 * 24));
    const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
    const minutes = totalMinutes % 60;
    const status = diffMs <= 24 * 60 * 60 * 1000 ? 'imminent' : 'upcoming';
    return { isValid: true, status, diffMs, days, hours, minutes };
}
