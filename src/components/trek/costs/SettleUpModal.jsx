import React from 'react';
import { Split, CheckCircle2, ArrowRight, History } from 'lucide-react';
import { useI18n } from '../../../i18n';

/**
 * 旅伴清帳與債務最小化還款建議 Modal（含歷史結算日誌）
 */
export default function SettleUpModal({
    isOpen,
    dialogProps,
    onClose,
    settleReport,
    settleTransactions = [],
    settlementLogs = [],
    baseCurrency = 'TWD',
    onSettleAll,
    readOnly = false,
}) {
    const i18n = useI18n?.() || null;
    const t = i18n?.t || ((_, fb) => (typeof fb === 'string' ? fb : _));
    if (!isOpen) return null;

    return (
        <div
            className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[80] flex items-center justify-center p-4"
            onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
        >
            <div
                {...dialogProps}
                aria-label={t('settleModal.title', '旅伴清帳與還款建議方案')}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl max-w-lg w-full p-6 shadow-2xl text-slate-800 dark:text-slate-100 animate-in fade-in zoom-in-95 duration-150"
            >
                <div className="flex items-center justify-between mb-4">
                    <h3 className="font-bold text-base flex items-center gap-2">
                        <Split className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                        <span>{t('settleModal.title', '旅伴清帳與還款建議方案')}</span>
                    </h3>
                    <span className="text-[10px] bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 px-2 py-0.5 rounded font-bold">
                        {t('settleModal.algoBadge', '債務路徑最小化演算法')}
                    </span>
                </div>

                {settleReport?.hasUnresolvedImbalance && (
                    <div className="mt-3 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200 font-medium">
                        ⚠️ {t('settleModal.imbalanceWarning', {
                            diff: `${settleReport.imbalance > 0 ? `+${settleReport.imbalance}` : settleReport.imbalance} ${baseCurrency}`,
                        })}
                    </div>
                )}

                {settleTransactions.length === 0 ? (
                    <div className="p-8 text-center text-slate-400">
                        <CheckCircle2 className="w-12 h-12 mx-auto mb-2 text-emerald-500" />
                        <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">{t('settleModal.allSettledTitle', '太棒了！目前無任何待清償債務')}</p>
                        <p className="text-xs text-slate-400 mt-1">{t('settleModal.allSettledDesc', '所有旅伴的預付與分攤金額已完全平衡')}</p>
                    </div>
                ) : (
                    <div className="space-y-3 my-4 max-h-[60vh] overflow-y-auto">
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                            {t('settleModal.txSummary', { count: settleTransactions.length })}
                        </p>
                        {settleTransactions.map((tx, idx) => (
                            <div
                                key={idx}
                                className="p-3.5 bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700 rounded-xl flex items-center justify-between"
                            >
                                <div className="flex items-center gap-2 text-xs font-bold">
                                    <span className="text-rose-600 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/60 px-2 py-1 rounded">{tx.from}</span>
                                    <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
                                    <span className="text-emerald-600 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 px-2 py-1 rounded">{tx.to}</span>
                                </div>
                                <div className="font-black text-sm text-slate-900 dark:text-white font-mono tabular-nums">
                                    ${tx.amount.toLocaleString()} <span className="text-xs font-normal text-slate-400">{baseCurrency}</span>
                                </div>
                            </div>
                        ))}
                    </div>
                )}

                {settlementLogs.length > 0 && (
                    <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 space-y-1.5 max-h-36 overflow-y-auto">
                        <div className="text-[11px] font-extrabold text-slate-500 dark:text-slate-400 flex items-center gap-1">
                            <History className="w-3.5 h-3.5" />
                            <span>{t('settleModal.historyTitle', '結算歷史日誌')} ({settlementLogs.length})</span>
                        </div>
                        {settlementLogs.map((log) => (
                            <div key={log.id} className="text-[11px] bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700 rounded-lg px-2.5 py-1.5 space-y-0.5">
                                <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                                    <span>{new Date(log.settledAt).toLocaleString()}</span>
                                    <span>{t('settleModal.settledCount', { count: log.settledCount || 0 })}</span>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                    {(log.transactions || []).map((tx, ti) => (
                                        <span key={ti} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded px-1.5 py-0.5 font-mono text-[10px] text-slate-700 dark:text-slate-200">
                                            {tx.from} → {tx.to}: {tx.amount.toLocaleString()} {log.currency}
                                        </span>
                                    ))}
                                </div>
                            </div>
                        ))}
                    </div>
                )}

                <div className="flex gap-2 pt-3 border-t border-gray-100 dark:border-slate-800">
                    <button
                        type="button"
                        onClick={onClose}
                        className="flex-1 py-2 rounded-xl text-xs font-bold text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                    >
                        {t('common.close', '關閉')}
                    </button>
                    {!readOnly && settleTransactions.length > 0 && (
                        <button
                            type="button"
                            onClick={onSettleAll}
                            className="flex-1 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold shadow-md shadow-emerald-600/20 transition flex items-center justify-center gap-1.5"
                        >
                            <CheckCircle2 className="w-4 h-4" />
                            <span>{t('settleModal.settleAllBtn', '一鍵標記全部結清')}</span>
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
}
