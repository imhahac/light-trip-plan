/**
 * openingHoursService.js
 * v0.5.0 功能 #4：景點營業時間與公休日預警（零費用混合引擎）
 *
 * 紅隊審核強化：
 * - R-01：雙態相容既有 OSM 字串（placeSearchService / exploreNearbyService）與結構化物件
 * - R-09：支援 24/7 與跨夜營業（如 18:00-02:00）；無法確定解析的複雜規則僅顯示原文、不誤報
 */

import { parseTimeToMinutes, getWeekdayMeta } from '../../utils/dateHelpers';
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

const CACHE_KEY_PREFIX = 'treklite_osm_oh_v1:';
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
    let open = '';
    let close = '';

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

        // 偵測 "[days] HH:mm-HH:mm"
        const timeMatch = part.match(/(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/);
        if (!timeMatch) continue;

        const padHHmm = (t) => {
            const [h, m] = t.split(':');
            return `${String(Number(h) % 24).padStart(2, '0')}:${m}`;
        };

        if (!open) {
            open = padHHmm(timeMatch[1]);
            close = padHHmm(timeMatch[2]);
        }

        const prefix = part.slice(0, timeMatch.index).trim();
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

    return {
        open,
        close,
        closedDays: Array.from(closedDays).sort((a, b) => a - b),
        is24h: false,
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
        return {
            open: String(value.open || '').trim(),
            close: String(value.close || '').trim(),
            closedDays,
            is24h: Boolean(value.is24h),
            ...(value.rawOsm ? { rawOsm: String(value.rawOsm) } : {}),
        };
    }
    return null;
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

    const hoursText = oh.open && oh.close ? `${oh.open}–${oh.close}` : (oh.rawOsm || '');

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

    // 2. 檢查抵達時間與停留結束時間
    const openMin = parseTimeToMinutes(oh.open);
    const closeMin = parseTimeToMinutes(oh.close);
    const arrivalMin = parseTimeToMinutes(place?.time);
    if (openMin === null || closeMin === null || arrivalMin === null) {
        return null;
    }

    const dwellMin = Number.isFinite(Number(place?.durationMin)) && Number(place.durationMin) > 0
        ? Number(place.durationMin)
        : 0;

    // R-09：支援跨夜營業（closeMin < openMin，例 18:00-02:00）
    const isOvernight = closeMin < openMin;
    const effectiveClose = isOvernight ? closeMin + 1440 : closeMin;
    const effectiveArrival = isOvernight && arrivalMin < openMin ? arrivalMin + 1440 : arrivalMin;

    // 抵達時間落在營業區間外
    if (effectiveArrival < openMin || effectiveArrival >= effectiveClose) {
        return {
            status: 'OUTSIDE_HOURS',
            severity: 'error',
            hoursText,
            detail: `預計 ${place.time} 非營業時間 (${hoursText})`,
        };
    }

    // 距離打烊不足 30 分鐘，或停留時間跨過打烊時間
    const remainingMin = effectiveClose - effectiveArrival;
    if (remainingMin <= 30 || (dwellMin > 0 && effectiveArrival + dwellMin > effectiveClose)) {
        return {
            status: 'CLOSING_SOON',
            severity: 'warning',
            hoursText,
            detail: remainingMin <= 30
                ? `距打烊僅剩 ${remainingMin} 分 (${hoursText})`
                : `停留 ${dwellMin} 分將超過打烊時間 (${oh.close})`,
        };
    }

    return null;
}

/**
 * 免費查詢 OSM Overpass 半徑 120m 內最相近 POI 的 opening_hours 標籤
 * 具備 7 天 localStorage 快取與 3.5 秒逾時保護
 */
export async function fetchOsmOpeningHours(lat, lng, placeName = '') {
    const numLat = Number(lat);
    const numLng = Number(lng);
    if (!Number.isFinite(numLat) || !Number.isFinite(numLng)) return null;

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
