/**
 * DayTimelineToolbar.jsx
 * U4 模組化拆分：自 DayPlanTimeline.jsx 抽離的工具列與公路旅行設定面板
 * 手機端 (< sm) 收斂為 1 排高頻 3 鈕 ＋ 排程工具 Bottom Sheet，釋放首屏空間給景點列表
 */

import React, { useState, useRef, useEffect } from 'react';
import {
    Undo2,
    Redo2,
    Sparkles,
    Clock,
    Timer,
    Navigation,
    Loader2,
    Train,
    Car,
    ExternalLink,
    Compass,
    Plus,
    SlidersHorizontal,
    X,
} from 'lucide-react';
import { getGoogleMapsRouteUrl } from '../../services/map/routeService';
import { useAccessibleDialog } from '../common/AccessibleModal';
import { useI18n } from '../../i18n';

export default function DayTimelineToolbar({
    undoState,
    onUndo,
    onRedo,
    isOptimizing,
    activeDayPlaces = [],
    onOptimizeTSP,
    hasDayTimeInversion,
    onSortByTime,
    onRecalculateTimeline,
    onCalculateOSRM,
    isQueryingTransit,
    onQueryTransit,
    roadTripEnabled,
    onToggleRoadTrip,
    roadTripStart,
    roadTripEnd,
    roadTripDwell,
    onChangeRoadTripStart,
    onChangeRoadTripEnd,
    onChangeRoadTripDwell,
    roadTripSchedule,
    dayNavLinks = {},
    onOpenAddPlace,
}) {
    const { t } = useI18n();
    const [mobileToolsOpen, setMobileToolsOpen] = useState(false);
    const [desktopMoreOpen, setDesktopMoreOpen] = useState(false);
    const desktopMoreRef = useRef(null);
    const { dialogProps: toolsDialogProps } = useAccessibleDialog({
        isOpen: mobileToolsOpen,
        onClose: () => setMobileToolsOpen(false),
    });

    useEffect(() => {
        if (!desktopMoreOpen) return undefined;
        const onDocClick = (e) => {
            if (desktopMoreRef.current && !desktopMoreRef.current.contains(e.target)) {
                setDesktopMoreOpen(false);
            }
        };
        document.addEventListener('mousedown', onDocClick);
        return () => document.removeEventListener('mousedown', onDocClick);
    }, [desktopMoreOpen]);

    return (
        <>
            {/* 手機版：單行精簡 3 顆高頻拇指大鈕（省 46px 高度；低頻排程工具收進 Bottom Sheet） */}
            <div className="flex sm:hidden items-center gap-1.5">
                <button
                    type="button"
                    onClick={onQueryTransit}
                    disabled={isQueryingTransit || activeDayPlaces.length < 2}
                    className="flex-1 min-h-[40px] px-2.5 bg-sky-50 dark:bg-sky-950/50 border border-sky-200 dark:border-sky-800 text-sky-800 dark:text-sky-200 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                    {isQueryingTransit ? <Loader2 className="w-4 h-4 animate-spin" /> : <Train className="w-4 h-4" />}
                    <span className="truncate">{t('transit.title', '大眾運輸')}</span>
                </button>
                {activeDayPlaces.length > 0 && (
                    <a
                        href={dayNavLinks.googleMapsUrl || getGoogleMapsRouteUrl(activeDayPlaces)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex-1 min-h-[40px] px-2.5 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5"
                    >
                        <ExternalLink className="w-4 h-4" />
                        <span className="truncate">Google Maps</span>
                    </a>
                )}
                <button
                    type="button"
                    onClick={() => setMobileToolsOpen(true)}
                    className="min-h-[40px] px-3 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-100 rounded-xl text-xs font-bold flex items-center gap-1 shrink-0"
                >
                    <SlidersHorizontal className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                    <span>{t('common.tools', '工具')}</span>
                </button>
            </div>

            {/* 手機版排程工具 Bottom Sheet */}
            {mobileToolsOpen && (
                <div
                    className="sm:hidden fixed inset-0 z-[80] bg-black/45 backdrop-blur-xs flex items-end overscroll-contain"
                    onClick={() => setMobileToolsOpen(false)}
                >
                    <div
                        {...toolsDialogProps}
                        aria-label={t('common.tools', '排程工具')}
                        className="w-full bg-white dark:bg-slate-900 rounded-t-2xl p-4 space-y-2 shadow-2xl border-t border-slate-200 dark:border-slate-700 max-h-[82dvh] overflow-y-auto"
                        style={{ paddingBottom: 'calc(1rem + env(safe-area-inset-bottom, 0px))' }}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-600 mx-auto mb-1" />
                        <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
                            <span className="text-sm font-black text-slate-800 dark:text-slate-100">{t('common.tools', '排程工具')}</span>
                            <button
                                type="button"
                                onClick={() => setMobileToolsOpen(false)}
                                aria-label={t('common.close', '關閉')}
                                className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                            <button
                                type="button"
                                onClick={() => { onUndo(); setMobileToolsOpen(false); }}
                                disabled={!undoState.canUndo}
                                className="min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-40"
                            >
                                <Undo2 className="w-4 h-4" />
                                <span>{t('undo.undo', '復原')}</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => { onRedo(); setMobileToolsOpen(false); }}
                                disabled={!undoState.canRedo}
                                className="min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-40"
                            >
                                <Redo2 className="w-4 h-4" />
                                <span>{t('undo.redo', '重做')}</span>
                            </button>
                        </div>

                        <div className="space-y-1.5">
                            <button
                                type="button"
                                onClick={() => { setMobileToolsOpen(false); onOptimizeTSP(); }}
                                disabled={isOptimizing || activeDayPlaces.length < 3}
                                className="w-full min-h-[48px] px-3.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white text-xs font-bold flex items-center gap-2.5 disabled:opacity-40"
                            >
                                <Sparkles className="w-4 h-4 text-amber-300" />
                                <span>{t('timeline.optimizeTsp')}</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => { setMobileToolsOpen(false); onSortByTime(); }}
                                disabled={activeDayPlaces.length < 2}
                                className={`w-full min-h-[48px] px-3.5 rounded-xl border text-xs font-bold flex items-center gap-2.5 disabled:opacity-40 ${
                                    hasDayTimeInversion
                                        ? 'bg-rose-50 dark:bg-rose-950/50 border-rose-300 text-rose-700 dark:text-rose-200'
                                        : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100'
                                }`}
                            >
                                <Clock className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                                <span>{t('timeline.sortByTime')}</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => { setMobileToolsOpen(false); onRecalculateTimeline(); }}
                                disabled={activeDayPlaces.length < 2}
                                className="w-full min-h-[48px] px-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 text-xs font-bold flex items-center gap-2.5 disabled:opacity-40"
                            >
                                <Timer className="w-4 h-4 text-amber-600" />
                                <span>{t('timeline.cascadeBtn', '依停留重算')}</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => { setMobileToolsOpen(false); onCalculateOSRM(); }}
                                disabled={activeDayPlaces.length < 2}
                                className="w-full min-h-[48px] px-3.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 text-xs font-bold flex items-center gap-2.5 disabled:opacity-40"
                            >
                                <Navigation className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                                <span>{t('timeline.drawRoute')}</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => { setMobileToolsOpen(false); onToggleRoadTrip(); }}
                                className={`w-full min-h-[48px] px-3.5 rounded-xl border text-xs font-bold flex items-center gap-2.5 ${
                                    roadTripEnabled
                                        ? 'bg-amber-600 text-white border-amber-600'
                                        : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100'
                                }`}
                            >
                                <Car className="w-4 h-4" />
                                <span>{t('roadtrip.title', '公路旅行')}</span>
                            </button>
                            {dayNavLinks.coMapsUrl && (
                                <a
                                    href={dayNavLinks.coMapsUrl}
                                    onClick={() => setMobileToolsOpen(false)}
                                    className="w-full min-h-[48px] px-3.5 rounded-xl bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-200 text-xs font-bold flex items-center gap-2.5"
                                >
                                    <Compass className="w-4 h-4" />
                                    <span>CoMaps</span>
                                </a>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* 桌面版：精簡單排商業工具列（核心 3 鈕 + 更多工具選單 + 主要 CTA） */}
            <div className="hidden sm:flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                        type="button"
                        onClick={onOptimizeTSP}
                        disabled={isOptimizing || activeDayPlaces.length < 3}
                        className="px-3 py-1.5 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white rounded-lg text-xs font-bold shadow-sm transition flex items-center gap-1.5 disabled:opacity-50"
                        title={t('timeline.optimizeTspHint', '自動重排未鎖定的景點順序，減少繞路與通勤時間')}
                    >
                        <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                        <span>{t('timeline.optimizeTsp')}</span>
                    </button>

                    <button
                        type="button"
                        onClick={onQueryTransit}
                        disabled={isQueryingTransit || activeDayPlaces.length < 2}
                        className="px-2.5 py-1.5 bg-sky-50 dark:bg-sky-950/50 hover:bg-sky-100 dark:hover:bg-sky-900/60 border border-sky-200 dark:border-sky-800 text-sky-700 dark:text-sky-200 rounded-lg text-xs font-bold transition flex items-center gap-1 disabled:opacity-50"
                        title={t('transit.queryHint', '查詢首站至末站的大眾運輸轉乘方案')}
                    >
                        {isQueryingTransit ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Train className="w-3.5 h-3.5" />}
                        <span>{t('transit.title', '大眾運輸')}</span>
                    </button>

                    {activeDayPlaces.length > 0 && (
                        <a
                            href={dayNavLinks.googleMapsUrl || getGoogleMapsRouteUrl(activeDayPlaces)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="px-2.5 py-1.5 bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-200 rounded-lg text-xs font-bold transition flex items-center gap-1"
                        >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>Google Maps</span>
                        </a>
                    )}

                    <div className="relative" ref={desktopMoreRef}>
                        <button
                            type="button"
                            onClick={() => setDesktopMoreOpen((v) => !v)}
                            aria-expanded={desktopMoreOpen}
                            aria-haspopup="menu"
                            className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 border ${
                                hasDayTimeInversion
                                    ? 'bg-rose-50 dark:bg-rose-950/50 border-rose-300 dark:border-rose-700 text-rose-700 dark:text-rose-200'
                                    : roadTripEnabled
                                        ? 'bg-amber-600 text-white border-amber-600'
                                        : 'bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                            }`}
                        >
                            <SlidersHorizontal className="w-3.5 h-3.5" />
                            <span>{t('common.tools', '工具')}</span>
                            {hasDayTimeInversion && <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />}
                        </button>

                        {desktopMoreOpen && (
                            <div
                                role="menu"
                                className="absolute left-0 mt-1.5 w-52 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl p-1.5 z-40 space-y-0.5 animate-in fade-in zoom-in-95"
                            >
                                <div className="grid grid-cols-2 gap-1 pb-1 mb-1 border-b border-slate-100 dark:border-slate-800">
                                    <button
                                        type="button"
                                        role="menuitem"
                                        onClick={() => { onUndo(); setDesktopMoreOpen(false); }}
                                        disabled={!undoState.canUndo}
                                        className="px-2 py-1.5 rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center gap-1 disabled:opacity-40"
                                        title={undoState.undoLabel ? `${t('undo.undo', '復原')}: ${undoState.undoLabel} (Ctrl+Z)` : 'Ctrl+Z'}
                                    >
                                        <Undo2 className="w-3.5 h-3.5" />
                                        <span>{t('undo.undo', '復原')}</span>
                                    </button>
                                    <button
                                        type="button"
                                        role="menuitem"
                                        onClick={() => { onRedo(); setDesktopMoreOpen(false); }}
                                        disabled={!undoState.canRedo}
                                        className="px-2 py-1.5 rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center gap-1 disabled:opacity-40"
                                        title={undoState.redoLabel ? `${t('undo.redo', '重做')}: ${undoState.redoLabel} (Ctrl+Shift+Z)` : 'Ctrl+Shift+Z'}
                                    >
                                        <Redo2 className="w-3.5 h-3.5" />
                                        <span>{t('undo.redo', '重做')}</span>
                                    </button>
                                </div>
                                <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => { onSortByTime(); setDesktopMoreOpen(false); }}
                                    disabled={activeDayPlaces.length < 2}
                                    className={`w-full px-2.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 text-left transition disabled:opacity-40 ${
                                        hasDayTimeInversion
                                            ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-200'
                                            : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                                    }`}
                                >
                                    <Clock className={`w-3.5 h-3.5 ${hasDayTimeInversion ? 'text-rose-500' : 'text-indigo-500'}`} />
                                    <span>{t('timeline.sortByTime')}</span>
                                </button>
                                <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => { onRecalculateTimeline(); setDesktopMoreOpen(false); }}
                                    disabled={activeDayPlaces.length < 2}
                                    className="w-full px-2.5 py-2 rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 text-left transition disabled:opacity-40"
                                >
                                    <Timer className="w-3.5 h-3.5 text-amber-500" />
                                    <span>{t('timeline.cascadeBtn', '依停留重算')}</span>
                                </button>
                                <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => { onCalculateOSRM(); setDesktopMoreOpen(false); }}
                                    disabled={activeDayPlaces.length < 2}
                                    className="w-full px-2.5 py-2 rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 text-left transition disabled:opacity-40"
                                >
                                    <Navigation className="w-3.5 h-3.5 text-indigo-500" />
                                    <span>{t('timeline.drawRoute')}</span>
                                </button>
                                <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => { onToggleRoadTrip(); setDesktopMoreOpen(false); }}
                                    className={`w-full px-2.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 text-left transition ${
                                        roadTripEnabled
                                            ? 'bg-amber-100 dark:bg-amber-900/50 text-amber-900 dark:text-amber-200'
                                            : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                                    }`}
                                >
                                    <Car className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                                    <span>{t('roadtrip.title', '公路旅行')}</span>
                                </button>
                                {dayNavLinks.coMapsUrl && (
                                    <a
                                        href={dayNavLinks.coMapsUrl}
                                        onClick={() => setDesktopMoreOpen(false)}
                                        className="w-full px-2.5 py-2 rounded-lg text-xs font-semibold text-teal-700 dark:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-950/40 flex items-center gap-2 transition"
                                    >
                                        <Compass className="w-3.5 h-3.5" />
                                        <span>CoMaps</span>
                                    </a>
                                )}
                            </div>
                        )}
                    </div>
                </div>

                <button
                    type="button"
                    onClick={onOpenAddPlace}
                    className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-bold shadow-sm transition flex items-center gap-1 shrink-0"
                >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{t('timeline.addPlace')}</span>
                </button>
            </div>

            {roadTripEnabled && (
                <div className="bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-xl p-3 text-xs space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-extrabold text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
                            <Car className="w-4 h-4 text-amber-600" />
                            <span>{t('roadtrip.title', '公路旅行模式')}</span>
                        </span>
                        <div className="flex flex-wrap items-center gap-2 text-[11px]">
                            <label className="flex items-center gap-1 text-amber-900 dark:text-amber-200 font-semibold">
                                {t('roadtrip.startLabel')} <input type="time" value={roadTripStart} onChange={(e) => onChangeRoadTripStart(e.target.value)} className="border border-amber-300 dark:border-amber-700 rounded px-1.5 py-0.5 bg-white dark:bg-slate-800 text-base sm:text-[11px]" />
                            </label>
                            <label className="flex items-center gap-1 text-amber-900 dark:text-amber-200 font-semibold">
                                {t('roadtrip.endLabel')} <input type="time" value={roadTripEnd} onChange={(e) => onChangeRoadTripEnd(e.target.value)} className="border border-amber-300 dark:border-amber-700 rounded px-1.5 py-0.5 bg-white dark:bg-slate-800 text-base sm:text-[11px]" />
                            </label>
                            <label className="flex items-center gap-1 text-amber-900 dark:text-amber-200 font-semibold">
                                {t('roadtrip.dwellLabel')} <input type="number" min="0" max="480" value={roadTripDwell} onChange={(e) => onChangeRoadTripDwell(e.target.value)} className="w-16 border border-amber-300 dark:border-amber-700 rounded px-1.5 py-0.5 bg-white dark:bg-slate-800 text-base sm:text-[11px]" />
                            </label>
                        </div>
                    </div>
                    {roadTripSchedule && (
                        <div className="flex flex-wrap items-center gap-3 text-[11px] text-amber-900 dark:text-amber-200">
                            <span>{t('roadtrip.estDrive', { km: roadTripSchedule.totalDistanceKm, min: roadTripSchedule.totalDriveMin })}</span>
                            {roadTripSchedule.hasOverrun && (
                                <span className="px-2 py-0.5 rounded bg-rose-600 text-white font-bold">
                                    ⚠️ {t('roadtrip.overrun', '超出當日行車時段')} ({roadTripSchedule.windowEnd})
                                </span>
                            )}
                        </div>
                    )}
                </div>
            )}
        </>
    );
}
