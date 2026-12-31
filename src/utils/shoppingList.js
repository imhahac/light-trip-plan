/**
 * shoppingList.js
 * F09：購物戰利品 & 親友代購願望清單（即時匯率＋免稅湊單＋轉支出）
 * 嚴守 AGENTS.md Rule #11（DECIMAL_CURRENCIES 精準縮放）與 Rule #13（對稱匯出匯入）
 */

import { FALLBACK_RATES_TO_TWD, roundForCurrency, buildBalancedShares } from '@shared';
import { createStableId } from './id';

export const MAX_SHOPPING_ITEMS = 200;

export function normalizeShoppingList(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    const seen = new Set();
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const name = String(item.name || item.title || '').trim().slice(0, 120);
        if (!name) continue;
        const id = String(item.id || '').trim() || createStableId('shop');
        if (seen.has(id)) continue;
        seen.add(id);
        const currency = String(item.currency || 'JPY').toUpperCase().slice(0, 3);
        const quantity = Math.max(1, Math.min(999, Math.round(Number(item.quantity) || 1)));
        const estimatedPrice = Math.max(0, Number(item.estimatedPrice) || 0);
        const actualPrice = item.actualPrice !== undefined && item.actualPrice !== null && item.actualPrice !== ''
            ? Math.max(0, Number(item.actualPrice) || 0)
            : null;
        const status = ['wanted', 'bought', 'skipped'].includes(item.status) ? item.status : 'wanted';
        out.push({
            id,
            name,
            category: String(item.category || 'shopping').trim().slice(0, 40),
            targetStore: String(item.targetStore || '').trim().slice(0, 80),
            quantity,
            estimatedPrice: roundForCurrency(estimatedPrice, currency),
            actualPrice: actualPrice !== null ? roundForCurrency(actualPrice, currency) : null,
            currency,
            requestedBy: String(item.requestedBy || '自己').trim().slice(0, 40) || '自己',
            status,
            taxFreeEligible: Boolean(item.taxFreeEligible),
            expenseId: String(item.expenseId || '').trim(),
            notes: String(item.notes || '').trim().slice(0, 200),
            createdAt: Number(item.createdAt) || Date.now(),
        });
        if (out.length >= MAX_SHOPPING_ITEMS) break;
    }
    return out;
}

export function computeShoppingSummary(items = [], baseCurrency = 'TWD') {
    const list = normalizeShoppingList(items);
    const baseCur = String(baseCurrency || 'TWD').toUpperCase();
    const baseToTwd = FALLBACK_RATES_TO_TWD[baseCur] || 1;
    let totalWantedBase = 0;
    let totalBoughtBase = 0;
    let taxFreeJpyTotal = 0;
    const byRequester = {};

    for (const item of list) {
        if (item.status === 'skipped') continue;
        const unit = item.status === 'bought' && item.actualPrice !== null ? item.actualPrice : item.estimatedPrice;
        const subtotal = unit * item.quantity;
        const itemToTwd = FALLBACK_RATES_TO_TWD[item.currency] || 1;
        const inBase = roundForCurrency((subtotal * itemToTwd) / baseToTwd, baseCur);
        if (item.status === 'bought') totalBoughtBase += inBase;
        else totalWantedBase += inBase;
        if (item.taxFreeEligible && item.currency === 'JPY') {
            taxFreeJpyTotal += subtotal;
        }
        const key = item.requestedBy || '自己';
        if (!byRequester[key]) {
            byRequester[key] = { requester: key, count: 0, totalBase: 0 };
        }
        byRequester[key].count += item.quantity;
        byRequester[key].totalBase = roundForCurrency(byRequester[key].totalBase + inBase, baseCur);
    }

    return {
        totalCount: list.length,
        wantedCount: list.filter((i) => i.status === 'wanted').length,
        boughtCount: list.filter((i) => i.status === 'bought').length,
        totalWantedBase: roundForCurrency(totalWantedBase, baseCur),
        totalBoughtBase: roundForCurrency(totalBoughtBase, baseCur),
        taxFreeJpyTotal: Math.round(taxFreeJpyTotal),
        taxFreeRemainingJpy: Math.max(0, 5500 - Math.round(taxFreeJpyTotal)),
        baseCurrency: baseCur,
        byRequester: Object.values(byRequester).sort((a, b) => b.totalBase - a.totalBase),
    };
}

export function buildExpenseFromShoppingItem(item, { tripId, baseCurrency = 'TWD', paidBy = '我', date = '' } = {}) {
    const currency = String(item.currency || 'JPY').toUpperCase();
    const baseCur = String(baseCurrency || 'TWD').toUpperCase();
    const unit = item.actualPrice !== null && item.actualPrice !== undefined ? item.actualPrice : item.estimatedPrice;
    const amount = roundForCurrency((Number(unit) || 0) * (Number(item.quantity) || 1), currency);
    const rate = currency === baseCur
        ? 1
        : (FALLBACK_RATES_TO_TWD[currency] || 1) / (FALLBACK_RATES_TO_TWD[baseCur] || 1);
    const baseAmount = roundForCurrency(amount * rate, baseCur);
    const participant = item.requestedBy && item.requestedBy !== '自己' ? item.requestedBy : paidBy;
    const participants = [participant];
    return {
        id: createStableId('exp_shop'),
        tripId,
        title: `${item.name}${item.quantity > 1 ? ` ×${item.quantity}` : ''}`,
        category: 'shopping',
        amount,
        currency,
        rateToTripBase: rate,
        baseCurrency: baseCur,
        baseAmount,
        date: date || new Date().toISOString().slice(0, 10),
        paidBy,
        participants,
        shares: buildBalancedShares(baseAmount, participants, baseCur),
        taxFree: Boolean(item.taxFreeEligible),
        notes: [item.targetStore, item.notes].filter(Boolean).join(' · '),
        settled: false,
    };
}
