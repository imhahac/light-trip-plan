/**
 * TripHealthCheckModal.jsx
 * F6：本地 0 成本行程健檢報告 Modal（紅／黃燈分級 ＋ 一鍵跳轉修正 ＋ 按需詢問 AI）
 */

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, ShieldCheck, AlertTriangle, AlertCircle, ArrowRight, Sparkles, Loader2 } from 'lucide-react';
import { placeItemRepo, todoRepo } from '../../services/db';
import { runTripHealthCheck, buildHealthCheckAiPrompt } from '../../services/trips/tripHealthCheckService';
import { useI18n } from '../../i18n';
import { useAccessibleDialog } from '../common/AccessibleModal';

export default function TripHealthCheckModal({
    isOpen,
    onClose,
    trip,
    dayPlans = [],
    hotels = [],
    reservations = [],
    onJumpToFix,
}) {
    const { t } = useI18n();
    const { dialogProps } = useAccessibleDialog({ isOpen, onClose });
    const [loading, setLoading] = useState(false);
    const [report, setReport] = useState(null);

    useEffect(() => {
        if (!isOpen || !trip?.id) return;
        let active = true;
        setLoading(true);
        Promise.all([
            placeItemRepo.getByTrip(trip.id).catch(() => []),
            todoRepo.getByTrip(trip.id).catch(() => []),
        ])
            .then(([places, todos]) => {
                if (!active) return;
                const res = runTripHealthCheck({
                    trip,
                    dayPlans,
                    places,
                    hotels,
                    reservations,
                    todos,
                });
                setReport(res);
            })
            .finally(() => {
                if (active) setLoading(false);
            });
        return () => { active = false; };
    }, [isOpen, trip, dayPlans, hotels, reservations]);

    if (!isOpen || !trip) return null;

    const handleAskAiFix = () => {
        if (!report || report.issues.length === 0) return;
        const prompt = buildHealthCheckAiPrompt(trip, report);
        window.dispatchEvent(new CustomEvent('ltp-open-ai-with-prompt', { detail: { prompt } }));
        onClose();
    };

    const content = (
        <div
            className="fixed inset-0 z-[82] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={onClose}
        >
            <div
                {...dialogProps}
                aria-label={t('healthCheck.title')}
                className="bg-white rounded-2xl shadow-2xl max-w-lg w-full max-h-[85vh] flex flex-col overflow-hidden border border-slate-200"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="px-5 py-4 bg-gradient-to-r from-slate-900 to-indigo-950 text-white flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                        <ShieldCheck className="w-5 h-5 text-emerald-400" />
                        <div>
                            <h3 className="text-sm font-extrabold">{t('healthCheck.title')}</h3>
                            <p className="text-[11px] text-slate-300">{t('healthCheck.subtitle')}</p>
                        </div>
                    </div>
                    <button type="button" onClick={onClose} className="p-1 rounded-lg hover:bg-white/10">
                        <X className="w-4 h-4" />
                    </button>
                </div>

                <div className="p-5 overflow-y-auto flex-1 space-y-4">
                    {loading || !report ? (
                        <div className="py-12 flex flex-col items-center justify-center gap-2 text-slate-400 text-xs">
                            <Loader2 className="w-6 h-6 animate-spin text-indigo-500" />
                            <span>{t('healthCheck.scanning')}</span>
                        </div>
                    ) : (
                        <>
                            {/* Score Summary */}
                            <div className="flex items-center justify-between p-4 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
                                <div>
                                    <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">{t('healthCheck.scoreLabel')}</div>
                                    <div className="text-2xl font-black text-slate-900 dark:text-slate-100 font-mono">
                                        {report.score} <span className="text-xs font-bold text-slate-400">/ 100</span>
                                    </div>
                                </div>
                                <div className="flex items-center gap-2 text-xs font-bold">
                                    <span className="px-2.5 py-1 rounded-lg bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-200">
                                        🔴 {report.redCount}
                                    </span>
                                    <span className="px-2.5 py-1 rounded-lg bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200">
                                        🟡 {report.yellowCount}
                                    </span>
                                </div>
                            </div>

                            {report.issues.length === 0 ? (
                                <div className="py-8 text-center space-y-2 bg-emerald-50/70 dark:bg-emerald-950/40 rounded-xl border border-emerald-200 dark:border-emerald-800/70">
                                    <ShieldCheck className="w-10 h-10 text-emerald-500 mx-auto" />
                                    <p className="text-sm font-extrabold text-emerald-800 dark:text-emerald-200">{t('healthCheck.allGoodTitle')}</p>
                                    <p className="text-xs text-emerald-700 dark:text-emerald-300">{t('healthCheck.allGoodDesc')}</p>
                                </div>
                            ) : (
                                <div className="space-y-2.5">
                                    {report.issues.map((issue) => (
                                        <div
                                            key={issue.id}
                                            className={`p-3 rounded-xl border flex items-start justify-between gap-3 ${
                                                issue.severity === 'red'
                                                    ? 'bg-rose-50/70 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800/70'
                                                    : 'bg-amber-50/70 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800/70'
                                            }`}
                                        >
                                            <div className="flex items-start gap-2.5 min-w-0">
                                                {issue.severity === 'red' ? (
                                                    <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                                                ) : (
                                                    <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                                                )}
                                                <div className="min-w-0">
                                                    <div className="text-xs font-extrabold text-slate-900 dark:text-slate-100">{issue.title}</div>
                                                    <div className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5 leading-relaxed">{issue.detail}</div>
                                                </div>
                                            </div>
                                            {issue.fixTarget && onJumpToFix && (
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        onJumpToFix(issue.fixTarget);
                                                        onClose();
                                                    }}
                                                    className="shrink-0 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-600 text-[11px] font-bold text-indigo-700 dark:text-indigo-300 flex items-center gap-1 transition"
                                                >
                                                    <span>{t('healthCheck.jumpToFix')}</span>
                                                    <ArrowRight className="w-3 h-3" />
                                                </button>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </>
                    )}
                </div>

                <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-2">
                    <button
                        type="button"
                        onClick={onClose}
                        className="px-3.5 py-1.5 rounded-xl bg-white border border-slate-300 text-xs font-bold text-slate-600 hover:bg-slate-100"
                    >
                        {t('healthCheck.closeBtn')}
                    </button>
                    {report && report.issues.length > 0 && (
                        <button
                            type="button"
                            onClick={handleAskAiFix}
                            className="px-4 py-1.5 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 text-white text-xs font-bold flex items-center gap-1.5 shadow-sm transition"
                        >
                            <Sparkles className="w-3.5 h-3.5" />
                            <span>{t('healthCheck.askAiBtn')}</span>
                        </button>
                    )}
                </div>
            </div>
        </div>
    );

    return typeof document !== 'undefined' && document.body ? createPortal(content, document.body) : content;
}
