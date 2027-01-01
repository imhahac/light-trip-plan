/**
 * entityNormalizers.js
 * 自 jsonTripImportService.js 抽離之純函式實體正規化器與外幣換算護欄
 */

import { FALLBACK_RATES_TO_TWD, roundForCurrency, buildBalancedShares } from '@shared';
import { parseValidCoordPair } from '../../utils/geoUtils';

export const makeId = (prefix, idx = 0) =>
    `${prefix}_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`;

export function resolveImportExchangeRate(rawRate, fromCurrency, toCurrency = 'TWD', rateSource = '') {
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

export function resolveImportPriceTwd(raw, rawAmount, currency) {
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

/**
 * 去除可能由 AI 對話複製而來的 Markdown ```json ... ``` 圍欄
 */
export function stripCodeFences(rawText) {
    const trimmed = String(rawText || '').trim();
    const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    return fenceMatch ? fenceMatch[1].trim() : trimmed;
}

export function toFiniteNumber(val) {
    if (val === null || val === undefined || val === '') return null;
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
}

export function toDateOnly(val) {
    if (!val || typeof val !== 'string') return '';
    return val.trim().slice(0, 10);
}

export function calcDayDiff(baseDateStr, targetDateStr) {
    const base = toDateOnly(baseDateStr);
    const target = toDateOnly(targetDateStr);
    if (!base || !target) return null;
    const d1 = new Date(`${base}T00:00:00Z`);
    const d2 = new Date(`${target}T00:00:00Z`);
    if (Number.isNaN(d1.getTime()) || Number.isNaN(d2.getTime())) return null;
    return Math.round((d2 - d1) / 86400000);
}

export function resolveDayIndex(item, tripStartDate, fallbackIdx = 0) {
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

export function normalizeTicket(raw, idx) {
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

export function normalizeHotel(raw, idx) {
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

export function normalizeActivity(raw, idx) {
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

export function normalizePlace(raw, dayIndex, orderIndex, idx) {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || raw.title || '').trim();
    if (!name) return null;
    const coords = parseValidCoordPair(raw.lat ?? raw.latitude, raw.lng ?? raw.lon ?? raw.longitude);
    const lat = coords ? coords.lat : null;
    const lng = coords ? coords.lng : null;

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

export function normalizeReservation(raw, idx, defaultCurrency = 'TWD') {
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

export function normalizeExpense(raw, idx, defaultCurrency = 'TWD') {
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
        ? roundForCurrency(explicitBase, baseCurrency)
        : roundForCurrency(amount * rateToTripBase, baseCurrency);

    const paidBy = raw.paidBy || '我';
    const participants = Array.isArray(raw.participants) && raw.participants.filter(Boolean).length > 0
        ? raw.participants.filter(Boolean)
        : [paidBy];
    const hasShares = raw.shares && typeof raw.shares === 'object' && Object.keys(raw.shares).length > 0;
    let shares = raw.shares;
    if (!hasShares) {
        shares = buildBalancedShares(baseAmount, participants, baseCurrency);
    } else if (isCorrupted1To1) {
        const oldSum = Object.values(raw.shares).reduce((s, v) => s + (Number(v) || 0), 0);
        if (Math.abs(oldSum - amount) < 1 && Math.abs(oldSum - baseAmount) > 1) {
            shares = buildBalancedShares(baseAmount, participants, baseCurrency);
        }
    }
    let payers = raw.payers;
    if (isCorrupted1To1 && raw.payers && typeof raw.payers === 'object' && !Array.isArray(raw.payers)) {
        const oldPayersSum = Object.values(raw.payers).reduce((s, v) => s + (Number(v) || 0), 0);
        if (oldPayersSum > 0 && Math.abs(oldPayersSum - amount) < 1 && Math.abs(oldPayersSum - baseAmount) > 1) {
            const scaleFactor = baseAmount / oldPayersSum;
            const entries = Object.entries(raw.payers);
            const scaled = {};
            let allocated = 0;
            entries.forEach(([member, val], i) => {
                if (i === entries.length - 1) {
                    scaled[member] = roundForCurrency(baseAmount - allocated, baseCurrency);
                } else {
                    const part = roundForCurrency((Number(val) || 0) * scaleFactor, baseCurrency);
                    scaled[member] = part;
                    allocated += part;
                }
            });
            payers = scaled;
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
        ...(payers !== undefined ? { payers } : {}),
        splitType: raw.splitType || 'equal',
        settled: Boolean(raw.settled),
        createdAt: raw.createdAt || Date.now(),
    };
}

export function normalizePackingItem(raw, idx) {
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

export function normalizeTodo(raw, idx) {
    if (!raw || typeof raw !== 'object') return null;
    const title = String(raw.title || raw.name || '').trim();
    if (!title) return null;
    const { bookingUrl: rawBookingUrl, ...rest } = raw;
    const safeBookingUrl = rawBookingUrl && /^https?:\/\//i.test(String(rawBookingUrl).trim())
        ? String(rawBookingUrl).trim()
        : '';
    return {
        ...rest,
        id: String(raw.id || makeId('todo', idx)),
        title,
        priority: ['urgent', 'high', 'medium', 'low'].includes(raw.priority) ? raw.priority : 'medium',
        dueDate: toDateOnly(raw.dueDate || ''),
        assignee: raw.assignee || '我',
        ...(raw.category ? { category: String(raw.category).trim().slice(0, 40) } : {}),
        completed: Boolean(raw.completed ?? raw.done ?? raw.isDone),
        ...(raw.bookingOpensAt ? { bookingOpensAt: String(raw.bookingOpensAt).trim() } : {}),
        ...(raw.bookingRule ? { bookingRule: String(raw.bookingRule).trim() } : {}),
        ...(safeBookingUrl ? { bookingUrl: safeBookingUrl } : {}),
        createdAt: raw.createdAt || Date.now(),
    };
}

/**
 * 解析並標準化使用者上傳或貼上的 JSON 字串
 * @param {string} rawText
 * @param {{ activeTrip?: Object }} [options]
 */
