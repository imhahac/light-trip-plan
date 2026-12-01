/**
 * globalSyncService.js
 * 專責跨旅程全域資料（Collections 口袋景點庫、Vacay 特休紀錄、Atlas 願望清單）
 * 獨立同步至 Cloudflare D1 專屬全域頻道 `_global`，避免切換不同旅程頻道時互相覆寫。
 */

import { collectionRepo, vacayLeaveRepo, atlasBucketRepo } from '../db';
import { getStoredApiSyncConfig, pullFromIngestApi, pushToIngestApi } from './ingestApiService';

export const GLOBAL_SYNC_CHANNEL = '_global';

/**
 * 將本機跨旅程全域資料推送至雲端 `_global` 頻道
 */
export async function pushGlobalDataToCloud(mode = 'merge') {
    const cfg = getStoredApiSyncConfig();
    if (!cfg?.endpointUrl || !cfg?.apiToken) {
        throw new Error('尚未設定雲端 API 同步金鑰，無法同步 _global 全域資料');
    }
    const [collections, vacayLeaves, atlasBucket] = await Promise.all([
        collectionRepo.getAll().catch(() => []),
        vacayLeaveRepo.getAll().catch(() => []),
        atlasBucketRepo.getAll().catch(() => []),
    ]);

    return pushToIngestApi({
        endpointUrl: cfg.endpointUrl,
        apiToken: cfg.apiToken,
        channel: GLOBAL_SYNC_CHANNEL,
        mode,
        payload: {
            collections,
            vacayLeaves,
            atlasBucket,
        },
    });
}

/**
 * 從雲端 `_global` 頻道拉取跨旅程全域資料並合併寫入 IndexedDB
 */
export async function pullGlobalDataFromCloud() {
    const cfg = getStoredApiSyncConfig();
    if (!cfg?.endpointUrl || !cfg?.apiToken) {
        throw new Error('尚未設定雲端 API 同步金鑰，無法拉取 _global 全域資料');
    }
    const res = await pullFromIngestApi({
        endpointUrl: cfg.endpointUrl,
        apiToken: cfg.apiToken,
        channel: GLOBAL_SYNC_CHANNEL,
        sinceRevision: -1,
    });
    const data = res?.data;
    if (!data) {
        return { pulled: false, revision: res?.revision || 0, counts: { collections: 0, vacayLeaves: 0, atlasBucket: 0 } };
    }

    let colCount = 0;
    let vacCount = 0;
    let atlCount = 0;

    if (Array.isArray(data.collections) && data.collections.length > 0) {
        await collectionRepo.saveBatch(data.collections);
        colCount = data.collections.length;
    }
    if (Array.isArray(data.vacayLeaves) && data.vacayLeaves.length > 0) {
        for (const v of data.vacayLeaves) {
            if (v && v.id) await vacayLeaveRepo.save(v);
        }
        vacCount = data.vacayLeaves.length;
    }
    if (Array.isArray(data.atlasBucket) && data.atlasBucket.length > 0) {
        for (const a of data.atlasBucket) {
            if (a && (a.countryCode || a.id)) await atlasBucketRepo.save(a);
        }
        atlCount = data.atlasBucket.length;
    }

    return {
        pulled: true,
        revision: res.revision || 1,
        counts: { collections: colCount, vacayLeaves: vacCount, atlasBucket: atlCount },
    };
}
