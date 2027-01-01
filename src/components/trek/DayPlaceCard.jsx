/**
 * DayPlaceCard.jsx
 * U4 模組化拆分：自 DayPlanTimeline.jsx 抽離的單站景點卡片與段間交通連接器
 */

import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useAccessibleDialog } from '../common/AccessibleModal';
import {
    GripVertical,
    Compass,
    Lock,
    Unlock,
    AlertTriangle,
    Copy,
    Umbrella,
    ArrowUp,
    ArrowDown,
    Edit2,
    Trash2,
    MoreHorizontal,
    X,
    Volume2,
    Square,
} from 'lucide-react';
import { SAFE_GOOGLE_MAPS_URI_RE } from '@shared';
import { speakText, stopSpeaking, isSpeechSupported, detectPlaceSpeechLang } from '../../utils/speechService';
import { getPlaceNavigationContext, getGoogleMapsPlaceUrl } from '../../services/map/navigationLinks';
import { getNearbyGoogleMapsUrl, RADAR_CATEGORIES } from '../../services/map/nearbyRadarService';
import { resolvePlaceThumbnail } from '../../services/places/placeThumbnailService';
import { getGoogleMapsTransitUrl, cleanPlaceQueryText } from '../../services/map/transitousService';
import { parseValidCoordPair } from '../../utils/geoUtils';
import { getWeekdayMeta, parseTimeToMinutes } from '../../utils/dateHelpers';
import { evaluateOpeningHours } from '../../services/places/openingHoursService';
import { areDisjointMemberGroups } from '../../utils/memberFilter';
import { copyToClipboard } from '../../utils/clipboard';
import PlaceAlternativesPanel from './PlaceAlternativesPanel';
import { useI18n } from '../../i18n';

