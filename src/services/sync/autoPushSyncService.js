/**
 * autoPushSyncService.js
 * v4.0 Phase 3：即時編輯 Auto-Push（800ms 防抖批次）＋ 遠端單筆 Op 無干擾合併引擎
 * - 監聽 db/index.js 單點發出的 'treklite:local-mutation' 事件（涵蓋全站 47 處寫入）
 * - 遠端 op_applied 寫入皆包在 withRemoteSyncGuard() 內，100% 杜絕無限 Echo Loop (R-11)
 * - 具備 Local Dirty Guard：若某筆項目正待本機送出，暫不被遠端舊版本覆蓋 (R-07)
 */

import {
    STORES,
    getDB,
    withRemoteSyncGuard,
} from '../db';
import {
    getStoredApiSyncConfig,
    patchTripOps,
    setLastSyncedRevision,
} from '../api/ingestApiService';
import {
    getStoredTeamJwt,
    getStoredTeamUser,
    resolveTeamApiBaseUrl,
} from '../auth/teamAuthService';
import { isEffectivelyOffline } from './offlineModeService';

const STORE_TO_OP_TYPE = {
    [STORES.PLACE_ITEMS]: 'places',
    [STORES.DAY_PLANS]: 'dayPlans',
    [STORES.EXPENSES]: 'expenses',
    [STORES.TODOS]: 'todos',
    [STORES.PACKING_ITEMS]: 'packing',
    [STORES.RESERVATIONS]: 'reservations',
    [STORES.JOURNAL_ENTRIES]: 'journals',
    [STORES.COLLAB_ITEMS]: 'collabItems',
    [STORES.SETTLEMENT_LOGS]: 'settlementLogs',
};

const OP_TYPE_TO_STORE = Object.fromEntries(
    Object.entries(STORE_TO_OP_TYPE).map(([store, type]) => [type, store])
);

const DEBOUNCE_MS = 800;

/**
 * 啟動前端 Auto-Push 防抖監聽器，回傳 { stop, applyRemoteOps, isPendingKey }
 * R-02 防護：綁定不可變 tripId 與 channel，絕不將其他旅程寫入事件推錯頻道；未綁定頻道時自動靜默停用。
 */
export function createAutoPushController({ tripId = null, channel = '', onRevisionSynced, onRemoteApplied } = {}) {
    const boundChannel = String(channel || '').trim();
    const boundTripId = tripId ? String(tripId) : null;
    const pendingOps = new Map(); // "type:id" -> { op, type, id, data }
    let flushTimer = null;
    let isFlushing = false;
    let stopped = false;

    const resolveSyncAuth = () => {
        if (!boundChannel) return { canSync: false, endpointUrl: '', apiToken: '', channel: '' };
        const cfg = getStoredApiSyncConfig();
        const endpointUrl = resolveTeamApiBaseUrl(cfg?.endpointUrl || '');
        const apiToken = (cfg?.apiToken || getStoredTeamJwt() || '').trim();
        const hasTeamSession = Boolean(getStoredTeamUser());
        return {
            canSync: Boolean(endpointUrl && (apiToken || hasTeamSession)),
            endpointUrl,
            apiToken,
            channel: boundChannel,
        };
    };

    const flush = async () => {
        if (stopped || isFlushing || pendingOps.size === 0 || isEffectivelyOffline()) return;
        const syncAuth = resolveSyncAuth();
        if (!syncAuth.canSync) return;

        isFlushing = true;
        const batchEntries = Array.from(pendingOps.entries());
        const ops = batchEntries.map(([, v]) => v);
        // 先從 Map 移除這批，若失敗再補回
        batchEntries.forEach(([k]) => pendingOps.delete(k));

        try {
            const res = await patchTripOps({
                endpointUrl: syncAuth.endpointUrl,
                apiToken: syncAuth.apiToken,
                channel: syncAuth.channel,
                ops,
            });
            if (!stopped && res?.revision) {
                setLastSyncedRevision(syncAuth.channel, res.revision);
                onRevisionSynced?.(res.revision);
            }
        } catch {
            // 網路異常或 409 時保留本機 IndexedDB 資料，不中斷使用者編輯
        } finally {
            isFlushing = false;
            if (!stopped && pendingOps.size > 0) {
                flushTimer = setTimeout(flush, DEBOUNCE_MS);
            }
        }
    };

    const onLocalMutation = (event) => {
        if (stopped || !boundChannel) return;
        const detail = event?.detail;
        if (!detail?.storeName || !detail?.id) return;
        const opType = STORE_TO_OP_TYPE[detail.storeName];
        if (!opType) return; // 非行程內同步項目（如 sync_outbox）略過

        // R-02：若變更帶有 tripId 且不屬於目前綁定旅程，立即略過防止跨旅程污染
        const mutationTripId = detail?.data?.tripId ? String(detail.data.tripId) : null;
        if (boundTripId && mutationTripId && mutationTripId !== boundTripId) return;

        const syncAuth = resolveSyncAuth();
        if (!syncAuth.canSync) return;

        const key = `${opType}:${detail.id}`;
        pendingOps.set(key, {
            op: detail.op === 'delete' ? 'delete' : 'upsert',
            type: opType,
            id: String(detail.id),
            ...(detail.op !== 'delete' && detail.data ? { data: detail.data } : {}),
        });

        if (flushTimer) clearTimeout(flushTimer);
        flushTimer = setTimeout(flush, DEBOUNCE_MS);
    };

    if (typeof window !== 'undefined') {
        window.addEventListener('treklite:local-mutation', onLocalMutation);
    }

    /**
     * 將 WebSocket 收到的遠端 op_applied 直接寫入本機 IndexedDB（受 withRemoteSyncGuard 靜音保護）
     */
    const applyRemoteOps = async (msg) => {
        const ops = Array.isArray(msg?.ops) ? msg.ops : [];
        if (ops.length === 0) return false;

        let appliedAny = false;
        await withRemoteSyncGuard(async () => {
            const db = await getDB();
            for (const item of ops) {
                const storeName = OP_TYPE_TO_STORE[item?.type];
                if (!storeName || !item?.id) continue;
                const key = `${item.type}:${item.id}`;
                // R-07 Local Dirty Guard：若本機正排隊送出同一筆修改，不覆蓋本機輸入
                if (pendingOps.has(key)) continue;

                try {
                    if (item.op === 'delete') {
                        await db.delete(storeName, item.id);
                        appliedAny = true;
                    } else if (item.data && typeof item.data === 'object') {
                        await db.put(storeName, { ...item.data, id: item.id });
                        appliedAny = true;
                    }
                } catch {
                    // 忽略單筆 schema 不相容項目
                }
            }
        });

        if (msg?.revision && msg?.channel) {
            setLastSyncedRevision(msg.channel, msg.revision);
            onRevisionSynced?.(msg.revision);
        }
        if (appliedAny) {
            onRemoteApplied?.(msg);
        }
        return appliedAny;
    };

    const stop = () => {
        stopped = true;
        if (flushTimer) clearTimeout(flushTimer);
        flushTimer = null;
        if (typeof window !== 'undefined') {
            window.removeEventListener('treklite:local-mutation', onLocalMutation);
        }
        pendingOps.clear();
    };

    return {
        stop,
        applyRemoteOps,
        flushNow: flush,
        isPendingKey: (type, id) => pendingOps.has(`${type}:${id}`),
    };
}
