/**
 * tripShiftService.js
 * 旅程日期平移 (Move Trip Dates) 引擎：
 * 當旅客變更出發日期時，自動精準推算日期差 (Offset)，
 * 級聯平移所有日程 (DayPlans)、預訂 (航班/火車起降時間、住宿入住退房) 與待辦事項截止日，
 * 避免旅客重新逐筆修改數十個項目的繁瑣工作。
 */

import { getDB, STORES, tripRepo, dayPlanRepo, placeItemRepo, reservationRepo, todoRepo, emitLocalMutation } from '../db';
import { isDateOverlap } from '../reservations/unifiedReservationService';

/**
 * 計算兩日期之間的完整天數差 (dateB - dateA)
 * @param {string} dateA YYYY-MM-DD
 * @param {string} dateB YYYY-MM-DD
 * @returns {number}
 */
export function calculateDayDifference(dateA, dateB) {
    if (!dateA || !dateB) return 0;
    const da = new Date(dateA + 'T00:00:00Z');
    const db = new Date(dateB + 'T00:00:00Z');
    const diffTime = db.getTime() - da.getTime();
    return Math.round(diffTime / (1000 * 60 * 60 * 24));
}

/**
 * 將日期字串依據天數差平移
 * @param {string} dateStr YYYY-MM-DD 或 YYYY-MM-DDTHH:mm:ss
 * @param {number} dayDiff
 * @returns {string}
 */
export function shiftDateString(dateStr, dayDiff) {
    if (!dateStr || dayDiff === 0 || typeof dateStr !== 'string') return dateStr;

    // 格式 1: 純日期 YYYY-MM-DD
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        const d = new Date(dateStr + 'T00:00:00Z');
        if (Number.isNaN(d.getTime())) return dateStr;
        d.setUTCDate(d.getUTCDate() + dayDiff);
        return d.toISOString().slice(0, 10);
    }

    // 格式 2: 含時間 ISO 或空白分隔 (例如 2026-04-01T08:30:00 或 2026-04-01 08:30)
    if (/^\d{4}-\d{2}-\d{2}[T ]/.test(dateStr)) {
        const datePart = dateStr.slice(0, 10);
        const timePart = dateStr.slice(10);
        const d = new Date(datePart + 'T00:00:00Z');
        if (Number.isNaN(d.getTime())) return dateStr;
        d.setUTCDate(d.getUTCDate() + dayDiff);
        return `${d.toISOString().slice(0, 10)}${timePart}`;
    }

    return dateStr;
}

/**
 * 執行全旅程日期平移重錨定 (具備單一跨 Store 原子交易保護，並同步平移關聯之機票、住宿與活動)
 * @param {string} tripId
 * @param {string} newStartDate YYYY-MM-DD
 * @param {Object} [externalData] - 可選：{ tickets, hotels, activities, setTickets, setHotels, setActivities }
 * @returns {Promise<{ success: boolean, dayDiff: number, shiftedTrip: Object, shiftedPlansCount: number, shiftedReservationsCount: number, shiftedTodosCount: number, shiftedTicketsCount?: number, shiftedHotelsCount?: number, shiftedActivitiesCount?: number }>}
 */
