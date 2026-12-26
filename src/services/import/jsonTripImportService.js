/**
 * jsonTripImportService.js
 * 統一一次性 JSON 匯入／匯出服務：
 * - 支援純機票陣列、舊版 reverse-tickets.json（tickets / hotels / activities / tripLabels / tripBudgets / tripOverrides）
 * - 支援完整 TREK 旅程 JSON（trip / days / dayPlans / places / reservations / expenses / packingItems / todos）
 * - 支援上述兩者合併為單一 JSON 一次性匯入，並支援合併 (merge) 或覆寫 (replace) 模式
 */

import {
    tripRepo,
    dayPlanRepo,
    placeItemRepo,
    reservationRepo,
    expenseRepo,
    packingRepo,
    todoRepo,
    journalRepo,
    collabItemRepo,
    settlementLogRepo,
    backupRepo,
    exportAllIndexedDBData,
} from '../db';
import { assembleTripDays } from '../trips/tripExportAssembler';
import { insertPlaceByTime } from '../../utils/placeTimeSort';
import { FALLBACK_RATES_TO_TWD } from '../costs/currencyService';
import { splitEqual } from '../costs/splitCalculator';

const IMPORT_DECIMAL_CURRENCIES = new Set(['USD', 'EUR', 'GBP', 'SGD', 'AUD', 'CAD', 'HKD', 'CNY', 'THB']);

function resolveImportExchangeRate(rawRate, fromCurrency, toCurrency = 'TWD', rateSource = '') {
    const from = String(fromCurrency || toCurrency || 'TWD').toUpperCase();
    const to = String(toCurrency || 'TWD').toUpperCase();
    if (from === to) return 1;
    const fromToTwd = FALLBACK_RATES_TO_TWD[from] || 1;
    const toToTwd = FALLBACK_RATES_TO_TWD[to] || 1;
    const fallback = fromToTwd / toToTwd;
    const num = Number(rawRate);
    if (Number.isFinite(num) && num > 0) {
        const isDefaultOneOnForeign = Math.abs(num - 1) < 0.0001
            && rateSource !== 'custom'
            && Math.abs(fallback - 1) > 0.15;
        return isDefaultOneOnForeign ? fallback : num;
    }
    return fallback;
}

function resolveImportPriceTwd(raw, rawAmount, currency) {
    const num = Number(rawAmount) || 0;
    const cur = String(currency || 'TWD').toUpperCase();
    const rate = resolveImportExchangeRate(raw.exchangeRate, cur, 'TWD', raw.rateSource);
    const explicitTwd = raw.priceTWD !== undefined && raw.priceTWD !== null && raw.priceTWD !== ''
        ? Number(raw.priceTWD)
        : NaN;
    if (Number.isFinite(explicitTwd) && explicitTwd > 0) {
        const fallback = FALLBACK_RATES_TO_TWD[cur] || 1;
        const isCorrupted1To1 = cur !== 'TWD'
            && num > 0
            && Math.abs(explicitTwd - num) < 0.01
            && (!Number(raw.exchangeRate) || Math.abs(Number(raw.exchangeRate) - 1) < 0.0001)
            && raw.rateSource !== 'custom'
            && Math.abs(fallback - 1) > 0.15;
        return { exchangeRate: rate, priceTWD: isCorrupted1To1 ? Math.round(num * rate) : explicitTwd };
    }
    return { exchangeRate: rate, priceTWD: Math.round(num * rate) };
}

const makeId = (prefix, idx = 0) =>
    `${prefix}_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`;

/**
 * 去除可能由 AI 對話複製而來的 Markdown ```json ... ``` 圍欄
 */
function stripCodeFences(rawText) {
    const trimmed = String(rawText || '').trim();
    const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    return fenceMatch ? fenceMatch[1].trim() : trimmed;
}

function toFiniteNumber(val) {
    if (val === null || val === undefined || val === '') return null;
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
}

function toDateOnly(val) {
    if (!val || typeof val !== 'string') return '';
    return val.trim().slice(0, 10);
}

function calcDayDiff(baseDateStr, targetDateStr) {
    const base = toDateOnly(baseDateStr);
    const target = toDateOnly(targetDateStr);
    if (!base || !target) return null;
    const d1 = new Date(`${base}T00:00:00Z`);
    const d2 = new Date(`${target}T00:00:00Z`);
    if (Number.isNaN(d1.getTime()) || Number.isNaN(d2.getTime())) return null;
    return Math.round((d2 - d1) / 86400000);
}

function resolveDayIndex(item, tripStartDate, fallbackIdx = 0) {
    // 若明確帶有日曆日期 (date / sourceDate) 且可相對 tripStartDate 算出有效非負天數，優先以日曆日期為準，
    // 防止跨裝置暫時日期偏移時殘留的過期 dayIndex（如 68..79）覆蓋真實日期
    const explicitDate = toDateOnly(item?.date || item?.sourceDate || '');
    if (explicitDate && tripStartDate) {
        const diff = calcDayDiff(tripStartDate, explicitDate);
        if (diff !== null && diff >= 0) return diff;
    }
    if (Number.isInteger(item?.dayIndex) && item.dayIndex >= 0) {
        return item.dayIndex;
    }
    if (item?.dayIndex !== undefined && item?.dayIndex !== null && item?.dayIndex !== '') {
        const parsed = Number(item.dayIndex);
        if (Number.isInteger(parsed) && parsed >= 0) return parsed;
    }
    const oneBased = item?.day ?? item?.dayNumber;
    if (oneBased !== undefined && oneBased !== null && oneBased !== '') {
        const parsed = Number(oneBased);
        if (Number.isInteger(parsed) && parsed >= 1) return parsed - 1;
    }
    return fallbackIdx;
}

function normalizeTicket(raw, idx) {
    if (!raw || typeof raw !== 'object') return null;
    const price = Number(raw.price ?? raw.priceTotal ?? 0) || 0;
    const currency = raw.currency || 'TWD';
    const { exchangeRate, priceTWD } = resolveImportPriceTwd(raw, price, currency);

    return {
        ...raw,
        id: String(raw.id || makeId('ticket', idx)),
        type: ['normal', 'reverse', 'oneway'].includes(raw.type) ? raw.type : 'normal',
        airline: raw.airline || '',
        currency,
        exchangeRate,
        price,
        priceTWD,
        departRegion: raw.departRegion || raw.from || '',
        returnRegion: raw.returnRegion || raw.to || '',
        outboundDate: toDateOnly(raw.outboundDate || raw.date || ''),
        outboundTime: raw.outboundTime || '',
        outboundArrivalDate: toDateOnly(raw.outboundArrivalDate || raw.outboundDate || ''),
        outboundArrivalTime: raw.outboundArrivalTime || '',
        outboundFlightNo: String(raw.outboundFlightNo || raw.flightNo || '').toUpperCase(),
        inboundDate: toDateOnly(raw.inboundDate || ''),
        inboundTime: raw.inboundTime || '',
        inboundArrivalDate: toDateOnly(raw.inboundArrivalDate || raw.inboundDate || ''),
        inboundArrivalTime: raw.inboundArrivalTime || '',
        inboundFlightNo: String(raw.inboundFlightNo || '').toUpperCase(),
        isPaid: Boolean(raw.isPaid),
        ...(Array.isArray(raw.members) && raw.members.length > 0 ? { members: raw.members.map((m) => String(m).trim()).filter(Boolean) } : {}),
    };
}

function normalizeHotel(raw, idx) {
    if (!raw || typeof raw !== 'object') return null;
    const priceTotal = Number(raw.priceTotal ?? raw.price ?? 0) || 0;
    const currency = raw.currency || 'TWD';
    const { exchangeRate, priceTWD } = resolveImportPriceTwd(raw, priceTotal, currency);
    const lat = toFiniteNumber(raw.lat);
    const lng = toFiniteNumber(raw.lng);

    return {
        ...raw,
        id: String(raw.id || makeId('hotel', idx)),
        name: raw.name || raw.title || '未命名飯店',
        address: raw.address || '',
        checkIn: toDateOnly(raw.checkIn || raw.checkInDate || ''),
        checkOut: toDateOnly(raw.checkOut || raw.checkOutDate || ''),
        currency,
        exchangeRate,
        priceTotal,
        priceTWD,
        confirmationNo: raw.confirmationNo || raw.confirmationCode || '',
        notes: raw.notes || '',
        isPaid: Boolean(raw.isPaid),
        ...(lat !== null ? { lat } : {}),
        ...(lng !== null ? { lng } : {}),
    };
}

