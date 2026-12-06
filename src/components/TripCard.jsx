import React, { useMemo } from 'react';
import PropTypes from 'prop-types';
import { AlertTriangle, CheckCircle2, Ticket } from 'lucide-react';
import { formatDateWithDay } from '../utils/dateHelpers';
import {
    useTripSchedule,
    parseIsoDateUtc,
    diffDaysUtc,
} from '../hooks/useTripSchedule';
import { TripPropType } from '../types/propTypes';

import TripCostPanel from './trip/TripCostPanel';
import TripTimelineView from './trip/TripTimelineView';
import TripCategoryView from './trip/TripCategoryView';
import { useI18n } from '../i18n';

const categoryIcon = {
    attraction: '🎢',
    transport: '🚆',
    dining: '🍽️',
    voucher: '🎫',
    activity: '🏃',
    shopping: '🛍️',
};

const MAX_LAYOVER_MS = 24 * 60 * 60 * 1000;
const TIGHT_LAYOVER_MS = 90 * 60 * 1000;

// ── TripCard 主組件（上摘要、下滿寬可折疊結構） ────────────────────────────────
const TripCard = ({
    trip,
    index,
    tripLabels,
    tripIdOptions,
    onRemoveSegment,
    onMoveSegmentToTrip,
    editingLabelId,
    editLabelValue,
    setEditLabelValue,
    onStartEditing,
    onSaveLabel,
    onCancelEditing,
    onSelectHotelForMap,
    displayOptions,
    onSelectTripForMap,
    getDepartDate,
    getArrivalDate,
    getExplicitArrivalDate,
    formatDuration,
    isCollapsed = false,
    onToggleCollapse,
    placesByDateMap = null,
    onJumpToDay = null,
    onSelectDayPlacesForMap = null,
}) => {
    const { t } = useI18n();
    const comboKey = trip.id;
    const segments = useMemo(() => trip.segments || [], [trip.segments]);
    const totalCostTWD = trip.totalCostTWD ?? 0;
    const totalHotelCostTWD = trip.totalHotelCostTWD ?? 0;
    const grandTotalTWD = totalCostTWD + totalHotelCostTWD;
    const isOpenJaw = trip.isOpenJaw ?? false;
    const tripDays = trip.tripDays ?? null;
    const isExternalOnly = trip.isExternalOnly;
    const customLabel = tripLabels?.[comboKey] || trip.customLabel || `Trip ${index + 1}`;
    const matchedHotels = useMemo(() => trip.matchedHotels ?? [], [trip.matchedHotels]);
    const matchedActivities = useMemo(() => trip.matchedActivities || [], [trip.matchedActivities]);
    const multiDayVouchers = useMemo(
        () => matchedActivities.filter((a) => a.endDate && a.endDate !== a.startDate),
        [matchedActivities]
    );
    const hotelWarns = trip.isArchived || trip.isPast ? [] : trip.hotelWarnings || [];

    const isVirtual = trip.isVirtual || segments.length === 0;

    const borderColor = isVirtual
        ? 'border-purple-200 dark:border-purple-800/70'
        : isExternalOnly
          ? 'border-blue-300 dark:border-blue-800/70'
          : !trip.isComplete
            ? 'border-amber-300 dark:border-amber-700/80'
            : isOpenJaw
              ? 'border-yellow-300 dark:border-yellow-700/80'
              : 'border-emerald-300/80 dark:border-emerald-800/70';

    const badgeBg = isVirtual
        ? 'bg-purple-500'
        : isExternalOnly
          ? 'bg-blue-500'
          : !trip.isComplete
            ? 'bg-amber-500'
            : isOpenJaw
              ? 'bg-yellow-500'
              : 'bg-emerald-500';

    const badgeLabel = isVirtual
        ? t('tripCard.badgeVirtual')
        : isExternalOnly
          ? t('tripCard.badgeExternal')
          : !trip.isComplete
            ? t('tripCard.badgeIncomplete')
            : isOpenJaw
              ? t('tripCard.badgeOpenJaw')
              : t('tripCard.badgeMatched');

    const BadgeIcon = isVirtual ? (
        <Ticket className="w-3 h-3 mr-1" />
    ) : isExternalOnly || (trip.isComplete && !isOpenJaw) ? (
        <CheckCircle2 className="w-3 h-3 mr-1" />
    ) : (
        <AlertTriangle className="w-3 h-3 mr-1" />
    );

    const { layovers, flightMetaMap } = useMemo(() => {
        const nextLayovers = {};
        const nextFlightMeta = {};

        segments.forEach((seg, i) => {
            const depart = getDepartDate?.(seg) || null;
            const explicitArrival = getExplicitArrivalDate?.(seg) || null;
            const arrivalForLayover = explicitArrival || getArrivalDate?.(seg) || null;

            // 僅在明確填寫 arrivalTime 時計算真實飛行時長（絕不以 fallback 捏造 2 小時）
            let durationText = null;
            if (depart && explicitArrival && explicitArrival > depart) {
                durationText = formatDuration?.(explicitArrival - depart) || null;
            }

            let dayDelta = 0;
            if (seg.date && seg.arrivalDate && seg.arrivalDate !== seg.date) {
                const depDayMs = parseIsoDateUtc(seg.date);
                const arrDayMs = parseIsoDateUtc(seg.arrivalDate);
                if (depDayMs !== null && arrDayMs !== null) {
                    dayDelta = Math.max(0, diffDaysUtc(depDayMs, arrDayMs));
                }
            } else if (!seg.arrivalDate && seg.time && seg.arrivalTime && seg.arrivalTime < seg.time) {
                dayDelta = 1;
            }

            nextFlightMeta[seg.id] = { durationText, dayDelta };

            const nextDepart = i < segments.length - 1 ? getDepartDate?.(segments[i + 1]) : null;
            const layoverMs =
                arrivalForLayover && nextDepart ? nextDepart - arrivalForLayover : null;
            if (layoverMs !== null && layoverMs >= 0 && layoverMs <= MAX_LAYOVER_MS) {
                nextLayovers[seg.id] = {
                    text: formatDuration?.(layoverMs) || '',
                    code: (seg.to || '').split(' ')[0] || '',
                    isTight: layoverMs < TIGHT_LAYOVER_MS,
                };
            }
        });

        return { layovers: nextLayovers, flightMetaMap: nextFlightMeta };
    }, [segments, getDepartDate, getArrivalDate, getExplicitArrivalDate, formatDuration]);

    const schedule = useTripSchedule(segments, matchedHotels, matchedActivities, {
        includeIntermediateDays: true,
        placesByDateMap,
    });

    return (
        <div
            className={`relative flex flex-col bg-white dark:bg-slate-900 border ${borderColor} rounded-xl shadow-sm hover:shadow-md transition-shadow mt-4 w-full min-w-0`}
        >
            {/* 頂部緊湊摘要 Header（含折疊、名稱、狀態徽章、總花費與微型預算條） */}
            <TripCostPanel
                comboKey={comboKey}
                grandTotalTWD={grandTotalTWD}
                totalCostTWD={totalCostTWD}
                totalHotelCostTWD={totalHotelCostTWD}
                tripDays={tripDays}
                segmentsCount={segments.length}
                hotelsCount={matchedHotels.length}
                customLabel={customLabel}
                badgeLabel={badgeLabel}
                badgeBg={badgeBg}
                BadgeIcon={BadgeIcon}
                isCollapsed={isCollapsed}
                onToggleCollapse={onToggleCollapse}
                editingLabelId={editingLabelId}
                editLabelValue={editLabelValue}
                setEditLabelValue={setEditLabelValue}
                onStartEditing={onStartEditing}
                onSaveLabel={onSaveLabel}
                onCancelEditing={onCancelEditing}
            />

            {/* 下方滿寬時間軸／類別視圖主體 */}
            {!isCollapsed && (
                <div className="flex-1 min-w-0 p-4 sm:p-5 flex flex-col gap-3 bg-white dark:bg-slate-900 rounded-b-xl">
                    {!trip.isComplete && trip.incompleteReason && (
                        <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 rounded-xl p-3 text-xs font-bold text-amber-800 dark:text-amber-200 break-words">
                            {trip.incompleteReason === 'MULTIPLE_DEPARTURES' &&
                                '⚠️ 行程異常：在抵達台灣前，又發現另一個從台灣出發的航班。請檢查是否有機票輸入錯誤、時間重疊或不連貫。'}
                            {trip.incompleteReason === 'MISSING_INBOUND' &&
                                '⚠️ 行程未完結：僅有去程航班，尚未配對到回程航班。'}
                            {trip.incompleteReason === 'ORPHAN_INBOUND' &&
                                '⚠️ 行程未完結：僅有回程航班，缺少從台灣出發的去程航班。'}
                        </div>
                    )}

                    {hotelWarns.map((w, i) => (
                        <div
                            key={i}
                            className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 rounded-xl p-3 text-xs font-bold text-amber-800 dark:text-amber-200 break-words"
                        >
                            {w}
                        </div>
                    ))}

                    {displayOptions.activities && multiDayVouchers.length > 0 && (
                        <div className="p-3 bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 rounded-xl space-y-2 shadow-xs">
                            <div className="text-xs font-bold text-amber-800 dark:text-amber-200 uppercase flex items-center tracking-wider">
                                <Ticket className="w-4 h-4 mr-1.5" /> 期間通用票券
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                {multiDayVouchers.map((v) => (
                                    <div
                                        key={v.id}
                                        className="flex flex-col text-sm font-bold text-amber-950 dark:text-amber-100 bg-white dark:bg-slate-800/80 p-2.5 rounded-lg border border-amber-100 dark:border-amber-800/60 shadow-xs"
                                    >
                                        <div className="flex items-center gap-2 mb-1">
                                            <span>{categoryIcon[v.category] || '🎫'}</span>
                                            <span className="truncate">{v.title}</span>
                                        </div>
                                        <div className="text-xs flex flex-wrap items-center gap-1.5">
                                            <span className="bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200 px-1.5 py-0.5 rounded font-mono">
                                                {formatDateWithDay(v.startDate)} ~{' '}
                                                {formatDateWithDay(v.endDate)}
                                            </span>
                                            {v.notes && (
                                                <span className="text-amber-600 dark:text-amber-400 truncate">
                                                    {v.notes}
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    <div>
                        {displayOptions.viewMode === 'category' ? (
                            <TripCategoryView
                                segments={segments}
                                matchedHotels={matchedHotels}
                                matchedActivities={matchedActivities}
                                layovers={layovers}
                                comboKey={comboKey}
                                onSelectHotelForMap={onSelectHotelForMap}
                                onSelectTripForMap={onSelectTripForMap}
                            />
                        ) : (
                            <TripTimelineView
                                schedule={schedule}
                                displayOptions={displayOptions}
                                segments={segments}
                                layovers={layovers}
                                flightMetaMap={flightMetaMap}
                                tripLabels={tripLabels}
                                comboKey={comboKey}
                                tripIdOptions={tripIdOptions}
                                onRemoveSegment={onRemoveSegment}
                                onMoveSegmentToTrip={onMoveSegmentToTrip}
                                onSelectTripForMap={onSelectTripForMap}
                                onSelectHotelForMap={onSelectHotelForMap}
                                onJumpToDay={onJumpToDay}
                                onSelectDayPlacesForMap={onSelectDayPlacesForMap}
                            />
                        )}
                    </div>
                </div>
            )}
        </div>
    );
};

TripCard.propTypes = {
    trip: TripPropType.isRequired,
    index: PropTypes.number.isRequired,
    tripLabels: PropTypes.object,
    tripIdOptions: PropTypes.array,
    onRemoveSegment: PropTypes.func,
    onMoveSegmentToTrip: PropTypes.func,
    editingLabelId: PropTypes.string,
    editLabelValue: PropTypes.string,
    setEditLabelValue: PropTypes.func,
    onStartEditing: PropTypes.func,
    onSaveLabel: PropTypes.func,
    onCancelEditing: PropTypes.func,
    onSelectHotelForMap: PropTypes.func,
    displayOptions: PropTypes.object,
    onSelectTripForMap: PropTypes.func,
    getDepartDate: PropTypes.func,
    getArrivalDate: PropTypes.func,
    getExplicitArrivalDate: PropTypes.func,
    formatDuration: PropTypes.func,
    isCollapsed: PropTypes.bool,
    onToggleCollapse: PropTypes.func,
    placesByDateMap: PropTypes.object,
    onJumpToDay: PropTypes.func,
    onSelectDayPlacesForMap: PropTypes.func,
};

export default React.memo(TripCard);
