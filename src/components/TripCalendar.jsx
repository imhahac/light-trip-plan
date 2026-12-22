/**
 * TripCalendar.jsx ── 系統月曆檢視元件 (Mobile UX v2 響應式升級)
 *
 * - 桌面端 (md+)：7 欄完整文字月曆＋完整 Dark Mode＋「今天」按鈕
 * - 手機端 (< md)：等高點陣月曆（零截斷、零撐爆、方向鎖定左右滑動切月）＋ 下方單日行程詳情卡（智慧預設選日）
 */
import React, { useState, useRef, useMemo } from 'react';
import PropTypes from 'prop-types';
import { ArrowRight, ChevronLeft, ChevronRight, Plane, Building2, Ticket, CalendarDays } from 'lucide-react';
import { buildReadableTripLabel } from '../hooks/useItinerary';
import { useI18n } from '../i18n';
import { formatDateWithWeekday } from '../utils/dateHelpers';

const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatCalendarMonthTitle(year, monthIndex, lang = 'zh-TW') {
    if (lang === 'en') {
        return `${EN_MONTHS[monthIndex] || ''} ${year}`;
    }
    return `${year}年 ${monthIndex + 1}月`;
}

/**
 * 嚴格方向鎖定滑動切月判別（RM-03：防斜滑捲動誤觸切月）
 */
export function shouldTriggerMonthSwipe(dx, dy, elapsedMs) {
    if (elapsedMs > 500) return 0;
    if (Math.abs(dx) < 56) return 0;
    if (Math.abs(dx) <= Math.abs(dy) * 1.5) return 0;
    return dx < 0 ? 1 : -1;
}

/**
 * 智慧預設選日（RM-02）：
 * 優先今日（若當月且有事件） -> 否則當月第一個有事件的日期 -> 否則今日（若當月） -> 1 號
 */
export function pickSmartSelectedDay({ year, month, daysInMonth, eventDaysSet, now = new Date() }) {
    const isCurrentMonth = now.getFullYear() === year && now.getMonth() === month;
    const todayDay = now.getDate();
    if (isCurrentMonth && eventDaysSet.has(todayDay)) return todayDay;
    for (let d = 1; d <= daysInMonth; d++) {
        if (eventDaysSet.has(d)) return d;
    }
    if (isCurrentMonth) return todayDay;
    return 1;
}

