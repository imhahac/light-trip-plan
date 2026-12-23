/**
 * globalSyncService.js
 * 專責跨旅程全域資料（Collections 口袋景點庫、Vacay 特休紀錄、Atlas 願望清單）
 * 獨立同步至 Cloudflare D1 專屬全域頻道 `_global`，避免切換不同旅程頻道時互相覆寫。
 */

import { collectionRepo, vacayLeaveRepo, atlasBucketRepo } from '../db';
import { getStoredApiSyncConfig, pullFromIngestApi, pushToIngestApi } from './ingestApiService';
import { getStoredTeamJwt, getStoredTeamUser, resolveTeamApiBaseUrl, fetchWithTeamAuthRetry } from '../auth/teamAuthService';

export const GLOBAL_SYNC_CHANNEL = '_global';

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
    const [collections, vacayLeaves, atlasBucket] = await Promise.all([
        collectionRepo.getAll().catch(() => []),
        vacayLeaveRepo.getAll().catch(() => []),
        atlasBucketRepo.getAll().catch(() => []),
    ]);

    if (target.kind === 'user_global') {
        const ops = [
            ...collections.filter((c) => c?.id).map((c) => ({ op: 'upsert', type: 'collections', id: c.id, data: c })),
            ...vacayLeaves.filter((v) => v?.id).map((v) => ({ op: 'upsert', type: 'vacayLeaves', id: v.id, data: v })),
            ...atlasBucket.filter((a) => a?.countryCode || a?.id).map((a) => ({ op: 'upsert', type: 'atlasBucket', id: a.id || a.countryCode, data: a })),
        ];
        if (ops.length === 0) return { success: true, appliedCount: 0, isolated: true };
        const headers = { 'Content-Type': 'application/json' };
        if (target.token) headers.Authorization = `Bearer ${target.token}`;
        const res = await fetchWithTeamAuthRetry(
            `${target.endpointUrl}/api/v1/user/global`,
            {
                method: 'PATCH',
                credentials: 'include',
                headers,
                body: JSON.stringify({ ops }),
            },
            { endpointUrl: target.endpointUrl }
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `個人全域資料同步失敗 (HTTP ${res.status})`);
        return { ...data, isolated: true };
    }

    return pushToIngestApi({
        endpointUrl: target.endpointUrl,
        apiToken: target.token,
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
 * 從雲端拉取跨旅程全域資料並合併寫入 IndexedDB（已登入團隊帳號時走個人隔離 /api/v1/user/global）
 */
export async function pullGlobalDataFromCloud() {
    const target = resolveGlobalSyncMode();
    if (target.kind === 'none') {
        throw new Error('尚未登入團隊帳號或設定雲端 API 同步金鑰，無法拉取全域資料');
    }

    let data = null;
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

    if (!data) {
        return { pulled: false, revision: 0, counts: { collections: 0, vacayLeaves: 0, atlasBucket: 0 } };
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
        revision,
        isolated: target.kind === 'user_global',
        counts: { collections: colCount, vacayLeaves: vacCount, atlasBucket: atlCount },
    };
}
