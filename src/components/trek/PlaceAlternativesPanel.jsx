/**
 * PlaceAlternativesPanel.jsx
 * U4 模組化拆分：自 DayPlanTimeline.jsx 抽離的單一景點 Plan B 備案折疊列與投票／切換介面
 */

import React from 'react';
import { Umbrella, ChevronUp, ChevronDown, ThumbsUp, ArrowLeftRight, Trash2 } from 'lucide-react';
import { useI18n } from '../../i18n';

export default function PlaceAlternativesPanel({
    place,
    placeAlts = [],
    isExpanded,
    isAdding,
    currentVoterId,
    newAltName,
    newAltNotes,
    onToggleExpand,
    onToggleAddForm,
    onToggleVote,
    onSwap,
    onRemove,
    onChangeNewAltName,
    onChangeNewAltNotes,
    onSubmitAdd,
    onCancelAdd,
}) {
    const { t } = useI18n();
    if (placeAlts.length === 0 && !isAdding) return null;

    return (
        <div className="mt-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="flex items-center justify-between gap-2">
                <button
                    type="button"
                    onClick={onToggleExpand}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-sky-700 dark:text-sky-300 hover:text-sky-900 dark:hover:text-sky-200 transition"
                >
                    <Umbrella className="w-3 h-3" />
                    <span>Plan B ({placeAlts.length})</span>
                    {isExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                </button>
                <button
                    type="button"
                    onClick={onToggleAddForm}
                    className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                    {t('planB.addBtn')}
                </button>
            </div>

            {isExpanded && (
                <div className="mt-1.5 space-y-1.5">
                    {placeAlts.map((alt) => {
                        const votes = Array.isArray(alt.votes) ? alt.votes : [];
                        const hasVoted = votes.includes(currentVoterId);
                        return (
                            <div key={alt.id} className="flex items-center justify-between gap-2 bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200/70 dark:border-sky-800/60 rounded-lg px-2.5 py-1.5 text-xs">
                                <div className="min-w-0 flex-1">
                                    <div className="font-bold text-slate-800 dark:text-slate-100 truncate">{alt.name}</div>
                                    {alt.notes && <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">{alt.notes}</div>}
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                    <button
                                        type="button"
                                        onClick={() => onToggleVote(place, alt.id)}
                                        className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-bold border transition ${
                                            hasVoted
                                                ? 'bg-indigo-600 text-white border-indigo-600'
                                                : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-indigo-300'
                                        }`}
                                        title={t('planB.voteHint')}
                                    >
                                        <ThumbsUp className="w-2.5 h-2.5" />
                                        <span>{votes.length}</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => onSwap(place, alt.id)}
                                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-white dark:bg-slate-800 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-[10px] font-bold transition"
                                        title={t('planB.swapHint')}
                                    >
                                        <ArrowLeftRight className="w-2.5 h-2.5" />
                                        <span className="hidden sm:inline">{t('planB.swapBtn')}</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => onRemove(place, alt.id)}
                                        className="p-0.5 text-slate-400 hover:text-rose-500 transition"
                                        title={t('planB.removeHint')}
                                    >
                                        <Trash2 className="w-3 h-3" />
                                    </button>
                                </div>
                            </div>
                        );
                    })}

                    {isAdding && (
                        <div className="flex flex-wrap items-center gap-1.5 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-lg p-2">
                            <input
                                type="text"
                                value={newAltName}
                                onChange={(e) => onChangeNewAltName(e.target.value)}
                                placeholder={t('planB.namePlaceholder')}
                                className="flex-1 min-w-[140px] px-2 py-1 text-xs rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onSubmitAdd(place); } }}
                            />
                            <input
                                type="text"
                                value={newAltNotes}
                                onChange={(e) => onChangeNewAltNotes(e.target.value)}
                                placeholder={t('planB.notesPlaceholder')}
                                className="w-36 px-2 py-1 text-xs rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onSubmitAdd(place); } }}
                            />
                            <button
                                type="button"
                                onClick={() => onSubmitAdd(place)}
                                disabled={!newAltName.trim()}
                                className="px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-[11px] font-bold"
                            >
                                {t('planB.submitBtn')}
                            </button>
                            <button
                                type="button"
                                onClick={onCancelAdd}
                                className="px-2 py-1 rounded text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-700 text-[11px] font-bold"
                            >
                                {t('planB.cancelBtn')}
                            </button>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
