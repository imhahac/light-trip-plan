/**
 * holidayService.js
 * T2-2：Vacay 特休與連假國定假日引擎
 * - 台灣 (TW)：內建 2025–2027 行政院人事行政總處國定假日與補假表（100% 離線可用；實測 Nager.Date 不支援 TW）
 * - 日本 (JP) 與多國：串接免 Key 之 Nager.Date API + 30 天 localStorage 快取，遇 204 優雅回退
 * - 內建「請 X 休 Y」連假拼假建議演算法
 */

import { STORAGE_KEYS } from '../../constants/storageKeys';

const BUILTIN_TW_HOLIDAYS = {
    2025: [
        { date: '2025-01-01', localName: '元旦', name: "New Year's Day" },
        { date: '2025-01-27', localName: '小年夜調整放假', name: 'Lunar New Year Eve Observed' },
        { date: '2025-01-28', localName: '除夕', name: 'Lunar New Year Eve' },
        { date: '2025-01-29', localName: '春節初一', name: 'Lunar New Year' },
        { date: '2025-01-30', localName: '春節初二', name: 'Lunar New Year Day 2' },
        { date: '2025-01-31', localName: '春節初三', name: 'Lunar New Year Day 3' },
        { date: '2025-02-28', localName: '和平紀念日', name: 'Peace Memorial Day' },
        { date: '2025-04-03', localName: '兒童節補假', name: "Children's Day Observed" },
        { date: '2025-04-04', localName: '清明節', name: 'Tomb Sweeping Day' },
        { date: '2025-05-30', localName: '端午節補假', name: 'Dragon Boat Observed' },
        { date: '2025-05-31', localName: '端午節', name: 'Dragon Boat Festival' },
        { date: '2025-10-06', localName: '中秋節', name: 'Mid-Autumn Festival' },
        { date: '2025-10-10', localName: '國慶日', name: 'National Day' },
    ],
    2026: [
        { date: '2026-01-01', localName: '元旦', name: "New Year's Day" },
        { date: '2026-02-16', localName: '除夕', name: 'Lunar New Year Eve' },
        { date: '2026-02-17', localName: '春節初一', name: 'Lunar New Year' },
        { date: '2026-02-18', localName: '春節初二', name: 'Lunar New Year Day 2' },
        { date: '2026-02-19', localName: '春節初三', name: 'Lunar New Year Day 3' },
        { date: '2026-02-20', localName: '春節補假', name: 'Lunar New Year Observed' },
        { date: '2026-02-27', localName: '和平紀念日補假', name: 'Peace Memorial Observed' },
        { date: '2026-02-28', localName: '和平紀念日', name: 'Peace Memorial Day' },
        { date: '2026-04-03', localName: '兒童節補假', name: "Children's Day Observed" },
        { date: '2026-04-04', localName: '兒童節', name: "Children's Day" },
        { date: '2026-04-05', localName: '清明節', name: 'Tomb Sweeping Day' },
        { date: '2026-04-06', localName: '清明節補假', name: 'Tomb Sweeping Observed' },
        { date: '2026-05-01', localName: '勞動節', name: 'Labour Day' },
        { date: '2026-06-19', localName: '端午節', name: 'Dragon Boat Festival' },
        { date: '2026-09-25', localName: '中秋節', name: 'Mid-Autumn Festival' },
        { date: '2026-09-28', localName: '教師節', name: "Teachers' Day" },
        { date: '2026-10-09', localName: '國慶日補假', name: 'National Day Observed' },
        { date: '2026-10-10', localName: '國慶日', name: 'National Day' },
        { date: '2026-10-26', localName: '台灣光復節補假', name: 'Retrocession Day Observed' },
        { date: '2026-12-25', localName: '行憲紀念日', name: 'Constitution Day' },
    ],
    2027: [
        { date: '2027-01-01', localName: '元旦', name: "New Year's Day" },
        { date: '2027-02-05', localName: '除夕', name: 'Lunar New Year Eve' },
        { date: '2027-02-06', localName: '春節初一', name: 'Lunar New Year' },
        { date: '2027-02-07', localName: '春節初二', name: 'Lunar New Year Day 2' },
        { date: '2027-02-08', localName: '春節初三', name: 'Lunar New Year Day 3' },
        { date: '2027-02-09', localName: '春節補假', name: 'Lunar New Year Observed' },
        { date: '2027-02-10', localName: '春節補假', name: 'Lunar New Year Observed' },
        { date: '2027-02-28', localName: '和平紀念日', name: 'Peace Memorial Day' },
        { date: '2027-03-01', localName: '和平紀念日補假', name: 'Peace Memorial Observed' },
        { date: '2027-04-04', localName: '兒童節', name: "Children's Day" },
        { date: '2027-04-05', localName: '清明節', name: 'Tomb Sweeping Day' },
        { date: '2027-05-01', localName: '勞動節', name: 'Labour Day' },
        { date: '2027-06-09', localName: '端午節', name: 'Dragon Boat Festival' },
        { date: '2027-09-15', localName: '中秋節', name: 'Mid-Autumn Festival' },
        { date: '2027-09-28', localName: '教師節', name: "Teachers' Day" },
        { date: '2027-10-10', localName: '國慶日', name: 'National Day' },
        { date: '2027-10-11', localName: '國慶日補假', name: 'National Day Observed' },
        { date: '2027-10-25', localName: '台灣光復節', name: 'Retrocession Day' },
        { date: '2027-12-25', localName: '行憲紀念日', name: 'Constitution Day' },
    ],
};

