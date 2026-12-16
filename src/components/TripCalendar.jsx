/**
 * TripCalendar.jsx ── 系統月曆檢視元件
 *
 * 修復記錄：
 *   v7.1 - 月曆改為週日起始
 *   v7.1 - 住宿警告改為直接使用 trip.hotelWarnings（來自 useItinerary），避免重複計算
 */
import React, { useState } from 'react';
import PropTypes from 'prop-types';
import { ArrowRight } from 'lucide-react';
import { buildReadableTripLabel } from '../hooks/useItinerary';
import { useI18n } from '../i18n';

export default function TripCalendar({ trips = [], tripLabels = {} }) {
    const { t } = useI18n();
    const [currentMonth, setCurrentMonth] = useState(new Date());

    // 展平所有航段與住宿
    const allSegments = trips.flatMap(t => t.segments || []);
    const allHotels   = trips.flatMap(t => t.matchedHotels || []);
    const allActivities = trips.flatMap(t => t.matchedActivities || []);

    const getDaysInMonth  = (y, m) => new Date(y, m + 1, 0).getDate();

    // 週日起始：getDay() 回傳 0=週日，直接使用即可
    const getFirstDayOfMonth = (y, m) => new Date(y, m, 1).getDay(); // 0=Sun ... 6=Sat

    const prevMonth = () => setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth() - 1, 1));
    const nextMonth = () => setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth() + 1, 1));

    const year  = currentMonth.getFullYear();
    const month = currentMonth.getMonth();
    const daysInMonth = getDaysInMonth(year, month);
    const firstDay    = getFirstDayOfMonth(year, month);

    const days = [];
    for (let i = 0; i < firstDay; i++) days.push(null);
    for (let i = 1; i <= daysInMonth; i++) days.push(i);

    const isToday = (day) => {
        const today = new Date();
        return day === today.getDate() && month === today.getMonth() && year === today.getFullYear();
    };

    const toDateStr = (day) =>
        `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

    const getFlightsForDay = (day) => {
        const dateStr = toDateStr(day);
        return allSegments.filter(seg => seg.date === dateStr);
    };

    const getHotelsForDay = (day) => {
        const dateStr = toDateStr(day);
        return allHotels.filter(h => {
            if (!h.checkIn || !h.checkOut) return false;
            return dateStr >= h.checkIn && dateStr < h.checkOut;
        });
    };

    const getActivitiesForDay = (day) => {
        const dateStr = toDateStr(day);
        return allActivities.filter(a => {
            if (!a.startDate) return false;
            const start = a.startDate;
            const end = a.endDate || a.startDate;
            return dateStr >= start && dateStr <= end;
        });
    };

    // ✅ 直接彙整未封存且未過期 trips 中已計算好的 hotelWarnings，並使用易讀行程名稱取代內部 ticket ID
    const hotelWarnings = trips
        .filter(trip => !trip.isPast && !trip.isArchived)
        .flatMap(trip => {
            const warns = trip.hotelWarnings || [];
            if (!warns.length) return [];
            const label = tripLabels[trip.id] || trip.customLabel || buildReadableTripLabel(trip);
            return warns.map(w => `[${label}] ${w.replace(/^⚠️\s*/, '')}`);
        })
        .map(w => `⚠️ ${w}`);

    // 週日起始的表頭（依語系自動切換，將週一起始之 vacay.weekdays 旋轉為週日起始）
    const monFirstDays = t('vacay.weekdays');
    const dayNames = Array.isArray(monFirstDays) && monFirstDays.length === 7
        ? [monFirstDays[6], ...monFirstDays.slice(0, 6)]
        : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const localeMonths = t('vacay.months');
    const monthNames = Array.isArray(localeMonths) && localeMonths.length === 12
        ? localeMonths
        : ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    return (
        <div className="bg-white rounded-xl shadow-sm border border-slate-100 overflow-hidden">
            <div className="flex items-center justify-between p-4 bg-slate-50 border-b border-slate-100">
                <button onClick={prevMonth}
                    className="px-3.5 py-2 bg-white dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-600 rounded-lg text-slate-700 dark:text-slate-200 hover:text-indigo-700 hover:border-indigo-300 font-bold shadow-2xs transition">
                    {t('calendar.prevMonth')}
                </button>
                <h3 className="text-xl font-black text-slate-800">{t('calendar.monthTitle', { year, month: monthNames[month] })}</h3>
                <button onClick={nextMonth}
                    className="px-3.5 py-2 bg-white dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-600 rounded-lg text-slate-700 dark:text-slate-200 hover:text-indigo-700 hover:border-indigo-300 font-bold shadow-2xs transition">
                    {t('calendar.nextMonth')}
                </button>
            </div>

            {hotelWarnings.length > 0 && (
                <div className="p-3 bg-amber-50 border-b border-amber-200 space-y-1">
                    {hotelWarnings.map((w, i) => (
                        <div key={i} className="text-xs font-bold text-amber-700">{w}</div>
                    ))}
                </div>
            )}

            {/* 圖例 */}
            <div className="flex items-center gap-4 px-4 py-2 bg-slate-50 border-b border-slate-100
                text-[11px] font-bold text-slate-500">
                <span className="flex items-center gap-1">
                    <span className="w-3 h-3 rounded-sm bg-indigo-200 inline-block" />{t('calendar.legendFlight')}
                </span>
                <span className="flex items-center gap-1">
                    <span className="w-3 h-3 rounded-sm bg-teal-100 border border-teal-300 inline-block" />{t('calendar.legendStay')}
                </span>
                <span className="flex items-center gap-1">
                    <span className="w-3 h-3 rounded-sm bg-teal-300 inline-block" />{t('calendar.legendCheckInOut')}
                </span>
                <span className="flex items-center gap-1">
                    <span className="w-3 h-3 rounded-sm bg-orange-100 border border-orange-300 inline-block" />{t('calendar.legendActivity')}
                </span>
            </div>

            {/* 週表頭 */}
            <div className="grid grid-cols-7 gap-px bg-slate-200">
                {dayNames.map(d => (
                    <div key={d} className="bg-slate-50 p-2 text-center text-xs font-bold text-slate-500">
                        {d}
                    </div>
                ))}
            </div>

            {/* 日曆格子 */}
            <div className="grid grid-cols-7 gap-px bg-slate-200">
                {days.map((day, idx) => {
                    if (!day) return (
                        <div key={`empty-${idx}`} className="bg-slate-50/50 min-h-[100px]" />
                    );

                    const flights    = getFlightsForDay(day);
                    const stayHotels = getHotelsForDay(day);
                    const dayActivities = getActivitiesForDay(day);
                    const dStr       = toDateStr(day);
                    const hasCheckIn  = allHotels.some(h => h.checkIn  === dStr);
                    const hasCheckOut = allHotels.some(h => h.checkOut === dStr);
                    const hasStay    = stayHotels.length > 0;
                    const hasActivity = dayActivities.length > 0;
                    const isFocus    = isToday(day);

                    return (
                        <div
                            key={day}
                            className={`min-h-[100px] p-1.5 transition-colors ${
                                isFocus
                                    ? 'bg-indigo-50'
                                    : hasStay || hasCheckIn || hasCheckOut || hasActivity
                                    ? 'bg-teal-50'
                                    : 'bg-white hover:bg-slate-50'
                            }`}
                        >
                            <div className="flex justify-between items-start mb-1">
                                <span className={`w-6 h-6 flex items-center justify-center rounded-full
                                    text-xs font-bold ${isFocus ? 'bg-indigo-600 text-white' : 'text-slate-600'}`}>
                                    {day}
                                </span>
                                <div className="flex gap-0.5">
                                    {flights.length > 0 && (
                                        <span className="text-[9px] font-bold text-indigo-500
                                            bg-indigo-100 px-1 rounded">
                                            {flights.length}✈
                                        </span>
                                    )}
                                    {(hasStay || hasCheckIn || hasCheckOut) && (
                                        <span className="text-[9px] font-bold text-teal-600
                                            bg-teal-100 px-1 rounded">
                                            🏨
                                        </span>
                                    )}
                                    {hasActivity && (
                                        <span className="text-[9px] font-bold text-orange-600
                                            bg-orange-100 px-1 rounded">
                                            🎫
                                        </span>
                                    )}
                                </div>
                            </div>

                            <div className="flex flex-col gap-1 mt-0.5">
                                {/* 住宿區塊 */}
                                {allHotels.map((h, i) => {
                                    if (!h.checkIn || !h.checkOut) return null;
                                    const isIn  = h.checkIn  === dStr;
                                    const isOut = h.checkOut === dStr;
                                    const isStay = dStr > h.checkIn && dStr < h.checkOut;
                                    if (!isIn && !isOut && !isStay) return null;

                                    return (
                                        <div key={i} className={`p-1 rounded border text-[10px]
                                            font-bold leading-tight ${
                                            isOut && !isIn
                                                ? 'bg-teal-100 border-teal-300 text-teal-900'
                                                : 'bg-teal-50 border-teal-200 text-teal-800'
                                        }`}>
                                            {isIn  && <span className="text-[9px] bg-teal-500 text-white rounded px-0.5 mr-0.5">IN</span>}
                                            {isOut && <span className="text-[9px] bg-teal-600 text-white rounded px-0.5 mr-0.5">OUT</span>}
                                            <span className="truncate block">{h.name}</span>
                                        </div>
                                    );
                                })}

                                {/* 活動 */}
                                {dayActivities.map((act, i) => {
                                    const isStart = act.startDate === dStr;
                                    const isEnd = (act.endDate || act.startDate) === dStr;
                                    const isMulti = act.endDate && act.endDate !== act.startDate;

                                    return (
                                        <div key={`act-${i}`} className={`p-1 rounded border text-[10px] font-bold leading-tight ${
                                            isMulti 
                                                ? (isEnd && !isStart ? 'bg-orange-100 border-orange-300 text-orange-900' : 'bg-orange-50 border-orange-200 text-orange-800')
                                                : 'bg-orange-100 border-orange-200 text-orange-800'
                                        }`}>
                                            {isMulti && isStart && <span className="text-[9px] bg-orange-500 text-white rounded px-0.5 mr-0.5">起</span>}
                                            {isMulti && isEnd && <span className="text-[9px] bg-orange-600 text-white rounded px-0.5 mr-0.5">迄</span>}
                                            <span className="truncate block">🎫 {act.title}</span>
                                        </div>
                                    );
                                })}

                                {/* 航班 */}
                                {flights.map((flight, i) => (
                                    <div key={i} className={`p-1 rounded-md border text-[10px] shadow-sm ${
                                        flight?.ticket?.type === 'normal'
                                            ? 'bg-indigo-50 border-indigo-200 text-indigo-800'
                                            : flight?.ticket?.type === 'reverse'
                                            ? 'bg-purple-50 border-purple-200 text-purple-800'
                                            : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                    }`}>
                                        <div className="font-bold flex items-center justify-between
                                            mb-0.5 gap-0.5">
                                            <span className="truncate">
                                                {flight?.ticket?.airline || '未知航空公司'}
                                            </span>
                                            {flight.time && (
                                                <span className="font-mono text-[9px] shrink-0">
                                                    {flight.time}
                                                </span>
                                            )}
                                        </div>
                                        <div className="flex items-center gap-0.5 font-bold">
                                            <span className="truncate">{flight.from.split(' ')[0]}</span>
                                            <ArrowRight className="w-2.5 h-2.5 shrink-0 opacity-50" />
                                            <span className="truncate">{flight.to.split(' ')[0]}</span>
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
    tripLabels: PropTypes.object
};