export async function shiftTripDates(tripId, newStartDate, externalData = null) {
    if (!tripId || !newStartDate) {
        throw new Error('缺少必要參數 tripId 或 newStartDate');
    }

    const trip = await tripRepo.get(tripId);
    if (!trip) {
        throw new Error(`找不到旅程 ID: ${tripId}`);
    }

    const dayDiff = calculateDayDifference(trip.startDate, newStartDate);
    if (dayDiff === 0) {
        return { success: true, dayDiff: 0, shiftedTrip: trip, shiftedPlansCount: 0, shiftedReservationsCount: 0, shiftedTodosCount: 0 };
    }

    // ── 階段一：在記憶體中預先讀取所有資料 ───────────────────────────────────
    const dayPlans = await dayPlanRepo.getByTrip(tripId);
    const rawPlaceItems = typeof placeItemRepo?.getByTrip === 'function'
        ? await Promise.resolve(placeItemRepo.getByTrip(tripId)).catch(() => [])
        : [];
    const placeItems = Array.isArray(rawPlaceItems) ? rawPlaceItems : [];
    const reservations = await reservationRepo.getByTrip(tripId);
    const todos = await todoRepo.getByTrip(tripId);

    // ── 階段二：在記憶體中完成所有實體的日期推算與轉換 (零 DB I/O) ────────────
    const shiftedTrip = {
        ...trip,
        startDate: newStartDate,
        endDate: shiftDateString(trip.endDate, dayDiff),
        updatedAt: Date.now()
    };

    const shiftedPlans = dayPlans.map(plan => ({
        ...plan,
        date: shiftDateString(plan.date, dayDiff),
        updatedAt: Date.now()
    }));

    const shiftedPlaces = placeItems
        .filter((p) => p && p.sourceDate)
        .map((p) => ({
            ...p,
            sourceDate: shiftDateString(p.sourceDate, dayDiff),
            updatedAt: Date.now()
        }));

    const shiftedReservations = reservations.map(res => {
        const updated = { ...res, updatedAt: Date.now() };
        if (updated.date) updated.date = shiftDateString(updated.date, dayDiff);
        if (updated.startDate) updated.startDate = shiftDateString(updated.startDate, dayDiff);
        if (updated.endDate) updated.endDate = shiftDateString(updated.endDate, dayDiff);
        if (updated.departureTime) updated.departureTime = shiftDateString(updated.departureTime, dayDiff);
        if (updated.arrivalTime) updated.arrivalTime = shiftDateString(updated.arrivalTime, dayDiff);
        if (updated.checkInDate) updated.checkInDate = shiftDateString(updated.checkInDate, dayDiff);
        if (updated.checkOutDate) updated.checkOutDate = shiftDateString(updated.checkOutDate, dayDiff);
        if (updated.flightDetails && typeof updated.flightDetails === 'object') {
            updated.flightDetails = {
                ...updated.flightDetails,
                ...(updated.flightDetails.departureTime ? { departureTime: shiftDateString(updated.flightDetails.departureTime, dayDiff) } : {}),
                ...(updated.flightDetails.arrivalTime ? { arrivalTime: shiftDateString(updated.flightDetails.arrivalTime, dayDiff) } : {}),
            };
        }
        if (updated.trainDetails && typeof updated.trainDetails === 'object') {
            updated.trainDetails = {
                ...updated.trainDetails,
                ...(updated.trainDetails.departureTime ? { departureTime: shiftDateString(updated.trainDetails.departureTime, dayDiff) } : {}),
                ...(updated.trainDetails.arrivalTime ? { arrivalTime: shiftDateString(updated.trainDetails.arrivalTime, dayDiff) } : {}),
            };
        }
        if (updated.accommodationDetails && typeof updated.accommodationDetails === 'object') {
            updated.accommodationDetails = {
                ...updated.accommodationDetails,
                ...(updated.accommodationDetails.checkInDate ? { checkInDate: shiftDateString(updated.accommodationDetails.checkInDate, dayDiff) } : {}),
                ...(updated.accommodationDetails.checkOutDate ? { checkOutDate: shiftDateString(updated.accommodationDetails.checkOutDate, dayDiff) } : {}),
            };
        }
        if (updated.activityDetails && typeof updated.activityDetails === 'object' && updated.activityDetails.date) {
            updated.activityDetails = {
                ...updated.activityDetails,
                date: shiftDateString(updated.activityDetails.date, dayDiff),
            };
        }

        if (Array.isArray(updated.segments)) {
            updated.segments = updated.segments.map(seg => ({
                ...seg,
                departureTime: shiftDateString(seg.departureTime, dayDiff),
                arrivalTime: shiftDateString(seg.arrivalTime, dayDiff)
            }));
        }
        return updated;
    });

    const shiftedTodos = todos.map(todo => ({
        ...todo,
        dueDate: shiftDateString(todo.dueDate, dayDiff),
        updatedAt: Date.now()
    }));

    // ── 階段三：啟動單一跨 Store 原子交易，瞬間一次性 Commit ──────────────────
    const db = await getDB();
    const storesToLock = shiftedPlaces.length > 0
        ? [STORES.TRIPS, STORES.DAY_PLANS, STORES.PLACE_ITEMS, STORES.RESERVATIONS, STORES.TODOS]
        : [STORES.TRIPS, STORES.DAY_PLANS, STORES.RESERVATIONS, STORES.TODOS];
    const tx = db.transaction(storesToLock, 'readwrite');

    // 1. 寫入 Trip
    await tx.objectStore(STORES.TRIPS).put(shiftedTrip);

    // 2. 寫入 DayPlans
    const planStore = tx.objectStore(STORES.DAY_PLANS);
    for (const plan of shiftedPlans) {
        await planStore.put(plan);
    }

    // 2.5 寫入 PlaceItems（同步平移 sourceDate，避免下次合併覆蓋 dayIndex）
    if (shiftedPlaces.length > 0) {
        const placeStore = tx.objectStore(STORES.PLACE_ITEMS);
        for (const pl of shiftedPlaces) {
            await placeStore.put(pl);
        }
    }

    // 3. 寫入 Reservations
    const resStore = tx.objectStore(STORES.RESERVATIONS);
    for (const res of shiftedReservations) {
        await resStore.put(res);
    }

    // 4. 寫入 Todos
    const todoStore = tx.objectStore(STORES.TODOS);
    for (const todo of shiftedTodos) {
        await todoStore.put(todo);
    }

    // 等待交易全數確認 (若任一操作失敗，IndexedDB 自動回滾全體)
    await tx.done;

    // 交易提交後派發本機異動通知，讓 Auto-Push（800ms 防抖批次）自動將平移後日期同步至雲端 D1
    emitLocalMutation(STORES.TRIPS, 'upsert', shiftedTrip.id, shiftedTrip);
    for (const plan of shiftedPlans) {
        emitLocalMutation(STORES.DAY_PLANS, 'upsert', plan.id, plan);
    }
    for (const pl of shiftedPlaces) {
        emitLocalMutation(STORES.PLACE_ITEMS, 'upsert', pl.id, pl);
    }
    for (const res of shiftedReservations) {
        emitLocalMutation(STORES.RESERVATIONS, 'upsert', res.id, res);
    }
    for (const todo of shiftedTodos) {
        emitLocalMutation(STORES.TODOS, 'upsert', todo.id, todo);
    }

    // ── 階段四：同步平移關聯之全域機票、住宿與活動（解決雙軌日期平移斷鏈問題）──
    let shiftedTicketsCount = 0;
    let shiftedHotelsCount = 0;
    let shiftedActivitiesCount = 0;

    if (externalData && typeof externalData === 'object') {
        const origStart = trip.startDate;
        const origEnd = trip.endDate || origStart;

        if (Array.isArray(externalData.tickets) && typeof externalData.setTickets === 'function') {
            const nextTickets = externalData.tickets.map((t) => {
                if (!t) return t;
                const belongs =
                    (t.tripId && t.tripId === tripId) ||
                    isDateOverlap(t.outboundDate, t.inboundDate || t.outboundDate, origStart, origEnd);
                if (!belongs) return t;
                shiftedTicketsCount++;
                return {
                    ...t,
                    outboundDate: shiftDateString(t.outboundDate, dayDiff),
                    outboundArrivalDate: shiftDateString(t.outboundArrivalDate, dayDiff),
                    inboundDate: shiftDateString(t.inboundDate, dayDiff),
                    inboundArrivalDate: shiftDateString(t.inboundArrivalDate, dayDiff),
                };
            });
            if (shiftedTicketsCount > 0) externalData.setTickets(nextTickets);
        }

        if (Array.isArray(externalData.hotels) && typeof externalData.setHotels === 'function') {
            const nextHotels = externalData.hotels.map((h) => {
                if (!h) return h;
                const belongs =
                    (h.tripId && h.tripId === tripId) ||
                    isDateOverlap(h.checkIn, h.checkOut, origStart, origEnd);
                if (!belongs) return h;
                shiftedHotelsCount++;
                return {
                    ...h,
                    checkIn: shiftDateString(h.checkIn, dayDiff),
                    checkOut: shiftDateString(h.checkOut, dayDiff),
                };
            });
            if (shiftedHotelsCount > 0) externalData.setHotels(nextHotels);
        }

        if (Array.isArray(externalData.activities) && typeof externalData.setActivities === 'function') {
            const nextActivities = externalData.activities.map((a) => {
                if (!a) return a;
                const belongs =
                    (a.tripId && a.tripId === tripId) ||
                    isDateOverlap(a.startDate, a.endDate || a.startDate, origStart, origEnd);
                if (!belongs) return a;
                shiftedActivitiesCount++;
                return {
                    ...a,
                    startDate: shiftDateString(a.startDate, dayDiff),
                    endDate: shiftDateString(a.endDate, dayDiff),
                };
            });
            if (shiftedActivitiesCount > 0) externalData.setActivities(nextActivities);
        }
    }

    return {
        success: true,
        dayDiff,
        shiftedTrip,
        shiftedPlansCount: shiftedPlans.length,
        shiftedReservationsCount: shiftedReservations.length,
        shiftedTodosCount: shiftedTodos.length,
        shiftedTicketsCount,
        shiftedHotelsCount,
        shiftedActivitiesCount,
    };
}
