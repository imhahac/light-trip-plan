/**
 * tripHealthCheckService.js
 * F6：本地 0 成本行程健檢規則引擎
 * 規則涵蓋：
 * 1. 漏訂住宿夜（紅燈）
 * 2. 同日跨區折返 > 15 km（黃燈，自動排除不同成員分組）
 * 3. 時間倒流（紅燈）與轉場偏緊（黃燈，自動排除不同成員分組）
 * 4. 公休日／休館日衝突（黃燈，偵測中／日／英星期公休關鍵字）
 * 5. 逾期或晚於出發日的未完成待辦（紅／黃燈）
 */

import { normalizeMembers } from '../../utils/memberFilter';
import { parseOptionalDayIndex } from '@shared';

function haversineKm(lat1, lng1, lat2, lng2) {
    const toRad = (deg) => (deg * Math.PI) / 180;
    const R = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function hasValidCoords(place) {
    if (!place) return false;
    const rawLat = place.lat;
    const rawLng = place.lng;
    if (rawLat === null || rawLat === undefined || rawLat === '' || typeof rawLat === 'boolean') return false;
    if (rawLng === null || rawLng === undefined || rawLng === '' || typeof rawLng === 'boolean') return false;
    const lat = Number(rawLat);
    const lng = Number(rawLng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
    // 排除 Null Island (0, 0) 預設空座標
    if (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001) return false;
    return true;
}

const TRANSIT_CATEGORIES = new Set([
    'transport',
    'transit',
    'flight',
    'train',
    'bus',
    'subway',
    'ferry',
    'transfer',
    '交通',
]);

const TRANSIT_NAME_RE =
    /(?:特急|新幹線|東海道線|中央線|山手線|京葉線|總武線|快速列車|機場快線|利木津|高速巴士|夜行巴士|接駁車|廣域券|Wide\s*Pass|JR\s*Pass|Shinkansen|Limited\s*Express|\[去程\]|\[回程\]|去程|回程|→|->)/i;

function isTransitPlace(place) {
    if (!place) return false;
    const cat = String(place.category || '').trim().toLowerCase();
    const typ = String(place.type || '').trim().toLowerCase();
    if (TRANSIT_CATEGORIES.has(cat) || TRANSIT_CATEGORIES.has(typ)) return true;
    const name = String(place.name || '').trim();
    if (name && TRANSIT_NAME_RE.test(name)) return true;
    return false;
}

function parseTimeMin(timeStr) {
    const m = String(timeStr || '').trim().match(/^(\d{1,2}):(\d{2})(?:\s*[-~～]\s*\d{1,2}:\d{2})?$/);
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    return h * 60 + min;
}

function isDisjointMemberPair(a, b) {
    const ma = normalizeMembers(a?.members);
    const mb = normalizeMembers(b?.members);
    if (ma.length === 0 || mb.length === 0) return false;
    return !ma.some((m) => mb.includes(m));
}

function addDaysIso(isoDate, offsetDays) {
    const parts = String(isoDate || '').slice(0, 10).split('-').map(Number);
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
    const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + offsetDays));
    return d.toISOString().slice(0, 10);
}

function getWeekdayUtc(isoDate) {
    const parts = String(isoDate || '').slice(0, 10).split('-').map(Number);
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
    return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])).getUTCDay(); // 0=Sun..6=Sat
}

const CLOSED_DAY_PATTERNS = [
    { day: 0, re: /(?:週日|星期日|禮拜日|周日|日曜(?:日)?)\s*(?:公休|休館|休息|定休|不營業)|closed\s+(?:on\s+)?sun(?:days?)?\b/i },
    { day: 1, re: /(?:週一|星期一|禮拜一|周一|月曜(?:日)?)\s*(?:公休|休館|休息|定休|不營業)|closed\s+(?:on\s+)?mon(?:days?)?\b/i },
    { day: 2, re: /(?:週二|星期二|禮拜二|周二|火曜(?:日)?)\s*(?:公休|休館|休息|定休|不營業)|closed\s+(?:on\s+)?tue(?:sdays?)?\b/i },
    { day: 3, re: /(?:週三|星期三|禮拜三|周三|水曜(?:日)?)\s*(?:公休|休館|休息|定休|不營業)|closed\s+(?:on\s+)?wed(?:nesdays?)?\b/i },
    { day: 4, re: /(?:週四|星期四|禮拜四|周四|木曜(?:日)?)\s*(?:公休|休館|休息|定休|不營業)|closed\s+(?:on\s+)?thu(?:rsdays?)?\b/i },
    { day: 5, re: /(?:週五|星期五|禮拜五|周五|金曜(?:日)?)\s*(?:公休|休館|休息|定休|不營業)|closed\s+(?:on\s+)?fri(?:days?)?\b/i },
    { day: 6, re: /(?:週六|星期六|禮拜六|周六|土曜(?:日)?)\s*(?:公休|休館|休息|定休|不營業)|closed\s+(?:on\s+)?sat(?:urdays?)?\b/i },
];

