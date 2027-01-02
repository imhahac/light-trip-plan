/**
 * offlineOutboxService.js
 * Offline-First Write Queue (Outbox) with X-Idempotency-Key replay & Keep-Mine / Keep-Theirs conflict detection.
 */

import { syncOutboxRepo, getDB, STORES, withRemoteSyncGuard } from '../db';
import { pullFromIngestApi, setLastSyncedRevision } from '../api/ingestApiService';
import { fetchWithTeamAuthRetry, getStoredTeamJwt, resolveSyncAuthContext } from '../auth/teamAuthService';
import { isEffectivelyOffline } from './offlineModeService';

function generateIdempotencyKey() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return `idem_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;
    }
    return `idem_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Enqueue a change into the device-local IndexedDB syncOutbox.
 */
export async function enqueueOfflineWrite({ channel = 'default', mode = 'merge', payload, deleteOps = [], baseRevision = 0, label = '離線變更' }) {
    const idempotencyKey = generateIdempotencyKey();
    const entry = {
        id: `outbox_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        idempotencyKey,
        channel,
        mode,
        payload,
        deleteOps: Array.isArray(deleteOps) ? deleteOps : [],
        baseRevision: Number(baseRevision) || 0,
        label,
        status: 'pending',
        createdAt: Date.now(),
    };
    await syncOutboxRepo.save(entry);
    return entry;
}

/**
 * Push a single outbox item to the Worker with X-Idempotency-Key header (including queued deleteOps).
 */
export async function pushOutboxItemWithIdempotency({ endpointUrl, apiToken = '', item }) {
    const base = String(endpointUrl || '').replace(/\/+$/, '');
    const channel = encodeURIComponent(item.channel || 'default');
    const mode = item.mode === 'replace' ? 'replace' : 'merge';
    const hasPayload = Boolean(item.payload && typeof item.payload === 'object' && Object.keys(item.payload).length > 0);
    const deleteOps = Array.isArray(item.deleteOps) ? item.deleteOps.filter((d) => d?.type && d?.id) : [];
    const effectiveToken = String(apiToken || getStoredTeamJwt() || '').trim();
    const syncCtx = resolveSyncAuthContext({ explicitEndpointUrl: base });
    const isManualApiToken = Boolean(syncCtx.storedApiToken && effectiveToken === syncCtx.storedApiToken);
    const authHeader = effectiveToken ? { Authorization: `Bearer ${effectiveToken}` } : {};

    let latestData = {};
    if (hasPayload || deleteOps.length === 0) {
        const res = await fetchWithTeamAuthRetry(
            `${base}/api/v1/ingest?channel=${channel}&mode=${mode}`,
            {
                method: 'POST',
                credentials: 'include',
                headers: {
                    'Content-Type': 'application/json',
                    ...authHeader,
                    'X-Idempotency-Key': item.idempotencyKey,
                },
                body: JSON.stringify(item.payload || {}),
            },
            { endpointUrl: base, isManualApiToken }
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            const err = new Error(data.error || `HTTP ${res.status}`);
            err.status = res.status;
            throw err;
        }
        latestData = data;
    }

    // 補送離線期間的刪除操作（優先走 /ops 批次 tombstone，若舊版 Worker 不支援則回退單筆 DELETE /ingest）
    if (deleteOps.length > 0) {
        const opsRes = await fetchWithTeamAuthRetry(
            `${base}/api/v1/trips/${channel}/ops`,
            {
                method: 'PATCH',
                credentials: 'include',
                headers: {
                    'Content-Type': 'application/json',
                    ...authHeader,
                    'X-Idempotency-Key': `${item.idempotencyKey}:ops`,
                },
                body: JSON.stringify({
                    ops: deleteOps.map((d) => ({ op: 'delete', type: d.type, id: String(d.id) })),
                }),
            },
            { endpointUrl: base, isManualApiToken }
        );
        if (opsRes.ok) {
            const opsData = await opsRes.json().catch(() => ({}));
            latestData = { ...latestData, ...opsData };
        } else if (opsRes.status === 404 || opsRes.status === 503) {
            const normalizeDeleteType = (t) => (
                t === 'journals' ? 'journalEntries'
                    : (t === 'packing' ? 'packingItems'
                        : (t === 'dayPlans' ? 'days' : t))
            );
            for (const d of deleteOps) {
                const delType = normalizeDeleteType(d.type);
                const delRes = await fetchWithTeamAuthRetry(
                    `${base}/api/v1/ingest?channel=${channel}&type=${encodeURIComponent(delType)}&id=${encodeURIComponent(String(d.id))}`,
                    {
                        method: 'DELETE',
                        credentials: 'include',
                        headers: {
                            ...authHeader,
                            'X-Idempotency-Key': `${item.idempotencyKey}:del:${delType}:${d.id}`,
                        },
                    },
                    { endpointUrl: base, isManualApiToken }
                );
                if (!delRes.ok) {
                    const errBody = await delRes.json().catch(() => ({}));
                    const err = new Error(errBody.error || `HTTP ${delRes.status}`);
                    err.status = delRes.status;
                    throw err;
                }
                const delData = await delRes.json().catch(() => ({}));
                latestData = { ...latestData, ...delData };
            }
        } else {
            const errBody = await opsRes.json().catch(() => ({}));
            const err = new Error(errBody.error || `HTTP ${opsRes.status}`);
            err.status = opsRes.status;
            throw err;
        }
    }

    if (Number.isFinite(Number(latestData.revision))) {
        setLastSyncedRevision(item.channel || 'default', Number(latestData.revision));
    }
    return latestData;
}

let activeFlushPromise = null;

/**
 * Flush all pending offline writes (with concurrency mutex & poison-pill 4xx isolation).
 * If remote revision > item.baseRevision, pauses and returns { conflicts: [{ item, remote }] }
 * so the UI can let the user choose Keep Mine or Keep Theirs.
 */
export async function flushOfflineOutbox({ endpointUrl, apiToken = '', forceKeepMine = false }) {
    if (isEffectivelyOffline()) {
        return { flushed: 0, conflicts: [], failed: [], skippedOffline: true };
    }
    const syncCtx = resolveSyncAuthContext({ explicitEndpointUrl: endpointUrl });
    const hasAuth = Boolean(apiToken || syncCtx.hasAuth);
    if (!endpointUrl || !hasAuth) {
        return { flushed: 0, conflicts: [], failed: [], skippedUnconfigured: true };
    }
    // P1-11：併發鎖，防止 online 事件與手動點擊同時重放同一批 Outbox
    if (activeFlushPromise) {
        return activeFlushPromise;
    }

    activeFlushPromise = (async () => {
        const pending = await syncOutboxRepo.getPending();
        pending.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

        let flushed = 0;
        const conflicts = [];
        const failed = [];
        const POISON_STATUSES = new Set([400, 413, 422]);

        for (const item of pending) {
            try {
                if (!forceKeepMine && item.baseRevision > 0) {
                    const remote = await pullFromIngestApi({
                        endpointUrl,
                        apiToken,
                        channel: item.channel,
                        sinceRevision: item.baseRevision,
                    });
                    if (remote?.hasUpdate && Number(remote.revision) > item.baseRevision) {
                        conflicts.push({ item, remote });
                        continue;
                    }
                }

                await pushOutboxItemWithIdempotency({ endpointUrl, apiToken, item });
                await syncOutboxRepo.delete(item.id);
                flushed++;
            } catch (err) {
                const status = Number(err?.status) || 0;
                if (POISON_STATUSES.has(status)) {
                    // P1-11：單筆永久性 4xx 毒丸項目自動移出佇列並記錄失敗，避免永遠堵死後續合法變更
                    await syncOutboxRepo.delete(item.id).catch(() => {});
                    failed.push({ item, status, error: err?.message || `HTTP ${status}`, dropped: true });
                    continue;
                }
                // 401/403 或暫時性網路／5xx 保留於佇列待下次重試，但繼續處理不讓單筆異常未捕獲
                failed.push({ item, status, error: err?.message || 'Sync failed', dropped: false });
            }
        }

        return { flushed, conflicts, failed };
    })().finally(() => {
        activeFlushPromise = null;
    });

    return activeFlushPromise;
}

/**
 * Resolve a single conflict item:
 * - 'keep-mine': force push local outbox item with its X-Idempotency-Key
 * - 'keep-theirs': discard local outbox item and return remote.data for caller to import
 */
export async function resolveOutboxConflict({ choice, conflict, endpointUrl, apiToken }) {
    const { item, remote, rawConflict } = conflict;
    if (choice === 'keep-mine') {
        const res = await pushOutboxItemWithIdempotency({ endpointUrl, apiToken, item });
        await syncOutboxRepo.delete(item.id);
        // 清除本機 IndexedDB 與記憶體內舊的 _remoteVersion，防止下次編輯攜帶過期 baseVersion 陷入 409 無限迴圈
        const payload = item?.payload && typeof item.payload === 'object' ? item.payload : {};
        const keyToStore = {
            places: STORES.PLACE_ITEMS,
            days: STORES.DAY_PLANS,
            dayPlans: STORES.DAY_PLANS,
            expenses: STORES.EXPENSES,
            todos: STORES.TODOS,
            packingItems: STORES.PACKING_ITEMS,
            packing: STORES.PACKING_ITEMS,
            reservations: STORES.RESERVATIONS,
            journalEntries: STORES.JOURNAL_ENTRIES,
            journals: STORES.JOURNAL_ENTRIES,
            collabItems: STORES.COLLAB_ITEMS,
            settlementLogs: STORES.SETTLEMENT_LOGS,
        };
        try {
            await withRemoteSyncGuard(async () => {
                const db = await getDB();
                if (payload.trip && payload.trip.id) {
                    const existingTrip = await db.get(STORES.TRIPS, payload.trip.id).catch(() => null);
                    if (existingTrip && '_remoteVersion' in existingTrip) {
                        const cleanedTrip = { ...existingTrip };
                        delete cleanedTrip._remoteVersion;
                        await db.put(STORES.TRIPS, cleanedTrip);
                    }
                }
                for (const [k, storeName] of Object.entries(keyToStore)) {
                    const list = Array.isArray(payload[k]) ? payload[k] : [];
                    for (const entry of list) {
                        if (!entry?.id) continue;
                        const existing = await db.get(storeName, entry.id).catch(() => null);
                        if (existing && '_remoteVersion' in existing) {
                            const cleaned = { ...existing };
                            delete cleaned._remoteVersion;
                            await db.put(storeName, cleaned);
                        }
                    }
                }
            });
        } catch {
            // ignore IDB cleanup failures in non-browser/mocked environments
        }
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('treklite:remote-versions-synced', { detail: { clearAll: true } }));
        }
        return { resolved: 'keep-mine', result: res };
    }
    await syncOutboxRepo.delete(item.id);
    if (!rawConflict && Number.isFinite(Number(remote?.revision))) {
        setLastSyncedRevision(item.channel || 'default', Number(remote.revision));
    }
    if (typeof window !== 'undefined') {
        const remoteVer = Number(rawConflict?.currentVersion);
        if (rawConflict?.type && rawConflict?.id && Number.isInteger(remoteVer) && remoteVer > 0) {
            window.dispatchEvent(new CustomEvent('treklite:remote-versions-synced', {
                detail: { versions: { [`${rawConflict.type}:${rawConflict.id}`]: remoteVer } },
            }));
        } else {
            window.dispatchEvent(new CustomEvent('treklite:remote-versions-synced', { detail: { clearAll: true } }));
        }
    }
    return { resolved: 'keep-theirs', remoteData: remote?.data || null };
}
