/**
 * DayTransitPanel.jsx
 * U4 模組化拆分：自 DayPlanTimeline.jsx 抽離的 Transitous ＋ 按需 Google Routes 逐段大眾運輸規劃結果卡片
 */

import React from 'react';
import { Train, Sparkles, Loader2, Wallet, MapPin } from 'lucide-react';
import { useI18n } from '../../i18n';

function formatIsoClock(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export default function DayTransitPanel({
    transitResult,
    onClose,
    googleProxyEnabled = false,
    queryingGoogleLegIndex = null,
    onQueryGoogleLeg = null,
    onLogFare = null,
    onEditPlace = null,
}) {
    const { t } = useI18n();
    if (!transitResult || !Array.isArray(transitResult.legs)) return null;

    const skippedCount = (Number(transitResult.skippedCancelledCount) || 0) + (Number(transitResult.skippedTransportNotesCount) || 0);

    return (
        <div className="bg-sky-50 dark:bg-slate-900/90 border border-sky-200 dark:border-sky-800/70 rounded-xl p-3 text-xs space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sky-200/70 dark:border-sky-800/60 pb-2">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="font-extrabold text-sky-900 dark:text-sky-200 flex items-center gap-1.5">
                        <Train className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                        <span>{t('transit.panelHeader', { count: transitResult.totalLegs })}</span>
                    </span>
                    {skippedCount > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px] font-medium">
                            {t('transit.skippedSummary', { count: skippedCount })}
                        </span>
                    )}
                </div>
                <button type="button" onClick={onClose} aria-label={t('common.close', '關閉')} className="text-sky-500 hover:text-sky-800 dark:text-sky-400 dark:hover:text-sky-200 font-bold text-sm leading-none">&times;</button>
            </div>

            <div className="space-y-2">
                {transitResult.legs.map((legRes) => {
                    const isQueryingThisLeg = queryingGoogleLegIndex === legRes.legIndex;
                    const missingStops = [];
                    if (legRes.missingCoordsFrom && legRes.fromPlace) missingStops.push(legRes.fromPlace);
                    if (legRes.missingCoordsTo && legRes.toPlace) missingStops.push(legRes.toPlace);
                    const hasSpecificError = legRes.error && !/無效的起訖座標/.test(String(legRes.error));

                    return (
                        <div key={legRes.legIndex} className="bg-white dark:bg-slate-800/80 rounded-lg p-2.5 border border-sky-100 dark:border-slate-700 space-y-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="font-extrabold text-slate-800 dark:text-slate-100 flex items-center gap-1.5 min-w-0">
                                    <span className="px-1.5 py-0.5 rounded bg-sky-100 dark:bg-sky-900/60 text-sky-800 dark:text-sky-200 font-mono text-[10px] shrink-0">
                                        {legRes.legIndex} ➔ {legRes.legIndex + 1}
                                    </span>
                                    <span className="truncate">{legRes.fromName} ➔ {legRes.toName}</span>
                                    {legRes.source === 'google' && (
                                        <span className="px-1.5 py-0.2 rounded bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-[9px] font-bold shrink-0">
                                            Google
                                        </span>
                                    )}
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                    {googleProxyEnabled && typeof onQueryGoogleLeg === 'function' && (
                                        <button
                                            type="button"
                                            disabled={isQueryingThisLeg}
                                            onClick={() => onQueryGoogleLeg(legRes)}
                                            className="px-2 py-0.5 bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/70 text-indigo-700 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-700 rounded-md text-[11px] font-bold flex items-center gap-1 transition disabled:opacity-50"
                                            title={t('mapsProxy.googleTransitHint')}
                                        >
                                            {isQueryingThisLeg ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3 text-amber-500" />}
                                            <span>{isQueryingThisLeg ? t('mapsProxy.googleTransitLoading') : t('mapsProxy.googleTransitBtn')}</span>
                                        </button>
                                    )}
                                    {legRes.fallbackUrl && (
                                        <a
                                            href={legRes.fallbackUrl}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="px-2 py-0.5 bg-sky-600 text-white rounded-md text-[11px] font-bold hover:bg-sky-700 shrink-0"
                                        >
                                            {t('transit.googleTransitBtn')}
                                        </a>
                                    )}
                                </div>
                            </div>

                            {legRes.ok && legRes.itineraries?.length > 0 ? (
                                <div className="space-y-1.5">
                                    {legRes.itineraries.slice(0, 2).map((it, i) => {
                                        const startClock = formatIsoClock(it.startTime);
                                        const endClock = formatIsoClock(it.endTime);
                                        return (
                                            <div key={i} className="bg-sky-50/60 dark:bg-slate-900/60 rounded p-2 space-y-1 text-[11px]">
                                                <div className="flex flex-wrap items-center justify-between gap-1.5">
                                                    <span className="font-bold text-slate-700 dark:text-slate-200">
                                                        {t('transit.optionSummary', { index: i + 1, min: it.durationMin, transfers: it.transfers })}
                                                        {startClock && endClock && (
                                                            <span className="ml-1.5 font-mono text-[10px] font-normal text-slate-500 dark:text-slate-400">
                                                                {startClock} → {endClock}
                                                            </span>
                                                        )}
                                                        {it.fareText && (
                                                            <span className="ml-1.5 inline-flex items-center gap-1">
                                                                <span className="px-1.5 py-0.2 rounded bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-800 font-mono text-[10px]">
                                                                    {it.fareText}
                                                                </span>
                                                                {typeof onLogFare === 'function' && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => onLogFare(legRes, it)}
                                                                        className="px-1.5 py-0.2 rounded bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 dark:hover:bg-emerald-900/70 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-[10px] font-bold inline-flex items-center gap-0.5 transition"
                                                                        title={t('transit.logFareTitle')}
                                                                    >
                                                                        <Wallet className="w-2.5 h-2.5" />
                                                                        <span>{t('transit.logFareBtn')}</span>
                                                                    </button>
                                                                )}
                                                            </span>
                                                        )}
                                                    </span>
                                                    <div className="flex flex-wrap gap-1 text-[10px]">
                                                        {it.legs.map((sub, li) => {
                                                            const safeColor = /^#[0-9a-fA-F]{3,8}$/.test(String(sub.lineColor || '')) ? sub.lineColor : '';
                                                            return (
                                                                <span
                                                                    key={li}
                                                                    className="px-1.5 py-0.5 rounded bg-sky-100 dark:bg-sky-900/60 text-sky-800 dark:text-sky-200 font-semibold inline-flex items-center gap-1"
                                                                    style={safeColor ? { borderLeft: `3px solid ${safeColor}` } : undefined}
                                                                >
                                                                    <span>
                                                                        {sub.routeShortName || sub.mode} ({sub.durationMin}m)
                                                                    </span>
                                                                </span>
                                                            );
                                                        })}
                                                    </div>
                                                </div>
                                                {it.legs.some((sub) => sub.departureStop && sub.arrivalStop) && (
                                                    <div className="text-[10px] text-slate-500 dark:text-slate-400 space-y-0.5 pl-1">
                                                        {it.legs.filter((sub) => sub.departureStop && sub.arrivalStop).map((sub, si) => (
                                                            <div key={si} className="truncate">
                                                                • {sub.routeShortName || sub.mode}: {sub.departureStop} → {sub.arrivalStop}
                                                                {sub.numStops > 0 ? ` (${sub.numStops} 站)` : ''}
                                                                {sub.headsign ? ` · 往 ${sub.headsign}` : ''}
                                                            </div>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            ) : missingStops.length > 0 ? (
                                <div className="rounded-md bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 px-2.5 py-2 text-[11px] text-amber-800 dark:text-amber-200 space-y-1.5">
                                    <div>
                                        {t('transit.missingCoordsHint', {
                                            names: missingStops.map((s) => s.name || '未命名地點').join('、'),
                                        })}
                                    </div>
                                    {typeof onEditPlace === 'function' && (
                                        <div className="flex flex-wrap gap-1.5">
                                            {missingStops.map((stop, si) => (
                                                <button
                                                    key={stop.id || si}
                                                    type="button"
                                                    onClick={() => onEditPlace(stop)}
                                                    className="px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-900/60 hover:bg-amber-200 dark:hover:bg-amber-800/70 text-amber-900 dark:text-amber-100 border border-amber-300 dark:border-amber-700 text-[10px] font-bold inline-flex items-center gap-1 transition"
                                                >
                                                    <MapPin className="w-3 h-3" />
                                                    <span>{t('transit.fixCoordBtn', { name: stop.name || '未命名地點' })}</span>
                                                </button>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            ) : (
                                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                    {t('transit.fallback', '查無即時轉乘資料，可點擊右側按鈕於 Google Maps 開啟此段大眾運輸')}
                                    {hasSpecificError && (
                                        <span className="ml-1.5 text-[10px] text-slate-400 dark:text-slate-500">({legRes.error})</span>
                                    )}
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