function normalizeActivity(raw, idx) {
    if (!raw || typeof raw !== 'object') return null;
    const price = Number(raw.price ?? raw.cost ?? 0) || 0;
    const currency = raw.currency || 'TWD';
    const { exchangeRate, priceTWD } = resolveImportPriceTwd(raw, price, currency);
    const lat = toFiniteNumber(raw.lat);
    const lng = toFiniteNumber(raw.lng);

    return {
        ...raw,
        id: String(raw.id || makeId('activity', idx)),
        title: raw.title || raw.name || '未命名活動',
        category: raw.category || 'attraction',
        startDate: toDateOnly(raw.startDate || raw.date || ''),
        endDate: toDateOnly(raw.endDate || ''),
        time: raw.time || '',
        location: raw.location || raw.address || '',
        currency,
        exchangeRate,
        price,
        priceTWD,
        notes: raw.notes || '',
        isPaid: Boolean(raw.isPaid),
        ...(lat !== null ? { lat } : {}),
        ...(lng !== null ? { lng } : {}),
    };
}

function normalizePlace(raw, dayIndex, orderIndex, idx) {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || raw.title || '').trim();
    if (!name) return null;
    const lat = toFiniteNumber(raw.lat ?? raw.latitude);
    const lng = toFiniteNumber(raw.lng ?? raw.lon ?? raw.longitude);

    return {
        ...raw,
        id: String(raw.id || makeId('place', idx)),
        dayIndex,
        name,
        lat,
        lng,
        address: raw.address || raw.location || '',
        notes: raw.notes || raw.desc || raw.description || '',
        time: raw.time || raw.startTime || '',
        category: raw.category || '',
        isLocked: Boolean(raw.isLocked),
        ...(Array.isArray(raw.members) && raw.members.length > 0 ? { members: raw.members.map((m) => String(m).trim()).filter(Boolean) } : {}),
        orderIndex: Number.isInteger(raw.orderIndex) ? raw.orderIndex : orderIndex,
        createdAt: raw.createdAt || Date.now(),
    };
}

function normalizeReservation(raw, idx, defaultCurrency = 'TWD') {
    if (!raw || typeof raw !== 'object') return null;
    return {
        ...raw,
        id: String(raw.id || makeId('res', idx)),
        type: raw.type || 'other',
        status: raw.status || 'confirmed',
        title: raw.title || raw.name || '預訂項目',
        confirmationCode: raw.confirmationCode || raw.confirmationNo || '',
        cost: Number(raw.cost ?? raw.price ?? 0) || 0,
        currency: raw.currency || defaultCurrency,
        startDate: raw.startDate || '',
        endDate: raw.endDate || '',
        notes: raw.notes || '',
        travellers: Array.isArray(raw.travellers) ? raw.travellers : [],
        createdAt: raw.createdAt || Date.now(),
        updatedAt: Date.now(),
    };
}

function normalizeExpense(raw, idx, defaultCurrency = 'TWD') {
    if (!raw || typeof raw !== 'object') return null;
    const amount = Number(raw.amount ?? raw.price ?? 0) || 0;
    const currency = String(raw.currency || defaultCurrency).toUpperCase();
    const baseCurrency = String(raw.baseCurrency || defaultCurrency).toUpperCase();
    const rateToTripBase = resolveImportExchangeRate(
        raw.rateToTripBase ?? raw.exchangeRate,
        currency,
        baseCurrency,
        raw.rateSource
    );
    const isDecimal = IMPORT_DECIMAL_CURRENCIES.has(baseCurrency);
    const scale = isDecimal ? 100 : 1;
    const roundBase = (val) => (isDecimal ? Math.round(val * 100) / 100 : Math.round(val));

    const explicitBase = raw.baseAmount !== undefined && raw.baseAmount !== null && raw.baseAmount !== ''
        ? Number(raw.baseAmount)
        : NaN;
    const fallbackRate = currency === baseCurrency
        ? 1
        : (FALLBACK_RATES_TO_TWD[currency] || 1) / (FALLBACK_RATES_TO_TWD[baseCurrency] || 1);
    const isCorrupted1To1 = Number.isFinite(explicitBase)
        && explicitBase > 0
        && currency !== baseCurrency
        && amount > 0
        && Math.abs(explicitBase - amount) < 0.01
        && (!Number(raw.rateToTripBase ?? raw.exchangeRate) || Math.abs(Number(raw.rateToTripBase ?? raw.exchangeRate) - 1) < 0.0001)
        && raw.rateSource !== 'custom'
        && Math.abs(fallbackRate - 1) > 0.15;
    const baseAmount = (Number.isFinite(explicitBase) && !isCorrupted1To1)
        ? roundBase(explicitBase)
        : roundBase(amount * rateToTripBase);

    const paidBy = raw.paidBy || '我';
    const participants = Array.isArray(raw.participants) && raw.participants.filter(Boolean).length > 0
        ? raw.participants.filter(Boolean)
        : [paidBy];
    const hasShares = raw.shares && typeof raw.shares === 'object' && Object.keys(raw.shares).length > 0;
    let shares = raw.shares;
    if (!hasShares) {
        const rawShares = splitEqual(Math.round(baseAmount * scale), participants);
        shares = {};
        Object.entries(rawShares).forEach(([member, val]) => {
            shares[member] = scale === 1 ? val : val / scale;
        });
    } else if (isCorrupted1To1) {
        const oldSum = Object.values(raw.shares).reduce((s, v) => s + (Number(v) || 0), 0);
        if (Math.abs(oldSum - amount) < 1 && Math.abs(oldSum - baseAmount) > 1) {
            const rawShares = splitEqual(Math.round(baseAmount * scale), participants);
            shares = {};
            Object.entries(rawShares).forEach(([member, val]) => {
                shares[member] = scale === 1 ? val : val / scale;
            });
        }
    }

    return {
        ...raw,
        id: String(raw.id || makeId('exp', idx)),
        title: raw.title || raw.name || '未命名支出',
        category: raw.category || 'other',
        amount,
        currency,
        rateToTripBase,
        baseCurrency,
        baseAmount,
        date: toDateOnly(raw.date || ''),
        paidBy,
        participants,
        shares,
        splitType: raw.splitType || 'equal',
        settled: Boolean(raw.settled),
        createdAt: raw.createdAt || Date.now(),
    };
}

function normalizePackingItem(raw, idx) {
    if (!raw || typeof raw !== 'object') return null;
    const itemName = String(raw.itemName || raw.name || raw.title || '').trim();
    if (!itemName) return null;
    return {
        ...raw,
        id: String(raw.id || makeId('pack', idx)),
        category: raw.category || 'essential',
        itemName,
        notes: raw.notes || '',
        isPacked: Boolean(raw.isPacked ?? raw.packed),
        assignee: raw.assignee || '全體',
        visibilityTier: raw.visibilityTier || 'all',
        weightGrams: Number(raw.weightGrams ?? raw.weight ?? 0) || 0,
        createdAt: raw.createdAt || Date.now(),
    };
}

function normalizeTodo(raw, idx) {
    if (!raw || typeof raw !== 'object') return null;
    const title = String(raw.title || raw.name || '').trim();
    if (!title) return null;
    return {
        ...raw,
        id: String(raw.id || makeId('todo', idx)),
        title,
        priority: ['high', 'medium', 'low'].includes(raw.priority) ? raw.priority : 'medium',
        dueDate: toDateOnly(raw.dueDate || ''),
        assignee: raw.assignee || '我',
        completed: Boolean(raw.completed ?? raw.done ?? raw.isDone),
        createdAt: raw.createdAt || Date.now(),
    };
}

/**
 * 解析並標準化使用者上傳或貼上的 JSON 字串
 * @param {string} rawText
 * @param {{ activeTrip?: Object }} [options]
 */
