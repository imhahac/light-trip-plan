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
const mockVacGetAll = vi.fn().mockResolvedValue([]);
const mockAtlGetAll = vi.fn().mockResolvedValue([]);
vi.mock('../../db', () => ({
    collectionRepo: { getAll: (...a) => mockColGetAll(...a), saveBatch: (...a) => mockColSaveBatch(...a) },
    vacayLeaveRepo: { getAll: (...a) => mockVacGetAll(...a), save: vi.fn() },
    atlasBucketRepo: { getAll: (...a) => mockAtlGetAll(...a), save: vi.fn() },
}));

import { pushGlobalDataToCloud, pullGlobalDataFromCloud } from '../globalSyncService';

describe('globalSyncService', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('uses fetchWithTeamAuthRetry for user_global push and pull (auto 401 refresh)', async () => {
        mockFetchWithRetry.mockResolvedValueOnce({
            ok: true,
            json: async () => ({ success: true, appliedCount: 1 }),
        });
        const pushRes = await pushGlobalDataToCloud();
        expect(pushRes.isolated).toBe(true);
        expect(mockFetchWithRetry).toHaveBeenCalledTimes(1);
        expect(mockFetchWithRetry.mock.calls[0][0]).toBe('https://worker.example.com/api/v1/user/global');

        mockFetchWithRetry.mockResolvedValueOnce({
            ok: true,
            json: async () => ({ data: { collections: [{ id: 'c2', name: 'B' }], vacayLeaves: [], atlasBucket: [] } }),
        });
        const pullRes = await pullGlobalDataFromCloud();
        expect(pullRes.counts.collections).toBe(1);
        expect(mockColSaveBatch).toHaveBeenCalledWith([{ id: 'c2', name: 'B' }]);
    });
});
