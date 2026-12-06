import React from 'react';
import {
    Edit3,
    Check,
    X,
    PiggyBank,
    ChevronDown,
    ChevronRight,
    Plane,
    Hotel,
} from 'lucide-react';
import { useTicketDataContext } from '../../contexts/DataContext';
import { useI18n } from '../../i18n';

/**
 * TripCostPanel.jsx ── 趟次頂部緊湊摘要條（支援折疊、名稱編輯、狀態徽章與微型預算水位）
 */
export default function TripCostPanel({
    comboKey,
    grandTotalTWD,
    totalCostTWD,
    totalHotelCostTWD,
    tripDays,
    segmentsCount,
    hotelsCount = 0,
    customLabel,
    badgeLabel,
    badgeBg,
    BadgeIcon,
    isCollapsed = false,
    onToggleCollapse,
    editingLabelId,
    editLabelValue,
    setEditLabelValue,
    onStartEditing,
    onSaveLabel,
    onCancelEditing,
}) {
    const { t } = useI18n();
    const { tripBudgets, setTripBudgets } = useTicketDataContext();
    const [isEditingBudget, setIsEditingBudget] = React.useState(false);
    const [budgetInput, setBudgetInput] = React.useState('');

    const currentBudget = tripBudgets?.[comboKey] || 0;
    const rawBudgetPct =
        currentBudget > 0 ? Math.round((grandTotalTWD / currentBudget) * 100) : 0;
    const budgetBarPct = Math.min(100, rawBudgetPct);
    const isOverBudget = currentBudget > 0 && grandTotalTWD > currentBudget;
    const budgetBarColor = isOverBudget
        ? 'bg-rose-500'
        : rawBudgetPct >= 80
          ? 'bg-amber-500'
          : 'bg-emerald-500';

    const handleSaveBudget = () => {
        const val = parseInt(budgetInput, 10);
        if (!isNaN(val) && val >= 0) {
            setTripBudgets((prev) => ({ ...prev, [comboKey]: val }));
        }
        setIsEditingBudget(false);
    };

    const handleStartEditBudget = (e) => {
        e.stopPropagation();
        setBudgetInput(currentBudget > 0 ? String(currentBudget) : '');
        setIsEditingBudget(true);
    };

    return (
        <div
            className={`bg-slate-50/90 dark:bg-slate-800/90 px-4 py-3.5 sm:px-5 border-b border-slate-200 dark:border-slate-700/80 ${
                isCollapsed ? 'rounded-xl border-b-0' : 'rounded-t-xl'
            }`}
        >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                {/* 左側：折疊按鈕 ＋ 標題 ＋ 狀態徽章與統計 */}
                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    {onToggleCollapse && (
                        <button
                            type="button"
                            onClick={onToggleCollapse}
                            aria-label={isCollapsed ? '展開此趟次' : '收合此趟次'}
                            aria-expanded={!isCollapsed}
                            className="mt-0.5 p-1 rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-700 transition shrink-0"
                        >
                            {isCollapsed ? (
                                <ChevronRight className="w-4 h-4" />
                            ) : (
                                <ChevronDown className="w-4 h-4" />
                            )}
                        </button>
                    )}

                    <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                            {editingLabelId === comboKey ? (
                                <div className="flex items-center gap-1.5 flex-wrap">
                                    <input
                                        autoFocus
                                        type="text"
                                        className="text-sm font-bold px-2 py-1 border border-indigo-300 dark:border-indigo-600 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500 w-44"
                                        value={editLabelValue}
                                        onChange={(e) => setEditLabelValue(e.target.value)}
                                        placeholder="自訂行程名稱..."
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter') onSaveLabel(comboKey);
                                            if (e.key === 'Escape') onCancelEditing();
                                        }}
                                    />
                                    <button
                                        type="button"
                                        onClick={() => onSaveLabel(comboKey)}
                                        className="p-1.5 bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 rounded-lg hover:bg-emerald-200"
                                    >
                                        <Check className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={onCancelEditing}
                                        className="p-1.5 bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-lg hover:bg-slate-300"
                                    >
                                        <X className="w-3.5 h-3.5" />
                                    </button>
                                </div>
                            ) : (
                                <button
                                    type="button"
                                    className="group inline-flex items-center gap-1.5 text-slate-900 dark:text-white font-black text-base sm:text-lg text-left min-w-0"
                                    onClick={() => onStartEditing(comboKey, customLabel)}
                                    title="點擊編輯趟次名稱"
                                >
                                    <span className="truncate max-w-[220px] sm:max-w-[300px]">
                                        {customLabel}
                                    </span>
                                    <Edit3 className="w-3.5 h-3.5 text-slate-400 group-hover:text-indigo-500 transition-colors shrink-0" />
                                </button>
                            )}

                            {badgeLabel && (
                                <span
                                    className={`inline-flex items-center px-2.5 py-0.5 text-[11px] font-bold text-white rounded-full shadow-xs shrink-0 ${badgeBg}`}
                                >
                                    {BadgeIcon}
                                    <span>{badgeLabel}</span>
                                    {tripDays > 0 && (
                                        <span className="ml-1.5 pl-1.5 border-l border-white/30">
                                            {t('tripCost.totalDays', { days: tripDays })}
                                        </span>
                                    )}
                                </span>
                            )}
                        </div>

                        {/* 精簡統計膠囊 */}
                        <div className="flex flex-wrap items-center gap-2 mt-1.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                            {segmentsCount > 0 && (
                                <span className="inline-flex items-center gap-1 bg-white dark:bg-slate-900/70 px-2 py-0.5 rounded-md border border-slate-200/80 dark:border-slate-700">
                                    <Plane className="w-3 h-3 text-indigo-500" />
                                    {t('tripCost.segmentsCount', { count: segmentsCount })}
                                </span>
                            )}
                            {hotelsCount > 0 && (
                                <span className="inline-flex items-center gap-1 bg-white dark:bg-slate-900/70 px-2 py-0.5 rounded-md border border-slate-200/80 dark:border-slate-700">
                                    <Hotel className="w-3 h-3 text-teal-500" />
                                    {t('tripCost.hotelsCount', { count: hotelsCount })}
                                </span>
                            )}
                            {tripDays > 0 && grandTotalTWD > 0 && (
                                <span className="inline-flex items-center gap-1 text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/50 px-2 py-0.5 rounded-md border border-indigo-200/70 dark:border-indigo-800/70">
                                    {t('tripCost.dailyAvg', { amount: Math.round(grandTotalTWD / tripDays).toLocaleString() })}
                                </span>
                            )}
                        </div>
                    </div>
                </div>

                {/* 右側：總花費 ＋ 趟次獨立預算 */}
                <div className="flex sm:flex-col items-center sm:items-end justify-between gap-1 shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-200/70 dark:border-slate-700/70">
                    <div className="text-left sm:text-right">
                        <div className="text-lg sm:text-xl font-black text-slate-900 dark:text-white tracking-tight leading-tight">
                            NT$ {Math.round(grandTotalTWD).toLocaleString()}
                        </div>
                        {totalHotelCostTWD > 0 && (
                            <div className="text-[10px] text-slate-500 dark:text-slate-400">
                                {t('tripCost.flightPlusHotel', {
                                    flight: Math.round(totalCostTWD).toLocaleString(),
                                    hotel: Math.round(totalHotelCostTWD).toLocaleString(),
                                })}
                            </div>
                        )}
                    </div>

                    {/* 趟次預算行內編輯 */}
                    <div>
                        {isEditingBudget ? (
                            <div
                                className="flex items-center gap-1 bg-white dark:bg-slate-900 p-1 rounded-lg shadow-xs border border-slate-200 dark:border-slate-700"
                                onClick={(e) => e.stopPropagation()}
                            >
                                <input
                                    autoFocus
                                    type="number"
                                    className="w-24 text-xs px-1.5 py-0.5 border border-emerald-300 dark:border-emerald-700 rounded bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-1 focus:ring-emerald-500"
                                    value={budgetInput}
                                    onChange={(e) => setBudgetInput(e.target.value)}
                                    placeholder="趟次預算..."
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') handleSaveBudget();
                                        if (e.key === 'Escape') setIsEditingBudget(false);
                                    }}
                                />
                                <button
                                    type="button"
                                    onClick={handleSaveBudget}
                                    className="p-1 bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 rounded hover:bg-emerald-200"
                                >
                                    <Check className="w-3 h-3" />
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setIsEditingBudget(false)}
                                    className="p-1 bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-200 rounded hover:bg-slate-200"
                                >
                                    <X className="w-3 h-3" />
                                </button>
                            </div>
                        ) : (
                            <button
                                type="button"
                                className={`inline-flex items-center gap-1 text-[11px] font-semibold transition-colors ${
                                    isOverBudget
                                        ? 'text-rose-600 dark:text-rose-400 hover:text-rose-700'
                                        : 'text-slate-500 dark:text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400'
                                }`}
                                onClick={handleStartEditBudget}
                                title={t('tripCost.setTripBudgetHint')}
                            >
                                <PiggyBank className="w-3.5 h-3.5 shrink-0" />
                                <span>
                                    {currentBudget > 0
                                        ? t('tripCost.tripBudgetText', {
                                            budget: currentBudget.toLocaleString(),
                                            pct: rawBudgetPct,
                                            over: isOverBudget ? ` · ${t('tripCost.overBudget')}` : '',
                                        })
                                        : t('tripCost.setTripBudget')}
                                </span>
                            </button>
                        )}
                    </div>
                </div>
            </div>

            {/* 微型趟次預算水位條（僅在有設定趟次預算時顯示） */}
            {currentBudget > 0 && (
                <div className="mt-2.5 h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                    <div
                        className={`h-full rounded-full transition-all duration-300 ${budgetBarColor}`}
                        style={{ width: `${budgetBarPct}%` }}
                    />
                </div>
            )}
        </div>
    );
}
