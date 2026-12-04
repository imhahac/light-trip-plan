import React from 'react';
import { Plane, Hotel, Ticket, ArrowRight, MapPin, Clock } from 'lucide-react';
import { formatDateWithDay } from '../../utils/dateHelpers';
import HotelStayCard from '../../features/hotels/components/HotelStayCard';

const categoryIcon = {
    attraction: '🎢',
    transport: '🚆',
    dining: '🍽️',
    voucher: '🎫',
    activity: '🏃',
    shopping: '🛍️',
};

export default function TripCategoryView({
    segments = [],
    matchedHotels = [],
    matchedActivities = [],
    layovers = {},
    comboKey,
    onSelectHotelForMap,
    onSelectTripForMap,
}) {
    return (
        <div className="space-y-6 pt-1">
            {segments.length > 0 && (
                <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2 pl-2 border-l-2 border-indigo-300 dark:border-indigo-700">
                        <div className="flex items-center gap-2 text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest">
                            <Plane className="w-3.5 h-3.5 text-indigo-500" /> 航班段次
                        </div>
                        {onSelectTripForMap && (
                            <button
                                type="button"
                                onClick={() => onSelectTripForMap?.(comboKey)}
                                className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
                            >
                                <MapPin className="w-3 h-3" />
                                在地圖上查看
                            </button>
                        )}
                    </div>
                    <div className="pl-3 space-y-2.5">
                        {segments.map((seg, i) => (
                            <div key={seg.id}>
                                <div className="bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700 rounded-xl p-3">
                                    <div className="flex items-center justify-between mb-1.5 gap-2">
                                        <span className="text-[10px] font-bold bg-indigo-100 dark:bg-indigo-900/70 text-indigo-700 dark:text-indigo-300 px-1.5 py-0.5 rounded">
                                            第 {i + 1} 段
                                            {seg.flightNo ? ` · ${seg.flightNo}` : ''}
                                        </span>
                                        <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                                            {formatDateWithDay(seg.date)} {seg.time}
                                            {seg.arrivalTime ? ` → ${seg.arrivalTime}` : ''}
                                        </span>
                                    </div>
                                    <div className="flex items-center gap-2 font-bold text-slate-800 dark:text-slate-100 text-sm">
                                        <span>{seg.from}</span>
                                        <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                        <span>{seg.to}</span>
                                    </div>
                                </div>
                                {layovers[seg.id] && (
                                    <div className="py-1.5 pl-3 border-l-2 border-dashed border-slate-200 dark:border-slate-700 ml-3 my-1">
                                        <span
                                            className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                                                layovers[seg.id].isTight
                                                    ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                                                    : 'bg-white dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                                            }`}
                                        >
                                            <Clock className="w-3 h-3" />
                                            轉機停留 {layovers[seg.id].text}
                                            {layovers[seg.id].code ? ` (${layovers[seg.id].code})` : ''}
                                        </span>
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {matchedHotels.length > 0 && (
                <div className="space-y-2.5">
                    <div className="flex items-center gap-2 text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest pl-2 border-l-2 border-teal-300 dark:border-teal-700">
                        <Hotel className="w-3.5 h-3.5 text-teal-500" /> 住宿安排
                    </div>
                    <div className="pl-3 grid grid-cols-1 gap-2.5">
                        {matchedHotels.map((hotel) => (
                            <HotelStayCard
                                key={hotel.id}
                                hotel={hotel}
                                onClick={() => onSelectHotelForMap?.(hotel.id, comboKey)}
                            />
                        ))}
                    </div>
                </div>
            )}

            {matchedActivities.length > 0 && (
                <div className="space-y-2.5">
                    <div className="flex items-center gap-2 text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest pl-2 border-l-2 border-amber-300 dark:border-amber-700">
                        <Ticket className="w-3.5 h-3.5 text-amber-500" /> 票券與活動
                    </div>
                    <div className="pl-3 grid grid-cols-1 gap-2.5">
                        {matchedActivities.map((v) => (
                            <div
                                key={v.id}
                                className="flex flex-col text-sm font-bold text-slate-800 dark:text-slate-100 bg-amber-50/40 dark:bg-amber-950/30 p-3 rounded-xl border border-amber-200/70 dark:border-amber-800/60 shadow-xs"
                            >
                                <div className="flex items-center justify-between gap-2 mb-1.5">
                                    <div className="flex items-center gap-2 min-w-0">
                                        <span>{categoryIcon[v.category] || '🎫'}</span>
                                        <span className="truncate">{v.title}</span>
                                    </div>
                                    <span className="text-[10px] font-mono text-amber-700 dark:text-amber-300 shrink-0">
                                        {formatDateWithDay(v.startDate)}
                                    </span>
                                </div>
                                {v.location && (
                                    <div className="flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                                        <MapPin className="w-3 h-3 shrink-0" />
                                        <span className="truncate">{v.location}</span>
                                    </div>
                                )}
                                {v.notes && (
                                    <div className="text-[11px] text-slate-500 dark:text-slate-400 font-normal border-t border-amber-200/50 dark:border-amber-900/50 pt-1.5 mt-1">
                                        {v.notes}
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}
