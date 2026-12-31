/**
 * financeReportExporter.js
 * F15：專業旅費結算報表（Excel 相容 SpreadsheetML 多工作表 .xls，零重型套件、中文/日文無亂碼）
 * 工作表：1. 總覽與成員結算  2. 消費明細  3. 購物與代購清單
 */

function escapeXml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function buildRow(cells) {
    const body = cells
        .map((val) => {
            if (typeof val === 'number' && Number.isFinite(val)) {
                return `<Cell><Data ss:Type="Number">${val}</Data></Cell>`;
            }
            return `<Cell><Data ss:Type="String">${escapeXml(val)}</Data></Cell>`;
        })
        .join('');
    return `<Row>${body}</Row>`;
}

export function buildFinanceWorkbookXml({
    tripTitle = 'Light Trip Plan',
    expenses = [],
    settleTransactions = [],
    shoppingList = [],
    baseCurrency = 'TWD',
} = {}) {
    const safeExpenses = Array.isArray(expenses) ? expenses : [];
    const safeSettles = Array.isArray(settleTransactions) ? settleTransactions : [];
    const safeShop = Array.isArray(shoppingList) ? shoppingList : [];
    const totalBase = safeExpenses.reduce((sum, e) => sum + (Number(e.baseAmount) || 0), 0);

    const summaryRows = [
        buildRow(['旅程名稱', tripTitle]),
        buildRow(['基準幣別', baseCurrency]),
        buildRow(['消費筆數', safeExpenses.length]),
        buildRow(['總支出', Math.round(totalBase * 100) / 100]),
        buildRow([]),
        buildRow(['結算付款人', '收款人', `金額 (${baseCurrency})`]),
        ...safeSettles.map((tx) => buildRow([tx.from || '', tx.to || '', Number(tx.amount) || 0])),
    ].join('');

    const expenseRows = [
        buildRow(['日期', '項目', '分類', '原始金額', '原始幣別', '匯率', `基準金額 (${baseCurrency})`, '先付人', '免稅', '已結清', '備註']),
        ...safeExpenses.map((e) => buildRow([
            e.date || '',
            e.title || '',
            e.category || 'other',
            Number(e.amount) || 0,
            e.currency || baseCurrency,
            Number(e.rateToTripBase) || 1,
            Number(e.baseAmount) || 0,
            e.paidBy || '',
            e.taxFree ? 'Y' : 'N',
            e.settled ? 'Y' : 'N',
            e.notes || '',
        ])),
    ].join('');

    const shopRows = [
        buildRow(['品項', '狀態', '數量', '預估單價', '幣別', '委託/對象', '店家', '可退稅', '備註']),
        ...safeShop.map((s) => buildRow([
            s.name || '',
            s.status || 'wanted',
            Number(s.quantity) || 1,
            Number(s.estimatedPrice) || 0,
            s.currency || 'JPY',
            s.requestedBy || '',
            s.targetStore || '',
            s.taxFreeEligible ? 'Y' : 'N',
            s.notes || '',
        ])),
    ].join('');

    return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Worksheet ss:Name="總覽與結算"><Table>${summaryRows}</Table></Worksheet>
 <Worksheet ss:Name="消費明細"><Table>${expenseRows}</Table></Worksheet>
 <Worksheet ss:Name="購物與代購清單"><Table>${shopRows}</Table></Worksheet>
</Workbook>`;
}

export function exportFinanceWorkbookXls(params) {
    const xml = buildFinanceWorkbookXml(params);
    if (typeof document === 'undefined' || typeof Blob === 'undefined') return xml;
    const blob = new Blob([xml], { type: 'application/vnd.ms-excel;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeTitle = String(params?.tripTitle || 'finance-report').replace(/[\\/:*?"<>|]/g, '_');
    a.download = `${safeTitle}_財務結算報表.xls`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return xml;
}
