/**
 * errorReporter.js
 * Phase 3 SRE 前端錯誤可觀測性服務：
 * - 零 PII（不帶入 Email、Token、行程內容，僅保留錯誤訊息、堆疊前 600 字與路徑）
 * - 本地 sessionStorage 環形緩衝區（最近 30 筆）供除錯診斷包匯出
 * - 可選上報至 Worker POST /api/v1/telemetry/client-error（內建 10 秒防洪節流）
 */

import { resolveTeamApiBaseUrl } from '../auth/teamAuthService';
import { STORAGE_KEYS } from '../../constants/storageKeys';

const BUFFER_KEY = STORAGE_KEYS.SRE_ERROR_RING;
const MAX_BUFFER = 30;
let lastReportAt = 0;

function sanitizeErrorString(input, maxLen = 400) {
    return String(input || '')
        .replace(/Bearer\s+[A-Za-z0-9._~+/-]+/gi, 'Bearer [REDACTED]')
        .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[EMAIL]')
        .slice(0, maxLen);
}

export function getRecentClientErrors() {
    if (typeof window === 'undefined') return [];
    try {
        const raw = window.sessionStorage.getItem(BUFFER_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

export function reportClientError(error, context = {}) {
    const entry = {
        ts: new Date().toISOString(),
        source: String(context.source || 'runtime').slice(0, 40),
        message: sanitizeErrorString(error?.message || String(error || 'Unknown error'), 300),
        stack: sanitizeErrorString(error?.stack || context.componentStack || '', 600),
        path: typeof window !== 'undefined' ? String(window.location?.pathname || '/').slice(0, 120) : '/',
    };

    if (typeof window !== 'undefined') {
        try {
            const list = getRecentClientErrors();
            list.push(entry);
            while (list.length > MAX_BUFFER) list.shift();
            window.sessionStorage.setItem(BUFFER_KEY, JSON.stringify(list));
        } catch {
            // ignore storage errors
        }
    }

    // 10 秒內最多上報一次至 Worker，避免無限重渲染風暴打爆請求配額
    const now = Date.now();
    if (now - lastReportAt < 10000) return entry;
    lastReportAt = now;

    try {
        const base = resolveTeamApiBaseUrl();
        if (base && typeof fetch === 'function') {
            fetch(`${base}/api/v1/telemetry/client-error`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(entry),
                keepalive: true,
            }).catch(() => {});
        }
    } catch {
        // ignore telemetry transport failures
    }

    return entry;
}
