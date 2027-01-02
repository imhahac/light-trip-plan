/**
 * globalSyncService.js
 * 專責跨旅程全域資料（Collections 口袋景點庫、Vacay 特休紀錄、Atlas 願望清單）
 * 獨立同步至 Cloudflare D1 專屬全域頻道 `_global`，避免切換不同旅程頻道時互相覆寫。
 */

import { collectionRepo, vacayLeaveRepo, atlasBucketRepo, journalRepo } from '../db';
import { getStoredApiSyncConfig, pullFromIngestApi, pushToIngestApi } from './ingestApiService';
import { getStoredTeamJwt, getStoredTeamUser, resolveTeamApiBaseUrl, fetchWithTeamAuthRetry } from '../auth/teamAuthService';
import { STORAGE_KEYS } from '../../constants/storageKeys';

export const GLOBAL_SYNC_CHANNEL = '_global';

const GLOBAL_TYPES = ['collections', 'vacayLeaves', 'atlasBucket', 'journalEntries'];

function readGlobalTombstones() {
    try {
        const raw = localStorage.getItem(STORAGE_KEYS.GLOBAL_TOMBSTONES);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed.filter((t) => t?.type && t?.id && GLOBAL_TYPES.includes(t.type)) : [];
    } catch {
        return [];
    }
}

function writeGlobalTombstones(list) {
    try {
        if (!Array.isArray(list) || list.length === 0) {
            localStorage.removeItem(STORAGE_KEYS.GLOBAL_TOMBSTONES);
        } else {
            localStorage.setItem(STORAGE_KEYS.GLOBAL_TOMBSTONES, JSON.stringify(list.slice(-500)));
        }
    } catch {
        // ignore storage quota failures
    }
}

export function recordGlobalDeletion(type, id) {
    const cleanId = String(id || '').trim();
    if (!GLOBAL_TYPES.includes(type) || !cleanId) return;
    const prev = readGlobalTombstones();
    const key = `${type}:${cleanId}`;
    const filtered = prev.filter((t) => `${t.type}:${t.id}` !== key);
    filtered.push({ type, id: cleanId, deletedAt: new Date().toISOString() });
    writeGlobalTombstones(filtered);
}

function clearGlobalTombstone(type, id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) return;
    const prev = readGlobalTombstones();
    const next = prev.filter((t) => !(t.type === type && String(t.id) === cleanId));
    if (next.length !== prev.length) writeGlobalTombstones(next);
}

function resolveGlobalSyncMode() {
    const cfg = getStoredApiSyncConfig();
    const endpointUrl = resolveTeamApiBaseUrl(cfg?.endpointUrl || '');
    const teamUser = getStoredTeamUser();
    const teamJwt = getStoredTeamJwt();
    if (endpointUrl && (teamUser || teamJwt)) {
        return { kind: 'user_global', endpointUrl, token: teamJwt };
    }
    if (cfg?.endpointUrl && cfg?.apiToken) {
        return { kind: 'legacy_channel', endpointUrl: cfg.endpointUrl.replace(/\/+$/, ''), token: cfg.apiToken };
    }
    return { kind: 'none', endpointUrl: '', token: '' };
}

/**
 * 將本機跨旅程全域資料推送至雲端（已登入團隊帳號時走個人隔離 /api/v1/user/global；否則走 _global 頻道）
 */
export async function pushGlobalDataToCloud(mode = 'merge') {
    const target = resolveGlobalSyncMode();
    if (target.kind === 'none') {
        throw new Error('尚未登入團隊帳號或設定雲端 API 同步金鑰，無法同步全域資料');
    }
    const [collections, vacayLeaves, atlasBucket, journalEntries] = await Promise.all([
        collectionRepo.getAll().catch(() => []),
        vacayLeaveRepo.getAll().catch(() => []),
        atlasBucketRepo.getAll().catch(() => []),
        journalRepo.getAll().catch(() => []),
    ]);
    const pendingTombstones = readGlobalTombstones();

    if (target.kind === 'user_global') {
        const tombstoneKeys = new Set(pendingTombstones.map((t) => `${t.type}:${t.id}`));
        const ops = [
            ...collections.filter((c) => c?.id && !tombstoneKeys.has(`collections:${c.id}`)).map((c) => ({ op: 'upsert', type: 'collections', id: c.id, data: c })),
            ...vacayLeaves.filter((v) => v?.id && !tombstoneKeys.has(`vacayLeaves:${v.id}`)).map((v) => ({ op: 'upsert', type: 'vacayLeaves', id: v.id, data: v })),
            ...atlasBucket.filter((a) => (a?.countryCode || a?.id) && !tombstoneKeys.has(`atlasBucket:${a.id || a.countryCode}`)).map((a) => ({ op: 'upsert', type: 'atlasBucket', id: a.id || a.countryCode, data: a })),
            ...journalEntries.filter((j) => j?.id && !tombstoneKeys.has(`journalEntries:${j.id}`)).map((j) => ({ op: 'upsert', type: 'journalEntries', id: j.id, data: j })),
            ...pendingTombstones.map((t) => ({ op: 'delete', type: t.type, id: String(t.id) })),
        ];
        if (ops.length === 0) return { success: true, appliedCount: 0, isolated: true };
        const headers = { 'Content-Type': 'application/json' };
        if (target.token) headers.Authorization = `Bearer ${target.token}`;
        let totalApplied = 0;
        const CHUNK_SIZE = 80;
        for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
            const chunk = ops.slice(i, i + CHUNK_SIZE);
            const res = await fetchWithTeamAuthRetry(
                `${target.endpointUrl}/api/v1/user/global`,
                {
                    method: 'PATCH',
                    credentials: 'include',
                    headers,
                    body: JSON.stringify({ ops: chunk }),
                },
                { endpointUrl: target.endpointUrl }
            );
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || `個人全域資料同步失敗 (HTTP ${res.status})`);
            totalApplied += Number(data?.appliedCount || chunk.length);
            const flushedKeys = new Set(chunk.filter((o) => o.op === 'delete').map((o) => `${o.type}:${o.id}`));
            if (flushedKeys.size > 0) {
                writeGlobalTombstones(readGlobalTombstones().filter((t) => !flushedKeys.has(`${t.type}:${t.id}`)));
            }
        }
        return { success: true, appliedCount: totalApplied, isolated: true };
    }

    const pushRes = await pushToIngestApi({
        endpointUrl: target.endpointUrl,
        apiToken: target.token,
        channel: GLOBAL_SYNC_CHANNEL,
        mode,
        payload: {
            collections,
            vacayLeaves,
            atlasBucket,
            journalEntries,
        },
    });
    return pushRes;
}

