/**
 * RainyPlanBBanner.jsx
 * U4 模組化拆分：自 DayPlanTimeline.jsx 抽離的雨天 Plan B 預覽勾選與批次切換橫幅
 */

import React from 'react';
import { useI18n } from '../../i18n';

export default function RainyPlanBBanner({
    rainySwapPlan,
    showPreview,
    checkedMap,
    selectedAltMap,
    onTogglePreview,
    onToggleChecked,
    onSelectAlt,
    onCancel,
    onConfirmSwap,
}) {
    const { t } = useI18n();
    if (!rainySwapPlan?.isRainy || !rainySwapPlan.candidates?.length) return null;

    const selectedCount = rainySwapPlan.candidates.filter(
        ({ place }) => checkedMap[place.id] !== false
    ).length;

    return (
        <div className="rounded-xl border border-sky-200 dark:border-sky-800/80 bg-sky-50/90 dark:bg-sky-950/40 p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold text-sky-900 dark:text-sky-200">
                    <span className="text-base">☔</span>
                    <span>
                        {t('rainyPlanB.bannerTitle', {
                            prob: rainySwapPlan.rainProb,
                            count: rainySwapPlan.candidates.length,
                        })}
                    </span>
                </div>
                <button
                    type="button"
                    onClick={onTogglePreview}
                    className="px-3 py-1 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold shadow-xs transition cursor-pointer"
                >
                    {showPreview
                        ? t('rainyPlanB.hidePreview')
                        : t('rainyPlanB.previewBtn', { count: rainySwapPlan.candidates.length })}
                </button>
            </div>
            {showPreview && (
                <div className="bg-white dark:bg-slate-900 rounded-xl border border-sky-200/80 dark:border-sky-800/60 p-3 space-y-2">
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {t('rainyPlanB.previewHint')}
                    </p>
                    <div className="space-y-1.5">
                        {rainySwapPlan.candidates.map(({ place, recommendedAlt, allAlts }) => {
                            const checked = checkedMap[place.id] !== false;
                            const selectedAltId = selectedAltMap[place.id] || recommendedAlt.id;
                            return (
                                <div
                                    key={place.id}
                                    className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/70 text-xs"
                                >
                                    <label className="flex items-center gap-2 cursor-pointer flex-1 min-w-[180px]">
                                        <input
                                            type="checkbox"
                                            checked={checked}
                                            onChange={(e) => onToggleChecked(place.id, e.target.checked)}
                                            className="rounded text-sky-600"
                                        />
                                        <span className="font-semibold text-slate-500 line-through truncate max-w-[140px]">
                                            {place.name}
                                        </span>
                                        <span className="text-sky-600 font-bold">→</span>
                                        {allAlts.length > 1 ? (
                                            <select
                                                value={selectedAltId}
                                                onChange={(e) => onSelectAlt(place.id, e.target.value)}
                                                className="px-2 py-0.5 rounded border border-sky-200 bg-white dark:bg-slate-900 text-xs font-bold text-slate-800 dark:text-slate-100"
                                            >
                                                {allAlts.map((alt) => (
                                                    <option key={alt.id} value={alt.id}>
                                                        {alt.name}{alt.votes?.length ? ` (👍${alt.votes.length})` : ''}
                                                    </option>
                                                ))}
                                            </select>
                                        ) : (
                                            <span className="font-bold text-sky-800 dark:text-sky-300 truncate">
                                                {recommendedAlt.name}
                                                {recommendedAlt.votes?.length ? ` (👍${recommendedAlt.votes.length})` : ''}
                                            </span>
                                        )}
                                    </label>
                                </div>
                            );
                        })}
                    </div>
                    <div className="flex items-center justify-end gap-2 pt-1">
                        <button
                            type="button"
                            onClick={onCancel}
                            className="px-3 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 text-xs font-bold"
                        >
                            {t('rainyPlanB.cancelBtn')}
                        </button>
                        <button
                            type="button"
                            onClick={onConfirmSwap}
                            className="px-3.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold shadow-xs"
                        >
                            {t('rainyPlanB.confirmSwapBtn', { count: selectedCount })}
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
