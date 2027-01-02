/**
 * ingestApiService.js
 * 具備認證機制的外部寫入 API 客戶端與雲端同步服務：
 * - 支援 Authorization: Bearer <TOKEN> 與 X-API-Key 雙標頭認證
 * - 支援外部單筆追加 (merge) 或整包覆寫 (replace) 寫入 Cloudflare Worker KV
 * - 支援前端開頁／重新整理自動拉取最新寫入版本 (revision 比對)
 */

import { STORAGE_KEYS } from '../../constants/storageKeys.js';
import { isEffectivelyOffline } from '../sync/offlineModeService.js';
import { enqueueOfflineWrite } from '../sync/offlineOutboxService.js';
import { fetchWithTeamAuthRetry, getStoredTeamJwt } from '../auth/teamAuthService.js';

function apiFetchWithRetry(url, init, apiToken, endpointBase) {
    const clean = String(apiToken || '').trim();
    const isManualApiToken = Boolean(clean && clean !== getStoredTeamJwt());
    return fetchWithTeamAuthRetry(url, init, { endpointUrl: endpointBase, isManualApiToken });
}

const DEFAULT_WORKER_BASE = (
    (typeof import.meta !== 'undefined' && import.meta.env?.VITE_FLIGHT_PROXY_URL) ||
    'https://flight-api-proxy.imhahac.workers.dev'
).replace(/\/+$/, '');

export function getDefaultApiSyncConfig() {
    return {
        endpointUrl: DEFAULT_WORKER_BASE,
        apiToken: '',
        channel: 'default',
        autoPullOnLoad: true,
        importMode: 'merge', // 預設 'merge' 保護離線本地編輯不被覆寫
    };
}

export function getStoredApiSyncConfig() {
    const defaults = getDefaultApiSyncConfig();
    if (typeof window === 'undefined' || !window.localStorage) return defaults;
    try {
        const raw = window.localStorage.getItem(STORAGE_KEYS.API_SYNC_CONFIG);
        if (!raw) return defaults;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return defaults;
        return {
            ...defaults,
            ...parsed,
            endpointUrl: String(parsed.endpointUrl || defaults.endpointUrl).replace(/\/+$/, ''),
            channel: String(parsed.channel || 'default').trim() || 'default',
        };
    } catch {
        return defaults;
    }
}

export function saveApiSyncConfig(config) {
    const merged = {
        ...getDefaultApiSyncConfig(),
        ...(config || {}),
    };
    merged.endpointUrl = String(merged.endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    merged.channel = String(merged.channel || 'default').trim() || 'default';
    if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(STORAGE_KEYS.API_SYNC_CONFIG, JSON.stringify(merged));
    }
    return merged;
}

export function getLastSyncedRevision(channel = 'default') {
    if (typeof window === 'undefined' || !window.localStorage) return 0;
    try {
        const raw = window.localStorage.getItem(STORAGE_KEYS.API_SYNC_LAST_REVISION);
        if (!raw) return 0;
        const parsed = JSON.parse(raw);
        return Number(parsed?.[channel]) || 0;
    } catch {
        return 0;
    }
}

export function setLastSyncedRevision(channel = 'default', revision = 0) {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
        const raw = window.localStorage.getItem(STORAGE_KEYS.API_SYNC_LAST_REVISION);
        const map = raw ? JSON.parse(raw) : {};
        const rev = Number(revision) || 0;
        const next = { ...(map && typeof map === 'object' ? map : {}), [channel]: rev };
        window.localStorage.setItem(STORAGE_KEYS.API_SYNC_LAST_REVISION, JSON.stringify(next));
        if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
            window.dispatchEvent(new CustomEvent('treklite:sync-revision-updated', {
                detail: { channel, revision: rev },
            }));
        }
    } catch {
        // ignore storage errors
    }
}