/**
 * 從雲端拉取跨旅程全域資料並合併寫入 IndexedDB（已登入團隊帳號時走個人隔離 /api/v1/user/global）
 */
export async function pullGlobalDataFromCloud() {
    const target = resolveGlobalSyncMode();
    if (target.kind === 'none') {
        throw new Error('尚未登入團隊帳號或設定雲端 API 同步金鑰，無法拉取全域資料');
    }

    let data = null;
    let deletedItems = [];
    let revision = 1;
    if (target.kind === 'user_global') {
        const headers = {};
        if (target.token) headers.Authorization = `Bearer ${target.token}`;
        const res = await fetchWithTeamAuthRetry(
            `${target.endpointUrl}/api/v1/user/global`,
            {
                method: 'GET',
                credentials: 'include',
                headers,
            },
            { endpointUrl: target.endpointUrl }
        );
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || `拉取個人全域資料失敗 (HTTP ${res.status})`);
        data = body.data || null;
        deletedItems = Array.isArray(body.deletedItems) ? body.deletedItems : [];
    } else {
        const res = await pullFromIngestApi({
            endpointUrl: target.endpointUrl,
            apiToken: target.token,
            channel: GLOBAL_SYNC_CHANNEL,
            sinceRevision: -1,
        });
        data = res?.data || null;
        revision = res?.revision || 1;
    }

    if (!data && deletedItems.length === 0) {
        return { pulled: false, revision: 0, counts: { collections: 0, vacayLeaves: 0, atlasBucket: 0, journalEntries: 0 } };
    }

    const pendingKeys = new Set(readGlobalTombstones().map((t) => `${t.type}:${t.id}`));
    const remoteDeletedKeys = new Set(
        deletedItems
            .filter((d) => d?.type && d?.id)
            .map((d) => `${d.type}:${d.id}`)
    );

    const repoByType = {
        collections: collectionRepo,
        vacayLeaves: vacayLeaveRepo,
        atlasBucket: atlasBucketRepo,
        journalEntries: journalRepo,
    };

    let deletedCount = 0;
    for (const del of deletedItems) {
        const repo = repoByType[del?.type];
        if (!repo || !del?.id) continue;
        await repo.delete(String(del.id)).catch(() => {});
        clearGlobalTombstone(del.type, del.id);
        deletedCount += 1;
    }

    const shouldKeep = (type, id) => {
        const k = `${type}:${id}`;
        return Boolean(id) && !pendingKeys.has(k) && !remoteDeletedKeys.has(k);
    };

    let colCount = 0;
    let vacCount = 0;
    let atlCount = 0;
    let jrnCount = 0;

    if (Array.isArray(data?.collections) && data.collections.length > 0) {
        const kept = data.collections.filter((c) => shouldKeep('collections', c?.id));
        if (kept.length > 0) {
            await collectionRepo.saveBatch(kept);
            colCount = kept.length;
        }
    }
    if (Array.isArray(data?.vacayLeaves) && data.vacayLeaves.length > 0) {
        for (const v of data.vacayLeaves) {
            if (shouldKeep('vacayLeaves', v?.id)) {
                await vacayLeaveRepo.save(v);
                vacCount += 1;
            }
        }
    }
    if (Array.isArray(data?.atlasBucket) && data.atlasBucket.length > 0) {
        for (const a of data.atlasBucket) {
            const aid = a?.id || a?.countryCode;
            if (shouldKeep('atlasBucket', aid)) {
                await atlasBucketRepo.save(a);
                atlCount += 1;
            }
        }
    }
    if (Array.isArray(data?.journalEntries) && data.journalEntries.length > 0) {
        const kept = data.journalEntries.filter((j) => shouldKeep('journalEntries', j?.id));
        if (kept.length > 0) {
            await journalRepo.saveBatch(kept);
            jrnCount = kept.length;
        }
    }

    return {
        pulled: true,
        revision,
        isolated: target.kind === 'user_global',
        deletedCount,
        counts: { collections: colCount, vacayLeaves: vacCount, atlasBucket: atlCount, journalEntries: jrnCount },
    };
}
