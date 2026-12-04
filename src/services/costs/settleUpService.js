/**
 * settleUpService.js
 * 智慧清帳與債務最小化演算法 (Settle-Up Debt Simplification)
 * 將群組複雜的多人交叉欠款，化簡為筆數最少、金額最簡潔的轉帳清單。
 * 內建尾數平衡吸收機制，杜絕浮點數四捨五入導致的未清帳死結！
 */

/**
 * 計算清帳撮合完整報告（支援外幣小數位精度與明確揭露異常不平衡差額）
 * @param {Record<string, number>} balances - 各成員淨餘額 (正為應收，負為欠款)
 * @param {string|null} primaryPayer - 主要付款人 (若有尾數差額由其吸收)
 * @param {{ decimals?: number }} [options] - 小數位數（TWD/JPY 為 0，USD/EUR 可設為 2）
 * @returns {{ transactions: Array<{ from: string, to: string, amount: number }>, imbalance: number, hasUnresolvedImbalance: boolean }}
 */
export function calculateSettleUpReport(balances, primaryPayer = null, { decimals = 0 } = {}) {
    if (!balances || typeof balances !== 'object') {
        return { transactions: [], imbalance: 0, hasUnresolvedImbalance: false };
    }

    const safeDecimals = Number.isInteger(decimals) && decimals >= 0 && decimals <= 4 ? decimals : 0;
    const scale = 10 ** safeDecimals;

    const entries = Object.entries(balances)
        .map(([user, bal]) => ({ user, balance: Math.round((Number(bal) || 0) * scale) }))
        .filter((item) => item.balance !== 0);

    if (entries.length === 0) {
        return { transactions: [], imbalance: 0, hasUnresolvedImbalance: false };
    }

    // 1. 檢驗縮放後的最小貨幣單位淨總額
    const netSumUnits = entries.reduce((sum, item) => sum + item.balance, 0);

    // 2. F-05 修復：僅自動吸收正常四捨五入尾數差額（<= 參與人數），大額不平衡帳目絕不靜默塞給單人吸收，並明確回報給呼叫端
    const maxRoundingTolerance = Math.max(2, entries.length);
    let unresolvedImbalanceUnits = 0;
    if (netSumUnits !== 0 && Math.abs(netSumUnits) <= maxRoundingTolerance) {
        let absorber = entries.find((item) => item.user === primaryPayer);
        if (!absorber) {
            absorber = entries.reduce(
                (max, curr) => (Math.abs(curr.balance) > Math.abs(max.balance) ? curr : max),
                entries[0]
            );
        }
        absorber.balance -= netSumUnits;
    } else if (Math.abs(netSumUnits) > maxRoundingTolerance) {
        unresolvedImbalanceUnits = netSumUnits;
        console.warn(`[settleUpService] 偵測到帳務不平衡差額 (${netSumUnits / scale})，已略過靜默吸收，請檢查墊付與分攤總額是否一致。`);
    }

    const debtors = [];
    const creditors = [];

    for (const item of entries) {
        if (item.balance < 0) {
            debtors.push({ user: item.user, amount: -item.balance });
        } else if (item.balance > 0) {
            creditors.push({ user: item.user, amount: item.balance });
        }
    }

    // 3. 依欠款與應收金額大到小排序 (貪婪撮合)
    debtors.sort((a, b) => b.amount - a.amount);
    creditors.sort((a, b) => b.amount - a.amount);

    const transactions = [];
    let i = 0;
    let j = 0;

    while (i < debtors.length && j < creditors.length) {
        const settleUnits = Math.min(debtors[i].amount, creditors[j].amount);

        if (settleUnits > 0) {
            transactions.push({
                from: debtors[i].user,
                to: creditors[j].user,
                amount: settleUnits / scale,
            });
        }

        debtors[i].amount -= settleUnits;
        creditors[j].amount -= settleUnits;

        if (debtors[i].amount === 0) i++;
        if (creditors[j].amount === 0) j++;
    }

    return {
        transactions,
        imbalance: unresolvedImbalanceUnits / scale,
        hasUnresolvedImbalance: unresolvedImbalanceUnits !== 0,
    };
}

/**
 * 計算清帳撮合轉帳清單（向下相容陣列回傳介面）
 * @param {Record<string, number>} balances - 各成員淨餘額 (正為應收，負為欠款)
 * @param {string|null} primaryPayer - 主要付款人 (若有尾數差額由其吸收)
 * @param {{ decimals?: number }} [options]
 * @returns {Array<{ from: string, to: string, amount: number }>}
 */
export function calculateSettleUpTransactions(balances, primaryPayer = null, options = {}) {
    return calculateSettleUpReport(balances, primaryPayer, options).transactions;
}
