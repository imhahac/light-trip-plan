/**
 * currencyService.js
 * exchangerate-api 即時匯率查詢與凍結機制 (與機票/飯店/活動管理統一 API 數據源，免 Key)
 * 支援任意幣別換算為 Trip 基準結算幣別 (預設 TWD)
 */

import { logger } from '../../utils/logger';

export const SUPPORTED_CURRENCIES = [
    { code: 'TWD', name: '新台幣', symbol: 'NT$' },
    { code: 'JPY', name: '日圓', symbol: '¥' },
    { code: 'USD', name: '美元', symbol: '$' },
    { code: 'EUR', name: '歐元', symbol: '€' },
    { code: 'KRW', name: '韓元', symbol: '₩' },
    { code: 'THB', name: '泰銖', symbol: '฿' },
    { code: 'HKD', name: '港幣', symbol: 'HK$' },
    { code: 'SGD', name: '新加坡幣', symbol: 'S$' },
    { code: 'GBP', name: '英鎊', symbol: '£' },
    { code: 'CNY', name: '人民幣', symbol: '¥' },
    { code: 'AUD', name: '澳幣', symbol: 'A$' },
    { code: 'CAD', name: '加幣', symbol: 'C$' }
];

// 離線備援基準匯率 (相對 TWD)
export const FALLBACK_RATES_TO_TWD = {
    TWD: 1,
    JPY: 0.21,
    USD: 32.2,
    EUR: 34.8,
    KRW: 0.024,
    THB: 0.92,
    HKD: 4.12,
    SGD: 24.1,
    GBP: 41.5,
    CNY: 4.45,
    AUD: 21.3,
    CAD: 23.5
};

import { STORAGE_KEYS } from '../../constants/storageKeys';

const rateCache = {}; // 快取: `${from}_${to}` -> { rate, timestamp, source }
const CACHE_DURATION_MS = 1000 * 60 * 30; // 即時匯率 30 分鐘快取
const FALLBACK_RETRY_MS = 1000 * 60;      // 備援匯率僅快取 60 秒，恢復連線即時重抓

function loadPersistedRates() {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    try {
        const raw = window.localStorage.getItem(STORAGE_KEYS.EXCHANGE_RATE_CACHE);
        const parsed = raw ? JSON.parse(raw) : {};
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

function persistLiveRate(cacheKey, rate, timestamp) {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
        const current = loadPersistedRates();
        current[cacheKey] = { rate, timestamp };
        window.localStorage.setItem(STORAGE_KEYS.EXCHANGE_RATE_CACHE, JSON.stringify(current));
    } catch {
        // ignore storage quota errors
    }
}

/**
 * 取得最新匯率與來源狀態（live / cached-offline / fallback）
 */
export async function getExchangeRateWithMeta(fromCurrency = 'TWD', toCurrency = 'TWD') {
    const from = String(fromCurrency || 'TWD').toUpperCase();
    const to = String(toCurrency || 'TWD').toUpperCase();

    if (from === to) {
        return { rate: 1, source: 'live', fetchedAt: Date.now() };
    }

    const cacheKey = `${from}_${to}`;
    const cached = rateCache[cacheKey];
    const ttl = cached?.source === 'fallback' ? FALLBACK_RETRY_MS : CACHE_DURATION_MS;
    if (cached && Date.now() - cached.timestamp < ttl) {
        return { rate: cached.rate, source: cached.source || 'live', fetchedAt: cached.timestamp };
    }

    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    try {
        if (isOffline) throw new Error('offline');
        const url = `https://api.exchangerate-api.com/v4/latest/${from}`;
        // 4 秒逾時保護：弱網／地下鐵環境下不卡住記帳流程，直接回退持久化匯率
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 4000) : null;
        let res;
        try {
            res = await fetch(url, controller ? { signal: controller.signal } : undefined);
        } finally {
            if (timer) clearTimeout(timer);
        }
        if (res && res.ok) {
            const data = await res.json();
            const rate = data.rates?.[to];
            if (typeof rate === 'number' && rate > 0) {
                const now = Date.now();
                rateCache[cacheKey] = { rate, timestamp: now, source: 'live' };
                persistLiveRate(cacheKey, rate, now);
                return { rate, source: 'live', fetchedAt: now };
            }
        }
    } catch (err) {
        logger.warn(`Exchange rate fetch failed for ${from} -> ${to}, checking persisted cache:`, err);
    }

    // 離線優先使用最近一次真實抓取之持久化匯率
    const persisted = loadPersistedRates()[cacheKey];
    if (persisted && typeof persisted.rate === 'number' && persisted.rate > 0) {
        rateCache[cacheKey] = { rate: persisted.rate, timestamp: Date.now(), source: 'cached-offline', fetchedAt: persisted.timestamp };
        return { rate: persisted.rate, source: 'cached-offline', fetchedAt: persisted.timestamp || null };
    }

    // 最後回退靜態基準匯率（僅短快取 60 秒）
    const fromVal = FALLBACK_RATES_TO_TWD[from] || 1;
    const toVal = FALLBACK_RATES_TO_TWD[to] || 1;
    const fallbackRate = Math.round((fromVal / toVal) * 10000) / 10000;
    const now = Date.now();
    rateCache[cacheKey] = { rate: fallbackRate, timestamp: now, source: 'fallback' };
    return { rate: fallbackRate, source: 'fallback', fetchedAt: null };
}

/**
 * 取得最新匯率 (統一採用 exchangerate-api，失敗優先回退最近持久化真實匯率，最後回退靜態匯率)
 * @param {string} fromCurrency - 例如 'JPY'
 * @param {string} toCurrency - 例如 'TWD'
 * @returns {Promise<number>} 1 單位 fromCurrency 等於多少 toCurrency
 */
export async function getExchangeRate(fromCurrency = 'TWD', toCurrency = 'TWD') {
    const meta = await getExchangeRateWithMeta(fromCurrency, toCurrency);
    return meta.rate;
}

/**
 * 在建立或確認支出時凍結匯率與換算金額（支援使用者手動覆寫換匯所／刷卡匯率）
 */
export async function freezeExchangeRate(amount, fromCurrency, baseCurrency = 'TWD', customRate = null) {
    const numAmount = Number(amount) || 0;
    const fromCur = String(fromCurrency || 'TWD').toUpperCase();
    const baseCur = String(baseCurrency || 'TWD').toUpperCase();
    const parsedCustom = Number(customRate);
    // 同幣別時強制忽略自訂匯率，避免殘留匯率污染基準金額
    const hasCustom = fromCur !== baseCur && Number.isFinite(parsedCustom) && parsedCustom > 0;
    const meta = hasCustom
        ? { rate: parsedCustom, source: 'custom', fetchedAt: Date.now() }
        : await getExchangeRateWithMeta(fromCur, baseCur);
    const rate = meta.rate;
    const baseAmount = Math.round(numAmount * rate * 100) / 100;

    return {
        originalAmount: numAmount,
        currency: fromCur,
        rateToTripBase: rate,
        frozenRate: rate,
        rateSource: meta.source,
        baseCurrency: baseCur,
        baseAmount,
        frozenAt: Date.now()
    };
}