export const SUPPORTED_HOLIDAY_COUNTRIES = [
    { code: 'TW', labelKey: 'vacay.countryTW', label: '🇹🇼 台灣 (自動更新＋離線保底)' },
    { code: 'JP', labelKey: 'vacay.countryJP', label: '🇯🇵 日本 (Nager.Date)' },
    { code: 'KR', labelKey: 'vacay.countryKR', label: '🇰🇷 韓國 (Nager.Date)' },
    { code: 'SG', labelKey: 'vacay.countrySG', label: '🇸🇬 新加坡 (Nager.Date)' },
    { code: 'US', labelKey: 'vacay.countryUS', label: '🇺🇸 美國 (Nager.Date)' },
];

const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const REMOTE_TIMEOUT_MS = 2500;

export function getDefaultVacayYear(now = new Date()) {
    return now.getFullYear();
}

export function getVacayYearRange(baseYear = getDefaultVacayYear()) {
    return {
        minYear: baseYear - 2,
        maxYear: baseYear + 3,
        quickYears: [baseYear - 1, baseYear, baseYear + 1],
    };
}

/**
 * 解析 ruyut/TaiwanCalendar 年度 JSON：
 * 僅擷取 isHoliday === true 且具備假日名稱 (description) 之國定假日／補假，排除一般週末與補班日。
 */
export function parseTaiwanCalendarJson(rawList, targetYear) {
    if (!Array.isArray(rawList)) return [];
    const prefix = `${targetYear}-`;
    const seen = new Set();
    const out = [];
    for (const item of rawList) {
        if (!item || item.isHoliday !== true) continue;
        const desc = String(item.description || '').trim();
        if (!desc || desc.includes('補行上班')) continue;
        const rawDate = String(item.date || '').replace(/[^0-9]/g, '');
        if (rawDate.length !== 8) continue;
        const isoDate = `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`;
        if (!isoDate.startsWith(prefix) || seen.has(isoDate)) continue;
        seen.add(isoDate);
        out.push({
            date: isoDate,
            localName: desc,
            name: desc,
            countryCode: 'TW',
            source: 'taiwan-calendar',
        });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
}

async function fetchJsonWithTimeout(url, timeoutMs = REMOTE_TIMEOUT_MS) {
    if (typeof fetch !== 'function') return null;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
        const res = await fetch(url, controller ? { signal: controller.signal } : undefined);
        if (!res || res.status === 204 || !res.ok) return null;
        return await res.json();
    } catch {
        return null;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

async function fetchTaiwanHolidaysFromRemote(year) {
    const urls = [
        `https://cdn.jsdelivr.net/gh/ruyut/TaiwanCalendar/data/${year}.json`,
        `https://raw.githubusercontent.com/ruyut/TaiwanCalendar/master/data/${year}.json`,
    ];
    for (const url of urls) {
        const data = await fetchJsonWithTimeout(url);
        const parsed = parseTaiwanCalendarJson(data, year);
        if (parsed.length > 0) return parsed;
    }
    return null;
}

function readHolidayCache(cacheKey) {
    try {
        if (typeof window === 'undefined' || !window.localStorage) return null;
        const cached = JSON.parse(window.localStorage.getItem(cacheKey) || 'null');
        if (cached && Array.isArray(cached.items) && Date.now() - cached.ts < CACHE_TTL_MS) {
            return cached.items;
        }
    } catch { /* ignore */ }
    return null;
}

function writeHolidayCache(cacheKey, items) {
    try {
        if (typeof window === 'undefined' || !window.localStorage) return;
        window.localStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), items }));
    } catch { /* ignore */ }
}

