/**
 * splitCalculator.js
 * 費用分攤演算法庫：
 * 採用最大餘數法 (Largest Remainder Method / Hamilton-Hare Method)
 * 徹底杜絕整數分除不盡導致的「斷頭分」(Penny Discrepancy) 與錯帳死結！
 */

/**
 * 等額分攤 (保證所有份額加總精確等於 totalCents)
 * @param {number} totalCents - 總金額 (以最小整數分計算)
 * @param {Array<string>} participantIds - 參與分攤的使用者 ID 陣列
 * @returns {Record<string, number>} { [userId]: shareInCents }
 */
export function splitEqual(totalCents, participantIds) {
    if (!participantIds || participantIds.length === 0) return {};
    const n = participantIds.length;
    const integerTotal = Math.round(totalCents);

    const baseShare = Math.floor(integerTotal / n);
    const remainder = integerTotal % n; // 剩餘零頭分

    const result = {};
    for (let i = 0; i < n; i++) {
        // 前 remainder 個人各多分配 1 分，保證總和絕對守恆
        result[participantIds[i]] = baseShare + (i < remainder ? 1 : 0);
    }
    return result;
}

/**
 * 依權重/比例分攤 (最大餘數法)
 * @param {number} totalCents
 * @param {Record<string, number>} weightsMap - { [userId]: weight } (例如 { Alice: 2, Bob: 1 })
 */
export function splitByWeights(totalCents, weightsMap) {
    const users = Object.keys(weightsMap);
    if (users.length === 0) return {};

    const totalWeight = users.reduce((sum, u) => sum + (weightsMap[u] || 0), 0);
    if (totalWeight <= 0) return splitEqual(totalCents, users);

    const integerTotal = Math.round(totalCents);
    const exactShares = [];

    let allocatedSum = 0;
    for (const u of users) {
        const exact = (integerTotal * (weightsMap[u] || 0)) / totalWeight;
        const integerPart = Math.floor(exact);
        const remainderPart = exact - integerPart;

        allocatedSum += integerPart;
        exactShares.push({ user: u, integerPart, remainderPart });
    }

    // 依小數部分降序排列，優先分配剩餘分
    exactShares.sort((a, b) => b.remainderPart - a.remainderPart);

    let centsLeft = integerTotal - allocatedSum;
    const result = {};

    for (let i = 0; i < exactShares.length; i++) {
        const addPenny = i < centsLeft ? 1 : 0;
        result[exactShares[i].user] = exactShares[i].integerPart + addPenny;
    }

    return result;
}

const BALANCE_SCALE = 100;

/**
 * 解析單筆支出有效分攤份額（以最小整數分 scaled 表示）：
 * 若 shares 缺漏或為空物件 `{}`（常見於 MCP 或歷史快記帳目），自動依 participants / payers / paidBy
 * 採最大餘數法等額補算，杜絕實付 > 0 但應攤 = 0 造成之假性大額差額。
 */
function resolveEffectiveShares(exp, paidTotalScaled) {
    if (exp?.shares && typeof exp.shares === 'object') {
        const entries = Object.entries(exp.shares);
        if (entries.length > 0) {
            return entries.map(([user, shareAmt]) => {
                const num = Number(shareAmt);
                return [user, Number.isFinite(num) ? Math.round(num * BALANCE_SCALE) : 0];
            });
        }
    }
    if (paidTotalScaled <= 0) return [];
    const fallbackParticipants = Array.isArray(exp?.participants) && exp.participants.filter(Boolean).length > 0
        ? exp.participants.filter(Boolean)
        : (Array.isArray(exp?.payers) && exp.payers.length > 0
            ? exp.payers.map((p) => p?.userId).filter(Boolean)
            : [exp?.paidBy].filter(Boolean));
    if (fallbackParticipants.length === 0) return [];
    return Object.entries(splitEqual(paidTotalScaled, fallbackParticipants));
}

/**
 * 計算一群支出項目的各人淨餘額 (Net Balances)
 * 正數代表他人欠他 (Creditor，應收)，負數代表他欠他人 (Debtor，應付)
 * @param {Array<Object>} expenses
 * @returns {Record<string, number>} { [userId]: netBalanceCents }
 */
