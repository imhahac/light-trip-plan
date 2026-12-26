/**
 * transitousService.js
 * Door-to-door public transport itineraries via free Transitous (MOTIS v1) API,
 * with automatic fallback to Google Maps transit directions when coverage is unavailable.
 */

import { logger } from '../../utils/logger';
import { isEffectivelyOffline } from '../sync/offlineModeService';
import { isValidCoordPair } from '../../utils/geoUtils';

const TRANSITOUS_API = 'https://api.transitous.org/api/v1/plan';
const TIMEOUT_MS = 8000;

export function isValidRouteCoord(place) {
    return isValidCoordPair(place);
}

/**
 * 清除景點名稱／地址開頭的裝飾性 Emoji 與前綴標籤（如「已取消：」「午餐：」「[去程]」），
 * 提升 Google Routes / Google Maps 純文字地點解析成功率。
 */
export function cleanPlaceQueryText(raw) {
    let text = String(raw || '').trim();
    if (!text) return '';
    // 反覆移除前導符號/emoji、方括號標籤與餐點/取消前綴
    for (let i = 0; i < 4; i++) {
        const next = text
            .replace(/^[\p{Extended_Pictographic}\p{Emoji_Presentation}\u200d\ufe0f\s]+/u, '')
            .replace(/^\[(去程|回程|交通|移動|轉乘|已取消|取消)\]\s*/i, '')
            .replace(/^(已取消|取消|早餐|午餐|晚餐|點心|下午茶|宵夜|景點|住宿|飯店)\s*[:：]\s*/i, '')
            .trim();
        if (next === text) break;
        text = next;
    }
    return text;
}

/**
 * 判斷景點是否為已取消狀態
 */
export function isCancelledPlace(place) {
    if (!place) return false;
    if (String(place.status || '').toLowerCase() === 'cancelled') return true;
    const name = String(place.name || '').trim();
    return /^(已取消|取消|\[已取消\]|cancelled\b)/i.test(name);
}

/**
 * 判斷是否為「無座標的純交通接駁備註卡」（如「[去程] 橫濱→熱海 JR 東海道線」），避免拆碎相鄰真實景點的轉乘查詢
 */
export function isNonStopTransportNote(place) {
    if (!place || isValidRouteCoord(place)) return false;
    if (String(place.category || '').toLowerCase() === 'transport') return true;
    const name = String(place.name || '').trim();
    return /^\[(去程|回程|交通|移動|轉乘)\]/.test(name);
}

/**
 * 計算大眾運輸查詢用 ISO 出發時間：
 * - 若有提供景點 HH:mm 則採用該時間，否則預設 09:00（避免半夜操作查到跨夜等待班次）
 * - requireFuture=true（供 Google Routes 使用）：若組合日期時間已過期，自動順延至今天或明天相同時刻
 * - requireFuture=false（供 Transitous 使用）：若日期早於昨天，自動順延至明天相同時刻以查詢有效 GTFS 班表
 */
