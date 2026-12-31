/**
 * textItineraryParser.js
 * F07：一鍵貼上多日 AI／部落格文字行程 → 自動拆日、時間、停留時長與景點清單（純前端零成本降級／離線引擎）
 * 支援常見格式：
 * - Day 1 / D1 / 第一天 / 第 1 天 / 12/23 / 2026-12-23
 * - 09:30 淺草寺（停留 60 分鐘）
 * - 12:00 - 一蘭拉麵 / 14:30：晴空塔
 */

import { createStableId } from './id';

const DAY_HEADER_RE = /^(?:#{1,4}\s*|\*\*\s*)?(?:day\s*(\d{1,2})|d(\d{1,2})\b|第\s*(\d{1,2}|[一二三四五六七八九十]+)\s*天)(?:\s*[（(]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2})?\s*[)）]?)?[:：\s\-—–]*(.*)$/i;
const DATE_ONLY_HEADER_RE = /^(?:#{1,4}\s*|\*\*\s*)?(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2})(?:\s*[（(][一二三四五六七八九十日MonTueWedThuFriSatSun]+[)）])?[:：\s\-—–]*(.*)$/i;
const TIME_ITEM_RE = /^(?:[-*•·]|\d+[.)、])?\s*(\d{1,2}:\d{2})(?:\s*[-–~〜]\s*\d{1,2}:\d{2})?\s*[:：\-—–]?\s*(.+)$/;
const BULLET_ITEM_RE = /^(?:[-*•·]|\d+[.)、])\s+(.+)$/;
const DURATION_RE = /(?:停留|約|預計|大約)?\s*(\d{2,3})\s*(?:分鐘|分|mins?|minutes?)/i;

const CN_NUM_MAP = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

function parseDayNumber(raw) {
    if (!raw) return null;
    if (/^\d+$/.test(raw)) return Math.max(1, Number(raw));
    if (CN_NUM_MAP[raw]) return CN_NUM_MAP[raw];
    if (raw.startsWith('十') && raw.length === 2 && CN_NUM_MAP[raw[1]]) return 10 + CN_NUM_MAP[raw[1]];
    return null;
}

function cleanPlaceName(raw) {
    return String(raw || '')
        .replace(/\*\*/g, '')
        .replace(/^\s*[-–—:：]+\s*/, '')
        .replace(/[（(][^）)]*(?:分鐘|min)[^）)]*[)）]/gi, '')
        .trim()
        .slice(0, 120);
}

/**
 * 將任意多日行程文字拆解成結構化 days 陣列
 * @param {string} rawText
 * @returns {{ days: Array<{ dayIndex: number, date: string, theme: string, places: Array<object> }>, totalPlaces: number }}
 */
export function parseMultiDayTextItinerary(rawText) {
    const lines = String(rawText || '')
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);

    if (lines.length === 0) {
        return { days: [], totalPlaces: 0 };
    }

    const days = [];
    let currentDay = null;
    const seenDates = new Set();

    const ensureDay = (dayIdx, date = '', theme = '') => {
        let found = days.find((d) => d.dayIndex === dayIdx);
        if (!found) {
            found = {
                dayIndex: dayIdx,
                date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '',
                theme: String(theme || '').replace(/\*\*/g, '').trim().slice(0, 60),
                places: [],
            };
            days.push(found);
        } else if (!found.theme && theme) {
            found.theme = String(theme).replace(/\*\*/g, '').trim().slice(0, 60);
        }
        currentDay = found;
        return found;
    };

    for (const line of lines) {
        const dayMatch = line.match(DAY_HEADER_RE);
        if (dayMatch) {
            const num = parseDayNumber(dayMatch[1] || dayMatch[2] || dayMatch[3]);
            const idx = num ? num - 1 : days.length;
            const datePart = dayMatch[4] || '';
            const themePart = dayMatch[5] || '';
            ensureDay(idx, datePart, themePart);
            continue;
        }

        const dateMatch = line.match(DATE_ONLY_HEADER_RE);
        if (dateMatch && line.length < 60) {
            const dKey = dateMatch[1];
            const idx = seenDates.has(dKey) ? (currentDay?.dayIndex ?? days.length) : days.length;
            seenDates.add(dKey);
            ensureDay(idx, dKey, dateMatch[2] || '');
            continue;
        }

        const timeMatch = line.match(TIME_ITEM_RE);
        if (timeMatch) {
            const day = currentDay || ensureDay(0);
            const [hh, mm] = timeMatch[1].split(':');
            const normTime = `${String(hh).padStart(2, '0')}:${mm}`;
            const rawRest = timeMatch[2];
            const durMatch = rawRest.match(DURATION_RE);
            const durationMin = durMatch ? Math.min(480, Math.max(15, Number(durMatch[1]))) : 60;
            const name = cleanPlaceName(rawRest);
            if (name.length >= 2) {
                day.places.push({
                    id: createStableId('place_txt'),
                    name,
                    time: normTime,
                    durationMin,
                    notes: '',
                    address: '',
                    lat: null,
                    lng: null,
                    category: '',
                });
            }
            continue;
        }

        const bulletMatch = line.match(BULLET_ITEM_RE);
        if (bulletMatch && bulletMatch[1].length >= 2 && bulletMatch[1].length <= 120) {
            const day = currentDay || ensureDay(0);
            const rawRest = bulletMatch[1];
            const durMatch = rawRest.match(DURATION_RE);
            const durationMin = durMatch ? Math.min(480, Math.max(15, Number(durMatch[1]))) : 60;
            const name = cleanPlaceName(rawRest);
            if (name.length >= 2) {
                day.places.push({
                    id: createStableId('place_txt'),
                    name,
                    time: '',
                    durationMin,
                    notes: '',
                    address: '',
                    lat: null,
                    lng: null,
                    category: '',
                });
            }
        }
    }

    const sortedDays = days
        .filter((d) => d.places.length > 0)
        .sort((a, b) => a.dayIndex - b.dayIndex);
    const totalPlaces = sortedDays.reduce((sum, d) => sum + d.places.length, 0);
    return { days: sortedDays, totalPlaces };
}
