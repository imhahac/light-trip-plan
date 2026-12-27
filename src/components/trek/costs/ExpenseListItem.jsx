import React from 'react';
import { Calendar, Split, CheckCircle2, Circle, Trash2 } from 'lucide-react';
import { DECIMAL_CURRENCIES, roundForCurrency } from '@shared';

/**
 * 單筆消費與拆帳明細卡片（雙主題高對比）
 */
export default function ExpenseListItem({
    exp,
    categoryMeta,
    baseCurrency,
    onEditSplit,
    onToggleSettled,
    onDelete,
}) {
    return (
        <div
            className={`rounded-xl p-4 border transition-all shadow-2xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 ${
                exp.settled
                    ? 'opacity-70 bg-slate-50/70 dark:bg-slate-800/40 border-gray-100 dark:border-slate-800'
                    : 'bg-white dark:bg-slate-900 border-slate-200/80 dark:border-slate-700/80 hover:border-indigo-300 dark:hover:border-indigo-600'
            }`}
        >
            <div className="flex items-center gap-3.5 flex-1 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-lg shrink-0">
                    {exp.isSystemLinked
                        ? (exp.category === 'lodging' ? '🏨' : exp.category === 'ticket' && exp.title.includes('機票') ? '✈️' : '🎫')
                        : categoryMeta.emoji}
                </div>
                <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-sm text-slate-800 dark:text-slate-100 truncate">{exp.title}</span>
                        {(exp.dateRange || exp.date) && (
                            <span className="text-[11px] font-mono font-bold bg-indigo-50/80 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-200 px-2 py-0.5 rounded-md border border-indigo-200/60 dark:border-indigo-800/60 flex items-center gap-1 shrink-0">
                                <Calendar className="w-3 h-3 text-indigo-500 dark:text-indigo-400" />
                                <span>{exp.dateRange || exp.date}</span>
                            </span>
                        )}
                        {exp.sourceLabel && (
                            <span className="text-[10px] bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-200 font-bold px-1.5 py-0.5 rounded border border-indigo-200/60 dark:border-indigo-800/60">
                                🔗 {exp.sourceLabel}
                            </span>
                        )}
                        {exp.paymentMethod && exp.paymentMethod !== 'cash' && (
                            <span className="text-[10px] bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 font-bold px-1.5 py-0.5 rounded border border-sky-200/60 dark:border-sky-800/60">
                                {exp.paymentMethod === 'card' ? '💳 刷卡' : exp.paymentMethod === 'ic' ? '🚃 IC' : exp.paymentMethod === 'mobile' ? '📱 行動支付' : exp.paymentMethod}
                            </span>
                        )}
                        {exp.hasCustomSplit && (
                            <span className="text-[10px] bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 font-bold px-1.5 py-0.5 rounded border border-emerald-200/60 dark:border-emerald-800/60 flex items-center gap-0.5">
                                ✨ 自訂分帳
                            </span>
                        )}
                        {exp.settled ? (
                            <span className="text-[10px] bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300 font-bold px-1.5 py-0.5 rounded">已結清</span>
                        ) : (
                            <span className="text-[10px] bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 font-bold px-1.5 py-0.5 rounded">未結清</span>
                        )}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 flex flex-wrap items-center gap-2">
                        <span>由 <strong className="text-slate-700 dark:text-slate-200">{exp.paidBy}</strong> 先付</span>
                        <span>·</span>
                        <span>分攤人: {exp.participants?.join(', ') || '全員'}</span>
                        {exp.currency !== baseCurrency && (
                            <span className="text-[10px] bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-300 px-1.5 py-0.2 rounded font-mono">
                                匯率 {exp.rateToTripBase} 已凍結
                            </span>
                        )}
                    </div>
                </div>
            </div>

            <div className="flex items-center justify-between sm:justify-end w-full sm:w-auto gap-2.5 sm:gap-3 shrink-0 border-t sm:border-t-0 border-slate-100 dark:border-slate-800 pt-2 sm:pt-0">
                <div className="text-left sm:text-right tabular-nums">
                    <div className="font-bold text-base text-slate-900 dark:text-white font-mono">
                        ${(() => {
                            const cur = String(baseCurrency || 'TWD').toUpperCase();
                            const val = roundForCurrency(Number(exp.baseAmount) || 0, cur);
                            return DECIMAL_CURRENCIES.has(cur)
                                ? val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                                : val.toLocaleString();
                        })()}
                        <span className="text-xs font-normal text-slate-400 ml-1">{baseCurrency}</span>
                    </div>
                    {exp.currency !== baseCurrency && (
                        <div className="text-[11px] text-slate-400 font-mono">
                            {exp.currency} {exp.amount?.toLocaleString()}
                        </div>
                    )}
                </div>

                <button
                    type="button"
                    onClick={() => onEditSplit(exp)}
                    title={exp.isSystemLinked ? '設定此票券之付款人與分攤對象' : '編輯分帳設定'}
                    className={`px-2.5 py-1.5 rounded-lg border transition flex items-center gap-1 text-xs font-bold ${
                        exp.hasCustomSplit
                            ? 'bg-indigo-50 dark:bg-indigo-950/60 border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-200 hover:bg-indigo-100'
                            : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-indigo-600 hover:border-indigo-300'
                    }`}
                >
                    <Split className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                    <span>分帳</span>
                </button>

                <button
                    type="button"
                    onClick={() => onToggleSettled(exp)}
                    title={exp.settled ? '標記為未結清' : '標記為已結清'}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition"
                >
                    {exp.settled ? <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" /> : <Circle className="w-4 h-4" />}
                </button>

                <button
                    type="button"
                    onClick={() => onDelete(exp)}
                    title={exp.isSystemLinked ? (exp.hasCustomSplit ? '清除自訂分帳，恢復為預設狀態' : '全域票券管理項目提示') : '刪除支出'}
                    className="p-1.5 text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-lg transition"
                >
                    <Trash2 className="w-4 h-4" />
                </button>
            </div>
        </div>
    );
}
