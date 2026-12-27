import React from 'react';
import { Edit2, X } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { SUPPORTED_CURRENCIES } from '../../../services/costs/currencyService';

/**
 * 編輯旅程資訊 Modal（雙主題高對比）
 */
export default function EditTripModal({
    isOpen,
    dialogProps,
    onClose,
    onSubmit,
    editTripForm,
    setEditTripForm,
    availableMembers = [],
    onManageMembers,
}) {
    const { t } = useI18n();
    if (!isOpen) return null;

    return (
        <div
            className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[80] flex items-center justify-center p-4"
            onClick={onClose}
        >
            <div
                {...dialogProps}
                aria-label="編輯旅程資訊"
                onClick={(e) => e.stopPropagation()}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl max-w-md w-full p-6 shadow-2xl text-slate-800 dark:text-slate-100 animate-in fade-in zoom-in-95 duration-150"
            >
                <div className="flex items-center justify-between mb-4 border-b border-gray-100 dark:border-slate-800 pb-3">
                    <h3 className="font-bold text-base flex items-center gap-2">
                        <Edit2 className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                        <span>編輯旅程資訊</span>
                    </h3>
                    <button
                        type="button"
                        aria-label={t('common.close', '關閉')}
                        onClick={onClose}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                    >
                        <X className="w-4 h-4" />
                    </button>
                </div>

                <form onSubmit={onSubmit} className="space-y-3.5">
                    <div>
                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">旅程名稱</label>
                        <input
                            type="text"
                            value={editTripForm.title}
                            onChange={(e) => setEditTripForm((p) => ({ ...p, title: e.target.value }))}
                            className="w-full border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-indigo-500"
                            required
                        />
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">開始日期</label>
                            <input
                                type="date"
                                value={editTripForm.startDate}
                                onChange={(e) => setEditTripForm((p) => ({ ...p, startDate: e.target.value }))}
                                className="w-full border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-indigo-500"
                                required
                            />
                        </div>
                        <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">結束日期</label>
                            <input
                                type="date"
                                value={editTripForm.endDate}
                                min={editTripForm.startDate || undefined}
                                onChange={(e) => setEditTripForm((p) => ({ ...p, endDate: e.target.value }))}
                                className="w-full border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-indigo-500"
                                required
                            />
                        </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">基準幣別</label>
                            <select
                                value={editTripForm.baseCurrency}
                                onChange={(e) => setEditTripForm((p) => ({ ...p, baseCurrency: e.target.value }))}
                                className="w-full border border-gray-300 dark:border-slate-700 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-indigo-500 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                            >
                                {SUPPORTED_CURRENCIES.map((curr) => (
                                    <option key={curr.code} value={curr.code}>
                                        {curr.code} {curr.name}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">旅程狀態</label>
                            <select
                                value={editTripForm.status}
                                onChange={(e) => setEditTripForm((p) => ({ ...p, status: e.target.value }))}
                                className="w-full border border-gray-300 dark:border-slate-700 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-indigo-500 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                            >
                                <option value="planning">規劃中 (依行程日期自動運作)</option>
                                <option value="ongoing">進行中 (手動指定)</option>
                                <option value="completed">已結束 (Completed)</option>
                                <option value="archived">已封存 (Archived)</option>
                            </select>
                        </div>
                    </div>

                    <div>
                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">預算金額</label>
                        <input
                            type="number"
                            min="0"
                            value={editTripForm.budget}
                            onChange={(e) => setEditTripForm((p) => ({ ...p, budget: e.target.value }))}
                            className="w-full border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-indigo-500"
                        />
                    </div>

                    <div>
                        <div className="flex items-center justify-between mb-1.5">
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                                👥 {t('tripMembers.title')}
                            </label>
                            <button
                                type="button"
                                onClick={onManageMembers}
                                className="text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-300 transition"
                            >
                                {t('tripMembers.manageBtn')} →
                            </button>
                        </div>
                        <div className="flex flex-wrap gap-1.5 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 min-h-[40px]">
                            {availableMembers.length > 0 ? (
                                availableMembers.map((m) => (
                                    <span key={m} className="px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-800 text-xs font-semibold">
                                        {m}
                                    </span>
                                ))
                            ) : (
                                <span className="text-xs text-slate-400">{t('tripMembers.emptyRoster')}</span>
                            )}
                        </div>
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-3 border-t border-gray-100 dark:border-slate-800">
                        <button
                            type="button"
                            onClick={onClose}
                            className="px-4 py-2 text-xs font-bold text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition"
                        >
                            取消
                        </button>
                        <button
                            type="submit"
                            className="px-5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-xl shadow-sm transition"
                        >
                            儲存修改
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