function buildAuthHeaders(apiToken, { allowCookieAuth = false } = {}) {
    const cleanToken = String(apiToken || '').trim();
    if (!cleanToken) {
        if (allowCookieAuth) {
            return { 'Content-Type': 'application/json' };
        }
        throw new Error('請先設定 API Secret Token');
    }
    return {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${cleanToken}`,
        'X-API-Key': cleanToken,
    };
}

/**
 * 從雲端 API 通道拉取最新寫入的資料
 * @param {Object} params
 * @param {string} [params.endpointUrl]
 * @param {string} [params.apiToken]
 * @param {string} [params.channel='default']
 * @param {number} [params.sinceRevision=-1] 若傳入 >=0，僅在雲端版本大於 sinceRevision 時回傳 data
 */
export async function pullFromIngestApi({
    endpointUrl = DEFAULT_WORKER_BASE,
    apiToken = '',
    channel = 'default',
    sinceRevision = -1,
    allowCookieAuth = true,
}) {
    if (isEffectivelyOffline()) {
        return { success: true, channel, hasUpdate: false, offlineSkipped: true };
    }
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    const headers = buildAuthHeaders(apiToken, { allowCookieAuth });
    const params = new URLSearchParams({
        channel: String(channel || 'default').trim() || 'default',
    });
    if (sinceRevision >= 0) {
        params.set('sinceRevision', String(sinceRevision));
    }

    const res = await apiFetchWithRetry(`${base}/api/v1/ingest?${params.toString()}`, {
        method: 'GET',
        credentials: 'include',
        headers,
    }, apiToken, base);

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        const err = new Error(data.error || `API 讀取失敗 (HTTP ${res.status})`);
        err.status = res.status;
        throw err;
    }
    return data;
}

/**
 * 將行程或單筆項目寫入雲端 API 通道
 * @param {Object} params
 * @param {string} [params.endpointUrl]
 * @param {string} params.apiToken
 * @param {string} [params.channel='default']
 * @param {Object} params.payload
 * @param {'merge' | 'replace'} [params.mode='merge']
 */
export async function pushToIngestApi({
    endpointUrl = DEFAULT_WORKER_BASE,
    apiToken = '',
    channel = 'default',
    payload,
    mode = 'merge',
    baseRevision,
    idempotencyKey,
    forceOverwrite = false,
    allowCookieAuth = true,
}) {
    const resolvedBase = baseRevision !== undefined ? Number(baseRevision) : getLastSyncedRevision(channel);
    if (isEffectivelyOffline()) {
        const entry = await enqueueOfflineWrite({
            channel,
            mode,
            payload,
            baseRevision: resolvedBase,
            label: `離線寫入 (${channel})`,
        });
        return { success: true, channel, mode, queuedOffline: true, outboxId: entry.id, idempotencyKey: entry.idempotencyKey };
    }
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    const headers = buildAuthHeaders(apiToken, { allowCookieAuth });
    // F-01 修復：線上推送同樣啟用 If-Match 樂觀鎖與 X-Idempotency-Key 冪等防重，杜絕併發靜默覆寫
    if (!forceOverwrite && Number.isFinite(resolvedBase) && resolvedBase > 0) {
        headers['If-Match'] = String(resolvedBase);
    }
    headers['X-Idempotency-Key'] = idempotencyKey || `push_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

    const params = new URLSearchParams({
        channel: String(channel || 'default').trim() || 'default',
        mode: mode === 'replace' ? 'replace' : 'merge',
    });

    const res = await apiFetchWithRetry(`${base}/api/v1/ingest?${params.toString()}`, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify(payload),
    }, apiToken, base);

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        const err = new Error(data.error || `API 寫入失敗 (HTTP ${res.status})`);
        err.status = res.status;
        if (res.status === 409) {
            err.conflict = true;
            err.serverRevision = data.currentRevision;
        }
        throw err;
    }
    return data;
}

/**
 * 查詢所有已簽發的子金鑰清單（需使用 Master Admin Token）
 */
export async function listSubKeys({
    endpointUrl = DEFAULT_WORKER_BASE,
    apiToken,
}) {
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    const headers = buildAuthHeaders(apiToken);

    const res = await fetch(`${base}/api/v1/keys`, {
        method: 'GET',
        headers,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(data.error || `查詢子金鑰失敗 (HTTP ${res.status})`);
    }
    return data.keys || [];
}

/**
 * 查詢目前認證憑證有權限存取之雲端同步頻道（支援 ?meta=true 輕量旅程摘要與 Cookie/JWT/Sub-Key）
 */
export async function listRemoteChannels({
    endpointUrl = DEFAULT_WORKER_BASE,
    apiToken = '',
    withMeta = true,
    fallbackToCookieOn401 = false,
    fallbackToken = '',
} = {}) {
    if (isEffectivelyOffline()) {
        return { channels: [], items: [], offline: true };
    }
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    if (!base) return { channels: [], items: [] };
    const url = `${base}/api/v1/channels${withMeta ? '?meta=true' : ''}`;

    const doFetch = async (tokenStr) => {
        const headers = tokenStr ? buildAuthHeaders(tokenStr) : {};
        const r = await fetch(url, {
            method: 'GET',
            credentials: 'include',
            headers,
        });
        const d = await r.json().catch(() => ({}));
        return { res: r, data: d };
    };

    let { res, data } = await doFetch(apiToken);
    if (res.status === 401 && apiToken && fallbackToCookieOn401) {
        const retryToken = fallbackToken && fallbackToken !== apiToken ? fallbackToken : '';
        ({ res, data } = await doFetch(retryToken));
    }
    if (!res.ok) {
        const err = new Error(data.error || `讀取雲端旅程清單失敗 (HTTP ${res.status})`);
        err.status = res.status;
        throw err;
    }
    const channels = Array.isArray(data.channels) ? data.channels : [];
    const items = Array.isArray(data.items)
        ? data.items
        : channels.map((ch) => ({ channel: ch, title: '', startDate: '', endDate: '', revision: 0, updatedAt: null }));
    return {
        storageEngine: data.storageEngine || 'd1-hybrid',
        authRole: data.authRole || null,
        channels,
        items,
    };
}

/**
 * 簽發一組新的子金鑰（需使用 Master Admin Token，明文 token 僅回傳一次）
 */
export async function createSubKey({
    endpointUrl = DEFAULT_WORKER_BASE,
    apiToken,
    label,
    permissions = ['read', 'write'],
    allowedChannels = ['*'],
    expiresInDays = 0,
}) {
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    const headers = buildAuthHeaders(apiToken);

    const res = await fetch(`${base}/api/v1/keys`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
            label,
            permissions,
            allowedChannels,
            expiresInDays: Number(expiresInDays) || 0,
        }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(data.error || `簽發子金鑰失敗 (HTTP ${res.status})`);
    }
    return data.key;
}

