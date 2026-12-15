/**
 * DayTransitPanel.jsx
 * U4 模組化拆分：自 DayPlanTimeline.jsx 抽離的 Transitous ＋ 按需 Google Routes 逐段大眾運輸規劃結果卡片
 */

import React from 'react';
import { Train, Sparkles, Loader2, Wallet } from 'lucide-react';
import { useI18n } from '../../i18n';

export default function DayTransitPanel({
    transitResult,
    onClose,
    googleProxyEnabled = false,
    queryingGoogleLegIndex = null,
    onQueryGoogleLeg = null,
    onLogFare = null,
}) {
    const { t } = useI18n();
    if (!transitResult || !Array.isArray(transitResult.legs)) return null;

    return (
        <div className="bg-sky-50 border border-sky-200 rounded-xl p-3 text-xs space-y-2.5">
            <div className="flex items-center justify-between border-b border-sky-200/70 pb-2">
                <span className="font-extrabold text-sky-900 flex items-center gap-1.5">
                    <Train className="w-4 h-4 text-sky-600" />
                    <span>{t('transit.panelHeader', { count: transitResult.totalLegs })}</span>
                </span>
                <button type="button" onClick={onClose} className="text-sky-500 hover:text-sky-800 font-bold text-sm leading-none">&times;</button>
            </div>

            <div className="space-y-2">
                {transitResult.legs.map((legRes) => {
                    const isQueryingThisLeg = queryingGoogleLegIndex === legRes.legIndex;
                    return (
                        <div key={legRes.legIndex} className="bg-white rounded-lg p-2.5 border border-sky-100 space-y-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="font-extrabold text-slate-800 flex items-center gap-1.5 min-w-0">
                                    <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 font-mono text-[10px] shrink-0">
                                        {legRes.legIndex} ➔ {legRes.legIndex + 1}
                                    </span>
                                    <span className="truncate">{legRes.fromName} ➔ {legRes.toName}</span>
                                    {legRes.source === 'google' && (
                                        <span className="px-1.5 py-0.2 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[9px] font-bold shrink-0">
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
                                            className="px-2 py-0.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-md text-[11px] font-bold flex items-center gap-1 transition disabled:opacity-50"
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
                                    {legRes.itineraries.slice(0, 2).map((it, i) => (
                                        <div key={i} className="bg-sky-50/60 rounded p-2 space-y-1 text-[11px]">
                                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                                                <span className="font-bold text-slate-700">
                                                    {t('transit.optionSummary', { index: i + 1, min: it.durationMin, transfers: it.transfers })}
                                                    {it.fareText && (
                                                        <span className="ml-1.5 inline-flex items-center gap-1">
                                                            <span className="px-1.5 py-0.2 rounded bg-amber-50 text-amber-800 border border-amber-200 font-mono text-[10px]">
                                                                {it.fareText}
                                                            </span>
                                                            {typeof onLogFare === 'function' && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => onLogFare(legRes, it)}
                                                                    className="px-1.5 py-0.2 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-[10px] font-bold inline-flex items-center gap-0.5 transition"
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
                                                                className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 font-semibold inline-flex items-center gap-1"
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
                                                <div className="text-[10px] text-slate-500 space-y-0.5 pl-1">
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
                                    ))}
                                </div>
                            ) : (
                                <div className="text-[11px] text-slate-500">
                                    {t('transit.fallback', '查無即時轉乘資料，可點擊右側按鈕於 Google Maps 開啟此段大眾運輸')}
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