export function parseUnifiedJsonInput(rawText, options = {}) {
    const cleaned = stripCodeFences(rawText);
    if (!cleaned) {
        throw new Error('JSON 內容為空，請上傳檔案或貼上 JSON 文字');
    }

    let data;
    try {
        data = JSON.parse(cleaned);
    } catch (err) {
        throw new Error(`JSON 語法解析失敗：${err.message}`);
    }

    if (!data || typeof data !== 'object') {
        throw new Error('JSON 根節點必須為物件 ({ ... }) 或機票陣列 ([ ... ])');
    }

    // 向下相容：純機票陣列
    if (Array.isArray(data)) {
        const tickets = data.map(normalizeTicket).filter(Boolean);
        if (tickets.length === 0) {
            throw new Error('陣列中未找到有效的機票資料');
        }
        return {
            normalized: {
                trip: null,
                dayPlans: [],
                places: [],
                reservations: [],
                expenses: [],
                packingItems: [],
                todos: [],
                tickets,
                hotels: null,
                activities: null,
                tripLabels: null,
                tripBudgets: null,
                tripOverrides: null,
            },
            summary: {
                hasTripMeta: false,
                tripTitle: '',
                daysCount: 0,
                placesCount: 0,
                reservationsCount: 0,
                expensesCount: 0,
                packingCount: 0,
                todosCount: 0,
                ticketsCount: tickets.length,
                hotelsCount: 0,
                activitiesCount: 0,
                hasTripScopedData: false,
                hasGlobalBookingData: true,
                totalItems: tickets.length,
            },
        };
    }

    const hasTicketsKey = Array.isArray(data.tickets);
    const hasHotelsKey = Array.isArray(data.hotels);
    const hasActivitiesKey = Array.isArray(data.activities);
    const hasPlacesKey = Array.isArray(data.places);
    const hasDayPlansKey = Array.isArray(data.dayPlans) || Array.isArray(data.days);
    const hasReservationsKey = Array.isArray(data.reservations);
    const hasExpensesKey = Array.isArray(data.expenses);
    const hasPackingKey = Array.isArray(data.packingItems) || Array.isArray(data.packing);
    const hasTodosKey = Array.isArray(data.todos);
    const hasCollabKey = Array.isArray(data.collabItems);
    const hasJournalsKey = Array.isArray(data.journalEntries) || Array.isArray(data.journals);
    const hasSettlementLogsKey = Array.isArray(data.settlementLogs);
    const hasLabelsKey = data.tripLabels && typeof data.tripLabels === 'object' && !Array.isArray(data.tripLabels);
    const hasBudgetsKey = data.tripBudgets && typeof data.tripBudgets === 'object' && !Array.isArray(data.tripBudgets);
    const hasOverridesKey = data.tripOverrides && typeof data.tripOverrides === 'object' && !Array.isArray(data.tripOverrides);

    const tickets = hasTicketsKey ? data.tickets.map(normalizeTicket).filter(Boolean) : null;
    const hotels = hasHotelsKey ? data.hotels.map(normalizeHotel).filter(Boolean) : null;
    const activities = hasActivitiesKey ? data.activities.map(normalizeActivity).filter(Boolean) : null;
    const tripLabels = hasLabelsKey ? data.tripLabels : null;
    const tripBudgets = hasBudgetsKey ? data.tripBudgets : null;
    const tripOverrides = hasOverridesKey ? data.tripOverrides : null;

    const activeStartDate = options.activeTrip?.startDate || '';

    // 分層推導旅程真實起訖日：
    // Priority 1：行程專屬 days / dayPlans 的明確日期（最準確，不受多趟機票/飯店污染）
    // Priority 2：行程專屬 activities / reservations 日期
    // Priority 3：僅當上述皆無日期時，才回退至全域 tickets / hotels（相容舊版純機票 JSON）
    const inferredTripMeta = (() => {
        const dayPlanDates = [];
        [...(Array.isArray(data.days) ? data.days : []), ...(Array.isArray(data.dayPlans) ? data.dayPlans : [])].forEach((d) => {
            const ds = toDateOnly(d?.date || '');
            if (ds) dayPlanDates.push(ds);
        });

        const activityDates = [];
        (activities || []).forEach((a) => {
            if (a.startDate) activityDates.push(a.startDate);
            if (a.endDate) activityDates.push(a.endDate);
        });
        (Array.isArray(data.reservations) ? data.reservations : []).forEach((r) => {
            const sd = toDateOnly(r?.startDate || r?.checkInDate || r?.accommodationDetails?.checkInDate || '');
            const ed = toDateOnly(r?.endDate || r?.checkOutDate || r?.accommodationDetails?.checkOutDate || '');
            if (sd) activityDates.push(sd);
            if (ed) activityDates.push(ed);
        });

        const globalBookingDates = [];
        (tickets || []).forEach((t) => {
            if (t.outboundDate) globalBookingDates.push(t.outboundDate);
            if (t.outboundArrivalDate) globalBookingDates.push(t.outboundArrivalDate);
            if (t.inboundDate) globalBookingDates.push(t.inboundDate);
            if (t.inboundArrivalDate) globalBookingDates.push(t.inboundArrivalDate);
        });
        (hotels || []).forEach((h) => {
            if (h.checkIn) globalBookingDates.push(h.checkIn);
            if (h.checkOut) globalBookingDates.push(h.checkOut);
        });

        let pickedDates = [];
        if (dayPlanDates.length > 0) {
            pickedDates = dayPlanDates;
        } else if (activityDates.length > 0) {
            const sortedActs = activityDates.filter(Boolean).sort();
            const actMin = sortedActs[0];
            const actMax = sortedActs[sortedActs.length - 1];
            pickedDates = [...sortedActs];
            // 僅納入與本趟活動日期區間有重疊的機票起訖日（排除其他月份的歷史／未來趟次）
            (tickets || []).forEach((t) => {
                const tStart = t.outboundDate || t.outboundArrivalDate || '';
                const tEnd = t.inboundArrivalDate || t.inboundDate || tStart;
                if (!tStart || !tEnd) return;
                const span = calcDayDiff(tStart, tEnd);
                if (span !== null && span >= 0 && span <= 45 && tStart <= actMax && tEnd >= actMin) {
                    pickedDates.push(tStart, tEnd);
                }
            });
        } else {
            pickedDates = globalBookingDates;
        }
        const validDates = pickedDates.filter(Boolean).sort();

        const labelValues = tripLabels
            ? Object.values(tripLabels).map((v) => String(v || '').trim()).filter(Boolean)
            : [];
        const budgetValues = tripBudgets
            ? Object.values(tripBudgets).map((v) => Number(v) || 0).filter((v) => v > 0)
            : [];

        if (validDates.length === 0 && labelValues.length === 0 && budgetValues.length === 0) {
            return null;
        }

        let fallbackTitle = labelValues[0] || '';
        if (!fallbackTitle && tickets && tickets.length > 0) {
            const firstT = tickets[0];
            const fromCode = (firstT.departRegion || '').split(' ')[0];
            const toCode = (firstT.returnRegion || '').split(' ')[0];
            if (fromCode && toCode) {
                fallbackTitle = `${fromCode} → ${toCode} 旅程`;
            }
        }

        return {
            title: fallbackTitle,
            startDate: validDates[0] || activeStartDate,
            endDate: validDates[validDates.length - 1] || validDates[0] || options.activeTrip?.endDate || activeStartDate,
            baseCurrency: options.activeTrip?.baseCurrency || 'TWD',
            budget: budgetValues[0] || 0,
            destination: options.activeTrip?.destination || '',
            status: 'planning',
            isInferred: true,
        };
    })();

    const rawTripStart = data.trip && typeof data.trip === 'object' ? toDateOnly(data.trip.startDate || '') : '';
    const rawTripEnd = data.trip && typeof data.trip === 'object' ? toDateOnly(data.trip.endDate || '') : '';
    const rawTripIsCollapsed = !rawTripStart || !rawTripEnd || rawTripStart === rawTripEnd;
    const inferredIsMultiDay = Boolean(
        inferredTripMeta?.startDate && inferredTripMeta?.endDate && inferredTripMeta.endDate > inferredTripMeta.startDate
    );
    // 若雲端 data.trip 的日期為空或退化成單日 (startDate === endDate，例如 2026-12-08 ~ 2026-12-08)，
    // 但實際機票/飯店/活動跨越多天 (如 2026-12-23 ~ 2027-01-03)，強制以真實多日範圍自癒
    const shouldHealCollapsedTrip = rawTripIsCollapsed && inferredIsMultiDay;
    const hasExplicitStart = Boolean(rawTripStart && !shouldHealCollapsedTrip);
    const hasExplicitEnd = Boolean(rawTripEnd && !shouldHealCollapsedTrip);
    const tripMeta = data.trip && typeof data.trip === 'object'
        ? {
            title: String(data.trip.title || '').trim() || inferredTripMeta?.title || '',
            startDate: (shouldHealCollapsedTrip ? inferredTripMeta.startDate : (rawTripStart || inferredTripMeta?.startDate)) || '',
            endDate: (shouldHealCollapsedTrip ? inferredTripMeta.endDate : (rawTripEnd || inferredTripMeta?.endDate)) || '',
            baseCurrency: data.trip.baseCurrency || inferredTripMeta?.baseCurrency || 'TWD',
            budget: Number(data.trip.budget) || inferredTripMeta?.budget || 0,
            destination: data.trip.destination || inferredTripMeta?.destination || '',
            status: data.trip.status || 'planning',
            ...(!hasExplicitStart && !hasExplicitEnd ? { datesInferred: true } : {}),
            ...(Array.isArray(data.trip.members) ? { members: data.trip.members.map((m) => String(m).trim()).filter(Boolean) } : {}),
            ...(Array.isArray(data.trip.memberProfiles) ? { memberProfiles: data.trip.memberProfiles } : {}),
            ...(Array.isArray(data.trip.transitPasses) ? { transitPasses: data.trip.transitPasses } : {}),
        }
        : inferredTripMeta;

    const baseStartDate = tripMeta?.startDate || activeStartDate;
    const baseCurrency = tripMeta?.baseCurrency || options.activeTrip?.baseCurrency || 'TWD';

    // 解析 days / dayPlans / places
    const dayPlansMap = new Map();
    const places = [];
    const perDayCounter = new Map();

    const nextOrderForDay = (dayIdx) => {
        const current = perDayCounter.get(dayIdx) || 0;
        perDayCounter.set(dayIdx, current + 1);
        return current;
    };

    const rawDaySources = [
        ...(Array.isArray(data.days) ? data.days : []),
        ...(Array.isArray(data.dayPlans) ? data.dayPlans : []),
    ];

    const hasTopLevelPlaces = Array.isArray(data.places) && data.places.length > 0;
    const useTopLevelPlacesAsSsot = hasTopLevelPlaces && Number(data.schemaVersion || 0) >= 2;

    rawDaySources.forEach((rawDay, idx) => {
        if (!rawDay || typeof rawDay !== 'object') return;
        const dayIndex = resolveDayIndex(rawDay, baseStartDate, idx);
        const existing = dayPlansMap.get(dayIndex) || { dayIndex, date: '', theme: '', notes: '' };
        dayPlansMap.set(dayIndex, {
            ...existing,
            dayIndex,
            date: toDateOnly(rawDay.date) || existing.date,
            theme: rawDay.theme ?? rawDay.title ?? existing.theme,
            notes: rawDay.notes ?? existing.notes,
        });

        // 若為 schemaVersion >= 2（雲端 D1 同步／完整匯出）且頂層已有獨立 places 陣列，以頂層 places 為唯一真相，避免舊 days[].places 快照遮蔽或復活已刪景點
        const rawDayDate = toDateOnly(rawDay.date || '');
        if (!useTopLevelPlacesAsSsot && Array.isArray(rawDay.places)) {
            rawDay.places.forEach((rawPlace, pIdx) => {
                const orderIdx = nextOrderForDay(dayIndex);
                const enrichedRaw = rawDayDate && rawPlace && typeof rawPlace === 'object' && !rawPlace.sourceDate && !rawPlace.date
                    ? { ...rawPlace, sourceDate: rawDayDate }
                    : rawPlace;
                const normalized = normalizePlace(enrichedRaw, dayIndex, orderIdx, places.length + pIdx);
                if (normalized) places.push(normalized);
            });
        }
    });

    if (Array.isArray(data.places)) {
        data.places.forEach((rawPlace, idx) => {
            if (!rawPlace || typeof rawPlace !== 'object') return;
            const dayIndex = resolveDayIndex(rawPlace, baseStartDate, 0);
            const orderIdx = nextOrderForDay(dayIndex);
            const normalized = normalizePlace(rawPlace, dayIndex, orderIdx, places.length + idx);
            if (normalized) places.push(normalized);
        });
    }

    // 連動同步 activities ➔ places：
    // 1) 若既有 days/places 已存在對應的 place_<act.id> 或 activityId 卡片（例如 MCP 僅更新 activities），原地套用最新 title/time/notes/location
    // 2) 若該日尚無任何顯式 places，則自動將活動轉為每日排程景點
    if (Array.isArray(activities) && activities.length > 0 && baseStartDate) {
        const tripEndStr = tripMeta?.endDate || options.activeTrip?.endDate || '';
        const tripSpanDays = baseStartDate && tripEndStr
            ? Math.max(1, (calcDayDiff(baseStartDate, tripEndStr) ?? 0) + 1)
            : 0;
        const daysWithExplicitPlaces = new Set(places.map((p) => p.dayIndex));
        const linkedPlaceIdxByActId = new Map();
        const orphanedPlaceIdxByName = new Map();
        places.forEach((p, idx) => {
            if (p.activityId) {
                linkedPlaceIdxByActId.set(String(p.activityId), idx);
            } else if (typeof p.id === 'string' && p.id.startsWith('place_')) {
                linkedPlaceIdxByActId.set(p.id.slice('place_'.length), idx);
            }
            if (tripSpanDays > 0 && (p.dayIndex < 0 || p.dayIndex >= tripSpanDays)) {
                const normName = String(p.name || '').trim().toLowerCase();
                if (normName && !orphanedPlaceIdxByName.has(normName)) {
                    orphanedPlaceIdxByName.set(normName, idx);
                }
            }
        });

        const sortedActs = [...activities].sort((a, b) =>
            (a.startDate || '').localeCompare(b.startDate || '') ||
            (a.time || '').localeCompare(b.time || '')
        );
        sortedActs.forEach((act, idx) => {
            const normActTitle = String(act.title || '').trim().toLowerCase();
            const linkedIdx = linkedPlaceIdxByActId.get(String(act.id))
                ?? (normActTitle ? orphanedPlaceIdxByName.get(normActTitle) : undefined);
            if (linkedIdx !== undefined) {
                const existingPlace = places[linkedIdx];
                const nextDayIdx = act.startDate
                    ? resolveDayIndex({ date: act.startDate }, baseStartDate, existingPlace.dayIndex)
                    : existingPlace.dayIndex;
                places[linkedIdx] = {
                    ...existingPlace,
                    activityId: act.id,
                    ...(act.startDate ? { sourceDate: act.startDate } : {}),
                    dayIndex: nextDayIdx,
                    name: act.title || existingPlace.name,
                    time: act.time || existingPlace.time,
                    notes: act.notes || existingPlace.notes,
                    address: act.location || existingPlace.address,
                    category: act.category || existingPlace.category,
                };
                return;
            }
            if (!act.startDate) return;
            const dayIndex = resolveDayIndex({ date: act.startDate }, baseStartDate, 0);
            const isWithinTripSpan = tripSpanDays <= 0 || (dayIndex >= 0 && dayIndex < tripSpanDays);
            const isMcpCreated = String(act.id || '').startsWith('act_mcp_');
            const shouldBackfillCloudAct = useTopLevelPlacesAsSsot && isWithinTripSpan;
            if (daysWithExplicitPlaces.has(dayIndex) && !isMcpCreated && !shouldBackfillCloudAct) return;
            if ((isMcpCreated || shouldBackfillCloudAct) && normActTitle && places.some((p) => p.dayIndex === dayIndex && String(p.name || '').trim().toLowerCase() === normActTitle)) {
                return;
            }
            const orderIdx = nextOrderForDay(dayIndex);
            const normalized = normalizePlace(
                {
                    id: `place_${act.id}`,
                    activityId: act.id,
                    sourceDate: act.startDate,
                    name: act.title,
                    lat: act.lat,
                    lng: act.lng,
                    address: act.location,
                    notes: act.notes,
                    time: act.time,
                    category: act.category,
                    orderIndex: orderIdx,
                },
                dayIndex,
                orderIdx,
                places.length + idx
            );
            if (normalized) places.push(normalized);
        });
    }

    const dayPlans = Array.from(dayPlansMap.values()).sort((a, b) => a.dayIndex - b.dayIndex);

    const reservations = Array.isArray(data.reservations)
        ? data.reservations.map((r, i) => normalizeReservation(r, i, baseCurrency)).filter(Boolean)
        : [];
    const expenses = Array.isArray(data.expenses)
        ? data.expenses.map((e, i) => normalizeExpense(e, i, baseCurrency)).filter(Boolean)
        : [];
    const packingItems = Array.isArray(data.packingItems)
        ? data.packingItems.map(normalizePackingItem).filter(Boolean)
        : [];
    const todos = Array.isArray(data.todos)
        ? data.todos.map(normalizeTodo).filter(Boolean)
        : [];
    const rawCollab = Array.isArray(data.collabItems)
        ? data.collabItems
        : (Array.isArray(data.collab) ? data.collab : []);
    const collabItems = rawCollab
        .filter((item) => item && typeof item === 'object' && (item.title || item.detail || item.content || item.url))
        .map((item, idx) => {
            const detail = String(item.detail || item.url || item.content || '').trim();
            return {
                ...item,
                id: item.id || makeId('collab', idx),
                kind: item.kind || 'note',
                title: String(item.title || detail || '').trim(),
                detail,
                content: String(item.content || detail || '').trim(),
                url: String(item.url || (item.kind === 'link' ? detail : '') || '').trim(),
                author: String(item.author || '').trim(),
                votes: Number.isFinite(Number(item.votes)) ? Number(item.votes) : 0,
                createdAt: item.createdAt || Date.now(),
            };
        });
    const rawJournals = Array.isArray(data.journalEntries)
        ? data.journalEntries
        : (Array.isArray(data.journals) ? data.journals : []);
    const journalEntries = rawJournals
        .filter((item) => item && typeof item === 'object' && (
            item.title
            || item.bodyMarkdown
            || item.content
            || (Array.isArray(item.photos) && item.photos.length > 0)
        ))
        .map((item, idx) => {
            const text = String(item.bodyMarkdown ?? item.content ?? '').trim();
            return {
                ...item,
                id: item.id || makeId('jrn', idx),
                title: String(item.title || '').trim(),
                bodyMarkdown: text,
                content: text,
                date: toDateOnly(item.date || '') || '',
                createdAt: item.createdAt || Date.now(),
            };
        });
    const settlementLogs = Array.isArray(data.settlementLogs)
        ? data.settlementLogs
            .filter((item) => item && typeof item === 'object' && (item.from || item.to || Number(item.amount) > 0))
            .map((item, idx) => ({
                ...item,
                id: item.id || makeId('settle', idx),
                from: String(item.from || '').trim(),
                to: String(item.to || '').trim(),
                amount: Number(item.amount) || 0,
                currency: item.currency || baseCurrency,
                settledAt: item.settledAt || item.createdAt || Date.now(),
            }))
        : [];

    const hasTripMeta = Boolean(tripMeta && (tripMeta.title || tripMeta.startDate || tripMeta.endDate));
    const hasTripScopedData = Boolean(
        hasTripMeta
        || dayPlans.length > 0
        || places.length > 0
        || reservations.length > 0
        || expenses.length > 0
        || packingItems.length > 0
        || todos.length > 0
        || collabItems.length > 0
        || journalEntries.length > 0
        || settlementLogs.length > 0
    );
    const hasGlobalBookingData = Boolean(
        (tickets && tickets.length > 0)
        || (hotels && hotels.length > 0)
        || (activities && activities.length > 0)
        || hasLabelsKey
        || hasBudgetsKey
        || hasOverridesKey
    );

    const totalItems =
        places.length
        + reservations.length
        + expenses.length
        + packingItems.length
        + todos.length
        + collabItems.length
        + journalEntries.length
        + settlementLogs.length
        + (tickets?.length || 0)
        + (hotels?.length || 0)
        + (activities?.length || 0);

    if (totalItems === 0 && !hasTripMeta && dayPlans.length === 0 && !hasGlobalBookingData) {
        throw new Error(
            '無法識別的 JSON 結構：請至少包含 trip、days、places、reservations、expenses、packingItems、todos、collabItems、journalEntries、settlementLogs、tickets、hotels 或 activities 其中一項'
        );
    }

    return {
        normalized: {
            trip: tripMeta,
            dayPlans,
            places,
            reservations,
            expenses,
            packingItems,
            todos,
            collabItems,
            journalEntries,
            settlementLogs,
            tickets,
            hotels,
            activities,
            tripLabels,
            tripBudgets,
            tripOverrides,
        },
        explicitKeys: {
            dayPlans: hasDayPlansKey,
            places: hasPlacesKey,
            reservations: hasReservationsKey,
            expenses: hasExpensesKey,
            packingItems: hasPackingKey,
            todos: hasTodosKey,
            collabItems: hasCollabKey,
            journalEntries: hasJournalsKey,
            settlementLogs: hasSettlementLogsKey,
        },
        summary: {
            hasTripMeta,
            tripTitle: tripMeta?.title || '',
            daysCount: dayPlans.length,
            placesCount: places.length,
            reservationsCount: reservations.length,
            expensesCount: expenses.length,
            packingCount: packingItems.length,
            todosCount: todos.length,
            collabCount: collabItems.length,
            journalsCount: journalEntries.length,
            settlementLogsCount: settlementLogs.length,
            ticketsCount: tickets?.length || 0,
            hotelsCount: hotels?.length || 0,
            activitiesCount: activities?.length || 0,
            hasTripScopedData,
            hasGlobalBookingData,
            totalItems,
        },
    };
}