const WEEKDAY_LABELS_ZH = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];
const ZH_DAY_CHAR_TO_NUM = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
const JA_DAY_CHAR_TO_NUM = { 日: 0, 月: 1, 火: 2, 水: 3, 木: 4, 金: 5, 土: 6 };

function detectClosedDayConflict(place, dateStr) {
    const weekday = getWeekdayUtc(dateStr);
    if (weekday === null) return null;
    const oh = place?.openingHours;
    let ohText = '';
    if (typeof oh === 'string') {
        ohText = oh;
    } else if (oh && typeof oh === 'object') {
        if (Array.isArray(oh.closedDays) && oh.closedDays.includes(weekday)) {
            return WEEKDAY_LABELS_ZH[weekday];
        }
        ohText = [
            oh.rawOsm,
            Array.isArray(oh.weekdayDescriptions) ? oh.weekdayDescriptions.join(' ') : '',
        ].filter(Boolean).join(' ');
    }
    const text = [ohText, place?.notes, place?.description]
        .filter(Boolean)
        .join(' ');
    if (!text) return null;

    // 1. 單日標準比對（中／日／英）
    const rule = CLOSED_DAY_PATTERNS.find((p) => p.day === weekday && p.re.test(text));
    if (rule) return WEEKDAY_LABELS_ZH[weekday];

    // 2. 中文複合列舉（例：「週一、二公休」「星期一與週二休館」）
    const zhCompound = text.match(/(?:每?)(?:週|星期|禮拜|周)([日天一二三四五六](?:[、,，・/與及和](?:週|星期|禮拜|周)?[日天一二三四五六])+)\s*(?:公休|休館|休息|定休|不營業)/g);
    if (zhCompound) {
        for (const seg of zhCompound) {
            for (const [ch, num] of Object.entries(ZH_DAY_CHAR_TO_NUM)) {
                if (num === weekday && seg.includes(ch)) return WEEKDAY_LABELS_ZH[weekday];
            }
        }
    }

    // 3. 日文複合列舉（例：「月・火定休」「月・火曜休館」）
    const jaCompound = text.match(/([日月火水木金土](?:[・、,/][日月火水木金土])+)(?:曜(?:日)?)?\s*(?:定休|休館|休業)/g);
    if (jaCompound) {
        for (const seg of jaCompound) {
            for (const [ch, num] of Object.entries(JA_DAY_CHAR_TO_NUM)) {
                if (num === weekday && seg.includes(ch)) return WEEKDAY_LABELS_ZH[weekday];
            }
        }
    }

    return null;
}

/**
 * 執行本地 0 成本行程健檢
 */
