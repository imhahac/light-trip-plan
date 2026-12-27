/**
 * unifiedExpenseAggregator.js
 * 從 CostManager.jsx 抽離之純函式財務彙整引擎：
 * 整合機票、飯店、活動票券與通用外幣預訂憑證，並自動換算基準幣別（預設 TWD）。
 * - 嚴格排除已取消項目、他趟 tripId 項目與跨來源重複憑證
 * - 自動修正舊版外幣 1:1 誤植匯率，並補齊缺漏／空白 shares 以杜絕假性不平衡
 */
import {
    FALLBACK_RATES_TO_TWD,
    isCancelledItem,
    roundForCurrency,
    buildBalancedShares,
} from '@shared';
import { isDateOverlap } from '../reservations/unifiedReservationService';

function resolveItemAmountInTwd(item, rawAmount, rawCurrency, baseCur = 'TWD') {
    const cur = String(rawCurrency || 'TWD').toUpperCase();
    const fallback = FALLBACK_RATES_TO_TWD[cur] || 1;
    const rawNum = Number(rawAmount) || 0;
    const explicitTwd = Number(item?.priceTWD);
    const hasExchangeRate = item?.exchangeRate !== undefined && item?.exchangeRate !== null && item?.exchangeRate !== '';
    const explicitRate = hasExchangeRate
        ? Number(item.exchangeRate)
        : (baseCur === 'TWD' ? Number(item?.rateToTripBase) : NaN);
    const isCustomRate = item?.rateSource === 'custom';
    const isForeignWithMaterialDiff = cur !== 'TWD' && Math.abs(fallback - 1) > 0.15;

    if (Number.isFinite(explicitTwd) && explicitTwd > 0) {
        const isCorrupted1To1 = isForeignWithMaterialDiff
            && rawNum > 0
            && Math.abs(explicitTwd - rawNum) < 0.01
            && (!explicitRate || Math.abs(explicitRate - 1) < 0.0001)
            && !isCustomRate;
        if (isCorrupted1To1) {
            return Math.round(rawNum * fallback * 100) / 100;
        }
        return explicitTwd;
    }

    if (rawNum > 0) {
        let rate = fallback;
        if (Number.isFinite(explicitRate) && explicitRate > 0) {
            const isDefaultOneOnForeign = isForeignWithMaterialDiff
                && Math.abs(explicitRate - 1) < 0.0001
                && !isCustomRate;
            rate = isDefaultOneOnForeign ? fallback : explicitRate;
        } else if (baseCur !== 'TWD' && Number(item?.rateToTripBase) > 0) {
            const baseToTwd = FALLBACK_RATES_TO_TWD[baseCur] || 1;
            const rBase = Number(item.rateToTripBase);
            const isDefaultOne = cur !== baseCur && Math.abs((fallback / baseToTwd) - 1) > 0.15 && Math.abs(rBase - 1) < 0.0001 && !isCustomRate;
            if (!isDefaultOne) {
                return Math.round(rawNum * rBase * baseToTwd * 100) / 100;
            }
        }
        return Math.round(rawNum * rate * 100) / 100;
    }

    return 0;
}

function ticketOverlapsTrip(ticket, tripStart, tripEnd) {
    const legDates = [];
    if (Array.isArray(ticket?.segments) && ticket.segments.length > 0) {
        ticket.segments.forEach((seg) => {
            const d = String(seg?.date || '').slice(0, 10);
            if (d) legDates.push(d);
        });
    } else {
        const out = String(ticket?.outboundDate || '').slice(0, 10);
        const ret = String(ticket?.inboundDate || ticket?.returnDate || '').slice(0, 10);
        if (out) legDates.push(out);
        if (ret) legDates.push(ret);
    }
    if (legDates.length === 0) return false;
    return legDates.some((d) => isDateOverlap(d, d, tripStart, tripEnd));
}

/**
 * 嚴格依旅程範圍過濾機票、飯店與活動：
 * - 若項目帶有 tripId，直接以 tripId === activeTrip.id 判斷（不讓其他旅程項目外洩）
 * - 無日期的項目於單趟視角 ('trip') 一律不混入
 * - 機票改採逐航段日期判斷，避免外站長天期倒裝票誤納中間無關旅程
 */
