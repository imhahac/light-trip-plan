/**
 * syncState.js
 * Google Calendar / Google Tasks 純本機狀態對應表、同步歷史紀錄與共用安全工具。
 *
 * 設計重點：
 * 1. 所有外部 Google Event ID / Task ID / 指紋一律僅存於本機 localStorage，
 *    絕不寫入共享 IndexedDB 項目（避免多租戶 D1 同步造成跨帳號 ID 汙染與乒乓互蓋）。
 * 2. 提供純 UTC 跨日運算（免疫 DST 23h/25h 誤差）與 RFC 3339 截止日格式化。
 * 3. 封裝 429/503 指數退避重試與 403 Scope 不足偵測。
 */
import { STORAGE_KEYS } from '../../constants/storageKeys';

const MAX_HISTORY_ENTRIES = 20;

export function createEmptyGoogleSyncMap() {
    return {
        version: 1,
        calendar: {},
        tasks: {
            lists: {},
            items: {},
        },
    };
}

export function loadGoogleSyncMap() {
    if (typeof window === 'undefined' || !window.localStorage) {
        return createEmptyGoogleSyncMap();
    }
    try {
        const raw = window.localStorage.getItem(STORAGE_KEYS.GOOGLE_SYNC_MAP);
        if (!raw) return createEmptyGoogleSyncMap();
        const parsed = JSON.parse(raw);
        return {
            version: 1,
            calendar: parsed?.calendar && typeof parsed.calendar === 'object' ? { ...parsed.calendar } : {},
            tasks: {
                lists: parsed?.tasks?.lists && typeof parsed.tasks.lists === 'object' ? { ...parsed.tasks.lists } : {},
                items: parsed?.tasks?.items && typeof parsed.tasks.items === 'object' ? { ...parsed.tasks.items } : {},
            },
        };
    } catch {
        return createEmptyGoogleSyncMap();
    }
}

export function saveGoogleSyncMap(map) {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
        const normalized = {
            version: 1,
            calendar: map?.calendar && typeof map.calendar === 'object' ? map.calendar : {},
            tasks: {
                lists: map?.tasks?.lists && typeof map.tasks.lists === 'object' ? map.tasks.lists : {},
                items: map?.tasks?.items && typeof map.tasks.items === 'object' ? map.tasks.items : {},
            },
        };
        window.localStorage.setItem(STORAGE_KEYS.GOOGLE_SYNC_MAP, JSON.stringify(normalized));
        window.dispatchEvent(new CustomEvent('treklite:google-sync-map-updated'));
    } catch {
        // ignore quota/private mode storage errors
    }
}

export function loadGoogleSyncHistory() {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    try {
        const raw = window.localStorage.getItem(STORAGE_KEYS.GOOGLE_SYNC_HISTORY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.slice(0, MAX_HISTORY_ENTRIES) : [];
    } catch {
        return [];
    }
}

export function appendGoogleSyncHistory(entry) {
    const nextEntry = {
        id: `gsync_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        target: entry?.target || 'calendar',
        timestamp: Number(entry?.timestamp) || Date.now(),
        success: Boolean(entry?.success),
        created: Number(entry?.created) || 0,
        updated: Number(entry?.updated) || 0,
        recreated: Number(entry?.recreated) || 0,
        unchanged: Number(entry?.unchanged) || 0,
        deleted: Number(entry?.deleted) || 0,
        pulledCompleted: Number(entry?.pulledCompleted) || 0,
        byType: entry?.byType || null,
        errorSummary: String(entry?.errorSummary || '').trim().slice(0, 300),
    };
    const prev = loadGoogleSyncHistory();
    const merged = [nextEntry, ...prev].slice(0, MAX_HISTORY_ENTRIES);
    if (typeof window !== 'undefined' && window.localStorage) {
        try {
            window.localStorage.setItem(STORAGE_KEYS.GOOGLE_SYNC_HISTORY, JSON.stringify(merged));
            window.dispatchEvent(new CustomEvent('treklite:google-sync-history-updated', { detail: merged }));
        } catch {
            // ignore storage errors
        }
    }
    return merged;
}

/**
 * 純 UTC 日曆加日，免疫瀏覽器時區與 DST (23h/25h) 偏移。
 */
export function addUtcDays(dateStr, days = 1) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').trim());
    if (!m) return String(dateStr || '').trim();
    const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + Number(days || 0)));
    const y = dt.getUTCFullYear();
    const mo = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    return `${y}-${mo}-${d}`;
}

/**
 * 將 YYYY-MM-DD 轉為 Google Tasks API v1 嚴格要求之 RFC 3339 UTC 格式。
 */
export function toGoogleTaskDue(dateStr) {
    const clean = String(dateStr || '').trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return undefined;
    return `${clean}T00:00:00.000Z`;
}

/**
 * R-01：相容 todo.completed（UI 主欄位）與 todo.isDone（外部匯入/MCP 欄位）。
 */
export function isTodoDone(todo) {
    return Boolean(todo?.completed || todo?.isDone);
}

/**
 * 輕量確定性內容指紋（DJB2 變體），供跳過無變更之重複 PUT/PATCH 請求。
 */
export function computeSyncFingerprint(payload) {
    const str = typeof payload === 'string' ? payload : JSON.stringify(payload || {});
    let hash = 5381;
    for (let i = 0; i < str.length; i++) {
        hash = ((hash << 5) + hash + str.charCodeAt(i)) >>> 0;
    }
    return `fp_${hash.toString(36)}_${str.length}`;
}

/**
 * 偵測 Google API 403 Scope 不足錯誤（既有用戶尚未授權 tasks scope）。
 */
export function isInsufficientScopeError(status, bodyText = '') {
    if (status !== 403) return false;
    const lower = String(bodyText || '').toLowerCase();
    return (
        lower.includes('insufficientpermissions')
        || lower.includes('insufficient_scope')
        || lower.includes('access_token_scope_insufficient')
        || lower.includes('insufficient authentication scopes')
    );
}

/**
 * 帶指數退避重試之 Google API fetch（僅對 429 / 503 重試，401/403/404/410 立即回傳）。
 */
export async function fetchGoogleApiWithRetry(url, options = {}, { maxRetries = 2, baseDelayMs = 500 } = {}) {
    let attempt = 0;
    while (true) {
        const res = await fetch(url, options);
        if ((res.status === 429 || res.status === 503) && attempt < maxRetries) {
            const delay = baseDelayMs * Math.pow(3, attempt);
            attempt++;
            await new Promise((resolve) => setTimeout(resolve, delay));
            continue;
        }
        return res;
    }
}