function mergeArrayById(existing = [], incoming = []) {
    const safeExisting = Array.isArray(existing) ? existing : [];
    const map = new Map();
    safeExisting.forEach((item) => {
        if (item && item.id) map.set(item.id, item);
    });
    incoming.forEach((item) => {
        if (item && item.id) map.set(item.id, item);
    });
    return Array.from(map.values());
}

/**
 * 執行一次性 JSON 匯入（同時寫入 IndexedDB 與 DataContext）
 */
export async function executeUnifiedJsonImport({
    parsed,
    activeTrip = null,
    mode = 'merge', // 'merge' | 'replace'
    tripTarget = 'current', // 'current' | 'new'
    dataSetters = {},
    repos = {
        tripRepo,
        dayPlanRepo,
        placeItemRepo,
        reservationRepo,
        expenseRepo,
        packingRepo,
        todoRepo,
        journalRepo,
        collabItemRepo,
        settlementLogRepo,
    },
}) {
    const { normalized, summary } = parsed;
    let targetTripId = activeTrip?.id || null;

    // 1. 處理旅程本體 (IndexedDB: trips)
    let resolvedTripStartDate = activeTrip?.startDate || normalized.trip?.startDate || '';
    if (summary.hasTripScopedData) {
        const shouldCreateNewTrip = tripTarget === 'new' || !targetTripId;
        if (shouldCreateNewTrip) {
            const today = new Date().toISOString().slice(0, 10);
            const newId = makeId('trip');
            const newTrip = {
                id: newId,
                title: normalized.trip?.title || '匯入旅程',
                startDate: normalized.trip?.startDate || today,
                endDate: normalized.trip?.endDate || normalized.trip?.startDate || today,
                baseCurrency: normalized.trip?.baseCurrency || 'TWD',
                budget: normalized.trip?.budget || 0,
                destination: normalized.trip?.destination || '',
                status: normalized.trip?.status || 'planning',
                ...(Array.isArray(normalized.trip?.members) ? { members: normalized.trip.members } : {}),
                ...(Array.isArray(normalized.trip?.memberProfiles) ? { memberProfiles: normalized.trip.memberProfiles } : {}),
                ...(Array.isArray(normalized.trip?.transitPasses) ? { transitPasses: normalized.trip.transitPasses } : {}),
                createdAt: Date.now(),
                updatedAt: Date.now(),
            };
            await repos.tripRepo.save(newTrip);
            targetTripId = newId;
            resolvedTripStartDate = newTrip.startDate;
        } else if (normalized.trip && activeTrip) {
            const shouldUpdateTitle = mode === 'replace' || !normalized.trip.isInferred || !activeTrip.title || activeTrip.title === '新旅程';
            const datesWereInferred = Boolean(normalized.trip.isInferred || normalized.trip.datesInferred);
            const activeSpan = calcDayDiff(activeTrip.startDate, activeTrip.endDate);
            const incomingSpan = calcDayDiff(normalized.trip.startDate, normalized.trip.endDate);
            const activeIsAbnormal = !activeTrip.startDate || !activeTrip.endDate || activeTrip.startDate === activeTrip.endDate || (activeSpan !== null && activeSpan > 60);
            const incomingIsNormalMultiDay = Boolean(
                incomingSpan !== null && incomingSpan >= 1 && incomingSpan <= 60
            );
            // 單筆 PATCH 推導出的單日日期不可覆蓋既有正常多日行程；但若既有行程退化成 1 天或異常跨逾 60 天（多趟機票污染），自動自癒
            const shouldUpdateDates = mode === 'replace' || !datesWereInferred || (activeIsAbnormal && incomingIsNormalMultiDay);
            const nextTrip = {
                ...activeTrip,
                ...(shouldUpdateTitle && normalized.trip.title ? { title: normalized.trip.title } : {}),
                ...(shouldUpdateDates && normalized.trip.startDate ? { startDate: normalized.trip.startDate } : {}),
                ...(shouldUpdateDates && normalized.trip.endDate ? { endDate: normalized.trip.endDate } : {}),
                ...(normalized.trip.baseCurrency ? { baseCurrency: normalized.trip.baseCurrency } : {}),
                ...(normalized.trip.budget ? { budget: normalized.trip.budget } : {}),
                ...(normalized.trip.destination ? { destination: normalized.trip.destination } : {}),
                ...(Array.isArray(normalized.trip.members) ? { members: normalized.trip.members } : {}),
                ...(Array.isArray(normalized.trip.memberProfiles) ? { memberProfiles: normalized.trip.memberProfiles } : {}),
                ...(Array.isArray(normalized.trip.transitPasses) ? { transitPasses: normalized.trip.transitPasses } : {}),
                updatedAt: Date.now(),
            };
            await repos.tripRepo.save(nextTrip);
            resolvedTripStartDate = nextTrip.startDate || resolvedTripStartDate;
        }

        // 預先抓取舊 placeItems（供 replace 保留座標/Plan B/維基富化，以及 merge 智慧比對 activityId / 同日同名）
        const priorPlaces = targetTripId && tripTarget !== 'new'
            ? await repos.placeItemRepo.getByTrip(targetTripId).catch(() => [])
            : [];

        const findMatchingPlace = (incomingPlace, pool) => {
            if (!Array.isArray(pool) || pool.length === 0) return null;
            const byId = pool.find((e) => e.id === incomingPlace.id);
            if (byId) return byId;
            if (incomingPlace.activityId) {
                const byActId = pool.find(
                    (e) => e.activityId === incomingPlace.activityId || e.id === `place_${incomingPlace.activityId}`
                );
                if (byActId) return byActId;
            }
            const normName = String(incomingPlace.name || '').trim().toLowerCase();
            if (normName) {
                return pool.find(
                    (e) =>
                        (e.dayIndex ?? 0) === (incomingPlace.dayIndex ?? 0) &&
                        String(e.name || '').trim().toLowerCase() === normName
                ) || null;
            }
            return null;
        };

        const mergePlaceFields = (existing, incoming, keepExistingId = true) => {
            if (!existing) return incoming;
            const hasIncomingLat = Number.isFinite(Number(incoming.lat)) && incoming.lat !== null;
            const hasIncomingLng = Number.isFinite(Number(incoming.lng)) && incoming.lng !== null;
            return {
                ...existing,
                ...incoming,
                id: keepExistingId ? existing.id : incoming.id,
                tripId: targetTripId,
                lat: hasIncomingLat ? incoming.lat : (existing.lat ?? null),
                lng: hasIncomingLng ? incoming.lng : (existing.lng ?? null),
                address: incoming.address || existing.address || '',
                notes: incoming.notes || existing.notes || '',
                time: incoming.time || existing.time || '',
                durationMin: incoming.durationMin ?? existing.durationMin ?? null,
                openingHours: incoming.openingHours ?? existing.openingHours ?? null,
                alternatives:
                    Array.isArray(incoming.alternatives) && incoming.alternatives.length > 0
                        ? incoming.alternatives
                        : (existing.alternatives || []),
                linkedReservationIds:
                    Array.isArray(incoming.linkedReservationIds) && incoming.linkedReservationIds.length > 0
                        ? incoming.linkedReservationIds
                        : (existing.linkedReservationIds || []),
                linkedMediaIds:
                    Array.isArray(incoming.linkedMediaIds) && incoming.linkedMediaIds.length > 0
                        ? incoming.linkedMediaIds
                        : (existing.linkedMediaIds || []),
                legTransitSummary: incoming.legTransitSummary || existing.legTransitSummary || null,
                googlePlaceId: incoming.googlePlaceId || existing.googlePlaceId || undefined,
                googleMapsUri: incoming.googleMapsUri || existing.googleMapsUri || undefined,
                enrichment: incoming.enrichment || existing.enrichment || null,
                customPhotoUrl: incoming.customPhotoUrl || existing.customPhotoUrl || null,
                rating: incoming.rating || existing.rating || 0,
                isLocked: incoming.isLocked || existing.isLocked || false,
                orderIndex: existing.orderIndex,
            };
        };

        // 若為覆寫模式，先於 IndexedDB BACKUPS 建立自動還原快照，再清除目標旅程既有且本次 JSON 有帶入的子集合
        if (mode === 'replace' && targetTripId && tripTarget === 'current') {
            try {
                const snapshot = await exportAllIndexedDBData();
                await backupRepo.createBackup(`Pre-replace auto backup (${targetTripId})`, snapshot);
            } catch {
                // 備份失敗不阻斷匯入，但盡力保留還原點
            }
            const explicitKeys = parsed?.explicitKeys || {};
            if (normalized.dayPlans.length > 0 || explicitKeys.dayPlans) {
                const oldPlans = await repos.dayPlanRepo.getByTrip(targetTripId);
                await Promise.all(oldPlans.map((p) => repos.dayPlanRepo.delete(p.id)));
            }
            if ((normalized.places.length > 0 || explicitKeys.places) && priorPlaces.length > 0) {
                await Promise.all(priorPlaces.map((p) => repos.placeItemRepo.delete(p.id)));
            }
            if (normalized.reservations.length > 0 || explicitKeys.reservations) {
                const oldRes = await repos.reservationRepo.getByTrip(targetTripId);
                await Promise.all(oldRes.map((r) => repos.reservationRepo.delete(r.id)));
            }
            if (normalized.expenses.length > 0 || explicitKeys.expenses) {
                const oldExp = await repos.expenseRepo.getByTrip(targetTripId);
                await Promise.all(oldExp.map((e) => repos.expenseRepo.delete(e.id)));
            }
            if (normalized.packingItems.length > 0 || explicitKeys.packingItems) {
                const oldPack = await repos.packingRepo.getByTrip(targetTripId);
                await Promise.all(oldPack.map((p) => repos.packingRepo.delete(p.id)));
            }
            if (normalized.todos.length > 0 || explicitKeys.todos) {
                const oldTodos = await repos.todoRepo.getByTrip(targetTripId);
                await Promise.all(oldTodos.map((t) => repos.todoRepo.delete(t.id)));
            }
            if (((normalized.collabItems || []).length > 0 || explicitKeys.collabItems) && repos.collabItemRepo) {
                const oldCollab = await repos.collabItemRepo.getByTrip(targetTripId);
                await Promise.all(oldCollab.map((c) => repos.collabItemRepo.delete(c.id)));
            }
            if (((normalized.journalEntries || []).length > 0 || explicitKeys.journalEntries) && repos.journalRepo) {
                const oldJournals = await repos.journalRepo.getByTrip(targetTripId);
                await Promise.all(oldJournals.map((j) => repos.journalRepo.delete(j.id)));
            }
            if (((normalized.settlementLogs || []).length > 0 || explicitKeys.settlementLogs) && repos.settlementLogRepo) {
                const oldLogs = await repos.settlementLogRepo.getByTrip(targetTripId);
                await Promise.all(oldLogs.map((l) => repos.settlementLogRepo.delete(l.id)));
            }
        }

        // 2. 寫入 DayPlans
        if (normalized.dayPlans.length > 0) {
            const plansToSave = normalized.dayPlans.map((dp) => ({
                ...dp,
                id: `day_${targetTripId}_${dp.dayIndex}`,
                tripId: targetTripId,
            }));
            await repos.dayPlanRepo.saveBatch(plansToSave);
        }

        // 3. 寫入 PlaceItems（合併模式依 id / activityId / 同日同名原地更新，保留座標、Plan B 與維基富化；覆寫模式亦延續匹配點之富化欄位）
        if (normalized.places.length > 0) {
            const effectiveTripStart = resolvedTripStartDate || normalized.trip?.startDate || activeTrip?.startDate || '';
            const resolveIncomingDay = (rawP) => (
                rawP.sourceDate && effectiveTripStart
                    ? resolveDayIndex({ date: rawP.sourceDate }, effectiveTripStart, rawP.dayIndex ?? 0)
                    : (rawP.dayIndex ?? 0)
            );

            if (mode === 'merge' && tripTarget !== 'new') {
                const dayListMap = new Map();
                priorPlaces.forEach((p) => {
                    const d = p.dayIndex ?? 0;
                    if (!dayListMap.has(d)) dayListMap.set(d, []);
                    dayListMap.get(d).push(p);
                });
                const touchedDays = new Set();

                normalized.places.forEach((rawP) => {
                    const d = resolveIncomingDay(rawP);
                    const p = { ...rawP, dayIndex: d };
                    touchedDays.add(d);
                    const currentPool = Array.from(dayListMap.values()).flat();
                    const existing = findMatchingPlace(p, currentPool);
                    const incoming = mergePlaceFields(
                        existing,
                        { ...p, tripId: targetTripId },
                        true
                    );
                    if (existing) {
                        const existingDay = existing.dayIndex ?? d;
                        touchedDays.add(existingDay);
                        if (existingDay !== d) {
                            // 活動跨天移動：從原日移除並依時間插入新日程
                            const remaining = (dayListMap.get(existingDay) || [])
                                .filter((item) => item.id !== existing.id)
                                .map((item, i) => ({ ...item, orderIndex: i }));
                            dayListMap.set(existingDay, remaining);
                            const nextTarget = insertPlaceByTime(dayListMap.get(d) || [], { ...incoming, dayIndex: d });
                            dayListMap.set(d, nextTarget);
                        } else {
                            const list = (dayListMap.get(existingDay) || []).map((item) =>
                                item.id === existing.id ? incoming : item
                            );
                            dayListMap.set(existingDay, list);
                        }
                    } else {
                        const nextList = insertPlaceByTime(dayListMap.get(d) || [], incoming);
                        dayListMap.set(d, nextList);
                    }
                });

                const placesToSave = [];
                touchedDays.forEach((d) => {
                    const list = dayListMap.get(d) || [];
                    placesToSave.push(...list);
                });
                await repos.placeItemRepo.saveBatch(placesToSave);
            } else {
                const placesToSave = normalized.places.map((rawP, idx) => {
                    const p = { ...rawP, dayIndex: resolveIncomingDay(rawP) };
                    const existing = tripTarget !== 'new' ? findMatchingPlace(p, priorPlaces) : null;
                    const merged = existing
                        ? mergePlaceFields(existing, { ...p, tripId: targetTripId, orderIndex: p.orderIndex }, false)
                        : { ...p, tripId: targetTripId, orderIndex: p.orderIndex };
                    return {
                        ...merged,
                        id: merged.id || makeId('place', idx),
                        orderIndex: p.orderIndex,
                    };
                });
                await repos.placeItemRepo.saveBatch(placesToSave);
            }
        }

        // 共用去重寫入器：僅在 allowKeyReplace=true 時以雲端原 id 取代舊版改名重複列；
        // 對 expenses / journalEntries 設 allowKeyReplace=false，絕不誤刪同日同額或無標題之合法紀錄
        const saveWithContentDedup = async ({ repo, incoming, prefix, getKey, allowKeyReplace = true }) => {
            if (!Array.isArray(incoming) || incoming.length === 0) return;
            const prepared = incoming.map((item, idx) => ({
                ...item,
                id: item.id || makeId(prefix, idx),
                tripId: targetTripId,
            }));
            if (allowKeyReplace && tripTarget !== 'new' && typeof repo.getByTrip === 'function' && typeof repo.delete === 'function') {
                const existingList = await repo.getByTrip(targetTripId).catch(() => []);
                const incomingIds = new Set(prepared.map((it) => it.id));
                const incomingKeys = new Set(prepared.map((it) => getKey(it)).filter(Boolean));
                const idsToDelete = [];
                for (const ex of existingList || []) {
                    if (!ex?.id || incomingIds.has(ex.id)) continue;
                    const k = getKey(ex);
                    if (k && incomingKeys.has(k)) {
                        idsToDelete.push(ex.id);
                    }
                }
                if (idsToDelete.length > 0) {
                    await Promise.all(idsToDelete.map((id) => repo.delete(id).catch(() => {})));
                }
            }
            await repo.saveBatch(prepared);
        };

        // 4. 寫入 Reservations
        await saveWithContentDedup({
            repo: repos.reservationRepo,
            incoming: normalized.reservations,
            prefix: 'res',
            getKey: (r) => `${String(r.title || '').trim().toLowerCase()}|${String(r.startDate || '').slice(0, 10)}|${String(r.type || '').toLowerCase()}`,
        });

        // 5. 寫入 Expenses（關閉內容鍵覆寫刪除，保留同日同額多筆合法消費）
        await saveWithContentDedup({
            repo: repos.expenseRepo,
            incoming: normalized.expenses,
            prefix: 'exp',
            getKey: (e) => `${String(e.title || '').trim().toLowerCase()}|${String(e.date || '').slice(0, 10)}|${Number(e.amount) || 0}`,
            allowKeyReplace: false,
        });

        // 6. 寫入 PackingItems
        await saveWithContentDedup({
            repo: repos.packingRepo,
            incoming: normalized.packingItems,
            prefix: 'pack',
            getKey: (p) => `${String(p.itemName || '').trim().toLowerCase()}|${String(p.category || '').toLowerCase()}`,
        });

        // 7. 寫入 Todos
        await saveWithContentDedup({
            repo: repos.todoRepo,
            incoming: normalized.todos,
            prefix: 'todo',
            getKey: (t) => `${String(t.title || '').trim().toLowerCase()}|${String(t.dueDate || '').slice(0, 10)}`,
        });

        // 7.5 寫入 JournalEntries（由 normalized.journalEntries 正式接入；關閉內容鍵覆寫刪除，保護同日多篇無標題日誌）
        if ((normalized.journalEntries || []).length > 0 && repos.journalRepo) {
            await saveWithContentDedup({
                repo: repos.journalRepo,
                incoming: normalized.journalEntries.map((j) => ({ ...j, tripId: targetTripId })),
                prefix: 'journal',
                getKey: (j) => `${String(j.date || '').slice(0, 10)}|${String(j.title || '').trim().toLowerCase()}|${String(j.bodyMarkdown || j.content || '').trim().slice(0, 40)}`,
                allowKeyReplace: false,
            });
        }

        // 7.6 寫入 CollabItems（旅伴共筆：確保新裝置首次拉取雲端行程時自動帶回共筆）
        if ((normalized.collabItems || []).length > 0 && repos.collabItemRepo) {
            await saveWithContentDedup({
                repo: repos.collabItemRepo,
                incoming: normalized.collabItems.map((c) => ({ ...c, tripId: targetTripId })),
                prefix: 'collab',
                getKey: (c) => `${String(c.kind || 'note').toLowerCase()}|${String(c.title || '').trim().toLowerCase()}|${String(c.detail || c.url || '').trim().toLowerCase()}`,
            });
        }

        // 7.7 寫入 SettlementLogs（分帳結算紀錄：確保跨裝置拉取完整保留還款歷史）
        if ((normalized.settlementLogs || []).length > 0 && repos.settlementLogRepo) {
            await saveWithContentDedup({
                repo: repos.settlementLogRepo,
                incoming: normalized.settlementLogs.map((l) => ({ ...l, tripId: targetTripId })),
                prefix: 'settle',
                getKey: (l) => `${String(l.from || '').trim().toLowerCase()}|${String(l.to || '').trim().toLowerCase()}|${Number(l.amount) || 0}|${String(l.settledAt || '')}`,
            });
        }
    }

    // 8. 寫入全域票券／住宿／活動（DataContext / LocalStorage）
    const {
        setTickets,
        setHotels,
        setActivities,
        setTripLabels,
        setTripBudgets,
        setOverrides,
    } = dataSetters;

    if (normalized.tickets !== null && typeof setTickets === 'function') {
        setTickets((prev) => (mode === 'replace' ? normalized.tickets : mergeArrayById(prev, normalized.tickets)));
    }
    if (normalized.hotels !== null && typeof setHotels === 'function') {
        setHotels((prev) => (mode === 'replace' ? normalized.hotels : mergeArrayById(prev, normalized.hotels)));
    }
    if (normalized.activities !== null && typeof setActivities === 'function') {
        setActivities((prev) => (mode === 'replace' ? normalized.activities : mergeArrayById(prev, normalized.activities)));
    }
    if (normalized.tripLabels !== null && typeof setTripLabels === 'function') {
        setTripLabels((prev) => (mode === 'replace' ? normalized.tripLabels : { ...(prev || {}), ...normalized.tripLabels }));
    }
    if (normalized.tripBudgets !== null && typeof setTripBudgets === 'function') {
        setTripBudgets((prev) => (mode === 'replace' ? normalized.tripBudgets : { ...(prev || {}), ...normalized.tripBudgets }));
    }
    if (normalized.tripOverrides !== null && typeof setOverrides === 'function') {
        setOverrides((prev) => {
            if (mode === 'replace') return normalized.tripOverrides;
            return {
                version: 1,
                segTripId: { ...(prev?.segTripId || {}), ...(normalized.tripOverrides.segTripId || {}) },
                removedSegIds: Array.from(new Set([...(prev?.removedSegIds || []), ...(normalized.tripOverrides.removedSegIds || [])])),
                tripOrder: normalized.tripOverrides.tripOrder?.length ? normalized.tripOverrides.tripOrder : (prev?.tripOrder || []),
            };
        });
    }

    return {
        targetTripId,
        summary,
    };
}

