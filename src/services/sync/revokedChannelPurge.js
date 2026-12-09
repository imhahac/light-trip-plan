/**
 * revokedChannelPurge.js
 * 共享權限遭撤銷（或公用裝置主動登出清理）時，安全淨化本機 IndexedDB 與共用票券快取：
 * - 絕不刪除純本地草稿（syncChannel 為空）
 * - 全程包裹 withRemoteSyncGuard，絕不反向刪除雲端資料
 * - 9-Store 級聯刪除 + 清除 SYNC_OUTBOX 離線佇列 + 歸零 lastSyncedRevision
 * - 多旅程共存時保護其他旅程的機票與飯店；僅在無任何剩餘旅程時清空全域票券快取
 */

import { tripRepo, syncOutboxRepo, withRemoteSyncGuard } from '../db';
import { setLastSyncedRevision, getStoredApiSyncConfig, saveApiSyncConfig } from '../api/ingestApiService';

/**
 * 清除指定雲端頻道於本機 IndexedDB、SYNC_OUTBOX 與對應共用快取之資料
 * @param {Object} params
 * @param {string[]} params.channels - 要清除的雲端 syncChannel 清單
 * @param {Object} [params.dataSetters] - DataContext setters（setTickets, setHotels, setActivities, setTripLabels, setTripBudgets, setOverrides）
 * @param {Function} [params.refreshTrips] - TrekContext refreshTrips
 * @param {Object} [params.repos] - 測試用 DI 注入
 * @param {Function} [params.resetRevision] - 測試用 DI 注入
 */
export async function purgeRevokedLocalChannels({
    channels = [],
    dataSetters = {},
    refreshTrips = null,
    repos = { tripRepo, syncOutboxRepo },
    resetRevision = setLastSyncedRevision,
} = {}) {
    const targetSet = new Set(
        (channels || [])
            .map((c) => String(c || '').trim().toLowerCase())
            .filter(Boolean)
    );
    if (targetSet.size === 0) {
        return { purgedTrips: [], purgedChannels: [], clearedGlobalCaches: false };
    }

    const purgedTrips = [];
    const purgedChannelSet = new Set();
    let clearedGlobalCaches = false;

    await withRemoteSyncGuard(async () => {
        const allTrips = await repos.tripRepo.getAll().catch(() => []);
        const matchedTrips = (allTrips || []).filter((tr) => {
            const ch = String(tr?.syncChannel || '').trim().toLowerCase();
            return Boolean(ch && targetSet.has(ch));
        });

        for (const tr of matchedTrips) {
            await repos.tripRepo.delete(tr.id);
            const rawCh = String(tr.syncChannel || '').trim();
            purgedTrips.push({
                id: tr.id,
                title: tr.title || rawCh,
                syncChannel: rawCh,
                startDate: String(tr.startDate || '').slice(0, 10),
                endDate: String(tr.endDate || '').slice(0, 10),
            });
            purgedChannelSet.add(rawCh);
        }

        // 歸零所有受撤銷頻道的 lastSyncedRevision，並清除 api_sync_config 殘留的舊頻道名避免重整重複噴 403
        for (const ch of channels) {
            const clean = String(ch || '').trim();
            if (clean) {
                resetRevision(clean, 0);
            }
        }
        try {
            const storedCfg = getStoredApiSyncConfig();
            const storedCh = String(storedCfg?.channel || '').trim().toLowerCase();
            if (storedCh && targetSet.has(storedCh)) {
                saveApiSyncConfig({ ...storedCfg, channel: '' });
            }
        } catch {
            // ignore storage errors
        }

        // 清除離線待送佇列 (SYNC_OUTBOX) 中屬於受撤銷頻道的項目，避免重連後不斷噴 403
        if (repos.syncOutboxRepo && typeof repos.syncOutboxRepo.getAll === 'function') {
            const outboxItems = await repos.syncOutboxRepo.getAll().catch(() => []);
            for (const item of outboxItems || []) {
                const ch = String(item?.channel || '').trim().toLowerCase();
                if (ch && targetSet.has(ch) && item.id) {
                    await repos.syncOutboxRepo.delete(item.id).catch(() => {});
                }
            }
        }

        if (purgedTrips.length > 0) {
            const remainingTrips = await repos.tripRepo.getAll().catch(() => []);
            if (remainingTrips.length === 0) {
                clearedGlobalCaches = true;
                dataSetters.setTickets?.([]);
                dataSetters.setHotels?.([]);
                dataSetters.setActivities?.([]);
                dataSetters.setTripLabels?.({});
                dataSetters.setTripBudgets?.({});
                dataSetters.setOverrides?.({ version: 1, segTripId: {}, removedSegIds: [], tripOrder: [] });
            } else if (typeof dataSetters.setActivities === 'function') {
                // 多旅程共存時：僅精準過濾落在被刪除行程日期區間內的活動，絕不誤傷其他旅程的機票與飯店
                const deletedRanges = purgedTrips
                    .filter((t) => /^\d{4}-\d{2}-\d{2}$/.test(t.startDate) && /^\d{4}-\d{2}-\d{2}$/.test(t.endDate))
                    .map((t) => ({ start: t.startDate, end: t.endDate }));
                if (deletedRanges.length > 0) {
                    dataSetters.setActivities((prev) => {
                        if (!Array.isArray(prev)) return prev;
                        return prev.filter((act) => {
                            const d = String(act?.startDate || '').slice(0, 10);
                            if (!d) return true;
                            return !deletedRanges.some((rng) => d >= rng.start && d <= rng.end);
                        });
                    });
                }
            }
        }
    });

    if (purgedTrips.length > 0 && typeof refreshTrips === 'function') {
        await refreshTrips(null);
    }

    return {
        purgedTrips,
        purgedChannels: Array.from(purgedChannelSet),
        clearedGlobalCaches,
    };
}
