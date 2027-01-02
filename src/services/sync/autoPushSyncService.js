/**
 * autoPushSyncService.js
 * v0.5.0（F-04 / F-05 強化）：即時編輯 Auto-Push（800ms 防抖批次）＋ 單筆樂觀鎖 CAS 409 ＋ 離線 Outbox 降級補送
 * - 監聽 db/index.js 單點發出的 'treklite:local-mutation' 事件（含 STORES.TRIPS 旅程元資料與預算/周遊券）
 * - 遠端 op_applied 寫入皆包在 withRemoteSyncGuard() 內，100% 杜絕無限 Echo Loop (R-11)
 * - 具備 Local Dirty Guard、單筆 baseVersion CAS 衝突偵測（觸發 409 解決視窗）與斷網自動降級寫入 syncOutbox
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
import { enqueueOfflineWrite } from './offlineOutboxService';
import { parseValidCoordPair } from '../../utils/geoUtils';

export const STORE_TO_OP_TYPE = {
    [STORES.TRIPS]: 'trips',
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

const OP_TYPE_TO_STORE = {
    ...Object.fromEntries(Object.entries(STORE_TO_OP_TYPE).map(([store, type]) => [type, store])),
    journalEntries: STORES.JOURNAL_ENTRIES,
    packingItems: STORES.PACKING_ITEMS,
    days: STORES.DAY_PLANS,
};

const DEBOUNCE_MS = 800;

function opsToOutboxPayload(ops = []) {
    const payload = {};
    for (const item of ops) {
        if (item.op === 'delete' || !item.data) continue;
        // CR-P0-1：對齊 POST /api/v1/ingest mergeIngestPayload() 欄位鍵名，杜絕離線編輯 trips / dayPlans / packing / journals 被靜默忽略
        if (item.type === 'trips') {
            payload.trip = item.data;
            continue;
        }
        const ingestKey = item.type === 'dayPlans'
            ? 'days'
            : item.type === 'packing'
                ? 'packingItems'
                : item.type === 'journals'
                    ? 'journalEntries'
                    : item.type;
        if (!Array.isArray(payload[ingestKey])) payload[ingestKey] = [];
        payload[ingestKey].push(item.data);
    }
    return payload;
}

function extractDeleteOps(ops = []) {
    return ops
        .filter((item) => item?.op === 'delete' && item?.type && item?.id)
        .map((item) => ({ type: item.type, id: String(item.id) }));
}

/**
 * 啟動前端 Auto-Push 防抖監聽器，回傳 { stop, applyRemoteOps, isPendingKey, flushNow }
 * R-02 防護：綁定不可變 tripId 與 channel，絕不將其他旅程寫入事件推錯頻道；未綁定頻道時自動靜默停用。
 */
