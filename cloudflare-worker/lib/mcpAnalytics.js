/**
 * mcpAnalytics.js
 * MCP 共用純函式：座標／URI 消毒、成員收集、日期索引、行程健檢與統一預算聚合引擎
 */

import {
  normalizeMembers,
  FALLBACK_RATES_TO_TWD,
  SAFE_GOOGLE_MAPS_URI_RE,
  isCancelledItem,
  roundForCurrency,
  computeDailyBudgetPace,
} from "./sharedPure.js";

export function parseStrictCoord(latVal, lngVal) {
  if (latVal === null || latVal === undefined || lngVal === null || lngVal === undefined) return null;
  if (typeof latVal === "string" && latVal.trim() === "") return null;
  if (typeof lngVal === "string" && lngVal.trim() === "") return null;
  if (typeof latVal === "boolean" || typeof lngVal === "boolean") return null;
  const lat = Number(latVal);
  const lng = Number(lngVal);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001) return null;
  return { lat, lng };
}

export function sanitizeGoogleMapsUri(raw) {
  const s = String(raw || "").trim();
  if (!s || !SAFE_GOOGLE_MAPS_URI_RE.test(s)) return "";
  return s.slice(0, 300);
}

export function collectChannelMembers(payload = {}) {
  const all = [];
  const push = (arr) => {
    for (const m of normalizeMembers(arr)) all.push(m);
  };
  push(payload.trip?.members);
  for (const key of ["places", "tickets", "hotels", "activities", "reservations"]) {
    const items = Array.isArray(payload[key]) ? payload[key] : [];
    for (const item of items) {
      push(item?.members ?? item?.travellers);
    }
  }
  return normalizeMembers(all);
}

