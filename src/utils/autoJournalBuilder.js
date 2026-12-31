/**
 * autoJournalBuilder.js
 * F24：旅途「全自動記憶時間軸 (Auto-Journal)」草稿生成器
 * - 純離線可用，絕不覆蓋使用者已手寫之日誌內容
 */

import { isCancelledItem, roundForCurrency } from '@shared';

export function generateAutoJournalDraft({
    trip = {},
    places = [],
    expenses = [],
    dayIndex = 0,
    date = '',
} = {}) {
    const baseCur = String(trip.baseCurrency || 'TWD').toUpperCase();
    const dayPlaces = (Array.isArray(places) ? places : [])
        .filter((p) => p && !isCancelledItem(p) && (p.dayIndex === dayIndex || (date && p.sourceDate === date)))
        .sort((a, b) => (Number(a.orderIndex) || 0) - (Number(b.orderIndex) || 0));

    const dayExpenses = (Array.isArray(expenses) ? expenses : [])
        .filter((e) => e && !isCancelledItem(e) && (!date || String(e.date || '').slice(0, 10) === date));
    const dayTotal = roundForCurrency(
        dayExpenses.reduce((sum, e) => sum + (Number(e.baseAmount ?? e.amount) || 0), 0),
        baseCur
    );

    const lines = [
        `## Day ${dayIndex + 1}${date ? ` (${date})` : ''} — ${trip.title || '旅程紀錄'}`,
        '',
    ];

    if (dayPlaces.length > 0) {
        lines.push('### 今日足跡');
        for (const p of dayPlaces) {
            const timePrefix = p.time ? `**${p.time}** ` : '';
            const noteSuffix = p.notes ? ` — ${String(p.notes).slice(0, 80)}` : '';
            lines.push(`- ${timePrefix}${p.name}${noteSuffix}`);
        }
        lines.push('');
    } else {
        lines.push('_今日尚未記錄具體景點。_', '');
    }

    if (dayExpenses.length > 0) {
        lines.push(`### 今日花費摘要：${baseCur} ${dayTotal.toLocaleString()}（共 ${dayExpenses.length} 筆）`);
    }

    return {
        title: `Day ${dayIndex + 1}${date ? ` · ${date}` : ''} 旅途紀錄`,
        content: lines.join('\n').trim(),
        stopCount: dayPlaces.length,
        expenseTotal: dayTotal,
        baseCurrency: baseCur,
        generatedAt: new Date().toISOString(),
    };
}