/**
 * 撤銷（刪除）指定子金鑰（需使用 Master Admin Token）
 */
export async function revokeSubKey({
    endpointUrl = DEFAULT_WORKER_BASE,
    apiToken,
    keyId,
}) {
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    const headers = buildAuthHeaders(apiToken);
    const params = new URLSearchParams({ id: String(keyId || '').trim() });

    const res = await fetch(`${base}/api/v1/keys?${params.toString()}`, {
        method: 'DELETE',
        headers,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(data.error || `撤銷子金鑰失敗 (HTTP ${res.status})`);
    }
    return data;
}

/**
 * 檢驗目前憑證（Master Token 或子金鑰）的角色、權限、允許通道與到期日 (GET /api/v1/whoami)
 */
export async function checkApiWhoAmI({
    endpointUrl = DEFAULT_WORKER_BASE,
    apiToken,
}) {
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    const headers = buildAuthHeaders(apiToken);
    const res = await fetch(`${base}/api/v1/whoami`, { method: 'GET', headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(data.error || `驗證失敗 (HTTP ${res.status})`);
    }
    return data;
}

/**
 * 局部更新雲端單筆項目 (PATCH /api/v1/ingest)
 */
export async function patchIngestItem({
    endpointUrl = DEFAULT_WORKER_BASE,
    apiToken,
    channel = 'default',
    payload,
    dryRun = false,
}) {
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    const headers = buildAuthHeaders(apiToken);
    const params = new URLSearchParams({
        channel: String(channel || 'default').trim() || 'default',
    });
    if (dryRun) params.set('dryRun', 'true');
    const res = await fetch(`${base}/api/v1/ingest?${params.toString()}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(data.error || `局部更新失敗 (HTTP ${res.status})`);
    }
    return data;
}

/**
 * 單筆 Tombstone 刪除雲端指定項目 (DELETE /api/v1/ingest?type=&id=)
 */
export async function deleteIngestItem({
    endpointUrl = DEFAULT_WORKER_BASE,
    apiToken,
    channel = 'default',
    type,
    id,
}) {
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    const headers = buildAuthHeaders(apiToken);
    const params = new URLSearchParams({
        channel: String(channel || 'default').trim() || 'default',
        type: String(type || '').trim(),
        id: String(id || '').trim(),
    });
    const res = await fetch(`${base}/api/v1/ingest?${params.toString()}`, {
        method: 'DELETE',
        headers,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(data.error || `單筆刪除失敗 (HTTP ${res.status})`);
    }
    return data;
}

/**
 * 產生分類式 cURL 範例（涵蓋快速寫入、PATCH/單筆刪除、篩選匯出、診斷與 OpenAPI）
 */
export function buildCategorizedCurlExamples({
    endpointUrl = DEFAULT_WORKER_BASE,
    apiToken = '<YOUR_API_SECRET_TOKEN>',
    channel = 'default',
} = {}) {
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    const tokenDisplay = String(apiToken || '').trim() || '<YOUR_API_SECRET_TOKEN>';
    const ch = String(channel || 'default').trim() || 'default';

    return {
        quick_write: `# 1. 單筆追加活動／景點（附 X-Idempotency-Key 防止重試重複寫入）
curl -X POST "${base}/api/v1/ingest?channel=${ch}&mode=merge" \\
  -H "Authorization: Bearer ${tokenDisplay}" \\
  -H "X-Idempotency-Key: act-20261225-dinner-01" \\
  -H "Content-Type: application/json" \\
  -d '{
    "activity": {
      "id": "act-2026-1225-dinner",
      "title": "六本木燒肉晚餐",
      "startDate": "2026-12-25",
      "time": "19:30",
      "lat": 35.6627,
      "lng": 139.7314
    }
  }'

# 2. 追加一筆消費或旅伴共筆投票
curl -X POST "${base}/api/v1/ingest?channel=${ch}&mode=merge" \\
  -H "Authorization: Bearer ${tokenDisplay}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "expense": { "id": "exp-ramen", "title": "一蘭拉麵", "amount": 1480, "currency": "JPY", "date": "2026-12-25" }
  }'`,

        patch_delete: `# 1. 局部更新 (PATCH)：將待辦標記為已完成（不覆蓋其他欄位）
curl -X PATCH "${base}/api/v1/ingest?channel=${ch}" \\
  -H "Authorization: Bearer ${tokenDisplay}" \\
  -H "Content-Type: application/json" \\
  -d '{ "todo": { "id": "todo-jr-pass", "isDone": true } }'

# 2. 寫入試跑驗證 (?dryRun=true，零雲端寫入消耗)
curl -X POST "${base}/api/v1/ingest?channel=${ch}&dryRun=true" \\
  -H "Authorization: Bearer ${tokenDisplay}" \\
  -H "Content-Type: application/json" \\
  -d '{ "activity": { "id": "test-1", "title": "測試驗證" } }'

# 3. 單筆刪除 (Tombstone，需 delete 權限，不會清空整個通道)
curl -X DELETE "${base}/api/v1/ingest?channel=${ch}&type=activities&id=act-2026-1225-dinner" \\
  -H "Authorization: Bearer ${tokenDisplay}"`,

        query_export: `# 1. 僅讀取通道摘要筆數（省流量 / 省 AI Agent Token）
curl -X GET "${base}/api/v1/ingest?channel=${ch}&summaryOnly=true" \\
  -H "Authorization: Bearer ${tokenDisplay}"

# 2. 依類型與日期篩選讀取 (回傳標記 filtered: true)
curl -X GET "${base}/api/v1/ingest?channel=${ch}&type=activities,expenses&date=2026-12-25" \\
  -H "Authorization: Bearer ${tokenDisplay}"

# 3. 一行直接匯出標準行事曆 (.ics)、航跡 (.gpx) 或費用報表 (.csv)
curl -fsSL -H "Authorization: Bearer ${tokenDisplay}" "${base}/api/v1/export?channel=${ch}&format=ics" -o trip.ics
curl -fsSL -H "Authorization: Bearer ${tokenDisplay}" "${base}/api/v1/export?channel=${ch}&format=csv" -o expenses.csv
curl -fsSL -H "Authorization: Bearer ${tokenDisplay}" "${base}/api/v1/export?channel=${ch}&format=gpx" -o route.gpx`,

        admin_diag: `# 1. 公開健康檢查 (零認證) & OpenAPI 3.1 規格 (可匯入 Postman / n8n / AI Agent)
curl -s "${base}/api/v1/health"
curl -s "${base}/api/v1/openapi.json"

# 2. 檢驗目前 Token / 子金鑰身份、權限與到期日
curl -X GET "${base}/api/v1/whoami" \\
  -H "Authorization: Bearer ${tokenDisplay}"

# 3. 列出所有活躍同步通道 (僅 Master Token) & 手動壓縮 Inbox
curl -X GET "${base}/api/v1/channels" -H "Authorization: Bearer <MASTER_TOKEN>"
curl -X POST "${base}/api/v1/ingest/compact?channel=${ch}" -H "Authorization: Bearer ${tokenDisplay}"`,
    };
}