export function filterScopedTripItems({
    activeTrip = null,
    tickets = [],
    hotels = [],
    activities = [],
    scope = 'trip',
}) {
    if (scope === 'all' || !activeTrip) {
        return {
            scopedTickets: tickets || [],
            scopedHotels: hotels || [],
            scopedActivities: activities || [],
        };
    }

    const tripId = activeTrip.id;
    const tripStart = activeTrip.startDate || '';
    const tripEnd = activeTrip.endDate || tripStart;

    const scopedTickets = (tickets || []).filter((ticket) => {
        if (!ticket) return false;
        if (ticket.tripId) return ticket.tripId === tripId;
        return ticketOverlapsTrip(ticket, tripStart, tripEnd);
    });

    const scopedHotels = (hotels || []).filter((hotel) => {
        if (!hotel) return false;
        if (hotel.tripId) return hotel.tripId === tripId;
        const start = hotel.checkIn || hotel.checkOut || '';
        const end = hotel.checkOut || hotel.checkIn || '';
        if (!start) return false;
        return isDateOverlap(start, end, tripStart, tripEnd);
    });

    const scopedActivities = (activities || []).filter((act) => {
        if (!act) return false;
        if (act.tripId) return act.tripId === tripId;
        const start = act.startDate || act.date || '';
        const end = act.endDate || start;
        if (!start) return false;
        return isDateOverlap(start, end, tripStart, tripEnd);
    });

    return { scopedTickets, scopedHotels, scopedActivities };
}

