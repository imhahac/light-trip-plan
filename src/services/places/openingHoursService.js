/**
 * openingHoursService.js
 * v0.5.0 功能 #4：景點營業時間與公休日預警（零費用混合引擎）
 *
 * 紅隊審核強化：
 * - R-01：雙態相容既有 OSM 字串（placeSearchService / exploreNearbyService）與結構化物件
 * - R-09：支援 24/7 與跨夜營業（如 18:00-02:00）；無法確定解析的複雜規則僅顯示原文、不誤報
 */

import { parseTimeToMinutes, getWeekdayMeta } from '../../utils/dateHelpers';
import { parseValidCoordPair } from '../../utils/geoUtils';
import { isEffectivelyOffline } from '../sync/offlineModeService';

const OSM_DAY_MAP = {
    su: 0,
    mo: 1,
    tu: 2,
    we: 3,
    th: 4,
    fr: 5,
    sa: 6,
};

import { STORAGE_KEYS } from '../../constants/storageKeys';

const CACHE_KEY_PREFIX = STORAGE_KEYS.OSM_OPENING_HOURS_PREFIX;
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function expandDayRange(startIdx, endIdx) {
    const out = [];
    let cur = startIdx;
    for (let guard = 0; guard < 7; guard++) {
        out.push(cur);
        if (cur === endIdx) break;
        cur = (cur + 1) % 7;
    }
    return out;
}

/**
 * 解析常見 OSM opening_hours 字串為結構化格式
 * 支援：
 * - "24/7"
 * - "09:00-17:00"
 * - "Mo-Su 09:00-17:00"
 * - "Tu-Su 10:00-18:00; Mo off"
 * - "Mo-Sa 18:00-02:00" (跨夜)
 * 若語法過於複雜或無法確定，回傳 { open: '', close: '', closedDays: [], is24h: false, rawOsm }（絕不誤報）
 */
