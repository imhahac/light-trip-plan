/**
 * baggageAllowanceService.js
 * ⭐6.3 行李限重配額分配器（託運 23kg + 手提 7kg，計算剩餘可買伴手禮公斤數）
 */

const CARRY_ON_RE = /(?:隨身|手提|背包|登機|小包|側背|後背|carry|cabin|hand|backpack)/i;

export function classifyBagBucket(bagName = '') {
    const raw = String(bagName || '').trim();
    if (!raw) return 'checked';
    return CARRY_ON_RE.test(raw) ? 'carryOn' : 'checked';
}

export function calculateBaggageAllowance(packingItems = [], allowance = {}) {
    const checkedLimitKg = Math.max(0, Number(allowance?.checkedKg ?? 23) || 23);
    const carryOnLimitKg = Math.max(0, Number(allowance?.carryOnKg ?? 7) || 7);

    let checkedGrams = 0;
    let carryOnGrams = 0;

    for (const item of packingItems || []) {
        const g = Math.max(0, Number(item?.weightGrams) || 0);
        if (g === 0) continue;
        if (classifyBagBucket(item?.bagName) === 'carryOn') {
            carryOnGrams += g;
        } else {
            checkedGrams += g;
        }
    }

    const checkedKg = Number((checkedGrams / 1000).toFixed(2));
    const carryOnKg = Number((carryOnGrams / 1000).toFixed(2));
    const checkedRemainingKg = Number((checkedLimitKg - checkedKg).toFixed(2));
    const carryOnRemainingKg = Number((carryOnLimitKg - carryOnKg).toFixed(2));

    return {
        checkedLimitKg,
        carryOnLimitKg,
        checkedKg,
        carryOnKg,
        checkedRemainingKg,
        carryOnRemainingKg,
        checkedOverweight: checkedKg > checkedLimitKg,
        carryOnOverweight: carryOnKg > carryOnLimitKg,
        checkedPct: checkedLimitKg > 0 ? Math.min(100, Math.round((checkedKg / checkedLimitKg) * 100)) : 0,
        carryOnPct: carryOnLimitKg > 0 ? Math.min(100, Math.round((carryOnKg / carryOnLimitKg) * 100)) : 0,
    };
}