/**
 * 匯出當前旅程 + 全域票券的完整備份 JSON（可 100% 無損重新匯入）
 */
export function buildFullJsonExport({
    trip = null,
    dayPlans = [],
    places = [],
    reservations = [],
    expenses = [],
    packingItems = [],
    todos = [],
    journalEntries = [],
    collabItems = [],
    settlementLogs = [],
    tickets = [],
    hotels = [],
    activities = [],
    tripLabels = {},
    tripBudgets = {},
    tripOverrides = {},
}) {
    const assembledDays = trip
        ? assembleTripDays({ trip, dayPlans, places }).map((day) => ({
            day: day.dayNumber,
            dayIndex: day.dayIndex,
            date: day.date,
            theme: day.theme || '',
            notes: day.notes || '',
            places: (day.places || []).map((p) => ({
                id: p.id,
                name: p.name,
                lat: p.lat ?? null,
                lng: p.lng ?? null,
                address: p.address || '',
                notes: p.notes || '',
                time: p.time || '',
                ...(p.durationMin ? { durationMin: p.durationMin } : {}),
                ...(p.openingHours ? { openingHours: p.openingHours } : {}),
                ...(Array.isArray(p.alternatives) && p.alternatives.length > 0 ? { alternatives: p.alternatives } : {}),
                ...(Array.isArray(p.members) && p.members.length > 0 ? { members: p.members } : {}),
                ...(Array.isArray(p.linkedReservationIds) && p.linkedReservationIds.length > 0 ? { linkedReservationIds: p.linkedReservationIds } : {}),
                ...(Array.isArray(p.linkedMediaIds) && p.linkedMediaIds.length > 0 ? { linkedMediaIds: p.linkedMediaIds } : {}),
                ...(p.legTransitSummary ? { legTransitSummary: p.legTransitSummary } : {}),
                ...(p.googlePlaceId ? { googlePlaceId: p.googlePlaceId } : {}),
                ...(p.googleMapsUri ? { googleMapsUri: p.googleMapsUri } : {}),
                ...(Number.isFinite(Number(p.googleRating)) ? { googleRating: Number(p.googleRating) } : {}),
                ...(Number.isFinite(Number(p.googleRatingCount)) ? { googleRatingCount: Number(p.googleRatingCount) } : {}),
                ...(p.travelModeToNext ? { travelModeToNext: p.travelModeToNext } : {}),
                ...(p.customPhotoUrl ? { customPhotoUrl: p.customPhotoUrl } : {}),
                ...(p.enrichment ? { enrichment: p.enrichment } : {}),
                ...(p.rating ? { rating: p.rating } : {}),
                ...(p.activityId ? { activityId: p.activityId } : {}),
                ...(p.sourceDate ? { sourceDate: p.sourceDate } : {}),
                category: p.category || '',
                isLocked: Boolean(p.isLocked),
                orderIndex: p.orderIndex ?? 0,
            })),
        }))
        : [];

    // 匯出／推送前將前端時間軸對 place_<actId> 的最新修改回寫至 activities，防止下次拉取被舊 activities 蓋回
    const syncedActivities = Array.isArray(activities)
        ? (() => {
            const placeByActId = new Map();
            (places || []).forEach((p) => {
                const actId = p?.activityId
                    ? String(p.activityId)
                    : (typeof p?.id === 'string' && p.id.startsWith('place_') ? p.id.slice('place_'.length) : '');
                if (actId) placeByActId.set(actId, p);
            });
            return activities.map((act) => {
                if (!act?.id) return act;
                const linked = placeByActId.get(String(act.id));
                if (!linked) return act;
                return {
                    ...act,
                    title: linked.name || act.title,
                    time: linked.time !== undefined && linked.time !== '' ? linked.time : act.time,
                    notes: linked.notes !== undefined && linked.notes !== '' ? linked.notes : act.notes,
                    location: linked.address || act.location,
                };
            });
        })()
        : activities;

    return {
        schemaVersion: 2,
        exportedAt: new Date().toISOString(),
        ...(trip
            ? {
                trip: {
                    title: trip.title,
                    startDate: trip.startDate,
                    endDate: trip.endDate,
                    baseCurrency: trip.baseCurrency || 'TWD',
                    budget: trip.budget || 0,
                    destination: trip.destination || '',
                    status: trip.status || 'planning',
                    ...(Array.isArray(trip.members) && trip.members.length > 0 ? { members: trip.members } : {}),
                    ...(Array.isArray(trip.memberProfiles) && trip.memberProfiles.length > 0 ? { memberProfiles: trip.memberProfiles } : {}),
                    ...(Array.isArray(trip.transitPasses) && trip.transitPasses.length > 0 ? { transitPasses: trip.transitPasses } : {}),
                    ...(trip.baggageAllowance ? { baggageAllowance: trip.baggageAllowance } : {}),
                },
                days: assembledDays,
                reservations: reservations.filter((r) => !r.source),
                expenses,
                packingItems,
                todos,
                ...(Array.isArray(journalEntries) && journalEntries.length > 0 ? { journalEntries } : {}),
                ...(Array.isArray(collabItems) && collabItems.length > 0 ? { collabItems } : {}),
                ...(Array.isArray(settlementLogs) && settlementLogs.length > 0 ? { settlementLogs } : {}),
            }
            : {}),
        tickets,
        hotels,
        activities: syncedActivities,
        tripLabels,
        tripBudgets,
        tripOverrides,
    };
}

