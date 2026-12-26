/**
 * DayTabsStrip.jsx
 * U4 模組化拆分：自 DayPlanTimeline.jsx 抽離的每日標籤橫向滑動列（支援拖曳跨日）
 */

import React from 'react';
import { getWeekdayMeta } from '../../utils/dateHelpers';
import { filterItemsByMember } from '../../utils/memberFilter';

export default function DayTabsStrip({
    tripDays = [],
    lang,
    selectedDayIndex,
    dayPlacesMap,
    activeMemberFilter,
    dayTabRefs,
    dragOverDayIdx,
    onSelectDay,
    onDragOverDay,
    onDragLeaveDay,
    onDropOnDay,
    onOpenCompanion = null,
    companionBtnLabel = '',
    tripIsOngoing = false,
}) {
    return (
        <div className="sticky top-[53px] md:static z-30 -mx-2 px-2 py-1.5 md:mx-0 md:px-0 md:py-0 bg-white/95 dark:bg-slate-900/95 md:bg-transparent backdrop-blur-md border-b border-slate-100 dark:border-slate-800 md:border-0 flex items-center gap-1.5 overflow-x-auto scrollbar-none">
            {onOpenCompanion && companionBtnLabel && (
                <button
                    type="button"
                    onClick={onOpenCompanion}
                    className={`sm:hidden shrink-0 min-h-[40px] px-3 rounded-xl text-xs font-extrabold whitespace-nowrap flex items-center gap-1 transition shadow-xs ${
                        tripIsOngoing
                            ? 'bg-emerald-600 text-white'
                            : 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-800'
                    }`}
                >
                    <span>🧭 {companionBtnLabel}</span>
                </button>
            )}
            {tripDays.map((day, idx) => {
                const meta = getWeekdayMeta(day.date, lang);
                const isSelected = selectedDayIndex === idx;
                const count = filterItemsByMember(dayPlacesMap[idx] || [], activeMemberFilter).length;
                const weekdayColorClass = isSelected
                    ? (meta?.isSunday ? 'text-rose-200' : meta?.isSaturday ? 'text-sky-200' : 'text-indigo-100')
                    : (meta?.isSunday ? 'text-rose-500 dark:text-rose-400' : meta?.isSaturday ? 'text-sky-600 dark:text-sky-400' : 'text-slate-400 dark:text-slate-400');

                return (
                    <button
                        key={day.date}
                        ref={(el) => { if (dayTabRefs?.current) dayTabRefs.current[idx] = el; }}
                        onClick={() => onSelectDay(idx)}
                        onDragOver={(e) => { e.preventDefault(); onDragOverDay(idx); }}
                        onDragLeave={() => onDragLeaveDay()}
                        onDrop={(e) => { e.preventDefault(); onDropOnDay(idx); }}
                        className={`min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition flex items-center gap-1.5 ${
                            dragOverDayIdx === idx
                                ? 'bg-emerald-600 text-white ring-2 ring-emerald-300 scale-105'
                                : isSelected
                                    ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/20'
                                    : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 border border-gray-200 dark:border-slate-700'
                        }`}
                    >
                        <span>Day {day.dayIndex}</span>
                        <span className={`text-[11px] font-semibold ${isSelected ? 'opacity-90' : 'text-slate-500 dark:text-slate-400'}`}>
                            · {meta ? meta.shortDate : day.date.slice(5)}
                        </span>
                        {meta && (
                            <span className={`text-[11px] font-bold ${weekdayColorClass}`}>
                                {meta.label}
                            </span>
                        )}
                        {count > 0 && (
                            <span className={`ml-0.5 text-[10px] px-1.5 py-0.2 rounded-full tabular-nums font-semibold ${
                                isSelected
                                    ? 'bg-white/20 text-white'
                                    : 'bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-300'
                            }`}>
                                {count}
                            </span>
                        )}
                    </button>
                );
            })}
        </div>
    );
}