export function appendSystemLinkedExpenses({
    baseList = [],
    scopedTickets = [],
    scopedHotels = [],
    scopedActivities = [],
    reservations = [],
    activeTripId = null,
    scope = 'trip',
    tripBaseCurrency = 'TWD',
}) {
    const baseCur = String(tripBaseCurrency || 'TWD').toUpperCase();
    const baseToTwd = FALLBACK_RATES_TO_TWD[baseCur] || 1;
    const convertTwdToBase = (twdVal) => {
        if (baseCur === 'TWD') return roundForCurrency(twdVal, baseCur);
        return roundForCurrency(twdVal / baseToTwd, baseCur);
    };

    const normalizeTitleKey = (title, date) => {
        const cleanTitle = String(title || '').trim().toLowerCase();
        if (!cleanTitle) return '';
        return `${cleanTitle}|${String(date || '').slice(0, 10)}`;
    };

    const seenCodes = new Set();
    const seenTitleDates = new Set();
    const recordDedupeKey = (code, title, date) => {
        const cleanCode = String(code || '').trim().toUpperCase();
        if (cleanCode) seenCodes.add(cleanCode);
        const tdKey = normalizeTitleKey(title, date);
        if (tdKey) seenTitleDates.add(tdKey);
    };

    // PO-01 + 財務稽核修復：補算缺漏 baseAmount、修復外幣 1:1 誤植匯率，並補齊缺漏／空白 shares
    const list = (baseList || [])
        .filter((e) => !isCancelledItem(e))
        .map((e) => {
            const amt = Number(e.amount) || 0;
            const cur = String(e.currency || baseCur).toUpperCase();
            const curToTwd = FALLBACK_RATES_TO_TWD[cur] || 1;
            const fallbackRate = cur === baseCur ? 1 : (curToTwd / baseToTwd);
            const hasValidBase = e.baseAmount !== null && e.baseAmount !== undefined && e.baseAmount !== '' && Number.isFinite(Number(e.baseAmount));
            const rawBaseNum = hasValidBase ? Number(e.baseAmount) : 0;
            const rawRate = Number(e.rateToTripBase);
            const isForeignDiff = cur !== baseCur && Math.abs(fallbackRate - 1) > 0.15;
            const isCorrupted1To1 = hasValidBase
                && isForeignDiff
                && amt > 0
                && Math.abs(rawBaseNum - amt) < 0.01
                && (!rawRate || Math.abs(rawRate - 1) < 0.0001)
                && e.rateSource !== 'custom';

            let nextBaseAmount = rawBaseNum;
            let nextRate = rawRate > 0 ? rawRate : fallbackRate;
            let wasHealed = false;
            if (!hasValidBase || isCorrupted1To1) {
                nextRate = (Number.isFinite(rawRate) && rawRate > 0 && !(isForeignDiff && Math.abs(rawRate - 1) < 0.0001 && e.rateSource !== 'custom'))
                    ? rawRate
                    : fallbackRate;
                nextBaseAmount = roundForCurrency(amt * nextRate, baseCur);
                wasHealed = isCorrupted1To1;
            }

            const paidBy = e.paidBy || '我';
            const participants = Array.isArray(e.participants) && e.participants.filter(Boolean).length > 0
                ? e.participants.filter(Boolean)
                : [paidBy];
            const hasNonEmptyShares = Boolean(e.shares && typeof e.shares === 'object' && Object.keys(e.shares).length > 0);
            let nextShares = e.shares;
            if (!hasNonEmptyShares) {
                nextShares = buildBalancedShares(nextBaseAmount, participants, baseCur);
            } else if (wasHealed) {
                const oldShareSum = Object.values(e.shares).reduce((sum, v) => sum + (Number(v) || 0), 0);
                if (Math.abs(oldShareSum - amt) < 1 && Math.abs(oldShareSum - nextBaseAmount) > 1) {
                    nextShares = buildBalancedShares(nextBaseAmount, participants, baseCur);
                }
            }
            let nextPayers = e.payers;
            if (wasHealed && e.payers && typeof e.payers === 'object' && !Array.isArray(e.payers)) {
                const oldPayersSum = Object.values(e.payers).reduce((sum, v) => sum + (Number(v) || 0), 0);
                if (oldPayersSum > 0 && Math.abs(oldPayersSum - amt) < 1 && Math.abs(oldPayersSum - nextBaseAmount) > 1) {
                    const scaleFactor = nextBaseAmount / oldPayersSum;
                    const entries = Object.entries(e.payers);
                    const scaled = {};
                    let allocated = 0;
                    entries.forEach(([member, val], i) => {
                        if (i === entries.length - 1) {
                            scaled[member] = roundForCurrency(nextBaseAmount - allocated, baseCur);
                        } else {
                            const part = roundForCurrency((Number(val) || 0) * scaleFactor, baseCur);
                            scaled[member] = part;
                            allocated += part;
                        }
                    });
                    nextPayers = scaled;
                }
            }

            recordDedupeKey(e.confirmationCode || e.confirmationNo, e.title, e.date);
            return {
                ...e,
                baseCurrency: e.baseCurrency || baseCur,
                baseAmount: nextBaseAmount,
                rateToTripBase: nextRate,
                paidBy,
                participants,
                shares: nextShares,
                ...(nextPayers !== undefined ? { payers: nextPayers } : {}),
            };
        });

    const existingIds = new Set(list.map((e) => e.id));
    const existingReservationIds = new Set(list.map((e) => e?.reservationId).filter(Boolean));

    // 整合機票
    scopedTickets.forEach((ticket) => {
        if (isCancelledItem(ticket)) return;
        const id = `ticket_${ticket.id}`;
        if (existingIds.has(id)) return;
        const amtTWD = resolveItemAmountInTwd(ticket, ticket.price, ticket.currency, baseCur);
        if (amtTWD <= 0) return;
        const amtBase = convertTwdToBase(amtTWD);
        const outboundDate = ticket.outboundDate ? ticket.outboundDate.slice(0, 10) : '';
        const returnDate = (ticket.inboundDate || ticket.returnDate || '').slice(0, 10);
        const dateRange = outboundDate && returnDate && outboundDate !== returnDate ? `${outboundDate} ~ ${returnDate}` : outboundDate;
        const title = `✈️ 機票: ${ticket.airline || ''} (${ticket.departRegion?.split(' ')[0] || ''} ⇄ ${ticket.returnRegion?.split(' ')[0] || ''})`;
        recordDedupeKey(ticket.confirmationCode || ticket.bookingRef || ticket.outboundFlightNo, title, outboundDate);
        const rawTicketAmt = Number(ticket.price) || amtTWD;
        const ticketCur = String(ticket.currency || 'TWD').toUpperCase();
        const ticketEffRate = ticketCur === baseCur
            ? 1
            : (rawTicketAmt > 0 ? Math.round((amtBase / rawTicketAmt) * 10000) / 10000 : (1 / baseToTwd));
        list.push({
            id,
            tripId: ticket.tripId || activeTripId,
            title,
            category: 'ticket',
            amount: rawTicketAmt,
            currency: ticketCur,
            rateToTripBase: ticketEffRate,
            baseCurrency: baseCur,
            baseAmount: amtBase,
            paidBy: '我',
            participants: ['我'],
            shares: { '我': amtBase },
            settled: ticket.isPaid ?? true,
            sourceLabel: '機票管理',
            isSystemLinked: true,
            date: outboundDate,
            dateRange,
            createdAt: outboundDate ? new Date(outboundDate).getTime() : Date.now(),
        });
    });

    // 整合住宿
    scopedHotels.forEach((hotel) => {
        if (isCancelledItem(hotel)) return;
        const id = `hotel_${hotel.id}`;
        if (existingIds.has(id)) return;
        const amtTWD = resolveItemAmountInTwd(hotel, hotel.priceTotal ?? hotel.price, hotel.currency, baseCur);
        if (amtTWD <= 0) return;
        const amtBase = convertTwdToBase(amtTWD);
        const checkIn = hotel.checkIn ? hotel.checkIn.slice(0, 10) : '';
        const checkOut = hotel.checkOut ? hotel.checkOut.slice(0, 10) : '';
        const dateRange = checkIn && checkOut ? `${checkIn} ~ ${checkOut}` : checkIn;
        let nights = Number(hotel.totalNights) || 0;
        if (nights <= 0 && checkIn && checkOut) {
            const diff = new Date(checkOut) - new Date(checkIn);
            nights = Math.max(1, Math.round(diff / (1000 * 60 * 60 * 24)));
        }
        nights = nights || 1;
        recordDedupeKey(hotel.confirmationNo || hotel.confirmationCode || hotel.bookingRef, hotel.name, checkIn);
        const rawHotelAmt = Number(hotel.priceTotal ?? hotel.price) || amtTWD;
        const hotelCur = String(hotel.currency || 'TWD').toUpperCase();
        const hotelEffRate = hotelCur === baseCur
            ? 1
            : (rawHotelAmt > 0 ? Math.round((amtBase / rawHotelAmt) * 10000) / 10000 : (1 / baseToTwd));
        list.push({
            id,
            tripId: hotel.tripId || activeTripId,
            title: `🏨 住宿: ${hotel.name || '飯店'} (${nights}晚)`,
            category: 'lodging',
            amount: rawHotelAmt,
            currency: hotelCur,
            rateToTripBase: hotelEffRate,
            baseCurrency: baseCur,
            baseAmount: amtBase,
            paidBy: '我',
            participants: ['我'],
            shares: { '我': amtBase },
            settled: true,
            sourceLabel: '飯店管理',
            isSystemLinked: true,
            date: checkIn,
            dateRange,
            createdAt: checkIn ? new Date(checkIn).getTime() : Date.now(),
        });
    });

    // 整合活動
    scopedActivities.forEach((act) => {
        if (isCancelledItem(act)) return;
        const id = `act_${act.id}`;
        if (existingIds.has(id)) return;
        const amtTWD = resolveItemAmountInTwd(act, act.price ?? act.cost, act.currency, baseCur);
        if (amtTWD <= 0) return;
        const amtBase = convertTwdToBase(amtTWD);
        const actStart = (act.startDate || act.date || '').slice(0, 10);
        const actEnd = act.endDate ? act.endDate.slice(0, 10) : '';
        const dateRange = actStart && actEnd && actStart !== actEnd ? `${actStart} ~ ${actEnd}` : actStart;
        recordDedupeKey(act.confirmationNo || act.confirmationCode || act.bookingRef, act.title, actStart);
        const rawActAmt = Number(act.price ?? act.cost) || amtTWD;
        const actCur = String(act.currency || 'TWD').toUpperCase();
        const actEffRate = actCur === baseCur
            ? 1
            : (rawActAmt > 0 ? Math.round((amtBase / rawActAmt) * 10000) / 10000 : (1 / baseToTwd));
        list.push({
            id,
            tripId: act.tripId || activeTripId,
            title: `🎫 活動: ${act.title || '票券'}`,
            category: 'ticket',
            amount: rawActAmt,
            currency: actCur,
            rateToTripBase: actEffRate,
            baseCurrency: baseCur,
            baseAmount: amtBase,
            paidBy: '我',
            participants: ['我'],
            shares: { '我': amtBase },
            settled: true,
            sourceLabel: '票券憑證',
            isSystemLinked: true,
            date: actStart,
            dateRange,
            createdAt: actStart ? new Date(actStart).getTime() : Date.now(),
        });
    });

    // 整合其他通用預訂（依匯率換算基準幣別，避免與 exp_res_* / reservationId / 同確認碼 / 同標題日期重複計帳）
    (reservations || []).forEach((res) => {
        if (!res || res.source || isCancelledItem(res)) return;
        if (scope === 'trip' && res.tripId && activeTripId && res.tripId !== activeTripId) return;
        const id = `res_${res.id}`;
        if (existingIds.has(id) || existingIds.has(`exp_${id}`) || existingReservationIds.has(res.id)) return;
        const resDate = res.startDate?.slice(0, 10) || res.flightDetails?.departureTime?.slice(0, 10) || res.accommodationDetails?.checkInDate?.slice(0, 10) || res.activityDetails?.date?.slice(0, 10) || '';
        const resCode = String(res.confirmationCode || res.confirmationNo || '').trim().toUpperCase();
        if (resCode && seenCodes.has(resCode)) return;
        const resTitleDate = normalizeTitleKey(res.title, resDate);
        if (resTitleDate && seenTitleDates.has(resTitleDate)) return;
        const cost = Number(res.cost) || 0;
        if (cost <= 0) return;
        const resEndDate = res.endDate?.slice(0, 10) || res.accommodationDetails?.checkOutDate?.slice(0, 10) || '';
        const dateRange = resDate && resEndDate && resDate !== resEndDate ? `${resDate} ~ ${resEndDate}` : resDate;
        const resCurrency = String(res.currency || 'TWD').toUpperCase();
        const fallbackRate = (FALLBACK_RATES_TO_TWD[resCurrency] || 1) / baseToTwd;
        const explicitRate = Number(res.rateToTripBase);
        const isDefaultOneOnForeign = resCurrency !== baseCur
            && Math.abs(fallbackRate - 1) > 0.15
            && Math.abs(explicitRate - 1) < 0.0001
            && res.rateSource !== 'custom';
        const resRateToBase = resCurrency === baseCur
            ? 1
            : (explicitRate > 0 && baseCur === 'TWD' && !isDefaultOneOnForeign
                ? explicitRate
                : fallbackRate);
        const resBaseAmount = roundForCurrency(cost * resRateToBase, baseCur);
        recordDedupeKey(resCode, res.title, resDate);
        list.push({
            id,
            tripId: res.tripId || activeTripId,
            title: `📑 預訂: ${res.title || '項目'}`,
            category: res.type === 'flight' ? 'ticket' : res.type === 'accommodation' ? 'lodging' : 'other',
            amount: cost,
            currency: resCurrency,
            rateToTripBase: resRateToBase,
            baseCurrency: baseCur,
            baseAmount: resBaseAmount,
            paidBy: '我',
            participants: ['我'],
            shares: { '我': resBaseAmount },
            settled: true,
            sourceLabel: '預訂憑證',
            isSystemLinked: true,
            date: resDate,
            dateRange,
            createdAt: resDate ? new Date(resDate).getTime() : (res.createdAt || Date.now()),
        });
    });

    return list;
}
