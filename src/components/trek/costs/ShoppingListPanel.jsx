/**
 * ShoppingListPanel.jsx
 * F09：購物戰利品 & 親友代購願望清單（即時匯率＋免稅湊單＋一鍵已買轉支出）
 */

import React, { useState, useMemo } from 'react';
import { ShoppingBag, Plus, Check, Trash2, Sparkles, Receipt } from 'lucide-react';
import { toast } from 'sonner';
import {
    normalizeShoppingList,
    computeShoppingSummary,
    buildExpenseFromShoppingItem,
} from '../../../utils/shoppingList';
import { createStableId } from '../../../utils/id';
import { expenseRepo } from '../../../services/db';
import { freezeExchangeRate } from '../../../services/costs/currencyService';
import { buildBalancedShares } from '@shared';
import { useI18n } from '../../../i18n';

export function ShoppingListPanel({
    trip,
    baseCurrency = 'TWD',
    onUpdateShoppingList,
    onExpenseCreated,
}) {
    const { t } = useI18n();
    const items = useMemo(() => normalizeShoppingList(trip?.shoppingList), [trip?.shoppingList]);
    const summary = useMemo(() => computeShoppingSummary(items, baseCurrency), [items, baseCurrency]);

    const [name, setName] = useState('');
    const [price, setPrice] = useState('');
    const [currency, setCurrency] = useState(baseCurrency === 'TWD' ? 'JPY' : baseCurrency);
    const [quantity, setQuantity] = useState('1');
    const [requestedBy, setRequestedBy] = useState(() => t('shopping.defaultBuyer', '自己'));
    const [targetStore, setTargetStore] = useState('');
    const [taxFreeEligible, setTaxFreeEligible] = useState(true);
    const [filterRequester, setFilterRequester] = useState('all');
    const [isSubmitting, setIsSubmitting] = useState(false);

    const visibleItems = useMemo(() => {
        if (filterRequester === 'all') return items;
        return items.filter((i) => i.requestedBy === filterRequester);
    }, [items, filterRequester]);

    const handleAdd = async (e) => {
        e.preventDefault();
        if (isSubmitting || !name.trim()) return;
        setIsSubmitting(true);
        try {
            const newItem = {
                id: createStableId('shop'),
                name: name.trim(),
                category: 'shopping',
                targetStore: targetStore.trim(),
                quantity: Math.max(1, Math.round(Number(quantity) || 1)),
                estimatedPrice: Math.max(0, Number(price) || 0),
                actualPrice: null,
                currency,
                requestedBy: requestedBy.trim() || t('shopping.defaultBuyer', '自己'),
                status: 'wanted',
                taxFreeEligible: Boolean(taxFreeEligible),
                expenseId: '',
                notes: '',
                createdAt: Date.now(),
            };
            await onUpdateShoppingList?.([newItem, ...items]);
            setName('');
            setPrice('');
            setQuantity('1');
            setTargetStore('');
            toast.success(t('shopping.addedToast', '已加入購物／代購清單'));
        } catch (err) {
            toast.error(err?.message || t('shopping.saveFailed', '儲存失敗'));
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleToggleBought = async (item, alsoCreateExpense = false) => {
        if (isSubmitting) return;
        setIsSubmitting(true);
        try {
            const nextStatus = item.status === 'bought' ? 'wanted' : 'bought';
            let expenseId = item.expenseId;
            if (alsoCreateExpense && nextStatus === 'bought' && !expenseId && trip?.id) {
                const defaultPayer = (Array.isArray(trip?.members) && trip.members[0]) ? String(trip.members[0]).trim() : '我';
                const rawDraft = buildExpenseFromShoppingItem(item, {
                    tripId: trip.id,
                    baseCurrency,
                    paidBy: defaultPayer,
                });
                if (Number(rawDraft.amount) > 0) {
                    const frozen = await freezeExchangeRate(rawDraft.amount, rawDraft.currency, baseCurrency).catch(() => null);
                    const draft = frozen && Number(frozen.baseAmount) > 0
                        ? {
                            ...rawDraft,
                            rateToTripBase: frozen.rateToTripBase,
                            baseAmount: frozen.baseAmount,
                            shares: buildBalancedShares(frozen.baseAmount, rawDraft.participants, baseCurrency),
                            rateSource: frozen.rateSource || 'live',
                            frozenAt: frozen.frozenAt || Date.now(),
                        }
                        : rawDraft;
                    await expenseRepo.save(draft);
                    if (typeof window !== 'undefined') {
                        window.dispatchEvent(new CustomEvent('treklite:expense-updated'));
                    }
                    expenseId = draft.id;
                    onExpenseCreated?.(draft);
                    toast.success(t('shopping.expenseCreatedToast', '已標記已買並自動轉入支出！'));
                } else {
                    toast.info(t('shopping.zeroPriceSkipExpense', '未填金額，僅標記已買'));
                }
            }
            const nextList = items.map((row) =>
                row.id === item.id ? { ...row, status: nextStatus, expenseId } : row
            );
            await onUpdateShoppingList?.(nextList);
        } catch (err) {
            toast.error(err?.message || t('shopping.saveFailed', '更新失敗'));
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleDelete = async (id) => {
        if (isSubmitting) return;
        setIsSubmitting(true);
        try {
            await onUpdateShoppingList?.(items.filter((i) => i.id !== id));
        } finally {
            setIsSubmitting(false);
        }
    };

    const taxFreePct = Math.min(100, Math.round((summary.taxFreeJpyTotal / 5500) * 100));

    return (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                    <span className="p-2 rounded-xl bg-pink-100 dark:bg-pink-950/60 text-pink-600 dark:text-pink-300">
                        <ShoppingBag className="w-4 h-4" />
                    </span>
                    <div>
                        <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                            {t('shopping.title', '購物戰利品 & 親友代購清單')}
                        </h3>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {t('shopping.subtitle', '自動換算匯率、依代購對象小計、並連動 JPY ¥5,500 免稅湊單')}
                        </p>
                    </div>
                </div>
                <div className="flex items-center gap-2 text-xs font-bold">
                    <span className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                        {t('shopping.wantedCount', '待買')} {summary.wantedCount}
                    </span>
                    <span className="px-2.5 py-1 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200">
                        {t('shopping.boughtCount', '已買')} {summary.boughtCount}
                    </span>
                </div>
            </div>

            {/* 免稅湊單進度條 */}
            {summary.taxFreeJpyTotal > 0 && (
                <div className="rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/70 p-3 space-y-1.5">
                    <div className="flex items-center justify-between text-xs font-bold text-amber-900 dark:text-amber-200">
                        <span className="inline-flex items-center gap-1">
                            <Sparkles className="w-3.5 h-3.5" />
                            <span>{t('shopping.taxFreeTracker', '免稅清單試算 (JPY ¥5,500)')}</span>
                        </span>
                        <span className="tabular-nums">
                            ¥{summary.taxFreeJpyTotal.toLocaleString()} {summary.taxFreeRemainingJpy > 0 ? t('shopping.taxFreeRemaining', { amount: summary.taxFreeRemainingJpy.toLocaleString() }) : t('shopping.taxFreeReached', '✅ 已達標')}
                        </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-amber-200/70 dark:bg-slate-800 overflow-hidden">
                        <div
                            className={`h-full rounded-full transition-all ${summary.taxFreeRemainingJpy === 0 ? 'bg-emerald-500' : 'bg-amber-500'}`}
                            style={{ width: `${taxFreePct}%` }}
                        />
                    </div>
                </div>
            )}

            {/* 新增表單 */}
            <form onSubmit={handleAdd} className="grid grid-cols-2 sm:grid-cols-6 gap-2">
                <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={t('shopping.namePlaceholder', '品項名稱（例：合利他命）')}
                    className="col-span-2 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:ring-2 focus:ring-pink-500"
                />
                <input
                    type="number"
                    min="0"
                    step="any"
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                    placeholder={t('shopping.pricePlaceholder', '單價')}
                    className="px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:ring-2 focus:ring-pink-500"
                />
                <select
                    value={currency}
                    onChange={(e) => setCurrency(e.target.value)}
                    aria-label={t('shopping.currencyAria', '幣別')}
                    className="px-2 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-xs"
                >
                    <option value="JPY">JPY</option>
                    <option value="TWD">TWD</option>
                    <option value="USD">USD</option>
                    <option value="KRW">KRW</option>
                    <option value="THB">THB</option>
                    <option value="EUR">EUR</option>
                </select>
                <input
                    type="text"
                    value={requestedBy}
                    onChange={(e) => setRequestedBy(e.target.value)}
                    placeholder={t('shopping.requesterPlaceholder', '對象（自己/媽媽）')}
                    className="px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:ring-2 focus:ring-pink-500"
                />
                <button
                    type="submit"
                    disabled={isSubmitting || !name.trim()}
                    className="px-3 py-2 rounded-xl bg-pink-600 hover:bg-pink-500 text-white text-xs font-bold inline-flex items-center justify-center gap-1 transition disabled:opacity-50"
                >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{t('shopping.addBtn', '加入')}</span>
                </button>
                <div className="col-span-2 sm:col-span-6 flex flex-wrap items-center gap-3 text-xs">
                    <input
                        type="number"
                        min="1"
                        max="999"
                        value={quantity}
                        onChange={(e) => setQuantity(e.target.value)}
                        aria-label={t('shopping.qtyAria', '數量')}
                        className="w-20 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-xs"
                    />
                    <input
                        type="text"
                        value={targetStore}
                        onChange={(e) => setTargetStore(e.target.value)}
                        placeholder={t('shopping.storePlaceholder', '預計購買店家（選填，例：松本清／唐吉訶德）')}
                        className="flex-1 min-w-[160px] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-xs"
                    />
                    <label className="inline-flex items-center gap-1.5 font-semibold text-slate-600 dark:text-slate-300 cursor-pointer">
                        <input
                            type="checkbox"
                            checked={taxFreeEligible}
                            onChange={(e) => setTaxFreeEligible(e.target.checked)}
                            className="rounded text-amber-500"
                        />
                        <span>{t('shopping.taxFreeLabel', '可退稅')}</span>
                    </label>
                </div>
            </form>

            {/* 代購對象篩選 */}
            {summary.byRequester.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                    <button
                        type="button"
                        onClick={() => setFilterRequester('all')}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                            filterRequester === 'all'
                                ? 'bg-slate-900 dark:bg-pink-600 text-white'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                        }`}
                    >
                        {t('shopping.allFilter', '全部')} ({summary.totalCount})
                    </button>
                    {summary.byRequester.map((r) => (
                        <button
                            key={r.requester}
                            type="button"
                            onClick={() => setFilterRequester(r.requester)}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                                filterRequester === r.requester
                                    ? 'bg-slate-900 dark:bg-pink-600 text-white'
                                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                            }`}
                        >
                            {r.requester} · {baseCurrency} {Math.round(r.totalBase).toLocaleString()}
                        </button>
                    ))}
                </div>
            )}

            {/* 清單 */}
            {visibleItems.length === 0 ? (
                <p className="text-xs text-slate-400 dark:text-slate-500 text-center py-4">
                    {t('shopping.empty', '尚未新增購物或代購品項')}
                </p>
            ) : (
                <div className="space-y-2">
                    {visibleItems.map((item) => {
                        const isBought = item.status === 'bought';
                        const subtotal = (isBought && item.actualPrice !== null ? item.actualPrice : item.estimatedPrice) * item.quantity;
                        return (
                            <div
                                key={item.id}
                                className={`rounded-xl border p-2.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 transition ${
                                    isBought
                                        ? 'bg-emerald-50/60 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-800/60'
                                        : 'bg-slate-50/70 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
                                }`}
                            >
                                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                    <button
                                        type="button"
                                        onClick={() => handleToggleBought(item, false)}
                                        aria-label={isBought ? t('shopping.markWantedAria', '改回待買') : t('shopping.markBoughtAria', '標記已買')}
                                        className={`w-6 h-6 rounded-lg border flex items-center justify-center shrink-0 transition ${
                                            isBought
                                                ? 'bg-emerald-600 border-emerald-600 text-white'
                                                : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-600 text-transparent hover:border-emerald-500'
                                        }`}
                                    >
                                        <Check className="w-3.5 h-3.5" />
                                    </button>
                                    <div className="min-w-0">
                                        <div className={`text-xs font-bold truncate ${isBought ? 'line-through text-slate-500 dark:text-slate-400' : 'text-slate-900 dark:text-slate-100'}`}>
                                            {item.name} {item.quantity > 1 ? `×${item.quantity}` : ''}
                                        </div>
                                        <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-2">
                                            <span>{item.requestedBy}</span>
                                            {item.targetStore && <span>@{item.targetStore}</span>}
                                            {item.taxFreeEligible && <span className="text-amber-700 dark:text-amber-300 font-bold">{t('shopping.taxFreeBadge', '免稅')}</span>}
                                        </div>
                                    </div>
                                </div>
                                <div className="flex items-center gap-2 shrink-0 ml-auto">
                                    <span className="text-xs font-mono font-black text-slate-900 dark:text-slate-100 tabular-nums">
                                        {item.currency} {subtotal.toLocaleString()}
                                    </span>
                                    {!isBought && (
                                        <button
                                            type="button"
                                            onClick={() => handleToggleBought(item, true)}
                                            title={t('shopping.buyAndLogHint', '標記已買並自動記帳')}
                                            className="px-2 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-800 text-[11px] font-bold inline-flex items-center gap-1 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 transition"
                                        >
                                            <Receipt className="w-3 h-3" />
                                            <span>{t('shopping.buyAndLogBtn', '已買記帳')}</span>
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => handleDelete(item.id)}
                                        aria-label={t('shopping.deleteAria', '刪除品項')}
                                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 transition"
                                    >
                                        <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
}

export default ShoppingListPanel;