/**
 * 產生可直接複製給 AI 或手動編輯的標準 JSON 匯入範本
 */
export function getJsonImportTemplate(activeTrip = null) {
    const title = activeTrip?.title || '2026 東京自由行';
    const startDate = activeTrip?.startDate || '2026-12-24';
    const endDate = activeTrip?.endDate || '2026-12-28';

    return {
        schemaVersion: 2,
        trip: {
            title,
            startDate,
            endDate,
            baseCurrency: activeTrip?.baseCurrency || 'TWD',
            budget: 80000,
        },
        days: [
            {
                day: 1,
                date: startDate,
                theme: '抵達與市區散步',
                places: [
                    {
                        name: '淺草寺雷門',
                        lat: 35.7111,
                        lng: 139.7964,
                        address: '東京都台東區淺草 2-3-1',
                        time: '15:00',
                        notes: '傍晚點燈很美',
                    },
                    {
                        name: '東京晴空塔',
                        lat: 35.7101,
                        lng: 139.8107,
                        address: '東京都墨田區押上 1-1-2',
                        time: '18:30',
                        notes: '已預約展望台門票',
                    },
                ],
            },
            {
                day: 2,
                theme: '澀谷原宿購物日',
                places: [
                    {
                        name: '明治神宮',
                        lat: 35.6764,
                        lng: 139.6993,
                        address: '東京都澀谷區代代木神園町 1-1',
                        time: '09:30',
                    },
                    {
                        name: 'SHIBUYA SKY',
                        lat: 35.6584,
                        lng: 139.7022,
                        address: '東京都澀谷區澀谷 2-24-12',
                        time: '16:30',
                    },
                ],
            },
        ],
        tickets: [
            {
                id: 'ticket-sample-01',
                type: 'normal',
                airline: '長榮航空',
                departRegion: 'TPE (台北桃園)',
                returnRegion: 'NRT (東京成田)',
                outboundDate: startDate,
                outboundTime: '08:50',
                outboundArrivalDate: startDate,
                outboundArrivalTime: '13:15',
                outboundFlightNo: 'BR198',
                inboundDate: endDate,
                inboundTime: '14:15',
                inboundArrivalDate: endDate,
                inboundArrivalTime: '16:55',
                inboundFlightNo: 'BR197',
                currency: 'TWD',
                exchangeRate: 1,
                price: 16500,
                priceTWD: 16500,
                isPaid: true,
            },
        ],
        hotels: [
            {
                id: 'hotel-sample-01',
                name: 'Conrad Tokyo',
                address: '1-9-1 Higashi-Shinbashi, Minato-ku, Tokyo',
                checkIn: startDate,
                checkOut: endDate,
                currency: 'JPY',
                priceTotal: 180000,
                priceTWD: 37800,
                confirmationNo: 'H12345678',
                notes: '含早餐',
                isPaid: true,
                lat: 35.6628,
                lng: 139.7611,
            },
        ],
        activities: [
            {
                id: 'activity-sample-01',
                title: 'SHIBUYA SKY 門票',
                category: 'attraction',
                startDate,
                endDate: '',
                time: '16:30',
                location: 'SHIBUYA SKY',
                currency: 'JPY',
                exchangeRate: 0.21,
                price: 2500,
                priceTWD: 525,
                notes: '需提早 15 分鐘入場',
                isPaid: true,
            },
        ],
        expenses: [
            {
                title: '一蘭拉麵晚餐',
                category: 'food',
                amount: 3200,
                currency: 'JPY',
                rateToTripBase: 0.21,
                date: startDate,
                paidBy: '我',
            },
        ],
        packingItems: [
            { itemName: '護照與影本', category: 'essential', weightGrams: 100, isPacked: false },
            { itemName: '日本 eSIM / 行動電源', category: 'electronics', weightGrams: 250, isPacked: false },
        ],
        todos: [
            { title: '填寫 Visit Japan Web', priority: 'high', dueDate: startDate, completed: false },
        ],
    };
}