export function calculateNetBalances(expenses) {
    // FE-P0-7：以分（scale = 100）整數累計，同時相容整數幣別（TWD/JPY）與小數幣別（USD/EUR/GBP/THB），徹底消除逐筆 Math.round 漂移
    const balancesScaled = {};

    const addScaled = (user, scaledAmt) => {
        if (!user || !Number.isFinite(scaledAmt)) return;
        balancesScaled[user] = (balancesScaled[user] || 0) + scaledAmt;
    };

    for (const exp of expenses) {
        if (!exp || exp.settled) continue; // 已結清的不計入當前欠款

        // 1. 付款人 (加餘額)
        let paidTotalScaled = 0;
        if (Array.isArray(exp.payers) && exp.payers.length > 0) {
            for (const p of exp.payers) {
                const num = Number(p.amount);
                if (p.userId && Number.isFinite(num)) {
                    const scaled = Math.round(num * BALANCE_SCALE);
                    addScaled(p.userId, scaled);
                    paidTotalScaled += scaled;
                }
            }
        } else if (exp.paidBy) {
            const num = Number(exp.baseAmount ?? exp.amount);
            if (Number.isFinite(num)) {
                const scaled = Math.round(num * BALANCE_SCALE);
                addScaled(exp.paidBy, scaled);
                paidTotalScaled += scaled;
            }
        }

        // 2. 分攤人 (扣份額，含缺漏／空 shares 防呆)
        for (const [user, scaledShare] of resolveEffectiveShares(exp, paidTotalScaled)) {
            addScaled(user, -scaledShare);
        }
    }

    const balances = {};
    for (const user of Object.keys(balancesScaled)) {
        const val = balancesScaled[user] / BALANCE_SCALE;
        if (Math.abs(val) >= 0.001) {
            balances[user] = val;
        }
    }

    return balances;
}

/**
 * 計算每人花費明細總覽 (Per-Person Summary)：實付總額、應分攤總額、淨餘額
 * 同時相容單一付款人 (paidBy) 與多人共同墊付 (payers)
 * @param {Array<Object>} expenses
 * @returns {Array<{ user: string, totalPaid: number, totalShare: number, netBalance: number }>}
 */
export function calculatePerPersonSummary(expenses = []) {
    const map = {};
    const ensure = (u) => {
        if (!u) return null;
        if (!map[u]) map[u] = { user: u, totalPaidScaled: 0, totalShareScaled: 0 };
        return map[u];
    };

    for (const exp of expenses) {
        if (!exp) continue;
        let paidTotalScaled = 0;
        if (Array.isArray(exp.payers) && exp.payers.length > 0) {
            for (const p of exp.payers) {
                const row = ensure(p.userId);
                const num = Number(p.amount) || 0;
                if (row && Number.isFinite(num)) {
                    const scaled = Math.round(num * BALANCE_SCALE);
                    row.totalPaidScaled += scaled;
                    paidTotalScaled += scaled;
                }
            }
        } else if (exp.paidBy) {
            const row = ensure(exp.paidBy);
            const num = Number(exp.baseAmount ?? exp.amount) || 0;
            if (row && Number.isFinite(num)) {
                const scaled = Math.round(num * BALANCE_SCALE);
                row.totalPaidScaled += scaled;
                paidTotalScaled += scaled;
            }
        }

        for (const [u, scaledShare] of resolveEffectiveShares(exp, paidTotalScaled)) {
            const row = ensure(u);
            if (row && Number.isFinite(scaledShare)) row.totalShareScaled += scaledShare;
        }
    }

    return Object.values(map)
        .map((row) => ({
            user: row.user,
            totalPaid: row.totalPaidScaled / BALANCE_SCALE,
            totalShare: row.totalShareScaled / BALANCE_SCALE,
            netBalance: (row.totalPaidScaled - row.totalShareScaled) / BALANCE_SCALE,
        }))
        .sort((a, b) => b.totalPaid - a.totalPaid);
}
