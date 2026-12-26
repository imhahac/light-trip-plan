/**
 * DayTimelineToolbar.jsx
 * U4 模組化拆分：自 DayPlanTimeline.jsx 抽離的工具列與公路旅行設定面板
 * 手機端 (< sm) 收斂為 1 排高頻 3 鈕 ＋ 排程工具 Bottom Sheet，釋放首屏空間給景點列表
 */

import React, { useState } from 'react';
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
    const { dialogProps: toolsDialogProps } = useAccessibleDialog({
        isOpen: mobileToolsOpen,
        onClose: () => setMobileToolsOpen(false),
    });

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

            {/* 桌面版：維持既有雙區完整工具列 */}
            <div className="hidden sm:flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0 sm:flex-wrap max-w-full [&>*]:shrink-0">
                    <button
                        type="button"
                        onClick={onUndo}
                        disabled={!undoState.canUndo}
                        className="px-2 py-1.5 bg-white dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 rounded-lg text-xs font-bold transition flex items-center gap-1 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 dark:disabled:bg-slate-800/50 dark:disabled:text-slate-500 dark:disabled:border-slate-700 disabled:cursor-not-allowed"
                        title={undoState.undoLabel ? `${t('undo.undo', '復原')}: ${undoState.undoLabel} (Ctrl+Z)` : `${t('undo.undo', '復原')} (Ctrl+Z)`}
                    >
                        <Undo2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                        type="button"
                        onClick={onRedo}
                        disabled={!undoState.canRedo}
                        className="px-2 py-1.5 bg-white dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 rounded-lg text-xs font-bold transition flex items-center gap-1 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 dark:disabled:bg-slate-800/50 dark:disabled:text-slate-500 dark:disabled:border-slate-700 disabled:cursor-not-allowed"
                        title={undoState.redoLabel ? `${t('undo.redo', '重做')}: ${undoState.redoLabel} (Ctrl+Shift+Z)` : `${t('undo.redo', '重做')} (Ctrl+Shift+Z)`}
                    >
                        <Redo2 className="w-3.5 h-3.5" />
                    </button>

                    <button
                        onClick={onOptimizeTSP}
                        disabled={isOptimizing || activeDayPlaces.length < 3}
                        className="px-3 py-1.5 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white rounded-lg text-xs font-bold shadow-sm transition flex items-center gap-1.5 disabled:opacity-50"
                        title="透過 2-opt 演算法重排未鎖定之景點，最小化繞路距離"
                    >
                        <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                        <span>{t('timeline.optimizeTsp')}</span>
                    </button>

                    <button
                        type="button"
                        onClick={onSortByTime}
                        disabled={activeDayPlaces.length < 2}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1 border disabled:opacity-50 ${
                            hasDayTimeInversion
                                ? 'bg-rose-50 hover:bg-rose-100 border-rose-300 text-rose-700 shadow-xs animate-pulse'
                                : 'bg-white hover:bg-slate-50 border-gray-200 text-slate-700'
                        }`}
                        title={t('timeline.sortByTimeHint')}
                    >
                        <Clock className={`w-3.5 h-3.5 ${hasDayTimeInversion ? 'text-rose-600' : 'text-indigo-600'}`} />
                        <span>{t('timeline.sortByTime')}</span>
                    </button>

                    <button
                        type="button"
                        onClick={onRecalculateTimeline}
                        disabled={activeDayPlaces.length < 2}
                        className="px-2.5 py-1.5 bg-white hover:bg-amber-50 border border-amber-200 text-amber-800 rounded-lg text-xs font-bold transition flex items-center gap-1 disabled:opacity-50"
                        title={t('timeline.cascadeHint', '依各站停留時間與站間交通骨牌式重算未鎖定景點時間（鎖定站不動，支援 Ctrl+Z 復原）')}
                    >
                        <Timer className="w-3.5 h-3.5 text-amber-600" />
                        <span>{t('timeline.cascadeBtn', '依停留重算')}</span>
                    </button>

                    <button
                        onClick={() => onCalculateOSRM()}
                        disabled={activeDayPlaces.length < 2}
                        className="px-2.5 py-1.5 bg-white hover:bg-slate-50 border border-gray-200 text-slate-700 rounded-lg text-xs font-bold transition flex items-center gap-1 disabled:opacity-50"
                    >
                        <Navigation className="w-3.5 h-3.5 text-indigo-600" />
                        <span>{t('timeline.drawRoute')}</span>
                    </button>

                    <button
                        type="button"
                        onClick={onQueryTransit}
                        disabled={isQueryingTransit || activeDayPlaces.length < 2}
                        className="px-2.5 py-1.5 bg-white hover:bg-sky-50 border border-sky-200 text-sky-700 rounded-lg text-xs font-bold transition flex items-center gap-1 disabled:opacity-50"
                        title="透過免費 Transitous 查詢首站至末站大眾運輸轉乘"
                    >
                        {isQueryingTransit ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Train className="w-3.5 h-3.5" />}
                        <span>{t('transit.title', '大眾運輸')}</span>
                    </button>

                    <button
                        type="button"
                        onClick={onToggleRoadTrip}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1 border ${
                            roadTripEnabled
                                ? 'bg-amber-600 text-white border-amber-600'
                                : 'bg-white hover:bg-amber-50 border-gray-200 text-slate-600'
                        }`}
                        title="選用開關：計算自駕行車時段與抵達時間"
                    >
                        <Car className="w-3.5 h-3.5" />
                        <span>{t('roadtrip.title', '公路旅行')}</span>
                    </button>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                    {activeDayPlaces.length > 0 && (
                        <>
                            <a
                                href={dayNavLinks.googleMapsUrl || getGoogleMapsRouteUrl(activeDayPlaces)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="px-2.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-700 rounded-lg text-xs font-bold transition flex items-center gap-1"
                            >
                                <ExternalLink className="w-3.5 h-3.5" />
                                <span>Google Maps</span>
                            </a>
                            {dayNavLinks.coMapsUrl && (
                                <a
                                    href={dayNavLinks.coMapsUrl}
                                    className="px-2.5 py-1.5 bg-teal-50 hover:bg-teal-100 border border-teal-200 text-teal-700 rounded-lg text-xs font-bold transition flex items-center gap-1"
                                    title="在 CoMaps 開啟當日路線"
                                >
                                    <Compass className="w-3.5 h-3.5" />
                                    <span>CoMaps</span>
                                </a>
                            )}
                        </>
                    )}

                    <button
                        onClick={onOpenAddPlace}
                        className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-bold shadow-sm transition flex items-center gap-1"
                    >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{t('timeline.addPlace')}</span>
                    </button>
                </div>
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