/**
 * 產生可直接給外部腳本 / iOS 捷徑 / AI Agent 使用的 curl 範例
 */
export function buildIngestCurlExamples({
    endpointUrl = DEFAULT_WORKER_BASE,
    apiToken = '<YOUR_API_SECRET_TOKEN>',
    channel = 'default',
} = {}) {
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    const tokenDisplay = String(apiToken || '').trim() || '<YOUR_API_SECRET_TOKEN>';
    const ch = String(channel || 'default').trim() || 'default';

    return `# 1. 單筆追加活動／景點 (mode=merge，自動併入既有雲端資料並同步至每日排程)
curl -X POST "${base}/api/v1/ingest?channel=${ch}&mode=merge" \\
  -H "Authorization: Bearer ${tokenDisplay}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "activity": {
      "id": "act-2026-1225-dinner",
      "title": "六本木燒肉晚餐",
      "category": "dining",
      "startDate": "2026-12-25",
      "time": "19:30",
      "location": "六本木",
      "currency": "JPY",
      "exchangeRate": 0.22,
      "price": 8000,
      "priceTWD": 1760,
      "lat": 35.6627,
      "lng": 139.7314,
      "notes": "已預約 19:30 雙人位"
    }
  }'

# 2. 整包行程 JSON 覆寫寫入 (mode=replace，直接上傳完整 backup.json)
curl -X POST "${base}/api/v1/ingest?channel=${ch}&mode=replace" \\
  -H "X-API-Key: ${tokenDisplay}" \\
  -H "Content-Type: application/json" \\
  -d @trip-backup.json

# 3. 讀取目前雲端通道資料
curl -X GET "${base}/api/v1/ingest?channel=${ch}" \\
  -H "Authorization: Bearer ${tokenDisplay}"`;
}