export function createAutoPushController({
    tripId = null,
    channel = '',
    onRevisionSynced,
    onRemoteApplied,
    onGlobalDataOps,
    onConflict,
    onOutboxQueued,
} = {}) {
    const boundChannel = String(channel || '').trim();
    const boundTripId = tripId ? String(tripId) : null;
    const pendingOps = new Map(); // "type:id" -> { op, type, id, baseVersion?, data? }
    const itemVersions = new Map(); // "type:id" -> number (雲端最新已知版本，用於 F-04 CAS)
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

    const stampRemoteVersions = async (appliedOps = []) => {
        if (!Array.isArray(appliedOps) || appliedOps.length === 0) return;
        await withRemoteSyncGuard(async () => {
            const db = await getDB();
            for (const opItem of appliedOps) {
                if (!opItem?.type || !opItem?.id || !Number.isFinite(Number(opItem.version))) continue;
                const key = `${opItem.type}:${opItem.id}`;
                const ver = Number(opItem.version);
                itemVersions.set(key, ver);
                const storeName = OP_TYPE_TO_STORE[opItem.type];
                if (!storeName || opItem.op === 'delete') continue;
                try {
                    const existing = await db.get(storeName, opItem.id);
                    if (existing && typeof existing === 'object') {
                        await db.put(storeName, { ...existing, _remoteVersion: ver });
                    }
                } catch {
                    // 忽略單筆更新失敗
                }
            }
        });
    };

    const flush = async () => {
        if (stopped || isFlushing || pendingOps.size === 0) return;
        const syncAuth = resolveSyncAuth();
        if (!syncAuth.canSync) return;

        const batchEntries = Array.from(pendingOps.entries());
        const ops = batchEntries.map(([, v]) => v);
        batchEntries.forEach(([k]) => pendingOps.delete(k));

        // 離線時改將變更寫入 syncOutbox 佇列，待恢復連線補送 (F-04，含 delete 刪除操作)
        if (isEffectivelyOffline()) {
            const outboxEntry = await enqueueOfflineWrite({
                channel: syncAuth.channel,
                mode: 'merge',
                payload: opsToOutboxPayload(ops),
                deleteOps: extractDeleteOps(ops),
                baseRevision: 0,
                label: `離線自動排隊 (${ops.length} 筆變更)`,
            });
            onOutboxQueued?.(ops.length, outboxEntry);
            return;
        }

        isFlushing = true;
        try {
            const CHUNK_SIZE = 80;
            let latestRes = null;
            for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
                const chunk = ops.slice(i, i + CHUNK_SIZE);
                const res = await patchTripOps({
                    endpointUrl: syncAuth.endpointUrl,
                    apiToken: syncAuth.apiToken,
                    channel: syncAuth.channel,
                    ops: chunk,
                });
                latestRes = res;
                if (!stopped && Array.isArray(res?.ops) && res.ops.length > 0) {
                    await stampRemoteVersions(res.ops);
                }
            }
            if (!stopped && latestRes?.revision) {
                setLastSyncedRevision(syncAuth.channel, latestRes.revision);
                onRevisionSynced?.(latestRes.revision);
            }
        } catch (err) {
            if (!stopped) {
                if (err?.status === 409) {
                    // F-04：單筆 CAS 409 衝突 → 寫入 Outbox 並強制開啟 ConflictResolutionModal
                    const remoteVer = Number(err.conflict?.currentVersion) || 0;
                    const remoteItemData = err.conflict?.currentData && typeof err.conflict.currentData === 'object'
                        ? { ...err.conflict.currentData, ...(remoteVer > 0 ? { _remoteVersion: remoteVer } : {}) }
                        : null;
                    if (err.conflict?.type && err.conflict?.id && remoteVer > 0) {
                        itemVersions.set(`${err.conflict.type}:${err.conflict.id}`, remoteVer);
                    }
                    const conflictDataKey = err.conflict?.type === 'trips' ? 'trip' : err.conflict?.type;
                    const conflictRemoteData = remoteItemData && conflictDataKey
                        ? (conflictDataKey === 'trip' ? { trip: remoteItemData } : { [conflictDataKey]: [remoteItemData] })
                        : {};
                    const outboxEntry = await enqueueOfflineWrite({
                        channel: syncAuth.channel,
                        mode: 'merge',
                        payload: opsToOutboxPayload(ops),
                        deleteOps: extractDeleteOps(ops),
                        baseRevision: Number(err.conflict?.expectedVersion) || 0,
                        label: `版本衝突 (${err.conflict?.type || 'item'}:${err.conflict?.id || ''})`,
                    });
                    const conflictPayload = {
                        item: outboxEntry,
                        remote: {
                            revision: remoteVer,
                            data: conflictRemoteData,
                            updatedAt: new Date().toISOString(),
                        },
                        rawConflict: err.conflict || null,
                    };
                    onOutboxQueued?.(ops.length, outboxEntry);
                    onConflict?.(conflictPayload);
                } else if (err?.status === 401 || err?.status === 403) {
                    // FE-P0-3：認證失效時保留變更於 syncOutbox 並廣播通知 UI 提示重新登入，絕不靜默丟棄
                    const outboxEntry = await enqueueOfflineWrite({
                        channel: syncAuth.channel,
                        mode: 'merge',
                        payload: opsToOutboxPayload(ops),
                        deleteOps: extractDeleteOps(ops),
                        baseRevision: 0,
                        label: `認證失效待重試 (${ops.length} 筆)`,
                    });
                    onOutboxQueued?.(ops.length, outboxEntry);
                    if (typeof window !== 'undefined') {
                        window.dispatchEvent(new CustomEvent('treklite:sync-auth-error', {
                            detail: { status: err.status, channel: syncAuth.channel, count: ops.length },
                        }));
                    }
                } else {
                    // F-04：網路異常或 5xx → 不再靜默吞錯，自動退回 syncOutbox 待恢復連線補送
                    const outboxEntry = await enqueueOfflineWrite({
                        channel: syncAuth.channel,
                        mode: 'merge',
                        payload: opsToOutboxPayload(ops),
                        deleteOps: extractDeleteOps(ops),
                        baseRevision: 0,
                        label: `網路異常待補送 (${ops.length} 筆)`,
                    });
                    onOutboxQueued?.(ops.length, outboxEntry);
                }
            }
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

        // R-02 + F-05：若為 STORES.TRIPS，僅同步當前綁定旅程本身；其他 store 驗證 tripId 防止跨旅程污染
        if (detail.storeName === STORES.TRIPS) {
            if (boundTripId && String(detail.id) !== boundTripId) return;
        } else {
            const mutationTripId = detail?.data?.tripId ? String(detail.data.tripId) : null;
            if (boundTripId && mutationTripId && mutationTripId !== boundTripId) return;
        }

        const syncAuth = resolveSyncAuth();
        if (!syncAuth.canSync) return;

        const key = `${opType}:${detail.id}`;
        const dataVer = Number.isInteger(detail?.data?._remoteVersion) ? detail.data._remoteVersion : null;
        const memVer = itemVersions.has(key) ? itemVersions.get(key) : null;
        const knownVersion = dataVer !== null && memVer !== null
            ? Math.max(dataVer, memVer)
            : (dataVer !== null ? dataVer : memVer);

        pendingOps.set(key, {
            op: detail.op === 'delete' ? 'delete' : 'upsert',
            type: opType,
            id: String(detail.id),
            ...(knownVersion !== null ? { baseVersion: knownVersion } : {}),
            ...(detail.op !== 'delete' && detail.data ? { data: detail.data } : {}),
        });

        if (flushTimer) clearTimeout(flushTimer);
        flushTimer = setTimeout(flush, DEBOUNCE_MS);
    };

    const onRemoteVersionsSynced = (event) => {
        const detail = event?.detail;
        if (!detail || typeof detail !== 'object') return;
        if (detail.clearAll) {
            itemVersions.clear();
        }
        if (Array.isArray(detail.clearKeys)) {
            for (const k of detail.clearKeys) {
                if (typeof k === 'string') itemVersions.delete(k);
            }
        }
        if (detail.versions && typeof detail.versions === 'object') {
            for (const [k, v] of Object.entries(detail.versions)) {
                if (Number.isInteger(v)) itemVersions.set(k, v);
            }
        }
    };

    if (typeof window !== 'undefined') {
        window.addEventListener('treklite:local-mutation', onLocalMutation);
        window.addEventListener('treklite:remote-versions-synced', onRemoteVersionsSynced);
    }

    /**
     * 將 WebSocket 收到的遠端 op_applied 直接寫入本機 IndexedDB（受 withRemoteSyncGuard 靜音保護）
     * - 強制對齊本機 boundTripId，避免跨裝置 / MCP tripId 不一致導致卡片在 getByTrip() 隱形
     * - 支援 activities / hotels / tickets 透過 onGlobalDataOps 即時更新 DataContext
     * - 收到 activities 更新時，同步原地連動更新本機 IndexedDB 關聯的 place_<actId> 卡片（保留座標與 Plan B）
     */
    const applyRemoteOps = async (msg) => {
        const ops = Array.isArray(msg?.ops) ? msg.ops : [];
        if (ops.length === 0) return false;

        let appliedAny = false;
        const globalOps = [];

        await withRemoteSyncGuard(async () => {
            const db = await getDB();
            const activeTripRecord = boundTripId
                ? await db.get(STORES.TRIPS, boundTripId).catch(() => null)
                : null;

            for (const item of ops) {
                if (!item?.type || !item?.id) continue;
                const key = `${item.type}:${item.id}`;
                if (Number.isFinite(Number(item.version))) {
                    itemVersions.set(key, Number(item.version));
                }
                // R-07 Local Dirty Guard：若本機正排隊送出同一筆修改，不覆蓋本機輸入
                if (pendingOps.has(key)) continue;

                // 1. 全域 DataContext 資料類型（activities / hotels / tickets）
                if (item.type === 'activities' || item.type === 'hotels' || item.type === 'tickets') {
                    globalOps.push(item);
                    appliedAny = true;

                    // 若為活動異動，同步連動本機 IndexedDB 的 place_<actId> 或 activityId 關聯時間軸卡片
                    if (item.type === 'activities' && boundTripId) {
                        const linkedPlaceId = `place_${item.id}`;
                        try {
                            if (item.op === 'delete') {
                                await db.delete(STORES.PLACE_ITEMS, linkedPlaceId);
                                if (typeof db.getAllFromIndex === 'function') {
                                    const tripPlaces = await db.getAllFromIndex(STORES.PLACE_ITEMS, 'tripId', boundTripId).catch(() => []);
                                    for (const p of tripPlaces || []) {
                                        if (p?.id && p.id !== linkedPlaceId && String(p.activityId || '') === String(item.id)) {
                                            await db.delete(STORES.PLACE_ITEMS, p.id);
                                        }
                                    }
                                }
                            } else if (item.data && typeof item.data === 'object') {
                                const act = item.data;
                                let existingPlace = await db.get(STORES.PLACE_ITEMS, linkedPlaceId).catch(() => null);
                                if (!existingPlace && typeof db.getAllFromIndex === 'function') {
                                    const tripPlaces = await db.getAllFromIndex(STORES.PLACE_ITEMS, 'tripId', boundTripId).catch(() => []);
                                    existingPlace = (tripPlaces || []).find((p) => String(p?.activityId || '') === String(item.id)) || null;
                                }
                                const calcNextDayIndex = (fallbackIdx = 0) => {
                                    if (act.startDate && activeTripRecord?.startDate) {
                                        const d1 = new Date(`${String(activeTripRecord.startDate).slice(0, 10)}T00:00:00Z`);
                                        const d2 = new Date(`${String(act.startDate).slice(0, 10)}T00:00:00Z`);
                                        const diff = Math.round((d2 - d1) / 86400000);
                                        if (Number.isFinite(diff) && diff >= 0) return diff;
                                    }
                                    return fallbackIdx;
                                };
                                if (existingPlace) {
                                    const nextDayIdx = calcNextDayIndex(existingPlace.dayIndex ?? 0);
                                    const actCoords = parseValidCoordPair(act.lat, act.lng);
                                    const existingCoords = parseValidCoordPair(existingPlace.lat, existingPlace.lng);
                                    await db.put(STORES.PLACE_ITEMS, {
                                        ...existingPlace,
                                        tripId: boundTripId,
                                        activityId: item.id,
                                        dayIndex: nextDayIdx,
                                        ...(act.startDate ? { sourceDate: String(act.startDate).slice(0, 10) } : {}),
                                        name: act.title || act.name || existingPlace.name,
                                        time: act.time !== undefined && act.time !== '' ? act.time : existingPlace.time,
                                        notes: act.notes !== undefined && act.notes !== '' ? act.notes : existingPlace.notes,
                                        address: act.location || act.address || existingPlace.address,
                                        category: act.category || existingPlace.category,
                                        lat: actCoords ? actCoords.lat : (existingCoords ? existingCoords.lat : null),
                                        lng: actCoords ? actCoords.lng : (existingCoords ? existingCoords.lng : null),
                                    });
                                } else if (act.startDate && activeTripRecord?.startDate) {
                                    const dayIndex = calcNextDayIndex(0);
                                    const actCoords = parseValidCoordPair(act.lat, act.lng);
                                    await db.put(STORES.PLACE_ITEMS, {
                                        id: linkedPlaceId,
                                        tripId: boundTripId,
                                        activityId: item.id,
                                        dayIndex,
                                        sourceDate: String(act.startDate).slice(0, 10),
                                        name: act.title || act.name || '未命名活動',
                                        time: act.time || '',
                                        notes: act.notes || '',
                                        address: act.location || act.address || '',
                                        category: act.category || 'attraction',
                                        lat: actCoords ? actCoords.lat : null,
                                        lng: actCoords ? actCoords.lng : null,
                                        orderIndex: 999,
                                        createdAt: Date.now(),
                                    });
                                }
                            }
                        } catch {
                            // 忽略單筆連動失敗
                        }
                    }
                    continue;
                }

                // 2. IndexedDB 旅程內 Store 項目
                const storeName = OP_TYPE_TO_STORE[item.type];
                if (!storeName) continue;

                try {
                    if (storeName === STORES.TRIPS) {
                        if (item.op !== 'delete' && item.data && typeof item.data === 'object' && boundTripId) {
                            const existingTrip = activeTripRecord || (await db.get(STORES.TRIPS, boundTripId).catch(() => null));
                            if (existingTrip) {
                                await db.put(STORES.TRIPS, {
                                    ...existingTrip,
                                    ...item.data,
                                    id: boundTripId,
                                    syncChannel: boundChannel || existingTrip.syncChannel,
                                    ...(Number.isFinite(Number(item.version)) ? { _remoteVersion: Number(item.version) } : {}),
                                });
                                appliedAny = true;
                            }
                        }
                        continue;
                    }

                    if (item.op === 'delete') {
                        await db.delete(storeName, item.id);
                        appliedAny = true;
                    } else if (item.data && typeof item.data === 'object') {
                        const existingRow = await db.get(storeName, item.id).catch(() => null);
                        await db.put(storeName, {
                            ...(existingRow || {}),
                            ...item.data,
                            id: item.id,
                            ...(boundTripId ? { tripId: boundTripId } : {}),
                            ...(Number.isFinite(Number(item.version)) ? { _remoteVersion: Number(item.version) } : {}),
                        });
                        appliedAny = true;
                    }
                } catch {
                    // 忽略單筆 schema 不相容項目
                }
            }
        });

        if (globalOps.length > 0) {
            onGlobalDataOps?.(globalOps, msg);
        }
        if (msg?.revision && msg?.channel) {
            setLastSyncedRevision(msg.channel, msg.revision);
            onRevisionSynced?.(msg.revision);
        }
        if (appliedAny) {
            onRemoteApplied?.(msg);
        }
        return appliedAny;
    };

    return {
        stop: () => {
            stopped = true;
            if (flushTimer) clearTimeout(flushTimer);
            if (typeof window !== 'undefined') {
                window.removeEventListener('treklite:local-mutation', onLocalMutation);
                window.removeEventListener('treklite:remote-versions-synced', onRemoteVersionsSynced);
            }
            // FE-P0-3：若在 800ms debounce 期間切換旅程或卸載，先將未送出變更寫入 syncOutbox，防止靜默遺失
            if (pendingOps.size > 0 && boundChannel) {
                const leftover = Array.from(pendingOps.values());
                pendingOps.clear();
                enqueueOfflineWrite({
                    channel: boundChannel,
                    mode: 'merge',
                    payload: opsToOutboxPayload(leftover),
                    deleteOps: extractDeleteOps(leftover),
                    baseRevision: 0,
                    label: `切換前自動暫存 (${leftover.length} 筆)`,
                }).catch(() => {});
            } else {
                pendingOps.clear();
            }
        },
        applyRemoteOps,
        flushNow: flush,
        isPendingKey: (type, id) => pendingOps.has(`${type}:${id}`),
    };
}