export default function TripCalendar({ trips = [], tripLabels = {}, extraReservations = [] }) {
    const { t, lang } = useI18n();
    const [currentMonth, setCurrentMonth] = useState(() => new Date());
    const [manualSelectedDay, setManualSelectedDay] = useState(null);
    const touchStartRef = useRef(null);

    // 展平所有航段、住宿與活動（PO-02：並融合 STORES.RESERVATIONS 中透過 PDF/PKPass 匯入之預訂）
    const { allSegments, allHotels, allActivities } = useMemo(() => {
        const segs = trips.flatMap((tr) => tr.segments || []);
        const hots = trips.flatMap((tr) => tr.matchedHotels || []);
        const acts = trips.flatMap((tr) => tr.matchedActivities || []);

        const seenSegKeys = new Set(segs.map((s) => `${s.date || ''}|${s.flightNo || ''}|${String(s.from || '').slice(0, 3)}`));
        const seenHotelKeys = new Set(hots.map((h) => `${h.checkIn || ''}|${(h.name || '').trim().toLowerCase()}`));
        const seenActKeys = new Set(acts.map((a) => `${a.startDate || ''}|${(a.title || '').trim().toLowerCase()}`));

        for (const r of Array.isArray(extraReservations) ? extraReservations : []) {
            if (!r) continue;
            const rType = String(r.type || '').toLowerCase();
            if (rType === 'flight') {
                const fd = r.flightDetails || {};
                const depRaw = fd.departureTime || r.departureTime || r.startDate || r.date || '';
                const date = String(depRaw).slice(0, 10);
                if (!date) continue;
                const time = String(depRaw).includes('T') ? String(depRaw).slice(11, 16) : '';
                const from = fd.from || r.departureAirport || 'DEP';
                const to = fd.to || r.arrivalAirport || 'ARR';
                const flightNo = fd.flightNumber || r.flightNumber || '';
                const key = `${date}|${flightNo}|${String(from).slice(0, 3)}`;
                if (!seenSegKeys.has(key)) {
                    seenSegKeys.add(key);
                    segs.push({ id: `res_${r.id}`, date, time, from, to, flightNo, ticket: { airline: fd.airline || r.airline || r.title || '航班', type: 'normal' } });
                }
            } else if (rType === 'hotel' || rType === 'accommodation') {
                const ad = r.accommodationDetails || {};
                const name = ad.name || r.title || r.hotelName || '住宿';
                const checkIn = String(ad.checkInDate || r.checkInDate || r.startDate || r.date || '').slice(0, 10);
                const checkOut = String(ad.checkOutDate || r.checkOutDate || r.endDate || checkIn).slice(0, 10);
                if (!checkIn) continue;
                const key = `${checkIn}|${name.trim().toLowerCase()}`;
                if (!seenHotelKeys.has(key)) {
                    seenHotelKeys.add(key);
                    hots.push({ id: `res_${r.id}`, name, checkIn, checkOut });
                }
            } else {
                const startDate = String(r.date || r.startDate || '').slice(0, 10);
                if (!startDate) continue;
                const title = r.title || '預訂項目';
                const key = `${startDate}|${title.trim().toLowerCase()}`;
                if (!seenActKeys.has(key)) {
                    seenActKeys.add(key);
                    acts.push({ id: `res_${r.id}`, title, startDate, endDate: String(r.endDate || startDate).slice(0, 10), time: r.time || '', location: r.location || '' });
                }
            }
        }
        return { allSegments: segs, allHotels: hots, allActivities: acts };
    }, [trips, extraReservations]);

    const year = currentMonth.getFullYear();
    const month = currentMonth.getMonth();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const firstDay = new Date(year, month, 1).getDay(); // 0=Sun ... 6=Sat

    const days = [];
    for (let i = 0; i < firstDay; i++) days.push(null);
    for (let i = 1; i <= daysInMonth; i++) days.push(i);

    const toDateStr = (day) =>
        `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

    const isToday = (day) => {
        const today = new Date();
        return day === today.getDate() && month === today.getMonth() && year === today.getFullYear();
    };

    const getDayData = (day) => {
        const dStr = toDateStr(day);
        const flights = allSegments.filter((seg) => seg.date === dStr);
        const hotelsForDay = allHotels
            .filter((h) => h.checkIn && h.checkOut && (dStr >= h.checkIn && dStr <= h.checkOut))
            .map((h) => ({
                hotel: h,
                isIn: h.checkIn === dStr,
                isOut: h.checkOut === dStr,
                isStay: dStr > h.checkIn && dStr < h.checkOut,
            }));
        const activities = allActivities.filter((a) => {
            if (!a.startDate) return false;
            const end = a.endDate || a.startDate;
            return dStr >= a.startDate && dStr <= end;
        });
        return { dStr, flights, hotelsForDay, activities };
    };

    // 預先標記本月有事件的日期以供智慧預設選日
    const eventDaysSet = useMemo(() => {
        const set = new Set();
        for (let d = 1; d <= daysInMonth; d++) {
            const dStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
            const hasF = allSegments.some((seg) => seg.date === dStr);
            const hasH = allHotels.some((h) => h.checkIn && h.checkOut && dStr >= h.checkIn && dStr <= h.checkOut);
            const hasA = allActivities.some((a) => a.startDate && dStr >= a.startDate && dStr <= (a.endDate || a.startDate));
            if (hasF || hasH || hasA) set.add(d);
        }
        return set;
    }, [year, month, daysInMonth, allSegments, allHotels, allActivities]);

    const smartDefaultDay = useMemo(
        () => pickSmartSelectedDay({ year, month, daysInMonth, eventDaysSet }),
        [year, month, daysInMonth, eventDaysSet]
    );
    const selectedDay = (manualSelectedDay && manualSelectedDay <= daysInMonth) ? manualSelectedDay : smartDefaultDay;

    const prevMonth = () => {
        setCurrentMonth(new Date(year, month - 1, 1));
        setManualSelectedDay(null);
    };
    const nextMonth = () => {
        setCurrentMonth(new Date(year, month + 1, 1));
        setManualSelectedDay(null);
    };
    const goToday = () => {
        const now = new Date();
        setCurrentMonth(new Date(now.getFullYear(), now.getMonth(), 1));
        setManualSelectedDay(now.getDate());
    };

    const handleTouchStart = (e) => {
        const touch = e.touches?.[0];
        if (!touch) return;
        touchStartRef.current = { x: touch.clientX, y: touch.clientY, t: Date.now() };
    };

    const handleTouchEnd = (e) => {
        const start = touchStartRef.current;
        touchStartRef.current = null;
        const touch = e.changedTouches?.[0];
        if (!start || !touch) return;
        const dir = shouldTriggerMonthSwipe(touch.clientX - start.x, touch.clientY - start.y, Date.now() - start.t);
        if (dir === 1) nextMonth();
        else if (dir === -1) prevMonth();
    };

    const hotelWarnings = trips
        .filter((trip) => !trip.isPast && !trip.isArchived)
        .flatMap((trip) => {
            const warns = trip.hotelWarnings || [];
            if (!warns.length) return [];
            const label = tripLabels[trip.id] || trip.customLabel || buildReadableTripLabel(trip);
            return warns.map((w) => `[${label}] ${w.replace(/^⚠️\s*/, '')}`);
        })
        .map((w) => `⚠️ ${w}`);

    const monFirstDays = t('vacay.weekdays');
    const dayNames = Array.isArray(monFirstDays) && monFirstDays.length === 7
        ? [monFirstDays[6], ...monFirstDays.slice(0, 6)]
        : ['日', '一', '二', '三', '四', '五', '六'];

    const monthTitle = formatCalendarMonthTitle(year, month, lang);
    const todayLabel = lang === 'en' ? 'Today' : lang === 'ja' ? '今日' : '今天';
    const selectedData = getDayData(selectedDay);
    const selectedTotalCount =
        selectedData.flights.length + selectedData.hotelsForDay.length + selectedData.activities.length;

    return (
        <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-slate-200/80 dark:border-slate-800 overflow-hidden">
            {/* 頂部月份切換列 */}
            <div className="flex items-center justify-between gap-2 px-3 py-3 sm:p-4 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200/80 dark:border-slate-700/80">
                <button
                    type="button"
                    onClick={prevMonth}
                    aria-label={t('calendar.prevMonth')}
                    className="touch-target inline-flex items-center justify-center gap-1 px-2.5 sm:px-3.5 py-2 bg-white dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-600 rounded-xl text-slate-700 dark:text-slate-200 hover:text-indigo-700 font-bold text-xs sm:text-sm shadow-2xs transition"
                >
                    <ChevronLeft className="w-4 h-4 sm:hidden" />
                    <span className="hidden sm:inline">{t('calendar.prevMonth')}</span>
                </button>

                <div className="flex items-center gap-2 min-w-0">
                    <h3 className="text-base sm:text-xl font-black text-slate-800 dark:text-slate-100 truncate">
                        {monthTitle}
                    </h3>
                    <button
                        type="button"
                        onClick={goToday}
                        className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-indigo-50 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 hover:bg-indigo-100 dark:hover:bg-indigo-900 transition shrink-0"
                    >
                        {todayLabel}
                    </button>
                </div>

                <button
                    type="button"
                    onClick={nextMonth}
                    aria-label={t('calendar.nextMonth')}
                    className="touch-target inline-flex items-center justify-center gap-1 px-2.5 sm:px-3.5 py-2 bg-white dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-600 rounded-xl text-slate-700 dark:text-slate-200 hover:text-indigo-700 font-bold text-xs sm:text-sm shadow-2xs transition"
                >
                    <span className="hidden sm:inline">{t('calendar.nextMonth')}</span>
                    <ChevronRight className="w-4 h-4 sm:hidden" />
                </button>
            </div>

            {hotelWarnings.length > 0 && (
                <div className="p-3 bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-800/60 space-y-1">
                    {hotelWarnings.map((w, i) => (
                        <div key={i} className="text-xs font-bold text-amber-800 dark:text-amber-300">{w}</div>
                    ))}
                </div>
            )}

            {/* 圖例 */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 sm:px-4 py-2 bg-slate-50/70 dark:bg-slate-900/60 border-b border-slate-200/70 dark:border-slate-800 text-[11px] font-bold text-slate-500 dark:text-slate-400">
                <span className="flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-full bg-indigo-500 inline-block" />{t('calendar.legendFlight')}
                </span>
                <span className="flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-full bg-teal-400 inline-block" />{t('calendar.legendStay')}
                </span>
                <span className="flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-sm bg-teal-600 inline-block" />{t('calendar.legendCheckInOut')}
                </span>
                <span className="flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-full bg-orange-400 inline-block" />{t('calendar.legendActivity')}
                </span>
            </div>

            {/* 週表頭 */}
            <div className="grid grid-cols-7 gap-px bg-slate-200 dark:bg-slate-800">
                {dayNames.map((d, idx) => (
                    <div
                        key={`${d}-${idx}`}
                        className={`bg-slate-50 dark:bg-slate-900 py-2 text-center text-[11px] sm:text-xs font-bold ${
                            idx === 0 ? 'text-rose-500 dark:text-rose-400' : idx === 6 ? 'text-sky-600 dark:text-sky-400' : 'text-slate-500 dark:text-slate-400'
                        }`}
                    >
                        {d}
                    </div>
                ))}
            </div>

            {/* ── 手機端 (< md)：等高點陣月曆 ＋ 下方單日詳情卡 ─────────────── */}
            <div
                className="md:hidden"
                onTouchStart={handleTouchStart}
                onTouchEnd={handleTouchEnd}
                data-testid="mobile-calendar-grid"
            >
                <div className="grid grid-cols-7 gap-px bg-slate-200 dark:bg-slate-800">
                    {days.map((day, idx) => {
                        if (!day) {
                            return <div key={`m-empty-${idx}`} className="bg-slate-50/60 dark:bg-slate-950/50 h-12" />;
                        }
                        const { flights, hotelsForDay, activities } = getDayData(day);
                        const hasCheckInOut = hotelsForDay.some((h) => h.isIn || h.isOut);
                        const hasStay = hotelsForDay.length > 0;
                        const totalCount = flights.length + hotelsForDay.length + activities.length;
                        const isFocus = isToday(day);
                        const isSelected = day === selectedDay;

                        return (
                            <button
                                key={`m-day-${day}`}
                                type="button"
                                onClick={() => setManualSelectedDay(day)}
                                aria-pressed={isSelected}
                                data-testid={`mobile-cal-day-${day}`}
                                className={`h-12 flex flex-col items-center justify-center gap-0.5 transition relative ${
                                    isSelected
                                        ? 'bg-indigo-600 text-white'
                                        : isFocus
                                        ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-200'
                                        : hasCheckInOut
                                        ? 'bg-teal-100/70 dark:bg-teal-950/50 text-slate-800 dark:text-slate-100'
                                        : hasStay
                                        ? 'bg-teal-50/70 dark:bg-teal-950/30 text-slate-800 dark:text-slate-100'
                                        : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 active:bg-slate-100 dark:active:bg-slate-800'
                                }`}
                            >
                                <span className={`text-xs font-extrabold leading-none ${
                                    isFocus && !isSelected ? 'underline decoration-indigo-500 decoration-2 underline-offset-2' : ''
                                }`}>
                                    {day}
                                </span>
                                <div className="flex items-center justify-center gap-0.5 min-h-[10px]">
                                    {flights.length > 0 && (
                                        <span className={`w-1.5 h-1.5 rounded-full ${isSelected ? 'bg-white' : 'bg-indigo-500'}`} />
                                    )}
                                    {hasStay && (
                                        <span className={`w-1.5 h-1.5 rounded-full ${isSelected ? 'bg-teal-200' : hasCheckInOut ? 'bg-teal-600' : 'bg-teal-400'}`} />
                                    )}
                                    {activities.length > 0 && (
                                        <span className={`w-1.5 h-1.5 rounded-full ${isSelected ? 'bg-amber-200' : 'bg-orange-400'}`} />
                                    )}
                                    {totalCount > 3 && (
                                        <span className={`text-[8px] font-black leading-none ml-0.5 ${isSelected ? 'text-indigo-100' : 'text-slate-400 dark:text-slate-400'}`}>
                                            {totalCount}
                                        </span>
                                    )}
                                </div>
                            </button>
                        );
                    })}
                </div>

                {/* 手機端選中日期完整詳情卡 */}
                <div
                    className="p-3.5 bg-slate-50/70 dark:bg-slate-950/60 border-t border-slate-200 dark:border-slate-800 space-y-2.5"
                    data-testid="mobile-calendar-agenda"
                >
                    <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2 text-sm font-black text-slate-800 dark:text-slate-100">
                            <CalendarDays className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                            <span>{formatDateWithWeekday(selectedData.dStr, lang)}</span>
                        </div>
                        <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                            {selectedTotalCount} {lang === 'en' ? 'items' : '項'}
                        </span>
                    </div>

                    {selectedTotalCount === 0 ? (
                        <div className="py-5 text-center text-xs font-medium text-slate-400 dark:text-slate-500 bg-white dark:bg-slate-900 rounded-xl border border-dashed border-slate-200 dark:border-slate-800">
                            {lang === 'en' ? 'No flights, hotels, or activities on this day.' : lang === 'ja' ? 'この日の予定はありません' : '當日尚無航班、住宿或活動排程'}
                        </div>
                    ) : (
                        <div className="space-y-2">
                            {selectedData.flights.map((flight, i) => (
                                <div
                                    key={`mf-${i}`}
                                    className="p-3 rounded-xl bg-indigo-50/80 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/70 flex items-center justify-between gap-2"
                                >
                                    <div className="flex items-center gap-2.5 min-w-0">
                                        <span className="w-8 h-8 rounded-lg bg-indigo-600 text-white flex items-center justify-center shrink-0">
                                            <Plane className="w-4 h-4" />
                                        </span>
                                        <div className="min-w-0">
                                            <div className="text-xs font-extrabold text-indigo-950 dark:text-indigo-100 truncate">
                                                {flight?.ticket?.airline || '航班'} {flight.flightNo || ''}
                                            </div>
                                            <div className="text-xs font-bold text-indigo-700 dark:text-indigo-300 flex items-center gap-1 mt-0.5">
                                                <span>{flight.from}</span>
                                                <ArrowRight className="w-3 h-3 shrink-0" />
                                                <span>{flight.to}</span>
                                            </div>
                                        </div>
                                    </div>
                                    {flight.time && (
                                        <span className="font-mono text-xs font-black text-indigo-700 dark:text-indigo-200 bg-white/80 dark:bg-indigo-900/60 px-2 py-1 rounded-lg shrink-0">
                                            {flight.time}
                                        </span>
                                    )}
                                </div>
                            ))}

                            {selectedData.hotelsForDay.map(({ hotel, isIn, isOut }, i) => (
                                <div
                                    key={`mh-${i}`}
                                    className="p-3 rounded-xl bg-teal-50/80 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800/70 flex items-center gap-2.5"
                                >
                                    <span className="w-8 h-8 rounded-lg bg-teal-600 text-white flex items-center justify-center shrink-0">
                                        <Building2 className="w-4 h-4" />
                                    </span>
                                    <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-1.5 flex-wrap">
                                            {isIn && <span className="text-[10px] font-black bg-teal-600 text-white px-1.5 py-0.5 rounded">Check-in</span>}
                                            {isOut && <span className="text-[10px] font-black bg-teal-700 text-white px-1.5 py-0.5 rounded">Check-out</span>}
                                            {!isIn && !isOut && <span className="text-[10px] font-bold bg-teal-100 dark:bg-teal-900 text-teal-800 dark:text-teal-200 px-1.5 py-0.5 rounded">續住</span>}
                                            <span className="text-xs font-extrabold text-teal-950 dark:text-teal-100 break-words">
                                                {hotel.name}
                                            </span>
                                        </div>
                                        <div className="text-[11px] text-teal-700 dark:text-teal-300 mt-0.5">
                                            {hotel.checkIn} → {hotel.checkOut}
                                        </div>
                                    </div>
                                </div>
                            ))}

                            {selectedData.activities.map((act, i) => (
                                <div
                                    key={`ma-${i}`}
                                    className="p-3 rounded-xl bg-orange-50/80 dark:bg-orange-950/35 border border-orange-200 dark:border-orange-800/60 flex items-start justify-between gap-2"
                                >
                                    <div className="flex items-start gap-2.5 min-w-0">
                                        <span className="w-8 h-8 rounded-lg bg-orange-500 text-white flex items-center justify-center shrink-0 mt-0.5">
                                            <Ticket className="w-4 h-4" />
                                        </span>
                                        <div className="min-w-0">
                                            <div className="text-xs font-extrabold text-orange-950 dark:text-orange-100 break-words">
                                                {act.title}
                                            </div>
                                            {act.location && (
                                                <div className="text-[11px] text-orange-700 dark:text-orange-300 mt-0.5 break-words">
                                                    📍 {act.location}
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                    {act.time && (
                                        <span className="font-mono text-xs font-bold text-orange-800 dark:text-orange-200 bg-white/80 dark:bg-orange-900/60 px-2 py-0.5 rounded-lg shrink-0">
                                            {act.time}
                                        </span>
                                    )}
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </div>

            {/* ── 桌面端 (md+)：完整 7 欄豐富月曆 ──────────────────────────── */}
            <div className="hidden md:grid grid-cols-7 gap-px bg-slate-200 dark:bg-slate-800">
                {days.map((day, idx) => {
                    if (!day) {
                        return <div key={`empty-${idx}`} className="bg-slate-50/50 dark:bg-slate-950/50 min-h-[100px]" />;
                    }

                    const { dStr, flights, hotelsForDay, activities } = getDayData(day);
                    const hasStay = hotelsForDay.length > 0;
                    const hasActivity = activities.length > 0;
                    const isFocus = isToday(day);

                    return (
                        <div
                            key={day}
                            className={`min-h-[100px] p-1.5 transition-colors ${
                                isFocus
                                    ? 'bg-indigo-50 dark:bg-indigo-950/50'
                                    : hasStay || hasActivity
                                    ? 'bg-teal-50/70 dark:bg-teal-950/25'
                                    : 'bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                            }`}
                        >
                            <div className="flex justify-between items-start mb-1">
                                <span className={`w-6 h-6 flex items-center justify-center rounded-full text-xs font-bold ${
                                    isFocus ? 'bg-indigo-600 text-white' : 'text-slate-600 dark:text-slate-300'
                                }`}>
                                    {day}
                                </span>
                                <div className="flex gap-0.5">
                                    {flights.length > 0 && (
                                        <span className="text-[9px] font-bold text-indigo-600 dark:text-indigo-200 bg-indigo-100 dark:bg-indigo-900/70 px-1 rounded">
                                            {flights.length}✈
                                        </span>
                                    )}
                                    {hasStay && (
                                        <span className="text-[9px] font-bold text-teal-600 dark:text-teal-200 bg-teal-100 dark:bg-teal-900/70 px-1 rounded">
                                            🏨
                                        </span>
                                    )}
                                    {hasActivity && (
                                        <span className="text-[9px] font-bold text-orange-600 dark:text-orange-200 bg-orange-100 dark:bg-orange-900/70 px-1 rounded">
                                            🎫
                                        </span>
                                    )}
                                </div>
                            </div>

                            <div className="flex flex-col gap-1 mt-0.5">
                                {hotelsForDay.map(({ hotel, isIn, isOut }, i) => (
                                    <div key={i} className={`p-1 rounded border text-[10px] font-bold leading-tight ${
                                        isOut && !isIn
                                            ? 'bg-teal-100 dark:bg-teal-900/60 border-teal-300 dark:border-teal-700 text-teal-900 dark:text-teal-100'
                                            : 'bg-teal-50 dark:bg-teal-950/60 border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-200'
                                    }`}>
                                        {isIn && <span className="text-[9px] bg-teal-500 text-white rounded px-0.5 mr-0.5">IN</span>}
                                        {isOut && <span className="text-[9px] bg-teal-600 text-white rounded px-0.5 mr-0.5">OUT</span>}
                                        <span className="truncate block">{hotel.name}</span>
                                    </div>
                                ))}

                                {activities.map((act, i) => {
                                    const isStart = act.startDate === dStr;
                                    const isEnd = (act.endDate || act.startDate) === dStr;
                                    const isMulti = act.endDate && act.endDate !== act.startDate;

                                    return (
                                        <div key={`act-${i}`} className={`p-1 rounded border text-[10px] font-bold leading-tight ${
                                            isMulti
                                                ? (isEnd && !isStart
                                                    ? 'bg-orange-100 dark:bg-orange-900/50 border-orange-300 dark:border-orange-700 text-orange-900 dark:text-orange-100'
                                                    : 'bg-orange-50 dark:bg-orange-950/50 border-orange-200 dark:border-orange-800 text-orange-800 dark:text-orange-200')
                                                : 'bg-orange-100 dark:bg-orange-900/50 border-orange-200 dark:border-orange-800 text-orange-800 dark:text-orange-200'
                                        }`}>
                                            {isMulti && isStart && <span className="text-[9px] bg-orange-500 text-white rounded px-0.5 mr-0.5">起</span>}
                                            {isMulti && isEnd && <span className="text-[9px] bg-orange-600 text-white rounded px-0.5 mr-0.5">迄</span>}
                                            <span className="truncate block">🎫 {act.title}</span>
                                        </div>
                                    );
                                })}

                                {flights.map((flight, i) => (
                                    <div key={i} className={`p-1 rounded-md border text-[10px] shadow-sm ${
                                        flight?.ticket?.type === 'normal'
                                            ? 'bg-indigo-50 dark:bg-indigo-950/60 border-indigo-200 dark:border-indigo-800 text-indigo-800 dark:text-indigo-200'
                                            : flight?.ticket?.type === 'reverse'
                                            ? 'bg-purple-50 dark:bg-purple-950/60 border-purple-200 dark:border-purple-800 text-purple-800 dark:text-purple-200'
                                            : 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                                    }`}>
                                        <div className="font-bold flex items-center justify-between mb-0.5 gap-0.5">
                                            <span className="truncate">{flight?.ticket?.airline || '未知航空公司'}</span>
                                            {flight.time && <span className="font-mono text-[9px] shrink-0">{flight.time}</span>}
                                        </div>
                                        <div className="flex items-center gap-0.5 font-bold">
                                            <span className="truncate">{String(flight.from || '??').split(' ')[0]}</span>
                                            <ArrowRight className="w-2.5 h-2.5 shrink-0 opacity-50" />
                                            <span className="truncate">{String(flight.to || '??').split(' ')[0]}</span>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

TripCalendar.propTypes = {
    trips: PropTypes.array.isRequired,
    tripLabels: PropTypes.object,
    extraReservations: PropTypes.array,
};