export async function fetchPublicHolidays(year, countryCode = 'TW', options = {}) {
    const y = Number(year) || getDefaultVacayYear();
    const cc = String(countryCode || 'TW').toUpperCase();
    const forceRefresh = Boolean(options?.forceRefresh);
    const cacheKey = `${STORAGE_KEYS.HOLIDAY_CACHE_PREFIX}${cc}_${y}`;

    if (!forceRefresh) {
        const cached = readHolidayCache(cacheKey);
        if (cached) return cached;
    }

    if (cc === 'TW') {
        const remoteTw = await fetchTaiwanHolidaysFromRemote(y);
        if (remoteTw && remoteTw.length > 0) {
            writeHolidayCache(cacheKey, remoteTw);
            return remoteTw;
        }
        return (BUILTIN_TW_HOLIDAYS[y] || []).map((h) => ({ ...h, countryCode: 'TW', source: 'builtin' }));
    }

    const data = await fetchJsonWithTimeout(`https://date.nager.at/api/v3/PublicHolidays/${y}/${cc}`);
    if (!data) return [];
    const items = (Array.isArray(data) ? data : []).map((h) => ({
        date: h.date,
        localName: h.localName || h.name,
        name: h.name,
        countryCode: cc,
        source: 'nager',
    }));
    if (items.length > 0) {
        writeHolidayCache(cacheKey, items);
    }
    return items;
}

function addDays(dateStr, delta) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + delta));
    return dt.toISOString().slice(0, 10);
}

function isWeekend(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    return dow === 0 || dow === 6;
}

/**
 * 計算年度「請 X 休 Y」連假拼假建議（找出請 1～4 天特休可拼出 ≥ 4 天連假的黃金檔期）
 */
export function computeBridgeSuggestions(year, holidays = []) {
    const holidaySet = new Set(holidays.map((h) => h.date));
    const holidayNameMap = new Map(holidays.map((h) => [h.date, h.localName || h.name]));
    const isOff = (d) => isWeekend(d) || holidaySet.has(d);

    const suggestions = [];
    const seenStarts = new Set();

    for (const h of holidays) {
        if (!h.date || !h.date.startsWith(`${year}-`)) continue;
        // 往前往後各延伸最多 4 天，找出包夾此假日的連續休假視窗
        let start = h.date;
        let end = h.date;
        while (isOff(addDays(start, -1))) start = addDays(start, -1);
        while (isOff(addDays(end, 1))) end = addDays(end, 1);

        // 嘗試往前橋接 1~2 個工作日或往後橋接 1~2 個工作日
        const candidates = [
            { extendStart: -2, extendEnd: 0 },
            { extendStart: 0, extendEnd: 2 },
            { extendStart: -1, extendEnd: 1 },
            { extendStart: 0, extendEnd: 0 },
        ];

        for (const c of candidates) {
            let s = addDays(start, c.extendStart);
            let e = addDays(end, c.extendEnd);
            while (isOff(addDays(s, -1))) s = addDays(s, -1);
            while (isOff(addDays(e, 1))) e = addDays(e, 1);

            let totalDays = 0;
            const leaveDates = [];
            let cur = s;
            while (cur <= e) {
                totalDays += 1;
                if (!isOff(cur)) leaveDates.push(cur);
                cur = addDays(cur, 1);
            }

            if (totalDays >= 4 && leaveDates.length <= 4 && !seenStarts.has(`${s}_${e}`)) {
                seenStarts.add(`${s}_${e}`);
                suggestions.push({
                    id: `br_${s}_${e}`,
                    holidayName: holidayNameMap.get(h.date) || h.localName,
                    startDate: s,
                    endDate: e,
                    totalDays,
                    leaveNeeded: leaveDates.length,
                    leaveDates,
                });
            }
        }
    }

    return suggestions
        .sort((a, b) => (b.totalDays - b.leaveNeeded) - (a.totalDays - a.leaveNeeded) || a.startDate.localeCompare(b.startDate))
        .slice(0, 8);
}