/**
 * 上傳媒體或憑證至 Cloudflare R2 (/api/v1/media)，回傳 24 小時 HMAC 簽名 URL
 */
export async function uploadMediaToR2({
    endpointUrl,
    apiToken = '',
    channel = 'default',
    file,
}) {
    if (isEffectivelyOffline()) {
        throw new Error('離線模式無法上傳至 R2');
    }
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    if (!base) throw new Error('尚未設定 Worker 端點網址');
    const cleanChannel = String(channel || 'default').trim() || 'default';
    const form = new FormData();
    form.append('file', file);

    // FormData 不可手動設定 Content-Type，交由瀏覽器自動帶入 multipart boundary
    const authHeaders = buildAuthHeaders(apiToken, { allowCookieAuth: true });
    delete authHeaders['Content-Type'];

    const res = await apiFetchWithRetry(`${base}/api/v1/media?channel=${encodeURIComponent(cleanChannel)}`, {
        method: 'POST',
        credentials: 'include',
        headers: authHeaders,
        body: form,
    }, apiToken, base);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(data?.error || `R2 上傳失敗 (${res.status})`);
    }
    return data;
}

/**
 * 列出行程頻道內的 Cloudflare R2 附件檔案（含 24h 簽名下載網址）
 */
export async function listMediaFromR2({
    endpointUrl = DEFAULT_WORKER_BASE,
    apiToken = '',
    channel = 'default',
} = {}) {
    if (isEffectivelyOffline()) {
        return { success: true, items: [], offline: true };
    }
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    if (!base) return { success: true, items: [] };
    const cleanChannel = String(channel || 'default').trim() || 'default';
    const headers = buildAuthHeaders(apiToken, { allowCookieAuth: true });
    const res = await apiFetchWithRetry(`${base}/api/v1/media?channel=${encodeURIComponent(cleanChannel)}`, {
        method: 'GET',
        credentials: 'include',
        headers,
    }, apiToken, base);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        const err = new Error(data?.error || `讀取 R2 附件清單失敗 (${res.status})`);
        err.status = res.status;
        throw err;
    }
    return { success: true, items: Array.isArray(data.items) ? data.items : [] };
}

/**
 * 刪除 Cloudflare R2 媒體附件 (`DELETE /api/v1/media/:id`)
 */
export async function deleteMediaFromR2({
    endpointUrl = DEFAULT_WORKER_BASE,
    apiToken = '',
    mediaId,
}) {
    if (isEffectivelyOffline() || !mediaId) return { success: false };
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    if (!base) return { success: false };
    const headers = buildAuthHeaders(apiToken, { allowCookieAuth: true });
    const res = await apiFetchWithRetry(`${base}/api/v1/media/${encodeURIComponent(String(mediaId).trim())}`, {
        method: 'DELETE',
        credentials: 'include',
        headers,
    }, apiToken, base);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(data?.error || `刪除 R2 附件失敗 (${res.status})`);
    }
    return data;
}

/**
 * T3-2：批次續簽 R2 24h 簽名 URL (/api/v1/media/sign-batch)，防止旅途日誌照片 24h 後破圖
 */
export async function signMediaBatch({
    endpointUrl = DEFAULT_WORKER_BASE,
    apiToken = '',
    ids = [],
}) {
    if (isEffectivelyOffline() || !Array.isArray(ids) || ids.length === 0) {
        return { urls: {} };
    }
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    if (!base) return { urls: {} };
    const res = await apiFetchWithRetry(`${base}/api/v1/media/sign-batch`, {
        method: 'POST',
        credentials: 'include',
        headers: {
            'Content-Type': 'application/json',
            ...buildAuthHeaders(apiToken, { allowCookieAuth: true }),
        },
        body: JSON.stringify({ ids }),
    }, apiToken, base);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { urls: {} };
    return data;
}