export function resolvePlannedDepartureIso(dayDate, timeStr, { requireFuture = false, nowMs = Date.now() } = {}) {
    const tMatch = String(timeStr || '').trim().match(/^(\d{1,2}):(\d{2})/);
    const hh = tMatch ? String(Math.min(23, Math.max(0, Number(tMatch[1])))).padStart(2, '0') : '09';
    const mm = tMatch ? String(Math.min(59, Math.max(0, Number(tMatch[2])))).padStart(2, '0') : '00';
    const hhmm = `${hh}:${mm}`;

    const nowDate = new Date(nowMs);
    const localTodayStr = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, '0')}-${String(nowDate.getDate()).padStart(2, '0')}`;
    const dMatch = String(dayDate || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    const baseDate = dMatch ? `${dMatch[1]}-${dMatch[2]}-${dMatch[3]}` : localTodayStr;

    let cand = new Date(`${baseDate}T${hhmm}:00`);
    if (Number.isNaN(cand.getTime())) return null;

    if (requireFuture) {
        if (cand.getTime() <= nowMs + 60_000) {
            cand = new Date(`${localTodayStr}T${hhmm}:00`);
            if (cand.getTime() <= nowMs + 60_000) {
                cand.setDate(cand.getDate() + 1);
            }
        }
    } else if (cand.getTime() < nowMs - 24 * 60 * 60 * 1000) {
        cand = new Date(`${localTodayStr}T${hhmm}:00`);
        cand.setDate(cand.getDate() + 1);
    }

    return Number.isNaN(cand.getTime()) ? null : cand.toISOString();
}

function formatGoogleEndpoint(place) {
    if (!place) return '';
    if (isValidRouteCoord(place)) {
        return `${Number(place.lat)},${Number(place.lng)}`;
    }
    return encodeURIComponent(cleanPlaceQueryText(place.address || place.name || ''));
}

export function getGoogleMapsTransitUrl(from, to) {
    const origin = formatGoogleEndpoint(from);
    const destination = formatGoogleEndpoint(to);
    if (!origin || !destination) return null;
    return `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${destination}&travelmode=transit`;
}

/**
 * Query Transitous public transit routing between two coordinates.
 * @param {{ lat: number, lng: number, name?: string }} from
 * @param {{ lat: number, lng: number, name?: string }} to
 * @param {string} [departureIso] ISO-8601 datetime string (defaults to now)
 */
export async function queryPublicTransitRoute(from, to, departureIso = null) {
    const fallbackUrl = getGoogleMapsTransitUrl(from, to);
    if (!isValidRouteCoord(from) || !isValidRouteCoord(to)) {
        return { ok: false, itineraries: [], fallbackUrl, error: '無效的起訖座標' };
    }
    if (isEffectivelyOffline()) {
        return { ok: false, itineraries: [], fallbackUrl, error: '目前為離線模式，無法查詢即時大眾運輸' };
    }

    const params = new URLSearchParams({
        fromPlace: `${Number(from.lat)},${Number(from.lng)}`,
        toPlace: `${Number(to.lat)},${Number(to.lng)}`,
        numItineraries: '3',
    });
    if (departureIso) {
        params.set('time', departureIso);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

    try {
        const res = await fetch(`${TRANSITOUS_API}?${params.toString()}`, {
            signal: controller.signal,
            headers: { Accept: 'application/json' },
        });
        if (!res.ok) {
            return { ok: false, itineraries: [], fallbackUrl, error: `Transitous HTTP ${res.status}` };
        }
        const data = await res.json();
        const rawList = Array.isArray(data.itineraries) ? data.itineraries : [];

        const mapped = rawList.map((it) => ({
            durationMin: Math.max(1, Math.round((it.duration || 0) / 60)),
            transfers: it.transfers ?? 0,
            startTime: it.startTime || null,
            endTime: it.endTime || null,
            legs: (it.legs || []).map((leg) => ({
                mode: leg.mode || 'WALK',
                routeShortName: leg.routeShortName || leg.headsign || '',
                fromName: leg.from?.name || '',
                toName: leg.to?.name || '',
                durationMin: Math.max(1, Math.round((leg.duration || 0) / 60)),
            })),
        }));
        const sorted = mapped.sort((a, b) => a.durationMin - b.durationMin);
        const filtered = (sorted.length > 1 && sorted[0].durationMin < 120)
            ? sorted.filter((it, idx) => idx === 0 || !(it.durationMin > sorted[0].durationMin * 3 && it.durationMin > sorted[0].durationMin + 90))
            : sorted;
        const itineraries = filtered.slice(0, 3);

        return {
            ok: itineraries.length > 0,
            itineraries,
            fallbackUrl,
            source: 'transitous',
        };
    } catch (err) {
        logger.warn('Transitous transit query failed, using Google Maps fallback:', err);
        return {
            ok: false,
            itineraries: [],
            fallbackUrl,
            error: err?.name === 'AbortError' ? '大眾運輸查詢逾時' : err?.message || '查詢失敗',
        };
    } finally {
        clearTimeout(timer);
    }
}
