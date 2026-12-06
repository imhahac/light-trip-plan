import React, { useState } from 'react';
import {
    ArrowRight,
    PlaneTakeoff,
    PlaneLanding,
    Plane,
    MapPin,
    MoreHorizontal,
    Clock,
    Trash2,
    ArrowLeftRight,
} from 'lucide-react';
import { formatDateWithDay } from '../../utils/dateHelpers';
import { getFlightAwareUrl } from '../../utils/flightUtils';
import { useI18n } from '../../i18n';

const FlightItem = ({
    seg,
    isFirst,
    isLast,
    layover,
    flightDurationText,
    dayDelta = 0,
    tripLabels = {},
    onRemove,
    onMove,
    onSelectMap,
    comboKey,
    tripIdOptions = [],
}) => {
    const { t, lang } = useI18n();
    const [showActions, setShowActions] = useState(false);

    const singleLegPrice = Math.round(
        seg.ticket?.type === 'oneway'
            ? seg.ticket?.priceTWD || 0
            : (seg.ticket?.priceTWD || 0) / 2
    );

    return (
        <div className="space-y-1.5 w-full min-w-0">
            <div className="group rounded-xl bg-white dark:bg-slate-800/80 border border-indigo-100 dark:border-indigo-900/60 hover:border-indigo-300 dark:hover:border-indigo-700 shadow-sm hover:shadow transition-all w-full min-w-0">
                {/* 登機證頂部條：航司、班號、日期與快捷按鈕 */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 bg-indigo-50/60 dark:bg-indigo-950/40 border-b border-indigo-100/80 dark:border-indigo-900/50 rounded-t-xl">
                    <div className="flex items-center gap-2 min-w-0 flex-wrap">
                        <span className="w-6 h-6 rounded-full bg-indigo-100 dark:bg-indigo-900/80 text-indigo-600 dark:text-indigo-300 flex items-center justify-center shrink-0">
                            {isFirst ? (
                                <PlaneTakeoff className="w-3.5 h-3.5" />
                            ) : isLast ? (
                                <PlaneLanding className="w-3.5 h-3.5" />
                            ) : (
                                <Plane className="w-3.5 h-3.5" />
                            )}
                        </span>
                        <span className="text-xs font-bold text-indigo-700 dark:text-indigo-300 truncate">
                            {seg.ticket?.airline || '未知航空公司'}
                        </span>
                        {seg.flightNo && (
                            <a
                                href={getFlightAwareUrl(seg.flightNo)}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center text-[10px] bg-white dark:bg-slate-900 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 font-mono font-bold px-1.5 py-0.5 rounded border border-indigo-200 dark:border-indigo-700 transition-colors"
                                onClick={(e) => e.stopPropagation()}
                            >
                                {seg.flightNo} ↗
                            </a>
                        )}
                        <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                            {formatDateWithDay(seg.date, lang)}
                        </span>
                        {Array.isArray(seg.ticket?.members) && seg.ticket.members.length > 0 && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-violet-100 dark:bg-violet-900/50 text-violet-700 dark:text-violet-200 border border-violet-200 dark:border-violet-700/70">
                                👥 {seg.ticket.members.join('、')}
                            </span>
                        )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                        {singleLegPrice > 0 && (
                            <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 bg-white/80 dark:bg-slate-900/70 px-2 py-0.5 rounded-md border border-slate-200/80 dark:border-slate-700">
                                {t('tripTimeline.singleLegPrice', { price: singleLegPrice.toLocaleString() })}
                            </span>
                        )}
                        {onSelectMap && (
                            <button
                                type="button"
                                onClick={() => onSelectMap?.(comboKey)}
                                className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-1 rounded-lg border border-indigo-200 dark:border-indigo-700 bg-white dark:bg-slate-900 hover:bg-indigo-50 dark:hover:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 transition"
                                title={t('tripTimeline.viewTripOnMapHint')}
                            >
                                <MapPin className="w-3 h-3" />
                                <span className="hidden sm:inline">{t('tripTimeline.mapBtn')}</span>
                            </button>
                        )}
                        {(onRemove || onMove) && (
                            <button
                                type="button"
                                aria-label="航段管理選項"
                                aria-expanded={showActions}
                                onClick={() => setShowActions((v) => !v)}
                                className={`p-1 rounded-lg border transition ${
                                    showActions
                                        ? 'border-indigo-300 dark:border-indigo-600 bg-indigo-100 dark:bg-indigo-900/70 text-indigo-700 dark:text-indigo-200'
                                        : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                                }`}
                                title="搬移或移除航段"
                            >
                                <MoreHorizontal className="w-3.5 h-3.5" />
                            </button>
                        )}
                    </div>
                </div>

                {/* 登機證主體：起降地、起降時間與真實飛行時長 */}
                <div className="px-3.5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 min-w-0">
                    <div className="flex items-center gap-2.5 sm:gap-3 flex-1 min-w-0">
                        {/* 出發 */}
                        <div className="min-w-0 flex-1">
                            {seg.time && (
                                <div className="text-base sm:text-lg font-black font-mono text-slate-900 dark:text-white leading-none mb-1">
                                    {seg.time}
                                </div>
                            )}
                            <div className="text-xs sm:text-sm font-bold text-slate-700 dark:text-slate-200 break-words">
                                {seg.from}
                            </div>
                        </div>

                        {/* 飛行軌跡與時長 */}
                        <div className="flex flex-col items-center justify-center px-2 shrink-0 min-w-[72px]">
                            {flightDurationText && (
                                <span className="text-[10px] font-bold text-indigo-600 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 px-1.5 py-0.5 rounded-full mb-1 whitespace-nowrap">
                                    {flightDurationText}
                                </span>
                            )}
                            <div className="flex items-center gap-1 text-slate-300 dark:text-slate-600 w-full justify-center">
                                <span className="h-px flex-1 bg-slate-300 dark:bg-slate-600 min-w-[14px]" />
                                <ArrowRight className="w-3.5 h-3.5 text-indigo-400 dark:text-indigo-400 shrink-0" />
                                <span className="h-px flex-1 bg-slate-300 dark:bg-slate-600 min-w-[14px]" />
                            </div>
                        </div>

                        {/* 抵達 */}
                        <div className="min-w-0 flex-1 text-right">
                            {seg.arrivalTime ? (
                                <div className="text-base sm:text-lg font-black font-mono text-slate-900 dark:text-white leading-none mb-1 inline-flex items-baseline justify-end gap-1">
                                    <span>{seg.arrivalTime}</span>
                                    {dayDelta > 0 && (
                                        <span className="text-[10px] font-extrabold text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/60 px-1 py-0.5 rounded">
                                            +{dayDelta}
                                        </span>
                                    )}
                                </div>
                            ) : (
                                <div className="text-[11px] font-semibold text-slate-400 dark:text-slate-500 mb-1">
                                    抵達時間未填
                                </div>
                            )}
                            <div className="text-xs sm:text-sm font-bold text-slate-700 dark:text-slate-200 break-words">
                                {seg.to}
                            </div>
                        </div>
                    </div>
                </div>

                {/* Inline 展開式航段管理列（避免 overflow-hidden 裁切） */}
                {showActions && (
                    <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-900/70 border-t border-slate-200/80 dark:border-slate-700/80 rounded-b-xl flex flex-wrap items-center justify-between gap-2">
                        {onMove && tripIdOptions.length > 0 && (
                            <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                                <ArrowLeftRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                <span>歸屬趟次：</span>
                                <select
                                    aria-label="搬移航段至其他趟次"
                                    className="text-[11px] font-bold px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 max-w-[180px] truncate"
                                    value={comboKey}
                                    onChange={(e) => onMove?.(seg.id, e.target.value)}
                                >
                                    {tripIdOptions.map((id, idx) => (
                                        <option key={id} value={id}>
                                            {tripLabels?.[id] || `Trip ${idx + 1} (${id.slice(0, 8)})`}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        )}
                        {onRemove && (
                            <button
                                type="button"
                                onClick={() => onRemove?.(seg.id)}
                                className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 hover:bg-rose-100 dark:hover:bg-rose-900/60 text-rose-700 dark:text-rose-300 transition ml-auto"
                            >
                                <Trash2 className="w-3 h-3" />
                                從趟次移除
                            </button>
                        )}
                    </div>
                )}
            </div>

            {/* 轉機停留提示膠囊 */}
            {layover && (
                <div className="pl-4 flex items-center">
                    <div
                        className={`inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1 rounded-full border ${
                            layover.isTight
                                ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300'
                                : 'bg-slate-100/90 dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                    >
                        <Clock className="w-3 h-3 shrink-0" />
                        <span>
                            轉機停留 {layover.text}
                            {layover.code ? ` (${layover.code})` : ''}
                            {layover.isTight ? ' · 轉機時間較緊湊' : ''}
                        </span>
                    </div>
                </div>
            )}
        </div>
    );
};

export default React.memo(FlightItem);
