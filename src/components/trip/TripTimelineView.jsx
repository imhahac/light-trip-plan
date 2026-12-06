import React from 'react';
import {
    Clock,
    Tag,
    BedDouble,
    MapPin,
    ArrowUpRight,
    Calendar,
    Plus,
    MoreVertical,
} from 'lucide-react';
import { formatDateWithDay } from '../../utils/dateHelpers';
import FlightItem from './FlightItem';
import HotelStayCard from '../../features/hotels/components/HotelStayCard';
import { useI18n } from '../../i18n';

const categoryIcon = {
    attraction: '🎢',
    transport: '🚆',
    dining: '🍽️',
    voucher: '🎫',
    activity: '🏃',
    shopping: '🛍️',
};

export default function TripTimelineView({
    schedule = [],
    displayOptions = {},
    segments = [],
    layovers = {},
    flightMetaMap = {},
    tripLabels = {},
    comboKey,
    tripIdOptions = [],
    onRemoveSegment,
    onMoveSegmentToTrip,
    onSelectTripForMap,
    onSelectHotelForMap,
    onJumpToDay,
    onSelectDayPlacesForMap,
}) {
    const { t, lang } = useI18n();
    const showPlaces = displayOptions.places !== false;

    return (
        <div className="space-y-0 w-full min-w-0">
            {schedule.map((entry) => {
                // 折疊間隔條（跨距超過安全閾值時顯示，避免極端長天期外站票 DOM 爆炸）
                if (entry.type === 'gap') {
                    return (
                        <div
                            key={entry.id}
                            className="relative pl-5 sm:pl-7 py-2.5 border-l-2 border-dashed border-slate-200 dark:border-slate-700 min-w-0"
                        >
                            <div className="absolute -left-[7px] top-3.5 w-3 h-3 rounded-full bg-slate-200 dark:bg-slate-700 border-2 border-white dark:border-slate-900 flex items-center justify-center" />
                            <div className="flex flex-wrap items-center gap-2 px-3 py-2 rounded-lg bg-slate-50/80 dark:bg-slate-800/50 border border-dashed border-slate-200 dark:border-slate-700 text-xs text-slate-500 dark:text-slate-400">
                                <MoreVertical className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                <span className="font-bold">
                                    中間相隔 {entry.gapDays} 天（{entry.fromDate} ~ {entry.toDate}）
                                </span>
                                {displayOptions.hotels &&
                                    entry.stayingHotels?.length > 0 && (
                                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-700 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/50 px-2 py-0.5 rounded-full border border-teal-200/70 dark:border-teal-800">
                                            <BedDouble className="w-3 h-3" />
                                            續住：{entry.stayingHotels.map((h) => h.name).join('、')}
                                        </span>
                                    )}
                            </div>
                        </div>
                    );
                }

                const day = entry;
                const hasPlaces = showPlaces && day.dayPlaces?.length > 0;
                const hasVisibleContent =
                    (displayOptions.flights && day.flights.length > 0) ||
                    (displayOptions.hotels &&
                        (day.checkIns.length > 0 || day.checkOuts.length > 0)) ||
                    (displayOptions.activities && day.activities.length > 0) ||
                    hasPlaces;

                // 精簡單行：真正無排程的「自由日」 vs. 原本有項目但被篩選開關隱藏
                if (day.isFreeDay || !hasVisibleContent) {
                    const isFilteredOut = !day.isFreeDay && !hasVisibleContent;
                    return (
                        <div
                            key={day.dateStr}
                            className="relative pl-5 sm:pl-7 py-2.5 border-l-2 border-indigo-100 dark:border-slate-700 last:border-transparent min-w-0"
                        >
                            <div className="absolute -left-[7px] top-4 w-3 h-3 rounded-full bg-slate-300 dark:bg-slate-600 border-2 border-white dark:border-slate-900" />
                            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50/70 dark:bg-slate-800/40 border border-slate-200/70 dark:border-slate-700/70">
                                <div className="flex flex-wrap items-center gap-2 min-w-0">
                                    <span className="text-xs font-black text-slate-600 dark:text-slate-300">
                                        Day {day.dayNum}
                                    </span>
                                    <span className="text-xs font-semibold text-slate-400 dark:text-slate-500">
                                        {formatDateWithDay(day.dateStr)}
                                    </span>
                                    {displayOptions.hotels &&
                                        day.stayingHotels?.map((h) => (
                                            <button
                                                key={`stay-${h.id}`}
                                                type="button"
                                                onClick={() => onSelectHotelForMap?.(h.id, comboKey)}
                                                className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-700 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/50 hover:bg-teal-100 dark:hover:bg-teal-900/60 px-2 py-0.5 rounded-full border border-teal-200/70 dark:border-teal-800 transition truncate max-w-[220px]"
                                                title={`點擊在地圖查看：${h.name}`}
                                            >
                                                <BedDouble className="w-3 h-3 shrink-0" />
                                                <span className="truncate">續住：{h.name}</span>
                                            </button>
                                        ))}
                                    <span className="text-[11px] text-slate-400 dark:text-slate-500">
                                        {isFilteredOut ? '此日項目已篩選隱藏' : '自由日'}
                                    </span>
                                </div>

                                {!isFilteredOut && onJumpToDay && day.dayPlacesIndex !== null && (
                                    <button
                                        type="button"
                                        onClick={() => onJumpToDay(day.dayPlacesIndex)}
                                        className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 px-2 py-0.5 rounded-lg border border-emerald-200/80 dark:border-emerald-800 transition shrink-0"
                                    >
                                        <Plus className="w-3 h-3" />
                                        排行程
                                    </button>
                                )}
                            </div>
                        </div>
                    );
                }

                // 完整事件日
                return (
                    <div
                        key={day.dateStr}
                        className="relative pl-5 sm:pl-7 py-3.5 border-l-2 border-indigo-200/80 dark:border-indigo-900/70 last:border-transparent min-w-0"
                    >
                        <div className="absolute -left-[9px] top-4 w-4 h-4 rounded-full bg-indigo-500 dark:bg-indigo-400 border-[3px] border-white dark:border-slate-900 shadow-xs" />

                        {/* 日期標題列 */}
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                            <div className="flex items-baseline gap-2 min-w-0">
                                <h4 className="text-base sm:text-lg font-black text-indigo-950 dark:text-indigo-200">
                                    Day {day.dayNum}
                                </h4>
                                <span className="text-xs sm:text-sm font-bold text-slate-500 dark:text-slate-400">
                                    {formatDateWithDay(day.dateStr, lang)}
                                </span>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                                {hasPlaces && onSelectDayPlacesForMap && (
                                    <button
                                        type="button"
                                        onClick={() => onSelectDayPlacesForMap(day.dayPlaces, day.dateStr)}
                                        className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 text-slate-600 dark:text-slate-300 hover:text-indigo-700 dark:hover:text-indigo-300 border border-slate-200/80 dark:border-slate-700 transition"
                                        title={t('tripTimeline.dayMapHint')}
                                    >
                                        <MapPin className="w-3 h-3" />
                                        <span className="hidden sm:inline">{t('tripTimeline.dayMapBtn')}</span>
                                    </button>
                                )}
                                {onJumpToDay && day.dayPlacesIndex !== null && (
                                    <button
                                        type="button"
                                        onClick={() => onJumpToDay(day.dayPlacesIndex)}
                                        className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 transition"
                                    >
                                        <Calendar className="w-3 h-3" />
                                        <span>{t('tripTimeline.jumpToDayBtn', { day: day.dayPlacesIndex + 1 })}</span>
                                        <ArrowUpRight className="w-3 h-3" />
                                    </button>
                                )}
                            </div>
                        </div>

                        <div className="space-y-2.5 min-w-0">
                            {/* 飯店退房 */}
                            {displayOptions.hotels &&
                                day.checkOuts.map((h) => (
                                    <button
                                        key={`out-${h.id}`}
                                        type="button"
                                        onClick={() => onSelectHotelForMap?.(h.id, comboKey)}
                                        className="w-full text-left flex items-center gap-2 p-2.5 bg-slate-50 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 text-xs sm:text-sm font-bold text-slate-700 dark:text-slate-200 shadow-xs transition min-w-0 overflow-hidden"
                                    >
                                        <span className="bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300 px-1.5 py-0.5 rounded text-[10px] font-extrabold shrink-0">
                                            OUT
                                        </span>
                                        <span className="truncate">辦理退房：{h.name}</span>
                                    </button>
                                ))}

                            {/* 航班段次（登機證風格＋轉機膠囊） */}
                            {displayOptions.flights &&
                                day.flights.map((seg) => {
                                    const meta = flightMetaMap[seg.id] || {};
                                    return (
                                        <FlightItem
                                            key={seg.id}
                                            seg={seg}
                                            isFirst={segments[0]?.id === seg.id}
                                            isLast={segments[segments.length - 1]?.id === seg.id}
                                            layover={layovers[seg.id]}
                                            flightDurationText={meta.durationText}
                                            dayDelta={meta.dayDelta || 0}
                                            tripLabels={tripLabels}
                                            onRemove={onRemoveSegment}
                                            onMove={onMoveSegmentToTrip}
                                            onSelectMap={onSelectTripForMap}
                                            comboKey={comboKey}
                                            tripIdOptions={tripIdOptions}
                                        />
                                    );
                                })}

                            {/* 票券與活動 */}
                            {displayOptions.activities &&
                                day.activities.map((act) => (
                                    <div
                                        key={act.id}
                                        className="flex items-start gap-3 p-3 bg-amber-50/60 dark:bg-amber-950/30 rounded-xl border border-amber-200/80 dark:border-amber-800/60 shadow-xs min-w-0 overflow-hidden"
                                    >
                                        <div
                                            className="text-lg mt-0.5 shrink-0"
                                            title={act.category}
                                        >
                                            {categoryIcon[act.category] || '🎫'}
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            <div className="font-bold text-amber-950 dark:text-amber-100 text-sm sm:text-base truncate">
                                                {act.title}
                                            </div>
                                            {(act.time || act.location || act.notes) && (
                                                <div className="text-xs text-amber-800 dark:text-amber-300 mt-1 flex flex-wrap gap-2 items-center">
                                                    {act.time && (
                                                        <span className="font-mono bg-amber-100/80 dark:bg-amber-900/60 border border-amber-200 dark:border-amber-700 px-1.5 py-0.5 rounded inline-flex items-center shrink-0">
                                                            <Clock className="w-3 h-3 mr-1" />
                                                            {act.time}
                                                        </span>
                                                    )}
                                                    {act.location && (
                                                        <span className="truncate max-w-[220px]">
                                                            📍 {act.location}
                                                        </span>
                                                    )}
                                                    {act.notes && (
                                                        <span className="text-amber-700/80 dark:text-amber-400 truncate max-w-[220px] inline-flex items-center border-l border-amber-200 dark:border-amber-800 pl-2">
                                                            <Tag className="w-3 h-3 mr-1 shrink-0" />
                                                            {act.notes}
                                                        </span>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                ))}

                            {/* 當日景點摘要（與 DayPlanTimeline 整合） */}
                            {hasPlaces && (
                                <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800/60 shadow-xs">
                                    <div className="flex items-center justify-between gap-2 mb-1.5">
                                        <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-emerald-800 dark:text-emerald-200">
                                            <MapPin className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                            當日行程（{day.dayPlaces.length} 個景點）
                                        </span>
                                        {onJumpToDay && day.dayPlacesIndex !== null && (
                                            <button
                                                type="button"
                                                onClick={() => onJumpToDay(day.dayPlacesIndex)}
                                                className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 hover:underline shrink-0"
                                            >
                                                編輯行程 →
                                            </button>
                                        )}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        {day.dayPlaces.slice(0, 4).map((p, idx) => (
                                            <span
                                                key={p.id || idx}
                                                className="inline-flex items-center gap-1 text-[11px] font-semibold bg-white/90 dark:bg-slate-900/70 text-emerald-900 dark:text-emerald-200 px-2 py-0.5 rounded-md border border-emerald-200/70 dark:border-emerald-800/70 max-w-[180px]"
                                            >
                                                {p.startTime && (
                                                    <span className="font-mono text-[10px] text-emerald-600 dark:text-emerald-400 shrink-0">
                                                        {p.startTime}
                                                    </span>
                                                )}
                                                <span className="truncate">{p.name}</span>
                                            </span>
                                        ))}
                                        {day.dayPlaces.length > 4 && (
                                            <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 px-1">
                                                +{day.dayPlaces.length - 4} 站
                                            </span>
                                        )}
                                    </div>
                                </div>
                            )}

                            {/* 飯店入住 */}
                            {displayOptions.hotels &&
                                day.checkIns.map((h) => (
                                    <div
                                        key={`in-${h.id}`}
                                        className="flex flex-col p-2.5 bg-teal-50/70 dark:bg-teal-950/30 rounded-xl border border-teal-200/80 dark:border-teal-800/60 shadow-xs min-w-0 overflow-hidden"
                                    >
                                        <div className="flex items-center justify-between gap-2 font-bold text-teal-900 dark:text-teal-100 mb-2 min-w-0 text-xs sm:text-sm">
                                            <div className="flex items-center gap-2 min-w-0">
                                                <span className="bg-teal-600 text-white px-1.5 py-0.5 rounded text-[10px] font-extrabold shrink-0">
                                                    IN
                                                </span>
                                                <span className="truncate">辦理入住：{h.name}</span>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => onSelectHotelForMap?.(h.id, comboKey)}
                                                className="text-[11px] font-bold text-teal-700 dark:text-teal-300 hover:underline shrink-0"
                                            >
                                                定位地圖
                                            </button>
                                        </div>
                                        <HotelStayCard
                                            hotel={h}
                                            onClick={() => onSelectHotelForMap?.(h.id, comboKey)}
                                        />
                                    </div>
                                ))}

                            {/* 當日續住提示（有其他事件但同時續住某飯店時） */}
                            {displayOptions.hotels &&
                                day.stayingHotels?.length > 0 &&
                                day.checkIns.length === 0 && (
                                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                        {day.stayingHotels.map((h) => (
                                            <button
                                                key={`stay-active-${h.id}`}
                                                type="button"
                                                onClick={() => onSelectHotelForMap?.(h.id, comboKey)}
                                                className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-teal-700 dark:text-teal-300 bg-teal-50/80 dark:bg-teal-950/40 hover:bg-teal-100 dark:hover:bg-teal-900/50 px-2.5 py-1 rounded-lg border border-teal-200/70 dark:border-teal-800/70 transition"
                                            >
                                                <BedDouble className="w-3.5 h-3.5 shrink-0" />
                                                <span className="truncate max-w-[240px]">
                                                    續住：{h.name}
                                                </span>
                                            </button>
                                        ))}
                                    </div>
                                )}
                        </div>
                    </div>
                );
            })}
        </div>
    );
}