export default function DayPlaceCard({
    place,
    idx,
    totalPlaces,
    prevPlace = null,
    dayHotel = null,
    nextPlace,
    activeDayDate,
    selectedDayIndex,
    tripDays,
    rtStop,
    legStat,
    cascadeWarn,
    draggedPlaceId,
    openNavPlaceId,
    openLegPickerId,
    isAltsExpanded,
    isAddingAlt,
    currentVoterId,
    newAltName,
    newAltNotes,
    onDragStart,
    onDragEnd,
    onDropOnPlace,
    onToggleNavMenu,
    onCloseNavMenu,
    onOpenTaxiCard,
    onOpenTicketDrawer = null,
    onToggleAltsExpand,
    onToggleAddAltForm,
    onToggleAltVote,
    onSwapAlternative,
    onRemoveAlternative,
    onChangeNewAltName,
    onChangeNewAltNotes,
    onAddAlternative,
    onCancelAddAlt,
    onQuickMoveDay,
    onToggleLock,
    onMoveOrder,
    onOpenEditPlace,
    onDeletePlace,
    onToggleLegPicker,
    onSortByTime,
    onSetLegMode,
    onVotePlace = null,
    onAddPlaceComment = null,
}) {
    const { t, lang } = useI18n();
    const [mobileActionOpen, setMobileActionOpen] = useState(false);
    const [mobileNavOpen, setMobileNavOpen] = useState(false);
    const [isSpeakingPlace, setIsSpeakingPlace] = useState(false);
    const [thumbFailed, setThumbFailed] = useState(false);
    const speakingRef = useRef(false);
    speakingRef.current = isSpeakingPlace;
    const [showComments, setShowComments] = useState(false);
    const [commentDraft, setCommentDraft] = useState('');
    const speechAvailable = isSpeechSupported();

    useEffect(() => {
        return () => {
            if (speakingRef.current) stopSpeaking();
        };
    }, []);
    const upVotes = Array.isArray(place.reactions?.up) ? place.reactions.up : [];
    const placeComments = Array.isArray(place.comments) ? place.comments : [];
    const hasVotedUp = Boolean(currentVoterId && upVotes.includes(currentVoterId));

    const handleSpeakPlace = (e) => {
        e?.stopPropagation?.();
        if (isSpeakingPlace) {
            stopSpeaking();
            setIsSpeakingPlace(false);
            return;
        }
        const spokenText = cleanPlaceQueryText(place.address || place.name || '') || place.name || '';
        if (!spokenText || !speechAvailable) return;
        const speechLang = detectPlaceSpeechLang(`${place.name || ''} ${place.address || ''}`, lang === 'en' ? 'en' : lang === 'ja' ? 'ja' : 'ja');
        const res = speakText(spokenText, {
            langId: speechLang,
            rate: 0.95,
            onStart: () => setIsSpeakingPlace(true),
            onEnd: () => setIsSpeakingPlace(false),
            onError: () => setIsSpeakingPlace(false),
        });
        if (res.ok) setIsSpeakingPlace(true);
    };
    const { dialogProps: navDialogProps } = useAccessibleDialog({
        isOpen: mobileNavOpen,
        onClose: () => setMobileNavOpen(false),
    });
    const { dialogProps: actionDialogProps } = useAccessibleDialog({
        isOpen: mobileActionOpen,
        onClose: () => setMobileActionOpen(false),
    });

    const navCtx = getPlaceNavigationContext(place, { prevPlace, dayHotel, mode: prevPlace?.travelModeToNext || '' });
    const navLinks = navCtx.links;
    const navSummaryIcon = navCtx.kind === 'route'
        ? '🚉 '
        : navCtx.kind === 'from_hotel'
            ? '🏨 '
            : navCtx.kind === 'from_prev'
                ? '🗺️ '
                : '📍 ';
    const navSummaryText = (navCtx.kind === 'route' || navCtx.kind === 'from_prev' || navCtx.kind === 'from_hotel') && navCtx.originLabel
        ? t('map.navRouteSummary', { origin: navCtx.originLabel, dest: navCtx.destLabel })
        : t('map.navFromCurrent', { dest: cleanPlaceQueryText(place.name || '') || place.name || '' });
    const navSecondaryLabel = navCtx.secondaryAction?.type === 'to_origin'
        ? t('map.navToOrigin', { origin: navCtx.secondaryAction.destLabel })
        : navCtx.secondaryAction?.type === 'from_current'
            ? t('map.navUseCurrentLocation', '改從目前位置出發')
            : '';
    const googleMapsPlaceUrl = getGoogleMapsPlaceUrl(place);
    const thumbMeta = resolvePlaceThumbnail(place);
    useEffect(() => {
        setThumbFailed(false);
    }, [thumbMeta.url]);
    const validCoords = parseValidCoordPair(place.lat, place.lng);
    const locationLabel = place.address || (validCoords ? `${validCoords.lat.toFixed(5)}, ${validCoords.lng.toFixed(5)}` : '');
    const legMode = place.travelModeToNext || 'driving';
    const isDisjointNext = Boolean(nextPlace && areDisjointMemberGroups(place, nextPlace));
    const curMin = parseTimeToMinutes(place.time);
    const nextMin = nextPlace ? parseTimeToMinutes(nextPlace.time) : null;
    const timeGapMin = curMin !== null && nextMin !== null ? nextMin - curMin : null;
    const isTimeInverted = !isDisjointNext && timeGapMin !== null && timeGapMin < 0;
    const dwellMin = Number.isFinite(Number(place.durationMin)) && Number(place.durationMin) > 0 ? Number(place.durationMin) : 0;
    const transitMin = legStat?.durationMinutes > 0 ? legStat.durationMinutes : 0;
    const requiredGapMin = dwellMin + transitMin;
    const isTransferTight = !isDisjointNext && !isTimeInverted && timeGapMin !== null && requiredGapMin > 0 && timeGapMin < requiredGapMin;
    const ohWarning = evaluateOpeningHours(place, activeDayDate);
    const placeAlts = Array.isArray(place.alternatives) ? place.alternatives : [];
    const transitNavUrl = legMode === 'transit' && nextPlace
        ? (legStat?.transitUrl || getGoogleMapsTransitUrl(place, nextPlace))
        : null;
    const modeBadge =
        legMode === 'transit'
            ? `🚇 ${t('timeline.modeTransit')}`
            : legMode === 'walking'
                ? `🚶 ${t('timeline.modeWalking')}`
                : legMode === 'cycling'
                    ? `🚲 ${t('timeline.modeCycling')}`
                    : `🚗 ${t('timeline.modeDriving')}`;

    return (
        <>
            <div
                draggable
                onDragStart={() => onDragStart(place.id)}
                onDragEnd={onDragEnd}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => { e.preventDefault(); onDropOnPlace(idx); }}
                className={`bg-white dark:bg-slate-900 rounded-xl p-3 sm:p-3.5 border transition-all shadow-sm flex flex-col items-stretch gap-2.5 cursor-grab active:cursor-grabbing ${
                    draggedPlaceId === place.id
                        ? 'opacity-50 ring-2 ring-indigo-400'
                        : rtStop?.exceedsWindow
                            ? 'border-rose-300 dark:border-rose-700 bg-rose-50/30 dark:bg-rose-950/20'
                            : place.isLocked
                                ? 'border-amber-200 dark:border-amber-700/70 bg-amber-50/20 dark:bg-amber-950/20'
                                : 'border-gray-200 dark:border-slate-700/80'
                }`}
            >
                <div className="flex items-start gap-2.5 flex-1 min-w-0">
                    {/* 拖曳把手 (僅桌面/平板顯示；手機觸控不支援 HTML5 draggable) + 景點序號 */}
                    <div className="flex items-center gap-1 shrink-0 mt-0.5">
                        <GripVertical className="hidden sm:block w-3.5 h-3.5 text-slate-300 dark:text-slate-600" aria-hidden="true" />
                        <div className="w-6 h-6 rounded-full bg-indigo-100 dark:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 flex items-center justify-center text-xs font-black">
                            {idx + 1}
                        </div>
                        {thumbMeta.url && !thumbFailed ? (
                            <img
                                src={thumbMeta.url}
                                alt=""
                                aria-hidden="true"
                                onError={() => setThumbFailed(true)}
                                className="w-7 h-7 rounded-lg object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                            />
                        ) : thumbMeta.visual ? (
                            <span
                                aria-hidden="true"
                                className={`w-7 h-7 rounded-lg bg-gradient-to-br ${thumbMeta.visual.gradient} flex items-center justify-center text-xs shadow-2xs shrink-0`}
                            >
                                {thumbMeta.visual.emoji}
                            </span>
                        ) : null}
                    </div>
                    <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                            {rtStop && (
                                <span className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded ${rtStop.exceedsWindow ? 'bg-rose-600 text-white' : 'bg-amber-100 text-amber-800'}`}>
                                    🚗 {rtStop.arrivalTime}{rtStop.dwellMin > 0 ? `–${rtStop.departureTime}` : ''}
                                </span>
                            )}
                            {navLinks.length > 0 && (
                                <div className="hidden sm:inline-block relative" data-nav-menu-root="true">
                                    <button
                                        type="button"
                                        onClick={() => onToggleNavMenu(place.id)}
                                        className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/70 hover:bg-indigo-100 dark:hover:bg-indigo-900/70 text-indigo-700 dark:text-indigo-200 border border-indigo-200/80 dark:border-indigo-700/70 flex items-center gap-1 whitespace-nowrap shrink-0 transition"
                                        title={`${t('map.openInNav', '開啟導航')}：${navSummaryText}`}
                                    >
                                        <Compass className="w-3 h-3" />
                                        <span>{t('map.openInNav', '導航')}</span>
                                    </button>
                                    {openNavPlaceId === place.id && (
                                        <div className="absolute left-0 top-6 z-30 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl p-1.5 w-64 space-y-1">
                                            <div className="px-2 py-1 rounded-lg bg-slate-50 dark:bg-slate-900/70 text-[10px] font-bold text-slate-600 dark:text-slate-300 truncate" title={navSummaryText}>
                                                {navSummaryIcon}{navSummaryText}
                                            </div>
                                            {navCtx.secondaryAction && (
                                                <a
                                                    href={navCtx.secondaryAction.url}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    onClick={onCloseNavMenu}
                                                    className="block px-2 py-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/70 text-[10px] font-bold text-indigo-700 dark:text-indigo-200 border border-indigo-200/70 dark:border-indigo-800/60 truncate"
                                                    title={navSecondaryLabel}
                                                >
                                                    📍 {navSecondaryLabel}
                                                </a>
                                            )}
                                            <div className="space-y-0.5 pt-0.5">
                                                {navLinks.map((lnk) => (
                                                    <a
                                                        key={lnk.id}
                                                        href={lnk.url}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        onClick={onCloseNavMenu}
                                                        className="block px-2 py-1 rounded text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-indigo-50 dark:hover:bg-indigo-900/40 hover:text-indigo-700 dark:hover:text-indigo-300"
                                                    >
                                                        {lnk.label}
                                                    </a>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}
                            {place.time && (
                                <span className="text-[11px] tabular-nums font-bold bg-indigo-50 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-200 border border-indigo-200/80 dark:border-indigo-700/70 px-1.5 py-0.5 rounded shrink-0">
                                    {place.time}{dwellMin > 0 ? ` · ${dwellMin}分` : ''}
                                </span>
                            )}
                            {!place.time && dwellMin > 0 && (
                                <span className="text-[10px] tabular-nums font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 px-1.5 py-0.5 rounded shrink-0">
                                    ⏱️ {dwellMin}分
                                </span>
                            )}
                            <span className="font-bold text-sm text-slate-800 dark:text-slate-100 break-words sm:truncate">{place.name}</span>
                            {Number.isFinite(Number(place.googleRating)) && Number(place.googleRating) > 0 && (() => {
                                const safeGoogleUri = SAFE_GOOGLE_MAPS_URI_RE.test(String(place.googleMapsUri || ''))
                                    ? place.googleMapsUri
                                    : '';
                                const ratingLabel = (
                                    <>
                                        <span>★ {Number(place.googleRating).toFixed(1)}</span>
                                        {Number(place.googleRatingCount) > 0 && (
                                            <span className="text-[9px] opacity-80">
                                                ({Number(place.googleRatingCount) >= 1000
                                                    ? `${(Number(place.googleRatingCount) / 1000).toFixed(1)}k`
                                                    : Number(place.googleRatingCount)})
                                            </span>
                                        )}
                                    </>
                                );
                                return safeGoogleUri ? (
                                    <a
                                        href={safeGoogleUri}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={(e) => e.stopPropagation()}
                                        className="inline-flex items-center gap-0.5 text-[10px] font-bold px-1.5 py-0.2 rounded-full bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 hover:bg-amber-100 shrink-0"
                                        title={t('mapsProxy.openGoogleReviews')}
                                    >
                                        {ratingLabel}
                                    </a>
                                ) : (
                                    <span className="inline-flex items-center gap-0.5 text-[10px] font-bold px-1.5 py-0.2 rounded-full bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 shrink-0">
                                        {ratingLabel}
                                    </span>
                                );
                            })()}
                            {place.legTransitSummary?.durationMin > 0 && (
                                <span
                                    className="inline-flex items-center gap-0.5 text-[10px] font-bold px-1.5 py-0.2 rounded-full bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-800 shrink-0"
                                    title={place.legTransitSummary.summary || undefined}
                                >
                                    🚆 {place.legTransitSummary.durationMin}m
                                    {place.legTransitSummary.fareText ? ` · ${place.legTransitSummary.fareText}` : ''}
                                </span>
                            )}
                            {((Array.isArray(place.linkedReservationIds) ? place.linkedReservationIds.length : 0) +
                                (Array.isArray(place.linkedMediaIds) ? place.linkedMediaIds.length : 0)) > 0 && (
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        onOpenTicketDrawer?.(place);
                                    }}
                                    className="inline-flex items-center gap-0.5 text-[10px] font-extrabold px-2 py-0.2 rounded-full bg-emerald-100 hover:bg-emerald-200 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-200 border border-emerald-300 dark:border-emerald-700 shrink-0 transition cursor-pointer"
                                    title={t('ticketDrawer.openBadgeTitle')}
                                >
                                    🎟️ {t('ticketDrawer.badgeLabel', {
                                        count: (place.linkedReservationIds?.length || 0) + (place.linkedMediaIds?.length || 0),
                                    })}
                                </button>
                            )}
                            {Array.isArray(place.members) && place.members.length > 0 && (
                                <span
                                    className="text-[10px] bg-violet-100 dark:bg-violet-900/50 text-violet-800 dark:text-violet-200 border border-violet-200/80 dark:border-violet-700/70 font-bold px-1.5 py-0.2 rounded-full shrink-0"
                                    title={`指定成員：${place.members.join('、')}`}
                                >
                                    👥 {place.members.join('、')}
                                </span>
                            )}
                            {place.isLocked && (
                                <span className="text-[10px] bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200 font-bold px-1.5 py-0.2 rounded flex items-center gap-0.5">
                                    <Lock className="w-2.5 h-2.5" /> {t('timeline.lockedBadge')}
                                </span>
                            )}
                            {ohWarning && (
                                <span
                                    className={`text-[10px] font-bold px-1.5 py-0.5 rounded flex items-center gap-0.5 shrink-0 border ${
                                        ohWarning.severity === 'error'
                                            ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                                            : 'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 border-amber-200 dark:border-amber-800'
                                    }`}
                                    title={ohWarning.detail}
                                >
                                    <AlertTriangle className="w-2.5 h-2.5" />
                                    <span>{ohWarning.detail}</span>
                                </span>
                            )}
                            {cascadeWarn?.type === 'locked_collision' && (
                                <span
                                    className="text-[10px] font-bold px-1.5 py-0.5 rounded flex items-center gap-0.5 shrink-0 bg-orange-50 dark:bg-orange-950/60 text-orange-700 dark:text-orange-300 border border-orange-300 dark:border-orange-800"
                                    title={`前站預計 ${cascadeWarn.expectedTime} 抵達，超過鎖定時間 ${cascadeWarn.lockedTime}`}
                                >
                                    <AlertTriangle className="w-2.5 h-2.5" />
                                    <span>前站延誤 {cascadeWarn.delayMin} 分，恐趕不上鎖定點</span>
                                </span>
                            )}
                        </div>
                        {locationLabel && (
                            <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
                                {googleMapsPlaceUrl ? (
                                    <a
                                        href={googleMapsPlaceUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={(e) => e.stopPropagation()}
                                        className="min-h-[36px] sm:min-h-0 inline-flex items-center text-xs text-slate-500 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:underline truncate transition cursor-pointer"
                                        title={t('map.openPlacePin', '在 Google Maps 查看地點圖釘')}
                                    >
                                        <span className="truncate">📍 {locationLabel}</span>
                                    </a>
                                ) : (
                                    <p className="text-xs text-slate-500 dark:text-slate-400 truncate">📍 {locationLabel}</p>
                                )}
                                <button
                                    type="button"
                                    onClick={() => copyToClipboard(locationLabel, place.address ? '地點地址' : '地點座標')}
                                    className="shrink-0 min-w-[36px] min-h-[36px] sm:min-w-0 sm:min-h-0 sm:p-0.5 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                                    title={place.address ? '複製地址' : '複製座標'}
                                >
                                    <Copy className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                                </button>
                                {(place.address || place.name) && (
                                    <button
                                        type="button"
                                        onClick={() => onOpenTaxiCard({ title: place.name, address: place.address || '' })}
                                        className="hidden sm:inline-flex shrink-0 px-1.5 py-0.2 rounded bg-amber-100/80 dark:bg-amber-900/40 hover:bg-amber-200 dark:hover:bg-amber-800/60 text-amber-800 dark:text-amber-200 text-[10px] font-bold transition"
                                        title="放大顯示給計程車司機看"
                                    >
                                        🚕
                                    </button>
                                )}
                                {speechAvailable && (place.address || place.name) && (
                                    <button
                                        type="button"
                                        onClick={handleSpeakPlace}
                                        aria-label={isSpeakingPlace ? t('taxiCard.stopSpeakAria', '停止朗讀') : t('taxiCard.speakPlaceAria', '朗讀景點名稱與地址')}
                                        title={isSpeakingPlace ? t('taxiCard.stopSpeakAria', '停止朗讀') : t('taxiCard.speakPlaceAria', '朗讀景點名稱與地址')}
                                        className={`shrink-0 min-w-[36px] min-h-[36px] sm:min-w-0 sm:min-h-0 sm:p-0.5 inline-flex items-center justify-center rounded-lg transition ${
                                            isSpeakingPlace
                                                ? 'text-indigo-600 dark:text-indigo-300 bg-indigo-100 dark:bg-indigo-900/60 animate-pulse'
                                                : 'text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                                        }`}
                                    >
                                        {isSpeakingPlace ? <Square className="w-3.5 h-3.5 sm:w-3 sm:h-3" /> : <Volume2 className="w-3.5 h-3.5 sm:w-3 sm:h-3" />}
                                    </button>
                                )}
                            </div>
                        )}
                        {place.notes && (
                            <p className="text-xs text-slate-600 dark:text-slate-300 mt-1.5 bg-slate-50 dark:bg-slate-800/80 p-2 rounded-lg border border-slate-100 dark:border-slate-700/60 leading-relaxed">
                                {place.notes}
                            </p>
                        )}
                        {place.enrichment?.description && (
                            <div className="mt-2 text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/80 p-2 rounded-lg border border-slate-100 dark:border-slate-700/60 flex items-start gap-2">
                                {place.enrichment.thumbnailUrl && (
                                    <img
                                        src={place.enrichment.thumbnailUrl}
                                        alt={place.name}
                                        className="w-12 h-12 object-cover rounded shrink-0"
                                    />
                                )}
                                <p className="line-clamp-2 leading-relaxed text-[11px] text-slate-500 dark:text-slate-400">
                                    {place.enrichment.description}
                                </p>
                            </div>
                        )}
                        <PlaceAlternativesPanel
                            place={place}
                            placeAlts={placeAlts}
                            isExpanded={isAltsExpanded}
                            isAdding={isAddingAlt}
                            currentVoterId={currentVoterId}
                            newAltName={newAltName}
                            newAltNotes={newAltNotes}
                            onToggleExpand={() => onToggleAltsExpand(place.id)}
                            onToggleAddForm={() => onToggleAddAltForm(place.id)}
                            onToggleVote={onToggleAltVote}
                            onSwap={onSwapAlternative}
                            onRemove={onRemoveAlternative}
                            onChangeNewAltName={onChangeNewAltName}
                            onChangeNewAltNotes={onChangeNewAltNotes}
                            onSubmitAdd={onAddAlternative}
                            onCancelAdd={onCancelAddAlt}
                        />
                        {(onVotePlace || onAddPlaceComment || upVotes.length > 0 || placeComments.length > 0) && (
                            <div className="mt-2 space-y-1.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                    {onVotePlace && (
                                        <button
                                            type="button"
                                            onClick={() => onVotePlace(place.id, 'up')}
                                            className={`px-2 py-0.5 rounded-full text-[11px] font-bold border transition ${
                                                hasVotedUp
                                                    ? 'bg-indigo-600 text-white border-indigo-600'
                                                    : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-indigo-400'
                                            }`}
                                        >
                                            👍 {upVotes.length}
                                        </button>
                                    )}
                                    {(onAddPlaceComment || placeComments.length > 0) && (
                                        <button
                                            type="button"
                                            onClick={() => setShowComments((v) => !v)}
                                            className="px-2 py-0.5 rounded-full text-[11px] font-bold border bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-indigo-400 transition"
                                        >
                                            💬 {placeComments.length}
                                        </button>
                                    )}
                                    {validCoords && (
                                        <span className="inline-flex items-center gap-1 ml-auto" aria-label={t('radar.ariaLabel', '附近設施雷達')}>
                                            {RADAR_CATEGORIES.slice(0, 3).map((cat) => (
                                                <a
                                                    key={cat.id}
                                                    href={getNearbyGoogleMapsUrl(validCoords.lat, validCoords.lng, cat.id)}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    title={t('placeCard.nearbyTitle', { label: cat.label })}
                                                    aria-label={t('placeCard.searchNearbyAria', { label: cat.label })}
                                                    className="min-h-[32px] sm:min-h-0 px-2 sm:px-1.5 py-1 sm:py-0.5 inline-flex items-center justify-center rounded-full text-[11px] sm:text-[10px] font-semibold bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200/80 dark:border-slate-700 hover:border-indigo-400 transition"
                                                >
                                                    {cat.emoji}
                                                </a>
                                            ))}
                                        </span>
                                    )}
                                </div>
                                {showComments && (
                                    <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/70 p-2.5 space-y-2">
                                        {placeComments.map((c) => (
                                            <div key={c.id} className="text-[11px] leading-snug text-slate-700 dark:text-slate-200">
                                                <span className="font-bold text-indigo-700 dark:text-indigo-300 mr-1.5">{c.author || t('placeCard.companionFallback', '旅伴')}</span>
                                                <span className="break-words">{c.text}</span>
                                            </div>
                                        ))}
                                        {onAddPlaceComment && (
                                            <form
                                                onSubmit={(e) => {
                                                    e.preventDefault();
                                                    const txt = commentDraft.trim();
                                                    if (!txt) return;
                                                    onAddPlaceComment(place.id, txt);
                                                    setCommentDraft('');
                                                }}
                                                className="flex items-center gap-1.5"
                                            >
                                                <input
                                                    type="text"
                                                    value={commentDraft}
                                                    onChange={(e) => setCommentDraft(e.target.value)}
                                                    placeholder={t('placeSocial.commentPlaceholder', '留言討論這個景點...')}
                                                    className="flex-1 min-w-0 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 text-[11px]"
                                                />
                                                <button
                                                    type="submit"
                                                    className="px-2.5 py-1 rounded-lg bg-indigo-600 text-white text-[11px] font-bold shrink-0"
                                                >
                                                    {t('placeSocial.sendBtn', '送出')}
                                                </button>
                                            </form>
                                        )}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                </div>

                {/* 手機版：現場高頻大按鈕列（導航 / 大字卡 / 亮票 / ⋯ 更多操作表，徹底杜絕 28px 誤觸） */}
                <div className="flex sm:hidden items-center gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-800/80">
                    {navLinks.length > 0 ? (
                        <button
                            type="button"
                            onClick={() => setMobileNavOpen(true)}
                            className="flex-1 min-h-[40px] px-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-200 text-xs font-bold flex items-center justify-center gap-1"
                        >
                            <Compass className="w-4 h-4" />
                            <span>{t('map.openInNav', '導航')}</span>
                        </button>
                    ) : googleMapsPlaceUrl ? (
                        <a
                            href={googleMapsPlaceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex-1 min-h-[40px] px-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-200 text-xs font-bold flex items-center justify-center gap-1"
                        >
                            <Compass className="w-4 h-4" />
                            <span>Google Maps</span>
                        </a>
                    ) : null}
                    {(place.address || place.name) && (
                        <button
                            type="button"
                            onClick={() => onOpenTaxiCard({ title: place.name, address: place.address || '' })}
                            className="min-h-[40px] px-3 rounded-xl bg-amber-100/90 dark:bg-amber-900/50 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 text-xs font-bold flex items-center justify-center gap-1 shrink-0"
                        >
                            <span>🚕 大字卡</span>
                        </button>
                    )}
                    {((Array.isArray(place.linkedReservationIds) ? place.linkedReservationIds.length : 0) +
                        (Array.isArray(place.linkedMediaIds) ? place.linkedMediaIds.length : 0)) > 0 && (
                        <button
                            type="button"
                            onClick={() => onOpenTicketDrawer?.(place)}
                            className="min-h-[40px] px-3 rounded-xl bg-emerald-100 dark:bg-emerald-950/70 border border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200 text-xs font-bold flex items-center justify-center gap-1 shrink-0"
                        >
                            <span>🎟️ 亮票</span>
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => setMobileActionOpen(true)}
                        aria-label="更多景點操作"
                        className="ml-auto min-h-[40px] min-w-[44px] inline-flex items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 shrink-0"
                    >
                        <MoreHorizontal className="w-5 h-5" />
                    </button>
                </div>

                {/* 桌面版：精簡底部操作列（讓標題與地址獨享 100% 滿寬視野） */}
                <div className="hidden sm:flex items-center flex-nowrap justify-end gap-1 pt-2 border-t border-slate-100 dark:border-slate-800/70">
                    <button
                        type="button"
                        onClick={() => {
                            if (placeAlts.length === 0) {
                                onToggleAddAltForm(place.id);
                            } else {
                                onToggleAltsExpand(place.id);
                            }
                        }}
                        title={placeAlts.length > 0 ? `展開/收合 Plan B (${placeAlts.length})` : '新增雨天／臨時備案 (Plan B)'}
                        className={`p-1.5 rounded-lg border transition ${
                            placeAlts.length > 0
                                ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-600 dark:text-sky-300 border-sky-200 dark:border-sky-800'
                                : 'text-slate-400 hover:text-sky-600 hover:bg-sky-50 dark:hover:bg-slate-800 border-gray-200 dark:border-slate-700'
                        }`}
                    >
                        <Umbrella className="w-3.5 h-3.5" />
                    </button>
                    {tripDays.length > 1 && (
                        <div className="relative flex items-center">
                            <select
                                value={place.dayIndex ?? selectedDayIndex}
                                onChange={(e) => onQuickMoveDay(place, Number(e.target.value))}
                                className="text-[11px] bg-slate-50 dark:bg-slate-800 hover:bg-indigo-50/70 dark:hover:bg-indigo-900/40 hover:text-indigo-600 dark:hover:text-indigo-300 text-slate-600 dark:text-slate-300 font-bold border border-gray-200 dark:border-slate-700 rounded-lg px-2 py-1.5 cursor-pointer transition focus:outline-none focus:ring-1 focus:ring-indigo-500"
                                title="更換日程（快速移動至其他天）"
                            >
                                {tripDays.map((d, dIdx) => {
                                    const m = getWeekdayMeta(d.date, lang);
                                    return (
                                        <option key={d.date} value={dIdx}>
                                            {t('timeline.moveToDay', { day: d.dayIndex, date: m ? `${m.shortDate} ${m.label}` : d.date.slice(5) })}
                                        </option>
                                    );
                                })}
                            </select>
                        </div>
                    )}
                    <button
                        onClick={() => onToggleLock(place)}
                        title={place.isLocked ? '解鎖排序' : '鎖定此位置 (最佳化時不調動)'}
                        className={`p-1.5 rounded-lg border transition ${
                            place.isLocked
                                ? 'bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200 border-amber-400 dark:border-amber-600'
                                : 'bg-slate-50/90 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-700 border-slate-300 dark:border-slate-600'
                        }`}
                    >
                        {place.isLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                    </button>
                    <button
                        onClick={() => onMoveOrder(idx, -1)}
                        disabled={idx === 0}
                        className="p-1.5 bg-slate-50/90 dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 hover:text-indigo-700 dark:hover:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-900/40 border border-slate-300 dark:border-slate-600 rounded-lg disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 dark:disabled:bg-slate-800/40 dark:disabled:text-slate-600 dark:disabled:border-slate-700 disabled:cursor-not-allowed transition"
                    >
                        <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                        onClick={() => onMoveOrder(idx, 1)}
                        disabled={idx === totalPlaces - 1}
                        className="p-1.5 bg-slate-50/90 dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 hover:text-indigo-700 dark:hover:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-900/40 border border-slate-300 dark:border-slate-600 rounded-lg disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 dark:disabled:bg-slate-800/40 dark:disabled:text-slate-600 dark:disabled:border-slate-700 disabled:cursor-not-allowed transition"
                    >
                        <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                        onClick={() => onOpenEditPlace(place)}
                        title="修改景點資訊與更換日程"
                        className="p-1.5 bg-slate-50/90 dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 hover:text-indigo-700 dark:hover:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-900/40 border border-slate-300 dark:border-slate-600 rounded-lg transition"
                    >
                        <Edit2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                        onClick={() => onDeletePlace(place.id)}
                        className="p-1.5 bg-slate-50/90 dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/40 border border-slate-300 dark:border-slate-600 rounded-lg transition"
                    >
                        <Trash2 className="w-3.5 h-3.5" />
                    </button>
                </div>
            </div>

            {/* 段間垂直時間軸連接線與交通標籤 */}
            {idx < totalPlaces - 1 && (
                <div className="relative pl-8 sm:pl-10 flex flex-col items-start justify-center gap-1 py-1" data-leg-picker-root="true">
                    <span
                        aria-hidden="true"
                        className="absolute left-[1.15rem] sm:left-[1.85rem] -top-2.5 -bottom-2.5 w-0.5 bg-indigo-200/70 dark:bg-slate-700"
                    />
                    <div className="flex items-center justify-start gap-1.5 flex-wrap relative z-10">
                        <button
                            type="button"
                            onClick={() => onToggleLegPicker(place.id)}
                            className={`min-h-[36px] sm:min-h-0 px-3 py-1.5 sm:px-2.5 sm:py-0.5 rounded-full border text-[11px] sm:text-[10px] font-bold transition flex items-center gap-1.5 ${
                                legMode === 'transit'
                                    ? 'bg-sky-50 dark:bg-sky-950/60 hover:bg-sky-100 border-sky-200 dark:border-sky-800 text-sky-700 dark:text-sky-300'
                                    : 'bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-900/40 border-slate-200 dark:border-slate-700 hover:border-indigo-200 text-slate-600 dark:text-slate-300 hover:text-indigo-700 dark:hover:text-indigo-300'
                            }`}
                            title="點擊直接選擇此段交通模式（開車 / 大眾運輸 / 步行 / 單車）"
                        >
                            <span>{modeBadge}</span>
                            {legStat && (
                                <span className={`font-mono ${legMode === 'transit' ? 'text-sky-700 dark:text-sky-300' : 'text-indigo-600 dark:text-indigo-400'}`}>
                                    · {legStat.distanceKm} km / {legStat.durationMinutes} 分
                                    {legStat.transitSummary ? ` (${legStat.transitSummary})` : ''}
                                    {legStat.estimated ? ' (估)' : ''}
                                </span>
                            )}
                        </button>
                        {transitNavUrl && (
                            <a
                                href={transitNavUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="px-2 py-0.5 rounded-full bg-white dark:bg-slate-800 hover:bg-sky-50 dark:hover:bg-sky-900/40 border border-sky-200 dark:border-sky-800 text-[10px] font-bold text-sky-600 dark:text-sky-300 hover:text-sky-800 transition"
                                title="於 Google Maps 開啟此段大眾運輸即時轉乘路線"
                            >
                                轉乘詳情 ↗
                            </a>
                        )}
                        {isTimeInverted && (
                            <button
                                type="button"
                                onClick={onSortByTime}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-50 dark:bg-rose-950/60 hover:bg-rose-100 dark:hover:bg-rose-900/70 border border-rose-200 dark:border-rose-800 text-[10px] font-bold text-rose-600 dark:text-rose-300 transition cursor-pointer"
                                title="點擊一鍵依時間順序重新排列（支援 Ctrl+Z 復原）"
                            >
                                <AlertTriangle className="w-3 h-3" />
                                <span>時間順序倒掛 ({place.time} → {nextPlace.time}) · 點擊排順</span>
                            </button>
                        )}
                        {isTransferTight && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 text-[10px] font-bold text-amber-700 dark:text-amber-300">
                                <AlertTriangle className="w-3 h-3" />
                                時間緊湊：間隔 {timeGapMin} 分 &lt; {dwellMin > 0 ? `停留 ${dwellMin} 分${transitMin > 0 ? ` + 交通 ${transitMin} 分` : ''}` : `交通 ${transitMin} 分`}
                            </span>
                        )}
                    </div>
                    {openLegPickerId === place.id && (
                        <div className="inline-flex items-center gap-1 p-1 rounded-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-md animate-in fade-in zoom-in-95 duration-100">
                            {[
                                { id: 'driving', label: `🚗 ${t('timeline.modeDriving')}` },
                                { id: 'transit', label: `🚇 ${t('timeline.modeTransit')}` },
                                { id: 'walking', label: `🚶 ${t('timeline.modeWalking')}` },
                                { id: 'cycling', label: `🚲 ${t('timeline.modeCycling')}` },
                            ].map((opt) => (
                                <button
                                    key={opt.id}
                                    type="button"
                                    onClick={() => onSetLegMode(place, opt.id)}
                                    className={`px-2.5 py-1 rounded-full text-[10px] font-bold transition ${
                                        legMode === opt.id
                                            ? 'bg-indigo-600 text-white shadow-xs'
                                            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                                    }`}
                                >
                                    {opt.label}
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            )}
            {/* 手機版 7 款導航 App Bottom Sheet */}
            {mobileNavOpen && navLinks.length > 0 && typeof document !== 'undefined' && createPortal(
                <div
                    className="sm:hidden fixed inset-0 z-[85] bg-black/45 backdrop-blur-xs flex items-end overscroll-contain"
                    onClick={() => setMobileNavOpen(false)}
                >
                    <div
                        {...navDialogProps}
                        aria-label={t('map.openInNav', '開啟導航')}
                        className="w-full bg-white dark:bg-slate-900 rounded-t-2xl p-4 space-y-2 shadow-2xl border-t border-slate-200 dark:border-slate-700"
                        style={{ paddingBottom: 'calc(1rem + env(safe-area-inset-bottom, 0px))' }}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-600 mx-auto mb-1" />
                        <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
                            <div className="min-w-0 pr-2">
                                <div className="text-sm font-black text-slate-800 dark:text-slate-100 truncate">{t('map.openInNav', '開啟導航')}：{place.name}</div>
                                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                    {navSummaryIcon}{navSummaryText}
                                </div>
                            </div>
                            <button type="button" onClick={() => setMobileNavOpen(false)} aria-label={t('common.close', '關閉')} className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-slate-500 shrink-0">
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        {navCtx.secondaryAction && (
                            <a
                                href={navCtx.secondaryAction.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={() => setMobileNavOpen(false)}
                                className="w-full min-h-[42px] px-3 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-xs font-bold text-indigo-700 dark:text-indigo-200 flex items-center gap-1.5"
                            >
                                <span>📍</span>
                                <span className="truncate">{navSecondaryLabel}</span>
                            </a>
                        )}
                        <div className="grid grid-cols-2 gap-2">
                            {navLinks.map((lnk) => (
                                <a
                                    key={lnk.id}
                                    href={lnk.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={() => setMobileNavOpen(false)}
                                    className="min-h-[46px] px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-slate-100 flex items-center justify-center gap-1.5"
                                >
                                    <Compass className="w-4 h-4 text-indigo-500" />
                                    <span>{lnk.label}</span>
                                </a>
                            ))}
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* 手機版單站 Action Sheet（每列 48px 大按鈕，刪除置底隔離杜絕誤觸） */}
            {mobileActionOpen && typeof document !== 'undefined' && createPortal(
                <div
                    className="sm:hidden fixed inset-0 z-[85] bg-black/45 backdrop-blur-xs flex items-end overscroll-contain"
                    onClick={() => setMobileActionOpen(false)}
                >
                    <div
                        {...actionDialogProps}
                        aria-label={place.name || '更多景點操作'}
                        className="w-full bg-white dark:bg-slate-900 rounded-t-2xl p-4 space-y-2 shadow-2xl border-t border-slate-200 dark:border-slate-700 max-h-[82dvh] overflow-y-auto"
                        style={{ paddingBottom: 'calc(1rem + env(safe-area-inset-bottom, 0px))' }}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-600 mx-auto mb-1" />
                        <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
                            <span className="text-sm font-black text-slate-800 dark:text-slate-100 truncate">{place.name}</span>
                            <button type="button" onClick={() => setMobileActionOpen(false)} aria-label={t('common.close', '關閉')} className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-slate-500">
                                <X className="w-4 h-4" />
                            </button>
                        </div>

                        <button
                            type="button"
                            onClick={() => { setMobileActionOpen(false); onOpenEditPlace(place); }}
                            className="w-full min-h-[48px] px-3.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 text-indigo-800 dark:text-indigo-200 text-sm font-bold flex items-center gap-2.5"
                        >
                            <Edit2 className="w-4 h-4" />
                            <span>修改景點與時間</span>
                        </button>

                        <div className="grid grid-cols-2 gap-2">
                            <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => { setMobileActionOpen(false); onMoveOrder(idx, -1); }}
                                className="min-h-[48px] px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-40"
                            >
                                <ArrowUp className="w-4 h-4" />
                                <span>向上移</span>
                            </button>
                            <button
                                type="button"
                                disabled={idx === totalPlaces - 1}
                                onClick={() => { setMobileActionOpen(false); onMoveOrder(idx, 1); }}
                                className="min-h-[48px] px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-40"
                            >
                                <ArrowDown className="w-4 h-4" />
                                <span>向下移</span>
                            </button>
                        </div>

                        {tripDays.length > 1 && (
                            <select
                                value={place.dayIndex ?? selectedDayIndex}
                                onChange={(e) => { setMobileActionOpen(false); onQuickMoveDay(place, Number(e.target.value)); }}
                                className="w-full min-h-[48px] px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-base font-bold text-slate-800 dark:text-slate-100"
                            >
                                {tripDays.map((d, dIdx) => {
                                    const m = getWeekdayMeta(d.date, lang);
                                    return (
                                        <option key={d.date} value={dIdx}>
                                            {t('timeline.moveToDay', { day: d.dayIndex, date: m ? `${m.shortDate} ${m.label}` : d.date.slice(5) })}
                                        </option>
                                    );
                                })}
                            </select>
                        )}

                        <button
                            type="button"
                            onClick={() => { setMobileActionOpen(false); onToggleLock(place); }}
                            className="w-full min-h-[48px] px-3.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 text-sm font-bold flex items-center gap-2.5"
                        >
                            {place.isLocked ? <Unlock className="w-4 h-4 text-amber-600" /> : <Lock className="w-4 h-4 text-amber-600" />}
                            <span>{place.isLocked ? '解鎖順序' : '鎖定此位置 (最佳化時不調動)'}</span>
                        </button>

                        <button
                            type="button"
                            onClick={() => {
                                setMobileActionOpen(false);
                                if (placeAlts.length === 0) onToggleAddAltForm(place.id);
                                else onToggleAltsExpand(place.id);
                            }}
                            className="w-full min-h-[48px] px-3.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 text-sm font-bold flex items-center gap-2.5"
                        >
                            <Umbrella className="w-4 h-4 text-sky-600" />
                            <span>{placeAlts.length > 0 ? `展開/收合 Plan B (${placeAlts.length})` : '新增雨天／臨時備案 (Plan B)'}</span>
                        </button>

                        <div className="pt-1 border-t border-slate-100 dark:border-slate-800">
                            <button
                                type="button"
                                onClick={() => { setMobileActionOpen(false); onDeletePlace(place.id); }}
                                className="w-full min-h-[48px] px-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-200 text-sm font-extrabold flex items-center justify-center gap-2"
                            >
                                <Trash2 className="w-4 h-4" />
                                <span>刪除此景點</span>
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}
        </>
    );
}