export function parseOsmOpeningHours(rawStr) {
    const raw = String(rawStr || '').trim();
    if (!raw) return null;

    if (/^24\s*\/\s*7$/i.test(raw)) {
        return { open: '00:00', close: '23:59', closedDays: [], is24h: true, rawOsm: raw };
    }

    const parts = raw.split(';').map((p) => p.trim()).filter(Boolean);
    const openDays = new Set();
    const closedDays = new Set();
    const ranges = [];
    let is24h = false;

    const padHHmm = (t) => {
        const [hStr, mStr] = t.split(':');
        const h = Number(hStr);
        if (h === 24 && mStr === '00') return '24:00';
        return `${String(h % 24).padStart(2, '0')}:${mStr}`;
    };

    for (const part of parts) {
        // 偵測 "Mo off" / "Mo,Tu off" / "Mo-Tu off"
        const offMatch = part.match(/^([A-Za-z,\-\s]+)\s+(off|closed)$/i);
        if (offMatch) {
            const tokens = offMatch[1].split(',').map((t) => t.trim()).filter(Boolean);
            for (const tok of tokens) {
                const range = tok.match(/^([A-Za-z]{2})\s*-\s*([A-Za-z]{2})$/);
                if (range) {
                    const s = OSM_DAY_MAP[range[1].toLowerCase()];
                    const e = OSM_DAY_MAP[range[2].toLowerCase()];
                    if (s !== undefined && e !== undefined) {
                        expandDayRange(s, e).forEach((d) => closedDays.add(d));
                    }
                } else {
                    const d = OSM_DAY_MAP[tok.toLowerCase()];
                    if (d !== undefined) closedDays.add(d);
                }
            }
            continue;
        }

        // 支援單日多時段（如日本餐廳午休 "Mo-Su 11:00-14:30, 17:30-22:00"）與 00:00-24:00
        const allMatches = Array.from(part.matchAll(/(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/g));
        if (allMatches.length === 0) continue;

        for (const m of allMatches) {
            const o = padHHmm(m[1]);
            const c = padHHmm(m[2]);
            if (o === '00:00' && c === '24:00') {
                is24h = true;
            }
            if (!ranges.some((r) => r.open === o && r.close === c)) {
                ranges.push({ open: o, close: c });
            }
        }

        const prefix = part.slice(0, allMatches[0].index).trim();
        if (!prefix) {
            for (let d = 0; d < 7; d++) openDays.add(d);
        } else {
            const tokens = prefix.split(',').map((t) => t.trim()).filter(Boolean);
            for (const tok of tokens) {
                const range = tok.match(/^([A-Za-z]{2})\s*-\s*([A-Za-z]{2})$/);
                if (range) {
                    const s = OSM_DAY_MAP[range[1].toLowerCase()];
                    const e = OSM_DAY_MAP[range[2].toLowerCase()];
                    if (s !== undefined && e !== undefined) {
                        expandDayRange(s, e).forEach((d) => openDays.add(d));
                    }
                } else {
                    const d = OSM_DAY_MAP[tok.toLowerCase()];
                    if (d !== undefined) openDays.add(d);
                }
            }
        }
    }

    // 若有明確指定開放星期（如 Tu-Su）但未額外寫 Mo off，推導未列出的星期為公休
    if (openDays.size > 0 && openDays.size < 7) {
        for (let d = 0; d < 7; d++) {
            if (!openDays.has(d)) closedDays.add(d);
        }
    }

    const firstRange = ranges[0] || { open: '', close: '' };
    return {
        open: firstRange.open,
        close: firstRange.close,
        ...(ranges.length > 1 ? { ranges } : {}),
        closedDays: Array.from(closedDays).sort((a, b) => a - b),
        is24h: is24h && closedDays.size === 0,
        rawOsm: raw,
    };
}

/**
 * R-01 雙態相容正規化：同時接受既有 OSM 字串與結構化物件
 */
export function normalizeOpeningHours(value) {
    if (!value) return null;
    if (typeof value === 'string') {
        return parseOsmOpeningHours(value);
    }
    if (typeof value === 'object') {
        const closedDays = Array.isArray(value.closedDays)
            ? Array.from(new Set(value.closedDays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))).sort((a, b) => a - b)
            : [];
        const open = String(value.open || '').trim();
        const close = String(value.close || '').trim();
        const ranges = Array.isArray(value.ranges)
            ? value.ranges.filter((r) => r && r.open && r.close)
            : undefined;
        const weekdayDescriptions = Array.isArray(value.weekdayDescriptions)
            ? value.weekdayDescriptions.map((s) => String(s || '').trim()).filter(Boolean)
            : undefined;
        return {
            open,
            close,
            ...(ranges && ranges.length > 0 ? { ranges } : {}),
            closedDays,
            is24h: Boolean(value.is24h || (open === '00:00' && close === '24:00' && closedDays.length === 0)),
            ...(value.rawOsm ? { rawOsm: String(value.rawOsm) } : {}),
            ...(weekdayDescriptions && weekdayDescriptions.length > 0 ? { weekdayDescriptions } : {}),
            ...(value.source ? { source: String(value.source) } : {}),
        };
    }
    return null;
}

function parseTimeAllow24(timeStr) {
    if (String(timeStr || '').trim() === '24:00') return 1440;
    return parseTimeToMinutes(timeStr);
}

/**
 * 純離線評估某景點在指定日期與預計時間是否觸發營業預警
 *
 * @param {object} place
 * @param {string} dateStr - YYYY-MM-DD
 * @returns {{ status: 'CLOSED_TODAY' | 'OUTSIDE_HOURS' | 'CLOSING_SOON', severity: 'error' | 'warning', hoursText: string, detail: string } | null}
 */
