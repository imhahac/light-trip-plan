/**
 * DayTransitPanel.jsx
 * U4 模組化拆分：自 DayPlanTimeline.jsx 抽離的 Transitous 逐段大眾運輸規劃結果卡片
 */

import React from 'react';
import { Train } from 'lucide-react';
import { useI18n } from '../../i18n';

export default function DayTransitPanel({ transitResult, onClose }) {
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
                {transitResult.legs.map((legRes) => (
                    <div key={legRes.legIndex} className="bg-white rounded-lg p-2.5 border border-sky-100 space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="font-extrabold text-slate-800 flex items-center gap-1.5 min-w-0">
                                <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 font-mono text-[10px] shrink-0">
                                    {legRes.legIndex} ➔ {legRes.legIndex + 1}
                                </span>
                                <span className="truncate">{legRes.fromName} ➔ {legRes.toName}</span>
                            </div>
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

                        {legRes.ok && legRes.itineraries?.length > 0 ? (
                            <div className="space-y-1">
                                {legRes.itineraries.slice(0, 2).map((it, i) => (
                                    <div key={i} className="bg-sky-50/60 rounded p-1.5 flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                                        <span className="font-bold text-slate-700">
                                            {t('transit.optionSummary', { index: i + 1, min: it.durationMin, transfers: it.transfers })}
                                        </span>
                                        <div className="flex flex-wrap gap-1 text-[10px]">
                                            {it.legs.map((sub, li) => (
                                                <span key={li} className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 font-semibold">
                                                    {sub.mode}{sub.routeShortName ? ` ${sub.routeShortName}` : ''} ({sub.durationMin}m)
                                                </span>
                                            ))}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <div className="text-[11px] text-slate-500">
                                {t('transit.fallback', '查無即時轉乘資料，可點擊右側按鈕於 Google Maps 開啟此段大眾運輸')}
                            </div>
                        )}
                    </div>
                ))}
            </div>
        </div>
    );
}
