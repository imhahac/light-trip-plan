/**
 * TripTimeline.jsx ── 實際飛行配對與全景時間軸元件
 */
import React, { useState, useMemo, useCallback } from 'react';
import PropTypes from 'prop-types';
import {
    Clock,
    Plane,
    Hotel,
    Ticket,
    MapPin,
    CheckCircle,
    X,
    LayoutList,
    Search,
    ChevronsUpDown,
    PlusCircle,
} from 'lucide-react';
import { useLocalStorage } from '../hooks/useLocalStorage';
import TripCard from './TripCard';
import { TripPropType } from '../types/propTypes';
import { STORAGE_KEYS } from '../constants/storageKeys';
import { getAirportTimeZone } from '../utils/googleSync/mapper';
import { useI18n } from '../i18n';

export default function TripTimeline({
    trips,
    tripLabels,
    onUpdateLabel,
    overrideState,
    onRemoveSegment,
    onRestoreSegment,
    onMoveSegmentToTrip,
    onSelectHotelForMap,
    onSelectTripForMap,
    onClearAllOverrides,
    placesByDateMap = null,
    onJumpToDay = null,
    onSelectDayPlacesForMap = null,
    onGoToReservations = null,
    showLocalSearch = false,
    stickyOffsetClass = 'top-[64px]',
    scopedToActiveTrip = false,
}) {
    const { t } = useI18n();
    const [editingLabelId, setEditingLabelId] = useState(null);
    const [editLabelValue, setEditLabelValue] = useState('');
    const [localQuery, setLocalQuery] = useState('');
    const [collapsedMap, setCollapsedMap] = useState({});

    // ── 視圖狀態（持久化） ──
    const [showFuture, setShowFuture] = useLocalStorage(
        STORAGE_KEYS.TIMELINE_SHOW_FUTURE,
        true
    );
    const [showPast, setShowPast] = useLocalStorage(
        STORAGE_KEYS.TIMELINE_SHOW_PAST,
        true
    );
    const [viewMode, setViewMode] = useLocalStorage(
        STORAGE_KEYS.TIMELINE_VIEW_MODE,
        'time'
    ); // 'time' or 'category'

    const [displayOptions, setDisplayOptions] = useLocalStorage(
        STORAGE_KEYS.TIMELINE_DISPLAY_OPTIONS,
        {
            flights: true,
            hotels: true,
            activities: true,
            places: true,
        }
    );

    const safeTrips = useMemo(() => trips || [], [trips]);
    const tripIdOptions = useMemo(() => safeTrips.map((t) => t.id), [safeTrips]);
    const hasOverrides = Boolean(
        Object.keys(overrideState?.segTripId || {}).length ||
            (overrideState?.removedSegIds || []).length
    );

    const toggleOption = (option) => {
        setDisplayOptions((prev) => ({
            ...prev,
            [option]: prev[option] === false,
        }));
    };

    const hasPlacesIntegration = Boolean(placesByDateMap);

    const displayOptionsConfig = useMemo(() => {
        const base = [
            { key: 'flights', label: t('tripTimeline.optFlights'), icon: Plane },
            { key: 'hotels', label: t('tripTimeline.optHotels'), icon: Hotel },
            { key: 'activities', label: t('tripTimeline.optActivities'), icon: Ticket },
        ];
        if (hasPlacesIntegration) {
            base.push({ key: 'places', label: t('tripTimeline.optPlaces'), icon: MapPin });
        }
        return base;
    }, [hasPlacesIntegration, t]);

    const getOptionClass = (key) => {
        const isActive = displayOptions[key] !== false;
        return isActive
            ? 'bg-white dark:bg-slate-800 text-indigo-700 dark:text-indigo-300 shadow-xs border border-indigo-200/70 dark:border-indigo-700/70'
            : 'bg-transparent text-slate-500 dark:text-slate-400 hover:bg-slate-200/50 dark:hover:bg-slate-800/70 hover:text-slate-700 dark:hover:text-slate-200 border border-transparent';
    };

    // 本地關鍵字過濾（僅於 showLocalSearch 啟用時套用）
    const visibleTrips = useMemo(() => {
        const q = showLocalSearch ? localQuery.trim().toLowerCase() : '';
        if (!q) return safeTrips;
        return safeTrips.filter((trip) => {
            const label = (tripLabels?.[trip.id] || trip.customLabel || '').toLowerCase();
            if (label.includes(q)) return true;
            if (
                (trip.segments || []).some((s) =>
                    [s.from, s.to, s.flightNo, s.ticket?.airline, s.date]
                        .filter(Boolean)
                        .some((v) => String(v).toLowerCase().includes(q))
                )
            ) {
                return true;
            }
            if (
                (trip.matchedHotels || []).some((h) =>
                    [h.name, h.address, h.city]
                        .filter(Boolean)
                        .some((v) => String(v).toLowerCase().includes(q))
                )
            ) {
                return true;
            }
            if (
                (trip.matchedActivities || []).some((a) =>
                    [a.title, a.location, a.notes]
                        .filter(Boolean)
                        .some((v) => String(v).toLowerCase().includes(q))
                )
            ) {
                return true;
            }
            if (placesByDateMap) {
                const tripDates = [
                    ...(trip.segments || []).map((s) => s.date),
                    ...(trip.segments || []).map((s) => s.arrivalDate),
                    ...(trip.matchedHotels || []).map((h) => h.checkIn),
                    ...(trip.matchedHotels || []).map((h) => h.checkOut),
                    ...(trip.matchedActivities || []).map((a) => a.startDate),
                ]
                    .filter(Boolean)
                    .sort();
                const minD = trip.startDate || tripDates[0];
                const maxD = trip.endDate || tripDates[tripDates.length - 1] || minD;
                if (minD && maxD) {
                    const matchedPlace = Object.entries(placesByDateMap).some(
                        ([dateStr, entry]) =>
                            dateStr >= minD &&
                            dateStr <= maxD &&
                            (entry?.places || []).some((p) =>
                                [p.name, p.address, p.notes]
                                    .filter(Boolean)
                                    .some((v) => String(v).toLowerCase().includes(q))
                            )
                    );
                    if (matchedPlace) return true;
                }
            }
            return false;
        });
    }, [safeTrips, showLocalSearch, localQuery, tripLabels, placesByDateMap]);

    const futureTrips = useMemo(
        () => visibleTrips.filter((t) => !t.isPast),
        [visibleTrips]
    );
    const pastTrips = useMemo(
        () => visibleTrips.filter((t) => t.isPast),
        [visibleTrips]
    );

    const totalGrandTWD = useMemo(
        () =>
            visibleTrips.reduce(
                (sum, t) => sum + (t.totalCostTWD ?? 0) + (t.totalHotelCostTWD ?? 0),
                0
            ),
        [visibleTrips]
    );

    const allCollapsed = useMemo(
        () =>
            visibleTrips.length > 0 &&
            visibleTrips.every((t) => Boolean(collapsedMap[t.id])),
        [visibleTrips, collapsedMap]
    );

    const handleToggleAllCollapse = () => {
        const nextVal = !allCollapsed;
        const nextMap = {};
        visibleTrips.forEach((t) => {
            nextMap[t.id] = nextVal;
        });
        setCollapsedMap(nextMap);
    };

    const handleToggleCardCollapse = useCallback((tripId) => {
        setCollapsedMap((prev) => ({ ...prev, [tripId]: !prev[tripId] }));
    }, []);

    const getTimezoneOffset = useCallback((timeZone, date = new Date()) => {
        try {
            const tz = date.toLocaleString('en-US', {
                timeZone,
                timeZoneName: 'shortOffset',
            });
            const parts = tz.split('GMT');
            if (parts.length < 2) return 0;
            const offsetStr = parts[1].trim();
            if (!offsetStr) return 0;
            const sign = offsetStr[0] === '-' ? -1 : 1;
            const [h, m] = offsetStr.slice(1).split(':').map(Number);
            return sign * (h * 60 + (m || 0)); // in minutes
        } catch {
            return 0;
        }
    }, []);

    const getDepartDate = useCallback(
        (seg) => {
            if (!seg?.date || !seg?.time) return null;
            const utcDate = new Date(`${seg.date}T${seg.time}:00Z`);
            if (isNaN(utcDate.getTime())) return null;

            const tz = getAirportTimeZone(seg.from);
            const offsetMin = getTimezoneOffset(tz, utcDate);
            return new Date(utcDate.getTime() - offsetMin * 60 * 1000);
        },
        [getTimezoneOffset]
    );

    // 僅在明確提供 arrivalTime 時回傳真實抵達時間（供登機證顯示飛行時長，絕不捏造 2 小時）
    // 若未填 arrivalDate 且抵達時間 <= 出發時間（紅眼跨夜航班），自動 +1 天
    const getExplicitArrivalDate = useCallback(
        (seg) => {
            if (!seg?.arrivalTime) return null;
            const arrDateStr = seg.arrivalDate || seg.date;
            if (!arrDateStr) return null;
            const utcDate = new Date(`${arrDateStr}T${seg.arrivalTime}:00Z`);
            if (isNaN(utcDate.getTime())) return null;
            const tz = getAirportTimeZone(seg.to);
            const offsetMin = getTimezoneOffset(tz, utcDate);
            let arrival = new Date(utcDate.getTime() - offsetMin * 60 * 1000);
            if (!seg.arrivalDate) {
                const depart = getDepartDate(seg);
                if (depart && arrival.getTime() <= depart.getTime()) {
                    arrival = new Date(arrival.getTime() + 86400000);
                }
            }
            return arrival;
        },
        [getTimezoneOffset, getDepartDate]
    );

    const getArrivalDate = useCallback(
        (seg) => {
            const explicit = getExplicitArrivalDate(seg);
            if (explicit) return explicit;
            const depart = getDepartDate(seg);
            return depart ? new Date(depart.getTime() + 2 * 60 * 60 * 1000) : null;
        },
        [getDepartDate, getExplicitArrivalDate]
    );

    const formatDuration = useCallback((ms) => {
        const totalMin = Math.round(ms / 60000);
        const h = Math.floor(totalMin / 60);
        const m = totalMin % 60;
        if (h <= 0) return t('tripTimeline.durMin', { m });
        if (m === 0) return t('tripTimeline.durHour', { h });
        return t('tripTimeline.durHourMin', { h, m });
    }, [t]);

    const handleStartEditing = useCallback((tripId, currentLabel) => {
        setEditingLabelId(tripId);
        setEditLabelValue(currentLabel || '');
    }, []);

    const handleSaveLabel = useCallback(
        (tripId) => {
            onUpdateLabel?.(tripId, editLabelValue);
            setEditingLabelId(null);
        },
        [editLabelValue, onUpdateLabel]
    );

    const handleCancelEditing = useCallback(() => {
        setEditingLabelId(null);
        setEditLabelValue('');
    }, []);

    const sharedCardProps = useMemo(
        () => ({
            tripLabels,
            tripIdOptions,
            onRemoveSegment,
            onMoveSegmentToTrip,
            editingLabelId,
            editLabelValue,
            setEditLabelValue,
            onStartEditing: handleStartEditing,
            onSaveLabel: handleSaveLabel,
            onCancelEditing: handleCancelEditing,
            displayOptions: { ...displayOptions, viewMode },
            onSelectHotelForMap,
            onSelectTripForMap,
            getDepartDate,
            getArrivalDate,
            getExplicitArrivalDate,
            formatDuration,
            placesByDateMap,
            onJumpToDay,
            onSelectDayPlacesForMap,
        }),
        [
            tripLabels,
            tripIdOptions,
            onRemoveSegment,
            onMoveSegmentToTrip,
            editingLabelId,
            editLabelValue,
            handleStartEditing,
            handleSaveLabel,
            handleCancelEditing,
            displayOptions,
            viewMode,
            onSelectHotelForMap,
            onSelectTripForMap,
            getDepartDate,
            getArrivalDate,
            getExplicitArrivalDate,
            formatDuration,
            placesByDateMap,
            onJumpToDay,
            onSelectDayPlacesForMap,
        ]
    );

    // 完全無配對行程的引導空狀態
    if (safeTrips.length === 0) {
        return (
            <div className="p-10 text-center border-2 border-dashed border-slate-200 dark:border-slate-700 rounded-2xl bg-slate-50/70 dark:bg-slate-900/50 space-y-3">
                <div className="w-12 h-12 mx-auto rounded-full bg-indigo-50 dark:bg-indigo-950/60 text-indigo-500 flex items-center justify-center">
                    <Plane className="w-6 h-6" />
                </div>
                <div className="text-sm font-bold text-slate-700 dark:text-slate-200">
                    {t('tripTimeline.emptyTitle')}
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                    {t('tripTimeline.emptySubtitle')}
                </p>
                {onGoToReservations && (
                    <button
                        type="button"
                        onClick={onGoToReservations}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-sm transition"
                    >
                        <PlusCircle className="w-4 h-4" />
                        前往預訂憑證新增
                    </button>
                )}
            </div>
        );
    }

    return (
        <div className="space-y-5 w-full min-w-0">
            {/* 全景摘要與快捷控制列 */}
            <div
                className={`bg-white/95 dark:bg-slate-900/95 backdrop-blur-md sticky ${stickyOffsetClass} z-20 shadow-sm border border-indigo-100 dark:border-slate-700/80 p-2.5 rounded-2xl space-y-2.5`}
            >
                <div className="flex flex-col md:flex-row items-stretch md:items-center gap-2.5">
                    {/* 視圖切換 */}
                    <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl w-full md:w-fit shrink-0">
                        <button
                            type="button"
                            onClick={() => setViewMode('time')}
                            className={`flex-1 md:flex-none flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all ${
                                viewMode === 'time'
                                    ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-300 shadow-xs'
                                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                            }`}
                        >
                            <Clock className="w-3.5 h-3.5" /> {t('tripTimeline.viewTime')}
                        </button>
                        <button
                            type="button"
                            onClick={() => setViewMode('category')}
                            className={`flex-1 md:flex-none flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all ${
                                viewMode === 'category'
                                    ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-300 shadow-xs'
                                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                            }`}
                        >
                            <LayoutList className="w-3.5 h-3.5" /> {t('tripTimeline.viewCategory')}
                        </button>
                    </div>

                    <div className="h-6 w-px bg-slate-200 dark:bg-slate-700 hidden md:block" />

                    {/* 類型篩選開關 */}
                    <div className="flex flex-1 items-center gap-1.5 w-full overflow-x-auto pb-0.5 md:pb-0 scrollbar-hide">
                        {displayOptionsConfig.map(({ key, label, icon: Icon }) => {
                            const active = displayOptions[key] !== false;
                            return (
                                <button
                                    key={key}
                                    type="button"
                                    onClick={() => toggleOption(key)}
                                    className={`whitespace-nowrap flex-1 flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all duration-200 min-h-[34px] ${getOptionClass(
                                        key
                                    )}`}
                                >
                                    <Icon className="w-3.5 h-3.5 shrink-0" />
                                    <span>{label}</span>
                                    {active ? (
                                        <CheckCircle className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                                    ) : (
                                        <X className="w-3.5 h-3.5 text-slate-300 dark:text-slate-600 shrink-0" />
                                    )}
                                </button>
                            );
                        })}
                    </div>
                </div>

                {/* 第二列：本地搜尋（可選）＋ 全景統計 ＋ 全部展開／收合 ＋ 清除重組 */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <div className="flex items-center gap-2 flex-1 min-w-[180px]">
                        {showLocalSearch && (
                            <div className="relative flex-1 max-w-xs">
                                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                                <input
                                    type="text"
                                    value={localQuery}
                                    onChange={(e) => setLocalQuery(e.target.value)}
                                    placeholder={t('tripTimeline.searchPlaceholder')}
                                    className="w-full pl-8 pr-7 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
                                />
                                {localQuery && (
                                    <button
                                        type="button"
                                        aria-label={t('tripTimeline.clearSearch')}
                                        onClick={() => setLocalQuery('')}
                                        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                                    >
                                        <X className="w-3.5 h-3.5" />
                                    </button>
                                )}
                            </div>
                        )}
                        <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {scopedToActiveTrip
                                ? (totalGrandTWD > 0
                                    ? t('tripTimeline.scopedGrandTotal', { total: Math.round(totalGrandTWD).toLocaleString() })
                                    : t('tripTimeline.scopedLabel'))
                                : (totalGrandTWD > 0
                                    ? t('tripTimeline.allTripsGrandTotal', { count: visibleTrips.length, total: Math.round(totalGrandTWD).toLocaleString() })
                                    : t('tripTimeline.allTripsCount', { count: visibleTrips.length }))}
                        </span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                        {visibleTrips.length > 0 && (
                            <button
                                type="button"
                                onClick={handleToggleAllCollapse}
                                className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition"
                            >
                                <ChevronsUpDown className="w-3.5 h-3.5" />
                                {allCollapsed ? t('tripTimeline.expandAll') : t('tripTimeline.collapseAll')}
                            </button>
                        )}
                        {hasOverrides && (
                            <button
                                type="button"
                                onClick={onClearAllOverrides}
                                className="text-[11px] font-bold px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition"
                            >
                                {t('tripTimeline.clearOverrides')}
                            </button>
                        )}
                    </div>
                </div>
            </div>

            {/* 本地搜尋無結果狀態（不與完全空狀態混淆） */}
            {showLocalSearch && localQuery.trim() && visibleTrips.length === 0 ? (
                <div className="p-8 text-center rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 space-y-2">
                    <div className="text-sm font-bold text-slate-700 dark:text-slate-200">
                        找不到符合「{localQuery.trim()}」的趟次或項目
                    </div>
                    <button
                        type="button"
                        onClick={() => setLocalQuery('')}
                        className="text-xs font-bold px-3 py-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/70 transition"
                    >
                        清除搜尋條件
                    </button>
                </div>
            ) : scopedToActiveTrip ? (
                <div>
                    {visibleTrips.map((trip, index) => (
                        <TripCard
                            key={trip.id}
                            trip={trip}
                            index={index}
                            isCollapsed={Boolean(collapsedMap[trip.id])}
                            onToggleCollapse={() => handleToggleCardCollapse(trip.id)}
                            {...sharedCardProps}
                        />
                    ))}
                </div>
            ) : (
                <>
                    {/* 未來行程 */}
                    <div>
                        <div className="flex items-center justify-between mb-1">
                            <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200">
                                未來行程 ({futureTrips.length})
                            </h3>
                            <button
                                type="button"
                                onClick={() => setShowFuture((v) => !v)}
                                className="text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
                            >
                                {showFuture ? '收合' : '展開'}
                            </button>
                        </div>
                        {showFuture &&
                            futureTrips.map((trip, index) => (
                                <TripCard
                                    key={trip.id}
                                    trip={trip}
                                    index={index}
                                    isCollapsed={Boolean(collapsedMap[trip.id])}
                                    onToggleCollapse={() => handleToggleCardCollapse(trip.id)}
                                    {...sharedCardProps}
                                />
                            ))}
                    </div>

                    {/* 歷史行程 */}
                    <div className="pt-5 border-t border-slate-200/80 dark:border-slate-800">
                        <div className="flex items-center justify-between mb-1">
                            <h3 className="text-sm font-bold text-slate-400 dark:text-slate-500">
                                歷史行程 ({pastTrips.length})
                            </h3>
                            <button
                                type="button"
                                onClick={() => setShowPast((v) => !v)}
                                className="text-xs font-bold text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
                            >
                                {showPast ? '收合' : '展開'}
                            </button>
                        </div>
                        {showPast &&
                            pastTrips.map((trip, index) => (
                                <TripCard
                                    key={trip.id}
                                    trip={trip}
                                    index={futureTrips.length + index}
                                    isCollapsed={Boolean(collapsedMap[trip.id])}
                                    onToggleCollapse={() => handleToggleCardCollapse(trip.id)}
                                    {...sharedCardProps}
                                />
                            ))}
                    </div>
                </>
            )}
        </div>
    );
}

TripTimeline.propTypes = {
    trips: PropTypes.arrayOf(TripPropType),
    tripLabels: PropTypes.object,
    onUpdateLabel: PropTypes.func,
    overrideState: PropTypes.object,
    onRemoveSegment: PropTypes.func,
    onRestoreSegment: PropTypes.func,
    onMoveSegmentToTrip: PropTypes.func,
    onSelectHotelForMap: PropTypes.func,
    onSelectTripForMap: PropTypes.func,
    onClearAllOverrides: PropTypes.func,
    placesByDateMap: PropTypes.object,
    onJumpToDay: PropTypes.func,
    onSelectDayPlacesForMap: PropTypes.func,
    onGoToReservations: PropTypes.func,
    showLocalSearch: PropTypes.bool,
    stickyOffsetClass: PropTypes.string,
    scopedToActiveTrip: PropTypes.bool,
};