export function evaluateOpeningHours(place, dateStr) {
    const oh = normalizeOpeningHours(place?.openingHours);
    if (!oh) return null;
    if (oh.is24h) return null;

    const effectiveRanges = Array.isArray(oh.ranges) && oh.ranges.length > 0
        ? oh.ranges
        : (oh.open && oh.close ? [{ open: oh.open, close: oh.close }] : []);

    const hoursText = effectiveRanges.length > 0
        ? effectiveRanges.map((r) => `${r.open}–${r.close}`).join(', ')
        : (oh.rawOsm || '');

    // 1. 檢查公休日
    const weekdayMeta = dateStr ? getWeekdayMeta(dateStr, 'zh-TW') : null;
    if (weekdayMeta && oh.closedDays.includes(weekdayMeta.dayOfWeek)) {
        return {
            status: 'CLOSED_TODAY',
            severity: 'error',
            hoursText,
            detail: `週${weekdayMeta.label.replace(/[()]/g, '')}公休`,
        };
    }

    // 2. 檢查抵達時間與停留結束時間（支援多時段午休與跨夜營業）
    const arrivalMin = parseTimeToMinutes(place?.time);
    if (effectiveRanges.length === 0 || arrivalMin === null) {
        return null;
    }

    const dwellMin = Number.isFinite(Number(place?.durationMin)) && Number(place.durationMin) > 0
        ? Number(place.durationMin)
        : 0;

    let closingSoonCandidate = null;
    for (const r of effectiveRanges) {
        const openMin = parseTimeAllow24(r.open);
        const closeMin = parseTimeAllow24(r.close);
        if (openMin === null || closeMin === null) continue;
        if (openMin === 0 && closeMin === 1440) return null;

        const isOvernight = closeMin < openMin;
        const effectiveClose = isOvernight ? closeMin + 1440 : closeMin;
        const effectiveArrival = isOvernight && arrivalMin < openMin ? arrivalMin + 1440 : arrivalMin;

        if (effectiveArrival >= openMin && effectiveArrival < effectiveClose) {
            const remainingMin = effectiveClose - effectiveArrival;
            if (remainingMin <= 30 || (dwellMin > 0 && effectiveArrival + dwellMin > effectiveClose)) {
                closingSoonCandidate = {
                    status: 'CLOSING_SOON',
                    severity: 'warning',
                    hoursText,
                    detail: remainingMin <= 30
                        ? `距打烊僅剩 ${remainingMin} 分 (${r.open}–${r.close})`
                        : `停留 ${dwellMin} 分將超過打烊時間 (${r.close})`,
                };
            } else {
                // 落在任一營業時段內且時間充裕，直接判定正常營業
                return null;
            }
        }
    }

    if (closingSoonCandidate) return closingSoonCandidate;

    return {
        status: 'OUTSIDE_HOURS',
        severity: 'error',
        hoursText,
        detail: `預計 ${place.time} 非營業時間 (${hoursText})`,
    };
}

/**
 * 免費查詢 OSM Overpass 半徑 120m 內最相近 POI 的 opening_hours 標籤
 * 具備 7 天 localStorage 快取與 3.5 秒逾時保護
 */
export async function fetchOsmOpeningHours(lat, lng, placeName = '') {
    const coords = parseValidCoordPair(lat, lng);
    if (!coords) return null;
    const { lat: numLat, lng: numLng } = coords;

    const cacheKey = `${CACHE_KEY_PREFIX}${numLat.toFixed(4)},${numLng.toFixed(4)}`;
    try {
        if (typeof localStorage !== 'undefined') {
            const cachedRaw = localStorage.getItem(cacheKey);
            if (cachedRaw) {
                const cached = JSON.parse(cachedRaw);
                if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
                    return cached.data;
                }
            }
        }
    } catch {
        // ignore cache read error
    }

    if (isEffectivelyOffline()) return null;

    const query = `[out:json][timeout:3];(node["opening_hours"](around:120,${numLat.toFixed(5)},${numLng.toFixed(5)});way["opening_hours"](around:120,${numLat.toFixed(5)},${numLng.toFixed(5)}););out tags center 10;`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
        const res = await fetch('https://overpass-api.de/api/interpreter', {
            method: 'POST',
            body: query,
            signal: controller.signal,
        });
        if (!res.ok) return null;
        const data = await res.json();
        const elements = Array.isArray(data?.elements) ? data.elements : [];
        if (elements.length === 0) return null;

        const cleanName = String(placeName || '').trim().toLowerCase();
        // 優先找名稱最匹配的節點，否則取第一筆有 opening_hours 的鄰近 POI
        const best = elements.find((el) => {
            if (!cleanName) return false;
            const tags = el.tags || {};
            const names = [tags['name:zh'], tags.name, tags['name:en'], tags['name:ja']]
                .filter(Boolean)
                .map((n) => String(n).toLowerCase());
            return names.some((n) => n.includes(cleanName) || cleanName.includes(n));
        }) || elements[0];

        const rawOsm = best?.tags?.opening_hours;
        const parsed = parseOsmOpeningHours(rawOsm);
        try {
            if (typeof localStorage !== 'undefined' && parsed) {
                localStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), data: parsed }));
            }
        } catch {
            // ignore storage quota errors
        }
        return parsed;
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}
