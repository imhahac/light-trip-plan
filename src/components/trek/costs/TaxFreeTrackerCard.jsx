import React from 'react';
import { calculateJapanTaxFreeProgress } from '../../../services/finance/taxFreeCalculator';

/**
 * 日本免稅門檻湊單計算機（嚴格僅統計 JPY 購物）
 */
export default function TaxFreeTrackerCard({ customExpenses = [] }) {
    const taxFree = calculateJapanTaxFreeProgress(customExpenses, { taxIncluded: true });
    if (taxFree.groups.length === 0) return null;

    return (
        <div className="bg-amber-50/70 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/70 rounded-2xl p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-extrabold text-amber-900 dark:text-amber-200">
                    🏷️ 日本免稅門檻湊單計算機（¥5,500 含稅 · 僅計 JPY 購物）
                </span>
                {taxFree.totalEligibleRefundJpy > 0 && (
                    <span className="text-xs font-mono font-extrabold px-2.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800">
                        預估可退稅 ≈ ¥{taxFree.totalEligibleRefundJpy.toLocaleString()}
                    </span>
                )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {taxFree.groups.slice(0, 6).map((g) => (
                    <div
                        key={g.key}
                        className="bg-white dark:bg-slate-900 rounded-xl p-2.5 border border-amber-100 dark:border-amber-900/60 space-y-1 text-xs"
                    >
                        <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-slate-800 dark:text-slate-100 truncate">{g.storeName}</span>
                            <span className="font-mono font-extrabold text-slate-900 dark:text-slate-100 shrink-0 tabular-nums">
                                ¥{g.totalJpy.toLocaleString()}
                            </span>
                        </div>
                        <div className="w-full h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                            <div
                                className={`h-full rounded-full ${g.reached ? 'bg-emerald-500' : 'bg-amber-400'}`}
                                style={{ width: `${g.progressPct}%` }}
                            />
                        </div>
                        <div className={`text-[10px] font-bold ${g.reached ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'}`}>
                            {g.reached
                                ? `✅ 已達門檻 · 預估退稅 ¥${g.estimatedRefundJpy.toLocaleString()}（僅供參考）`
                                : `還差 ¥${g.remainingJpy.toLocaleString()} 達免稅門檻`}
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
}
