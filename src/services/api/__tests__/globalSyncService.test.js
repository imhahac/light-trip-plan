import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockFetchWithRetry = vi.fn();
vi.mock('../../auth/teamAuthService', () => ({
    getStoredTeamJwt: vi.fn(() => 'expired-jwt'),
    getStoredTeamUser: vi.fn(() => ({ id: 'u1', email: 'a@b.com' })),
    resolveTeamApiBaseUrl: vi.fn(() => 'https://worker.example.com'),
    fetchWithTeamAuthRetry: (...args) => mockFetchWithRetry(...args),
}));

vi.mock('../ingestApiService', () => ({
    getStoredApiSyncConfig: vi.fn(() => ({ endpointUrl: 'https://worker.example.com', apiToken: '' })),
    pushToIngestApi: vi.fn(),
    pullFromIngestApi: vi.fn(),
}));

const mockColGetAll = vi.fn().mockResolvedValue([{ id: 'c1', name: 'A' }]);
const mockColSaveBatch = vi.fn().mockResolvedValue(true);
const mockColDelete = vi.fn().mockResolvedValue(true);
const mockVacGetAll = vi.fn().mockResolvedValue([]);
const mockAtlGetAll = vi.fn().mockResolvedValue([]);
const mockJrnGetAll = vi.fn().mockResolvedValue([{ id: 'j1', title: 'Day 1' }]);
const mockJrnSaveBatch = vi.fn().mockResolvedValue(true);
const mockJrnDelete = vi.fn().mockResolvedValue(true);
vi.mock('../../db', () => ({
    collectionRepo: { getAll: (...a) => mockColGetAll(...a), saveBatch: (...a) => mockColSaveBatch(...a), delete: (...a) => mockColDelete(...a) },
    vacayLeaveRepo: { getAll: (...a) => mockVacGetAll(...a), save: vi.fn(), delete: vi.fn() },
    atlasBucketRepo: { getAll: (...a) => mockAtlGetAll(...a), save: vi.fn(), delete: vi.fn() },
    journalRepo: { getAll: (...a) => mockJrnGetAll(...a), saveBatch: (...a) => mockJrnSaveBatch(...a), delete: (...a) => mockJrnDelete(...a) },
}));

import { pushGlobalDataToCloud, pullGlobalDataFromCloud, recordGlobalDeletion } from '../globalSyncService';

describe('globalSyncService', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
    });

    it('uses fetchWithTeamAuthRetry for user_global push and pull (auto 401 refresh)', async () => {
        mockFetchWithRetry.mockResolvedValueOnce({
            ok: true,
            json: async () => ({ success: true, appliedCount: 2 }),
        });
        const pushRes = await pushGlobalDataToCloud();
        expect(pushRes.isolated).toBe(true);
        expect(mockFetchWithRetry).toHaveBeenCalledTimes(1);
        expect(mockFetchWithRetry.mock.calls[0][0]).toBe('https://worker.example.com/api/v1/user/global');
        const sentOps = JSON.parse(mockFetchWithRetry.mock.calls[0][1].body).ops;
        expect(sentOps.some((o) => o.type === 'journalEntries' && o.id === 'j1')).toBe(true);

        mockFetchWithRetry.mockResolvedValueOnce({
            ok: true,
            json: async () => ({ data: { collections: [{ id: 'c2', name: 'B' }], vacayLeaves: [], atlasBucket: [], journalEntries: [{ id: 'j2', title: 'Day 2' }] } }),
        });
        const pullRes = await pullGlobalDataFromCloud();
        expect(pullRes.counts.collections).toBe(1);
        expect(pullRes.counts.journalEntries).toBe(1);
        expect(mockColSaveBatch).toHaveBeenCalledWith([{ id: 'c2', name: 'B' }]);
        expect(mockJrnSaveBatch).toHaveBeenCalledWith([{ id: 'j2', title: 'Day 2' }]);
    });

    it('pushes pending deletion tombstones and applies remote deletedItems on pull', async () => {
        recordGlobalDeletion('collections', 'c1');
        mockFetchWithRetry.mockResolvedValueOnce({
            ok: true,
            json: async () => ({ success: true, appliedCount: 2 }),
        });
        await pushGlobalDataToCloud();
        const sentOps = JSON.parse(mockFetchWithRetry.mock.calls[0][1].body).ops;
        expect(sentOps).toContainEqual({ op: 'delete', type: 'collections', id: 'c1' });
        expect(sentOps.some((o) => o.op === 'upsert' && o.type === 'collections' && o.id === 'c1')).toBe(false);

        mockFetchWithRetry.mockResolvedValueOnce({
            ok: true,
            json: async () => ({
                data: { collections: [{ id: 'c9', name: 'Deleted' }], vacayLeaves: [], atlasBucket: [], journalEntries: [] },
                deletedItems: [{ type: 'collections', id: 'c9' }],
            }),
        });
        const pullRes = await pullGlobalDataFromCloud();
        expect(pullRes.deletedCount).toBe(1);
        expect(mockColDelete).toHaveBeenCalledWith('c9');
        expect(mockColSaveBatch).not.toHaveBeenCalled();
    });
});