export function runTripHealthCheck({
    trip,
    dayPlans = [],
    places = [],
    hotels = [],
    reservations = [],
    todos = [],
    todayStr = new Date().toISOString().slice(0, 10),
} = {}) {
    const issues = [];
    if (!trip) {
        return { score: 100, redCount: 0, yellowCount: 0, issues };
    }

    // 1. 漏訂住宿夜檢查（startDate 至 endDate 前一晚）
    const startIso = String(trip.startDate || '').slice(0, 10);
    const endIso = String(trip.endDate || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(startIso) && /^\d{4}-\d{2}-\d{2}$/.test(endIso) && endIso > startIso) {
        const hotelRanges = [];
        (hotels || []).forEach((h) => {
            const ci = String(h.checkIn || h.checkInDate || '').slice(0, 10);
            const co = String(h.checkOut || h.checkOutDate || '').slice(0, 10);
            if (ci && co && co > ci) hotelRanges.push({ ci, co });
        });
        (reservations || []).forEach((r) => {
            const rt = String(r.type || '').toLowerCase();
            if (rt !== 'hotel' && rt !== 'accommodation') return;
            const ad = r.accommodationDetails || {};
            const ci = String(ad.checkInDate || r.checkInDate || r.startDate || '').slice(0, 10);
            const co = String(ad.checkOutDate || r.checkOutDate || r.endDate || '').slice(0, 10);
            if (ci && co && co > ci) hotelRanges.push({ ci, co });
        });

        const missingNights = [];
        for (let offset = 0; offset < 60; offset += 1) {
            const night = addDaysIso(startIso, offset);
            if (!night || night >= endIso) break;
            const covered = hotelRanges.some((rng) => night >= rng.ci && night < rng.co);
            if (!covered) missingNights.push(night);
        }

        if (missingNights.length > 0) {
            issues.push({
                id: 'missing_hotel_nights',
                severity: 'red',
                category: 'hotel',
                title: `尚有 ${missingNights.length} 晚未安排住宿`,
                detail: `缺住宿日期：${missingNights.slice(0, 5).join('、')}${missingNights.length > 5 ? '…' : ''}`,
                fixTarget: { tab: 'reservations' },
            });
        }
    }

    // 依 dayIndex 分組景點
    const dayDateByIndex = new Map();
    (dayPlans || []).forEach((dp, idx) => {
        const parsedIdx = parseOptionalDayIndex(dp?.dayIndex);
        const dIdx = parsedIdx !== null ? parsedIdx : idx;
        if (dp.date) dayDateByIndex.set(dIdx, String(dp.date).slice(0, 10));
    });

    const placesByDay = new Map();
    (places || []).forEach((p) => {
        const parsedIdx = parseOptionalDayIndex(p?.dayIndex);
        if (parsedIdx === null) return;
        if (!placesByDay.has(parsedIdx)) placesByDay.set(parsedIdx, []);
        placesByDay.get(parsedIdx).push(p);
    });

    const sortedDayIndices = Array.from(placesByDay.keys()).sort((a, b) => a - b);
    for (const dayIndex of sortedDayIndices) {
        const dayDate = dayDateByIndex.get(dayIndex) || (startIso ? addDaysIso(startIso, dayIndex) : null);
        const dayPlaces = placesByDay.get(dayIndex).slice().sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));

        for (let i = 0; i < dayPlaces.length; i += 1) {
            const cur = dayPlaces[i];

            // 4. 公休日／休館日衝突檢查
            if (dayDate) {
                const closedDayLabel = detectClosedDayConflict(cur, dayDate);
                if (closedDayLabel) {
                    issues.push({
                        id: `closed_${cur.id || `${dayIndex}_${i}`}`,
                        severity: 'yellow',
                        category: 'opening_hours',
                        dayIndex,
                        title: `Day ${dayIndex + 1}「${cur.name}」可能遇${closedDayLabel}公休`,
                        detail: `備註／營業時間含${closedDayLabel}公休資訊（排程日期 ${dayDate}）`,
                        fixTarget: { tab: 'planner', dayIndex, placeId: cur.id },
                    });
                }
            }

            if (i + 1 >= dayPlaces.length) continue;
            const next = dayPlaces[i + 1];

            // 不同成員分組（交集為空）不誤報距離折返或時間衝突
            if (isDisjointMemberPair(cur, next)) continue;

            // 2. 同日跨區折返 > 15 km（排除無效/空座標 (0,0) 與交通移動項目）
            const hasCoords = hasValidCoords(cur) && hasValidCoords(next);
            const distKm = hasCoords
                ? haversineKm(Number(cur.lat), Number(cur.lng), Number(next.lat), Number(next.lng))
                : null;

            if (distKm !== null && distKm > 15 && !isTransitPlace(cur) && !isTransitPlace(next)) {
                issues.push({
                    id: `zigzag_${dayIndex}_${i}`,
                    severity: 'yellow',
                    category: 'distance',
                    dayIndex,
                    title: `Day ${dayIndex + 1} 跨區長距離移動（約 ${distKm.toFixed(1)} km）`,
                    detail: `「${cur.name}」→「${next.name}」直線距離超過 15 公里，建議確認動線或改排同區景點`,
                    fixTarget: { tab: 'planner', dayIndex, placeId: next.id },
                });
            }

            // 3. 時間倒流與轉場偏緊（支援 22:00+ → 00:00~03:00 跨午夜行程不誤報）
            const curMin = parseTimeMin(cur.time);
            const nextMin = parseTimeMin(next.time);
            if (curMin !== null && nextMin !== null) {
                const isMidnightWrap = curMin >= 22 * 60 && nextMin <= 3 * 60;
                const gapMin = isMidnightWrap ? nextMin + 24 * 60 - curMin : nextMin - curMin;
                if (gapMin < 0) {
                    issues.push({
                        id: `time_inv_${dayIndex}_${i}`,
                        severity: 'red',
                        category: 'time',
                        dayIndex,
                        title: `Day ${dayIndex + 1} 時間倒流`,
                        detail: `「${cur.name}」(${cur.time}) 晚於下一站「${next.name}」(${next.time})`,
                        fixTarget: { tab: 'planner', dayIndex, placeId: next.id },
                    });
                } else {
                    const dwellMin = Number(cur.durationMin) > 0 ? Number(cur.durationMin) : 0;
                    const minTransit = distKm !== null && distKm > 2 ? 15 : 0;
                    if (dwellMin + minTransit > 0 && gapMin < dwellMin + minTransit) {
                        issues.push({
                            id: `time_tight_${dayIndex}_${i}`,
                            severity: 'yellow',
                            category: 'time',
                            dayIndex,
                            title: `Day ${dayIndex + 1} 轉場時間偏緊`,
                            detail: `「${cur.name}」(${cur.time}，停留 ${dwellMin} 分) →「${next.name}」(${next.time}) 間隔僅 ${gapMin} 分`,
                            fixTarget: { tab: 'planner', dayIndex, placeId: next.id },
                        });
                    }
                }
            }
        }
    }

    // 5. 未完成待辦逾期／晚於出發日
    (todos || []).forEach((todo, idx) => {
        if (!todo || todo.completed || todo.isDone) return;
        const due = String(todo.dueDate || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return;
        if (due < todayStr) {
            issues.push({
                id: `todo_overdue_${todo.id || idx}`,
                severity: 'red',
                category: 'todo',
                title: `行前待辦已逾期：${todo.title}`,
                detail: `截止日 ${due}（已超過今日 ${todayStr}）`,
                fixTarget: { tab: 'packing' },
            });
        } else if (startIso && due > startIso) {
            issues.push({
                id: `todo_after_start_${todo.id || idx}`,
                severity: 'yellow',
                category: 'todo',
                title: `待辦截止日晚於出發日：${todo.title}`,
                detail: `截止日 ${due} 晚於旅程出發日 ${startIso}`,
                fixTarget: { tab: 'packing' },
            });
        }
    });

    // 嚴重度優先排序：紅燈置頂，黃燈接續（維持同級內既有天數順序）
    issues.sort((a, b) => {
        const ra = a.severity === 'red' ? 0 : 1;
        const rb = b.severity === 'red' ? 0 : 1;
        return ra - rb;
    });

    const redCount = issues.filter((i) => i.severity === 'red').length;
    const yellowCount = issues.filter((i) => i.severity === 'yellow').length;
    const score = Math.max(0, 100 - redCount * 15 - yellowCount * 6);

    return {
        score,
        redCount,
        yellowCount,
        issues,
    };
}

/**
 * 產生給 AI 助手的結構化健檢修正提問（僅在使用者點擊「詢問 AI 修正建議」時使用）
 */
export function buildHealthCheckAiPrompt(trip, report) {
    const list = (report?.issues || [])
        .slice(0, 8)
        .map((it, idx) => `${idx + 1}. [${it.severity === 'red' ? '嚴重' : '提醒'}] ${it.title}（${it.detail}）`)
        .join('\n');
    return `請幫我檢查「${trip?.title || '目前行程'}」以下健檢問題，並提出具體可執行的調整建議：\n${list}`;
}
