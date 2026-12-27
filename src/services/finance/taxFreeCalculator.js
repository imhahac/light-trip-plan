/**
 * taxFreeCalculator.js
 * ⭐6.1 日本免稅門檻湊單計算機（嚴格僅統計 currency === 'JPY'，防跨幣別混算，排除已取消項目）
 */
import { isCancelledItem } from '@shared';

export const TAX_FREE_THRESHOLD_TAX_INCLUDED = 5500;
export const TAX_FREE_THRESHOLD_TAX_EXCLUDED = 5000;

/**
 * 計算免稅店購物（或標記 isTaxFree / 分類為 shopping 且 JPY）之同店湊單進度與預估退稅額
 */
export function calculateJapanTaxFreeProgress(expenses = [], { taxIncluded = true } = {}) {
    const threshold = taxIncluded ? TAX_FREE_THRESHOLD_TAX_INCLUDED : TAX_FREE_THRESHOLD_TAX_EXCLUDED;
    const jpyShopping = (expenses || []).filter((e) => {
        if (!e || isCancelledItem(e)) return false;
        const curr = String(e.currency || '').trim().toUpperCase();
        if (curr !== 'JPY') return false;
        return Boolean(e.isTaxFree) || String(e.category || '').toLowerCase() === 'shopping';
    });

    const groupsMap = new Map();
    for (const item of jpyShopping) {
        const amt = Number(item.amount) || 0;
        if (amt <= 0) continue;
        const store = String(item.taxFreeStore || item.storeName || item.title || '一般購物').trim();
        const key = `${item.date || 'all'}__${store.toLowerCase()}`;
        if (!groupsMap.has(key)) {
            groupsMap.set(key, {
                key,
                date: item.date || '',
                storeName: store,
                totalJpy: 0,
                itemCount: 0,
                explicitTaxFree: Boolean(item.isTaxFree),
            });
        }
        const g = groupsMap.get(key);
        g.totalJpy += amt;
        g.itemCount += 1;
        if (item.isTaxFree) g.explicitTaxFree = true;
    }

    const groups = Array.from(groupsMap.values())
        .map((g) => {
            const remainingJpy = Math.max(0, threshold - g.totalJpy);
            const reached = g.totalJpy >= threshold;
            const progressPct = Math.min(100, Math.round((g.totalJpy / threshold) * 100));
            // 10% 含稅商品退稅約 total * 10 / 110（避免 IEEE-754 浮點精度誤差，未扣部分百貨手續費，僅供參考）
            const estimatedRefundJpy = reached
                ? Math.floor(taxIncluded ? (g.totalJpy * 10) / 110 : g.totalJpy * 0.1)
                : 0;
            return {
                ...g,
                threshold,
                remainingJpy,
                reached,
                progressPct,
                estimatedRefundJpy,
            };
        })
        .sort((a, b) => Number(b.explicitTaxFree) - Number(a.explicitTaxFree) || b.totalJpy - a.totalJpy);

    const totalEligibleRefundJpy = groups.reduce((s, g) => s + g.estimatedRefundJpy, 0);
    return {
        threshold,
        groups,
        totalEligibleRefundJpy,
    };
}
