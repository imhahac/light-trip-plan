/**
 * unifiedExpenseAggregator.js
 * 從 CostManager.jsx 抽離之純函式財務彙整引擎：
 * 整合機票、飯店、活動票券與通用外幣預訂憑證，並自動換算基準幣別（預設 TWD）。
 */
import { FALLBACK_RATES_TO_TWD } from './currencyService';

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
    const DECIMAL_CURRENCIES = new Set(['USD', 'EUR', 'GBP', 'SGD', 'AUD', 'CAD', 'HKD', 'CNY', 'THB']);
    const convertTwdToBase = (twdVal) => {
        if (baseCur === 'TWD') return twdVal;
        const converted = twdVal / baseToTwd;
        return DECIMAL_CURRENCIES.has(baseCur)
            ? Math.round(converted * 100) / 100
            : Math.round(converted);
    };
    // PO-01：針對歷史未含 baseAmount（含 null / 空字串）之快記帳目自動補算基準幣別換算值，杜絕 $0 或 4.8x 誤計
    const list = (baseList || []).map((e) => {
        if (!e) return e;
        const hasValidBase = e.baseAmount !== null && e.baseAmount !== undefined && e.baseAmount !== '' && Number.isFinite(Number(e.baseAmount));
        if (hasValidBase) return e;
        const amt = Number(e.amount) || 0;
        const cur = String(e.currency || baseCur).toUpperCase();
        const curToTwd = FALLBACK_RATES_TO_TWD[cur] || 1;
        const rate = cur === baseCur ? 1 : (curToTwd / baseToTwd);
        return {
            ...e,
            baseCurrency: e.baseCurrency || baseCur,
            baseAmount: Math.round(amt * rate * 100) / 100,
            rateToTripBase: e.rateToTripBase || rate,
        };
    });
    const existingIds = new Set(list.map((e) => e.id));
    const existingReservationIds = new Set(list.map((e) => e?.reservationId).filter(Boolean));

    // 整合機票
    scopedTickets.forEach((ticket) => {
        const id = `ticket_${ticket.id}`;
        if (existingIds.has(id)) return;
        const amtTWD = ticket.priceTWD || ticket.price || 0;
        if (amtTWD <= 0) return;
        const amtBase = convertTwdToBase(amtTWD);
        const outboundDate = ticket.outboundDate ? ticket.outboundDate.slice(0, 10) : '';
        const returnDate = ticket.returnDate ? ticket.returnDate.slice(0, 10) : '';
        const dateRange = outboundDate && returnDate && outboundDate !== returnDate ? `${outboundDate} ~ ${returnDate}` : outboundDate;
        list.push({
            id,
            tripId: ticket.tripId || activeTripId,
            title: `✈️ 機票: ${ticket.airline || ''} (${ticket.departRegion?.split(' ')[0] || ''} ⇄ ${ticket.returnRegion?.split(' ')[0] || ''})`,
            category: 'ticket',
            amount: ticket.price || amtTWD,
            currency: ticket.currency || 'TWD',
            rateToTripBase: baseCur === 'TWD' ? (ticket.exchangeRate || 1) : (1 / baseToTwd),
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
        const id = `hotel_${hotel.id}`;
        if (existingIds.has(id)) return;
        const amtTWD = hotel.priceTWD || hotel.priceTotal || 0;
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
        list.push({
            id,
            tripId: hotel.tripId || activeTripId,
            title: `🏨 住宿: ${hotel.name || '飯店'} (${nights}晚)`,
            category: 'lodging',
            amount: hotel.priceTotal || amtTWD,
            currency: hotel.currency || 'TWD',
            rateToTripBase: baseCur === 'TWD' ? 1 : (1 / baseToTwd),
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
        const id = `act_${act.id}`;
        if (existingIds.has(id)) return;
        const amtTWD = act.priceTWD || act.cost || 0;
        if (amtTWD <= 0) return;
        const amtBase = convertTwdToBase(amtTWD);
        const actStart = act.startDate ? act.startDate.slice(0, 10) : '';
        const actEnd = act.endDate ? act.endDate.slice(0, 10) : '';
        const dateRange = actStart && actEnd && actStart !== actEnd ? `${actStart} ~ ${actEnd}` : actStart;
        list.push({
            id,
            tripId: act.tripId || activeTripId,
            title: `🎫 活動: ${act.title || '票券'}`,
            category: 'ticket',
            amount: act.price || amtTWD,
            currency: act.currency || 'TWD',
            rateToTripBase: baseCur === 'TWD' ? 1 : (1 / baseToTwd),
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

    // 整合其他通用預訂（依匯率換算基準幣別，避免與 exp_res_* / reservationId 重複計帳）
    (reservations || []).forEach((res) => {
        if (res.source) return;
        if (scope === 'trip' && res.tripId && activeTripId && res.tripId !== activeTripId) return;
        const id = `res_${res.id}`;
        if (existingIds.has(id) || existingIds.has(`exp_${id}`) || existingReservationIds.has(res.id)) return;
        const cost = Number(res.cost) || 0;
        if (cost <= 0) return;
        const resDate = res.startDate?.slice(0, 10) || res.flightDetails?.departureTime?.slice(0, 10) || res.accommodationDetails?.checkInDate?.slice(0, 10) || res.activityDetails?.date?.slice(0, 10) || '';
        const resEndDate = res.endDate?.slice(0, 10) || res.accommodationDetails?.checkOutDate?.slice(0, 10) || '';
        const dateRange = resDate && resEndDate && resDate !== resEndDate ? `${resDate} ~ ${resEndDate}` : resDate;
        const resCurrency = String(res.currency || 'TWD').toUpperCase();
        const resRateToBase = resCurrency === baseCur
            ? 1
            : (Number(res.rateToTripBase) > 0 && baseCur === 'TWD'
                ? Number(res.rateToTripBase)
                : ((FALLBACK_RATES_TO_TWD[resCurrency] || 1) / baseToTwd));
        const resBaseAmount = DECIMAL_CURRENCIES.has(baseCur)
            ? Math.round(cost * resRateToBase * 100) / 100
            : Math.round(cost * resRateToBase);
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