export function resolveDayIndexForDate(tripStartDate, dateStr) {
  const start = String(tripStartDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const [sy, sm, sd] = start.split("-").map(Number);
  const [dy, dm, dd] = dateStr.split("-").map(Number);
  const diff = Math.round((Date.UTC(dy, dm - 1, dd) - Date.UTC(sy, sm - 1, sd)) / 86400000);
  return diff >= 0 ? diff : null;
}


export function parseHHmmMinutes(timeStr) {
  const m = String(timeStr || "").trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

export function calcDayIndexFromTripStart(tripStart, dateStr) {
  const s = String(tripStart || "").slice(0, 10);
  const d = String(dateStr || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const d1 = new Date(`${s}T00:00:00Z`);
  const d2 = new Date(`${d}T00:00:00Z`);
  if (Number.isNaN(d1.getTime()) || Number.isNaN(d2.getTime())) return null;
  const diff = Math.round((d2 - d1) / 86400000);
  return diff >= 0 ? diff : null;
}

export function calcDateFromTripStart(tripStart, dayIndex) {
  const s = String(tripStart || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !Number.isInteger(dayIndex) || dayIndex < 0 || dayIndex > 3650) return "";
  const dt = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return "";
  dt.setUTCDate(dt.getUTCDate() + dayIndex);
  if (Number.isNaN(dt.getTime())) return "";
  return dt.toISOString().slice(0, 10);
}

export function insertDayPlaceChronologically(existingDayPlaces, newPlace) {
  const sorted = [...(existingDayPlaces || [])].sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));
  const newMin = parseHHmmMinutes(newPlace?.time);
  if (newMin === null) {
    return [...sorted, newPlace].map((pl, idx) => ({ ...pl, orderIndex: idx }));
  }
  let insertAt = sorted.length;
  for (let i = 0; i < sorted.length; i++) {
    const curMin = parseHHmmMinutes(sorted[i]?.time);
    if (curMin !== null && newMin < curMin) {
      insertAt = i;
      break;
    }
  }
  const next = [...sorted.slice(0, insertAt), newPlace, ...sorted.slice(insertAt)];
  return next.map((pl, idx) => ({ ...pl, orderIndex: idx }));
}


export function computeTripHealth(channel, p = {}) {
  const places = Array.isArray(p.places) ? p.places : [];
  const hotels = Array.isArray(p.hotels) ? p.hotels : [];
  const tripStart = String(p.trip?.startDate || "").slice(0, 10);
  const tripEnd = String(p.trip?.endDate || "").slice(0, 10);

  const missingCoordPlaces = places
    .filter((pl) => !isCancelledItem(pl) && !parseStrictCoord(pl?.lat, pl?.lng))
    .map((pl) => ({ id: pl.id, name: pl.name || "", dayIndex: pl.dayIndex ?? null, sourceDate: pl.sourceDate || null }));

  const unscheduledPlaces = places
    .filter((pl) => !isCancelledItem(pl) && (pl.dayIndex === undefined || pl.dayIndex === null || pl.dayIndex === "") && !pl.sourceDate)
    .map((pl) => ({ id: pl.id, name: pl.name || "" }));

  const byDay = new Map();
  for (const pl of places) {
    if (isCancelledItem(pl)) continue;
    const key = pl.dayIndex !== undefined && pl.dayIndex !== null && pl.dayIndex !== ""
      ? `d:${Number(pl.dayIndex)}`
      : (pl.sourceDate ? `s:${String(pl.sourceDate).slice(0, 10)}` : null);
    if (!key) continue;
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(pl);
  }
  const timeInversions = [];
  for (const [dayKey, dayList] of byDay.entries()) {
    const sorted = [...dayList].sort((a, b) => (Number(a.orderIndex) || 0) - (Number(b.orderIndex) || 0));
    let prev = null;
    let prevMin = null;
    for (const cur of sorted) {
      const curMin = parseHHmmMinutes(cur.time);
      if (curMin !== null) {
        if (prevMin !== null && curMin < prevMin) {
          timeInversions.push({
            dayKey,
            prevId: prev.id,
            prevName: prev.name || "",
            prevTime: prev.time,
            currId: cur.id,
            currName: cur.name || "",
            currTime: cur.time,
          });
        }
        prev = cur;
        prevMin = curMin;
      }
    }
  }

  const missingHotelNights = [];
  if (/^\d{4}-\d{2}-\d{2}$/.test(tripStart) && /^\d{4}-\d{2}-\d{2}$/.test(tripEnd) && tripEnd > tripStart) {
    const startDt = new Date(`${tripStart}T00:00:00Z`);
    const endDt = new Date(`${tripEnd}T00:00:00Z`);
    const maxNights = Math.min(60, Math.round((endDt - startDt) / 86400000));
    for (let i = 0; i < maxNights; i++) {
      const nightStr = new Date(startDt.getTime() + i * 86400000).toISOString().slice(0, 10);
      const covered = hotels.some((h) => !isCancelledItem(h) && h?.checkIn && h?.checkOut && nightStr >= String(h.checkIn).slice(0, 10) && nightStr < String(h.checkOut).slice(0, 10));
      if (!covered) missingHotelNights.push(nightStr);
    }
  }

  const penalty =
    missingCoordPlaces.length * 8 +
    timeInversions.length * 10 +
    missingHotelNights.length * 10 +
    unscheduledPlaces.length * 5;
  const healthScore = Math.max(0, Math.min(100, 100 - penalty));

  return {
    channel,
    healthScore,
    counts: {
      totalPlaces: places.length,
      missingCoords: missingCoordPlaces.length,
      timeInversions: timeInversions.length,
      missingHotelNights: missingHotelNights.length,
      unscheduledPlaces: unscheduledPlaces.length,
    },
    missingCoordPlaces,
    timeInversions,
    missingHotelNights,
    unscheduledPlaces,
  };
}

export function computeBudgetSummary(channel, p = {}) {
  const trip = p.trip || {};
  const tripId = trip.id || "";
  const tripStart = String(trip.startDate || "").slice(0, 10);
  const tripEnd = String(trip.endDate || tripStart || "").slice(0, 10);
  const baseCur = String(trip.baseCurrency || "TWD").toUpperCase();
  const baseToTwd = FALLBACK_RATES_TO_TWD[baseCur] || 1;
  const roundBase = (val) => roundForCurrency(val, baseCur);
  const convertTwdToBase = (twdVal) => roundBase(baseCur === "TWD" ? twdVal : twdVal / baseToTwd);

  const isCancelled = isCancelledItem;

  const overlapsTrip = (startStr, endStr) => {
    if (!tripStart || !startStr) return false;
    const s1 = String(startStr).slice(0, 10);
    const e1 = String(endStr || startStr).slice(0, 10);
    const ds = new Date(`${tripStart}T00:00:00Z`);
    const de = new Date(`${(tripEnd || tripStart)}T00:00:00Z`);
    if (Number.isNaN(ds.getTime()) || Number.isNaN(de.getTime())) return s1 <= tripEnd && e1 >= tripStart;
    ds.setUTCDate(ds.getUTCDate() - 1);
    de.setUTCDate(de.getUTCDate() + 1);
    const bufStart = ds.toISOString().slice(0, 10);
    const bufEnd = de.toISOString().slice(0, 10);
    return s1 <= bufEnd && e1 >= bufStart;
  };

  const inTripScope = (item, startStr, endStr) => {
    if (item.tripId && tripId) return item.tripId === tripId;
    if (!tripStart) return true;
    return overlapsTrip(startStr, endStr);
  };

  const ticketInTripScope = (ticket) => {
    if (ticket.tripId && tripId) return ticket.tripId === tripId;
    if (!tripStart) return true;
    const legDates = [];
    if (Array.isArray(ticket.segments) && ticket.segments.length > 0) {
      ticket.segments.forEach((s) => {
        const d = String(s?.date || "").slice(0, 10);
        if (d) legDates.push(d);
      });
    } else {
      const out = String(ticket.outboundDate || "").slice(0, 10);
      const ret = String(ticket.inboundDate || ticket.returnDate || "").slice(0, 10);
      if (out) legDates.push(out);
      if (ret) legDates.push(ret);
    }
    return legDates.some((d) => overlapsTrip(d, d));
  };

  const resolveTwd = (item, rawAmt, rawCur) => {
    const cur = String(rawCur || "TWD").toUpperCase();
    const fallback = FALLBACK_RATES_TO_TWD[cur] || 1;
    const rawNum = Number(rawAmt) || 0;
    const explicitTwd = Number(item?.priceTWD);
    const hasExchangeRate = item?.exchangeRate !== undefined && item?.exchangeRate !== null && item?.exchangeRate !== "";
    const explicitRate = hasExchangeRate
      ? Number(item.exchangeRate)
      : (baseCur === "TWD" ? Number(item?.rateToTripBase) : NaN);
    const isForeignDiff = cur !== "TWD" && Math.abs(fallback - 1) > 0.15;
    if (Number.isFinite(explicitTwd) && explicitTwd > 0) {
      const isCorrupt = isForeignDiff && rawNum > 0 && Math.abs(explicitTwd - rawNum) < 0.01 && (!explicitRate || Math.abs(explicitRate - 1) < 0.0001) && item?.rateSource !== "custom";
      return isCorrupt ? rawNum * fallback : explicitTwd;
    }
    if (rawNum > 0) {
      if (Number.isFinite(explicitRate) && explicitRate > 0) {
        const rate = isForeignDiff && Math.abs(explicitRate - 1) < 0.0001 && item?.rateSource !== "custom"
          ? fallback
          : explicitRate;
        return rawNum * rate;
      }
      if (baseCur !== "TWD" && Number(item?.rateToTripBase) > 0) {
        const rBase = Number(item.rateToTripBase);
        const isDefaultOne = cur !== baseCur && Math.abs((fallback / baseToTwd) - 1) > 0.15 && Math.abs(rBase - 1) < 0.0001 && item?.rateSource !== "custom";
        if (!isDefaultOne) {
          return rawNum * rBase * baseToTwd;
        }
      }
      return rawNum * fallback;
    }
    return 0;
  };

  const seenIds = new Set();
  const seenResIds = new Set();
  const seenCodes = new Set();
  const seenTitleDates = new Set();
  const trackKey = (code, title, date) => {
    const c = String(code || "").trim().toUpperCase();
    if (c) seenCodes.add(c);
    const t = String(title || "").trim().toLowerCase();
    if (t) seenTitleDates.add(`${t}|${String(date || "").slice(0, 10)}`);
  };

  const expenses = (Array.isArray(p.expenses) ? p.expenses : []).filter((e) => !isCancelled(e));
  let expensesTotal = 0;
  expenses.forEach((e) => {
    if (e.id) seenIds.add(e.id);
    if (e.reservationId) seenResIds.add(e.reservationId);
    const amt = Number(e.amount) || 0;
    const cur = String(e.currency || baseCur).toUpperCase();
    const curToTwd = FALLBACK_RATES_TO_TWD[cur] || 1;
    const fallbackRate = cur === baseCur ? 1 : curToTwd / baseToTwd;
    const rawRate = Number(e.rateToTripBase);
    const explicitBase = e.baseAmount !== null && e.baseAmount !== undefined && e.baseAmount !== "" ? Number(e.baseAmount) : NaN;
    const isForeignDiff = cur !== baseCur && Math.abs(fallbackRate - 1) > 0.15;
    const isCorrupt = Number.isFinite(explicitBase) && isForeignDiff && amt > 0 && Math.abs(explicitBase - amt) < 0.01 && (!rawRate || Math.abs(rawRate - 1) < 0.0001) && e.rateSource !== "custom";
    let baseVal = explicitBase;
    if (!Number.isFinite(baseVal) || isCorrupt) {
      const rate = Number.isFinite(rawRate) && rawRate > 0 && !(isForeignDiff && Math.abs(rawRate - 1) < 0.0001 && e.rateSource !== "custom") ? rawRate : fallbackRate;
      baseVal = amt * rate;
    }
    expensesTotal += roundBase(baseVal);
    trackKey(e.confirmationCode || e.confirmationNo, e.title, e.date);
  });

  let ticketsTotal = 0;
  let ticketsCount = 0;
  (Array.isArray(p.tickets) ? p.tickets : []).forEach((tk) => {
    if (isCancelled(tk) || !ticketInTripScope(tk) || seenIds.has(`ticket_${tk.id}`)) return;
    const twd = resolveTwd(tk, tk.price, tk.currency);
    if (twd <= 0) return;
    ticketsTotal += convertTwdToBase(twd);
    ticketsCount += 1;
    trackKey(tk.confirmationCode || tk.bookingRef || tk.outboundFlightNo, tk.airline, tk.outboundDate);
  });

  let hotelsTotal = 0;
  let hotelsCount = 0;
  (Array.isArray(p.hotels) ? p.hotels : []).forEach((ht) => {
    if (isCancelled(ht) || !inTripScope(ht, ht.checkIn || ht.checkOut, ht.checkOut || ht.checkIn) || seenIds.has(`hotel_${ht.id}`)) return;
    const twd = resolveTwd(ht, ht.priceTotal ?? ht.price, ht.currency);
    if (twd <= 0) return;
    hotelsTotal += convertTwdToBase(twd);
    hotelsCount += 1;
    trackKey(ht.confirmationNo || ht.confirmationCode || ht.bookingRef, ht.name, ht.checkIn);
  });

  let activitiesTotal = 0;
  let activitiesCount = 0;
  (Array.isArray(p.activities) ? p.activities : []).forEach((act) => {
    if (isCancelled(act) || !inTripScope(act, act.startDate || act.date, act.endDate || act.startDate || act.date) || seenIds.has(`act_${act.id}`)) return;
    const twd = resolveTwd(act, act.price ?? act.cost, act.currency);
    if (twd <= 0) return;
    activitiesTotal += convertTwdToBase(twd);
    activitiesCount += 1;
    trackKey(act.confirmationNo || act.confirmationCode || act.bookingRef, act.title, act.startDate || act.date);
  });

  let reservationsTotal = 0;
  let reservationsCount = 0;
  (Array.isArray(p.reservations) ? p.reservations : []).forEach((res) => {
    if (!res || res.source || isCancelled(res)) return;
    if (res.tripId && tripId && res.tripId !== tripId) return;
    const rid = `res_${res.id}`;
    if (seenIds.has(rid) || seenIds.has(`exp_${rid}`) || seenResIds.has(res.id)) return;
    const resDate = String(res.startDate || res.flightDetails?.departureTime || res.accommodationDetails?.checkInDate || res.activityDetails?.date || "").slice(0, 10);
    const rCode = String(res.confirmationCode || res.confirmationNo || "").trim().toUpperCase();
    if (rCode && seenCodes.has(rCode)) return;
    const tKey = String(res.title || "").trim().toLowerCase();
    if (tKey && seenTitleDates.has(`${tKey}|${resDate}`)) return;
    const cost = Number(res.cost) || 0;
    if (cost <= 0) return;
    const rCur = String(res.currency || "TWD").toUpperCase();
    const fallbackRate = (FALLBACK_RATES_TO_TWD[rCur] || 1) / baseToTwd;
    const explicitRate = Number(res.rateToTripBase);
    const isForeignDiff = rCur !== baseCur && Math.abs(fallbackRate - 1) > 0.15;
    const rate = rCur === baseCur
      ? 1
      : (explicitRate > 0 && baseCur === "TWD" && !(isForeignDiff && Math.abs(explicitRate - 1) < 0.0001 && res.rateSource !== "custom") ? explicitRate : fallbackRate);
    reservationsTotal += roundBase(cost * rate);
    reservationsCount += 1;
    trackKey(rCode, res.title, resDate);
  });

  const budget = Number(trip.budget) || 0;
  const manualExpenseTotal = roundBase(expensesTotal);
  const linkedBookingsTotal = roundBase(ticketsTotal + hotelsTotal + activitiesTotal + reservationsTotal);
  const linkedBookingsCount = ticketsCount + hotelsCount + activitiesCount + reservationsCount;
  const totalSpent = roundBase(manualExpenseTotal + linkedBookingsTotal);

  return {
    channel,
    budget,
    baseCurrency: baseCur,
    expenseCount: expenses.length,
    linkedBookingsCount,
    totalItemCount: expenses.length + linkedBookingsCount,
    manualExpenseTotal,
    linkedBookingsTotal,
    totalSpent,
    totalExpenseTWD: baseCur === "TWD" ? totalSpent : roundForCurrency(totalSpent * baseToTwd, "TWD"),
    remainingBudget: budget > 0 ? roundBase(budget - totalSpent) : null,
    dailyPace: computeDailyBudgetPace({
      expenses,
      totalSpent,
      budget,
      startDate: trip.startDate || "",
      endDate: trip.endDate || trip.startDate || "",
      baseCurrency: baseCur,
    }),
    breakdown: {
      expenses: manualExpenseTotal,
      tickets: roundBase(ticketsTotal),
      hotels: roundBase(hotelsTotal),
      activities: roundBase(activitiesTotal),
      reservations: roundBase(reservationsTotal),
    },
    note: "Includes manual expenses + scoped tickets/hotels/activities/reservations (cancelled excluded). Do not duplicate bookings via add_expense.",
  };
}