/**
 * 透過 Cloudflare Workers AI 免費辨識收據圖片 (/api/v1/ai/parse-receipt，免填 Gemini/OpenAI Key)
 */
export async function parseReceiptWithWorkersAI({
    endpointUrl,
    apiToken,
    channel = 'default',
    imageBase64,
}) {
    if (isEffectivelyOffline()) {
        throw new Error('離線模式無法呼叫 Workers AI');
    }
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    if (!base) throw new Error('尚未設定 Worker API 端點網址');
    const cleanChannel = String(channel || 'default').trim() || 'default';

    const res = await fetch(`${base}/api/v1/ai/parse-receipt?channel=${encodeURIComponent(cleanChannel)}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...buildAuthHeaders(apiToken),
        },
        body: JSON.stringify({ imageBase64 }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(data?.error || `Workers AI 辨識失敗 (${res.status})`);
    }
    return data;
}

/**
 * 透過 Cloudflare Workers AI 結構化解析機票 / 飯店 / 活動文字 (/api/v1/ai/parse-booking)
 */
export async function parseBookingWithWorkersAI({
    endpointUrl,
    apiToken = '',
    channel = 'default',
    text,
    timeoutMs = 12000,
}) {
    if (isEffectivelyOffline()) {
        throw new Error('離線模式無法呼叫 Workers AI');
    }
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    if (!base) throw new Error('尚未設定 Worker API 端點網址');
    const cleanChannel = String(channel || 'default').trim() || 'default';
    const cleanText = String(text || '').trim();
    if (!cleanText) throw new Error('文字內容不可為空');

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
        const res = await fetch(`${base}/api/v1/ai/parse-booking?channel=${encodeURIComponent(cleanChannel)}`, {
            method: 'POST',
            credentials: 'include',
            signal: controller?.signal,
            headers: {
                'Content-Type': 'application/json',
                ...(apiToken ? buildAuthHeaders(apiToken) : {}),
            },
            body: JSON.stringify({ text: cleanText.slice(0, 24000) }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            throw new Error(data?.error || `Workers AI 憑證解析失敗 (${res.status})`);
        }
        return data;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

/**
 * Phase CF-4：申請 60 秒一次性 WebSocket 連線票券 (POST /api/v1/realtime/ticket)
 */
export async function requestRealtimeTicket({
    endpointUrl = DEFAULT_WORKER_BASE,
    apiToken = '',
    channel = 'default',
}) {
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    if (!base) throw new Error('尚未設定 Worker 端點網址');
    const cleanChannel = String(channel || 'default').trim() || 'default';
    const res = await apiFetchWithRetry(`${base}/api/v1/realtime/ticket?channel=${encodeURIComponent(cleanChannel)}`, {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders(apiToken, { allowCookieAuth: true }),
    }, apiToken, base);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        const err = new Error(data?.error || `取得即時連線票券失敗 (${res.status})`);
        err.status = res.status;
        throw err;
    }
    return data;
}

/**
 * Phase CF-4：建立 Durable Objects Hibernatable WebSocket 即時同步連線
 * - 先透過 Bearer Token 或 First-Party Cookie 換取一次性 Ticket，再以 wss:// 連線（不在 URL 暴露長效密鑰）
 * - 具備心跳保活、斷線指數退避重連，以及遇 401/503 自動停止機制
 */
/**
 * Phase 2/3：項目列級細粒度增量拉取 (GET /api/v1/trips/:channel/ops?sinceRevision=...)
 */
export async function pullTripOps({
    endpointUrl = DEFAULT_WORKER_BASE,
    apiToken = '',
    channel = 'default',
    sinceRevision = 0,
    type = null,
}) {
    if (isEffectivelyOffline()) throw new Error('目前為離線模式，無法拉取雲端項目變更');
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    const ch = encodeURIComponent(channel || 'default');
    const qs = new URLSearchParams({ sinceRevision: String(Math.max(0, Number(sinceRevision) || 0)) });
    if (type) qs.set('type', type);
    const headers = {};
    if (apiToken && apiToken.trim()) headers.Authorization = `Bearer ${apiToken.trim()}`;
    const res = await apiFetchWithRetry(`${base}/api/v1/trips/${ch}/ops?${qs.toString()}`, {
        method: 'GET',
        credentials: 'include',
        headers,
    }, apiToken, base);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `項目拉取失敗 (HTTP ${res.status})`);
    return data;
}

/**
 * Phase 2/3：項目列級細粒度寫入 (PATCH /api/v1/trips/:channel/ops)
 */
export async function patchTripOps({
    endpointUrl = DEFAULT_WORKER_BASE,
    apiToken = '',
    channel = 'default',
    ops = [],
}) {
    if (!Array.isArray(ops) || ops.length === 0) return { success: true, appliedCount: 0 };
    if (isEffectivelyOffline()) return { queuedOffline: true, appliedCount: 0 };
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    const ch = encodeURIComponent(channel || 'default');
    const headers = { 'Content-Type': 'application/json' };
    if (apiToken && apiToken.trim()) headers.Authorization = `Bearer ${apiToken.trim()}`;
    const res = await apiFetchWithRetry(`${base}/api/v1/trips/${ch}/ops`, {
        method: 'PATCH',
        credentials: 'include',
        headers,
        body: JSON.stringify({ ops }),
    }, apiToken, base);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        const err = new Error(data.error || `項目同步失敗 (HTTP ${res.status})`);
        err.status = res.status;
        err.conflict = data.conflict || null;
        throw err;
    }
    return data;
}

export function connectTripRealtime({
    endpointUrl = DEFAULT_WORKER_BASE,
    apiToken,
    channel = 'default',
    onPresence,
    onRevisionBumped,
    onOpApplied,
    onMemberRevoked,
    onStatusChange,
}) {
    let closed = false;
    let ws = null;
    let pingTimer = null;
    let reconnectTimer = null;
    let retryCount = 0;
    const MAX_RETRIES = 6;

    const cleanupSocket = () => {
        if (pingTimer) {
            clearInterval(pingTimer);
            pingTimer = null;
        }
        if (ws) {
            try {
                ws.onopen = null;
                ws.onmessage = null;
                ws.onclose = null;
                ws.onerror = null;
                if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
                    ws.close(1000, 'client_disconnect');
                }
            } catch {
                // ignore
            }
            ws = null;
        }
    };

    const scheduleReconnect = () => {
        if (closed || retryCount >= MAX_RETRIES) return;
        const delayMs = Math.min(30000, 1500 * Math.pow(2, retryCount));
        retryCount += 1;
        reconnectTimer = setTimeout(() => {
            if (!closed) connect();
        }, delayMs);
    };

    const connect = async () => {
        if (closed || typeof WebSocket === 'undefined' || isEffectivelyOffline()) return;
        try {
            onStatusChange?.('connecting');
            const ticketResp = await requestRealtimeTicket({ endpointUrl, apiToken, channel });
            if (closed) return;

            const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
            const wsBase = base.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
            const wsUrl = `${wsBase}${ticketResp.wsPath || `/api/v1/realtime?ticket=${encodeURIComponent(ticketResp.ticket)}`}`;

            ws = new WebSocket(wsUrl);
            ws.onopen = () => {
                retryCount = 0;
                onStatusChange?.('connected');
                pingTimer = setInterval(() => {
                    if (ws && ws.readyState === WebSocket.OPEN) {
                        try {
                            // 配合 TripRoomDO setWebSocketAutoResponse("ping", "pong")：Edge 零喚醒回應
                            ws.send('ping');
                        } catch {
                            // ignore
                        }
                    }
                }, 45000);
            };
            ws.onmessage = (event) => {
                if (event.data === 'pong') return;
                try {
                    const msg = JSON.parse(event.data);
                    if (msg?.type === 'presence' && typeof msg.count === 'number') {
                        onPresence?.(msg.count, Array.isArray(msg.members) ? msg.members : []);
                    } else if (msg?.type === 'op_applied') {
                        onOpApplied?.(msg);
                    } else if (msg?.type === 'revision_bumped') {
                        onRevisionBumped?.(msg);
                    } else if (msg?.type === 'member_revoked') {
                        closed = true;
                        onMemberRevoked?.(msg);
                        cleanupSocket();
                    }
                } catch {
                    // ignore non-JSON frame
                }
            };
            ws.onclose = (ev) => {
                cleanupSocket();
                onStatusChange?.('disconnected');
                onPresence?.(0, []);
                if (ev?.code === 4003) {
                    closed = true;
                    onMemberRevoked?.({ type: 'member_revoked', channel });
                    return;
                }
                if (ev?.code === 4004) {
                    // 權限降級（editor -> viewer）：重連取得唯讀票券，絕不清除本機行程
                    scheduleReconnect();
                    return;
                }
                scheduleReconnect();
            };
            ws.onerror = () => {
                // onclose will handle cleanup and backoff
            };
        } catch (err) {
            onStatusChange?.('disconnected');
            // 401/403/503 代表未授權或未綁定 Durable Objects，停止無效重連
            if (err?.status === 401 || err?.status === 403 || err?.status === 503) {
                closed = true;
                return;
            }
            scheduleReconnect();
        }
    };

    connect();

    return () => {
        closed = true;
        if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
        cleanupSocket();
        onStatusChange?.('disconnected');
    };
}

/**
 * v4.0 Phase 3：建立或撤銷唯讀即時觀看連結 (`POST /api/v1/trips/:channel/live-share`)
 */
export async function createLiveShareLink({
    endpointUrl = DEFAULT_WORKER_BASE,
    apiToken = '',
    channel = 'default',
    enabled = true,
    includeCosts = false,
}) {
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    if (!base) throw new Error('尚未設定 Worker 端點網址');
    const ch = encodeURIComponent(String(channel || 'default').trim() || 'default');
    const headers = { 'Content-Type': 'application/json' };
    if (apiToken && apiToken.trim()) headers.Authorization = `Bearer ${apiToken.trim()}`;
    const res = await apiFetchWithRetry(`${base}/api/v1/trips/${ch}/live-share`, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({ enabled, includeCosts: Boolean(includeCosts) }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `建立即時觀看連結失敗 (HTTP ${res.status})`);
    return data;
}

/**
 * v4.0 Phase 3：唯讀即時觀看者拉取最新項目 (`GET /api/v1/trips/:channel/live-ops?token=...`)
 */
export async function fetchLiveTripOps({
    endpointUrl = DEFAULT_WORKER_BASE,
    channel = 'default',
    token,
    sinceRevision = 0,
}) {
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    if (!base || !token) throw new Error('缺少即時觀看參數');
    const ch = encodeURIComponent(String(channel || 'default').trim() || 'default');
    const qs = new URLSearchParams({
        token: String(token).trim(),
        sinceRevision: String(Math.max(0, Number(sinceRevision) || 0)),
    });
    const res = await fetch(`${base}/api/v1/trips/${ch}/live-ops?${qs.toString()}`, { method: 'GET' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `讀取即時行程失敗 (HTTP ${res.status})`);
    return data;
}

/**
 * v4.0 Phase 3：唯讀觀看者 WebSocket 連線 (`GET /api/v1/realtime/viewer-ticket?channel=&token=`)
 */
export function connectLiveViewerRealtime({
    endpointUrl = DEFAULT_WORKER_BASE,
    channel = 'default',
    token,
    onUpdate,
    onPresence,
    onStatusChange,
}) {
    const base = String(endpointUrl || DEFAULT_WORKER_BASE).replace(/\/+$/, '');
    if (!base || !token || typeof WebSocket === 'undefined') return () => {};
    const cleanChannel = String(channel || 'default').trim() || 'default';
    let ws = null;
    let closed = false;
    let heartbeatTimer = null;
    let reconnectTimer = null;
    let backoffMs = 2000;

    const cleanup = () => {
        if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
        if (ws) {
            try { ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null; ws.close(); } catch { /* noop */ }
            ws = null;
        }
    };

    const connect = async () => {
        if (closed || isEffectivelyOffline()) return;
        try {
            const qs = new URLSearchParams({ channel: cleanChannel, token: String(token).trim() });
            const res = await fetch(`${base}/api/v1/realtime/viewer-ticket?${qs.toString()}`);
            const ticketData = await res.json().catch(() => ({}));
            if (!res.ok || !ticketData?.ticket || closed) {
                if (res.status === 401 || res.status === 403 || res.status === 503) closed = true;
                return;
            }
            const wsBase = base.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
            ws = new WebSocket(`${wsBase}/api/v1/realtime?ticket=${encodeURIComponent(ticketData.ticket)}`);
            ws.onopen = () => {
                backoffMs = 2000;
                onStatusChange?.('connected');
                heartbeatTimer = setInterval(() => {
                    if (ws && ws.readyState === WebSocket.OPEN) ws.send('ping');
                }, 45000);
            };
            ws.onmessage = (event) => {
                if (event.data === 'pong') return;
                try {
                    const msg = JSON.parse(event.data);
                    if (msg?.type === 'presence' && typeof msg.count === 'number') {
                        onPresence?.(msg.count);
                    } else if (msg?.type === 'op_applied' || msg?.type === 'revision_bumped') {
                        onUpdate?.(msg);
                    }
                } catch { /* ignore */ }
            };
            ws.onclose = () => {
                cleanup();
                onStatusChange?.('disconnected');
                if (!closed) {
                    const delay = backoffMs;
                    backoffMs = Math.min(30000, backoffMs * 2);
                    reconnectTimer = setTimeout(connect, delay);
                }
            };
        } catch {
            if (!closed) {
                const delay = backoffMs;
                backoffMs = Math.min(30000, backoffMs * 2);
                reconnectTimer = setTimeout(connect, delay);
            }
        }
    };

    connect();
    return () => {
        closed = true;
        if (reconnectTimer) clearTimeout(reconnectTimer);
        cleanup();
    };
}
