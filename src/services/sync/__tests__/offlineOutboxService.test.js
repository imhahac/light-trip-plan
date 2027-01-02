import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockGetPending = vi.fn();
const mockSaveOutbox = vi.fn().mockResolvedValue(true);
const mockDeleteOutbox = vi.fn().mockResolvedValue(true);
const mockDbGet = vi.fn();
const mockDbPut = vi.fn();
const mockPull = vi.fn();
const mockSetRev = vi.fn();
const mockFetchRetry = vi.fn();
const mockOffline = vi.fn(() => false);

vi.mock('../../db', () => ({
    STORES: {
        TRIPS: 'trips',
        PLACE_ITEMS: 'placeItems',
        DAY_PLANS: 'dayPlans',
        EXPENSES: 'expenses',
        TODOS: 'todos',
        PACKING_ITEMS: 'packingItems',
        RESERVATIONS: 'reservations',
        JOURNAL_ENTRIES: 'journalEntries',
        COLLAB_ITEMS: 'collabItems',
        SETTLEMENT_LOGS: 'settlementLogs',
    },
    syncOutboxRepo: {
        getPending: (...a) => mockGetPending(...a),
        save: (...a) => mockSaveOutbox(...a),
        delete: (...a) => mockDeleteOutbox(...a),
    },
    getDB: async () => ({
        get: (...a) => mockDbGet(...a),
        put: (...a) => mockDbPut(...a),
    }),
    withRemoteSyncGuard: async (fn) => fn(),
}));

vi.mock('../../api/ingestApiService', () => ({
    pullFromIngestApi: (...a) => mockPull(...a),
    setLastSyncedRevision: (...a) => mockSetRev(...a),
}));

vi.mock('../../auth/teamAuthService', () => ({
    fetchWithTeamAuthRetry: (...a) => mockFetchRetry(...a),
    getStoredTeamJwt: () => 'jwt_1',
    resolveSyncAuthContext: () => ({ endpointUrl: 'https://api.test', apiToken: 'tok_1', hasAuth: true }),
}));

vi.mock('../offlineModeService', () => ({
    isEffectivelyOffline: () => mockOffline(),
}));

import {
    enqueueOfflineWrite,
    pushOutboxItemWithIdempotency,
    flushOfflineOutbox,
    resolveOutboxConflict,
} from '../offlineOutboxService';

describe('offlineOutboxService', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockSaveOutbox.mockResolvedValue(true);
        mockDeleteOutbox.mockResolvedValue(true);
        mockOffline.mockReturnValue(false);
    });

    it('enqueues writes with idempotency key and falls back to DELETE /ingest on /ops 404', async () => {
        const entry = await enqueueOfflineWrite({
            channel: 'tokyo',
            payload: { places: [{ id: 'p1', name: 'A' }] },
            deleteOps: [{ type: 'journals', id: 'j1' }],
            label: 'Test',
        });
        expect(entry.idempotencyKey).toMatch(/^idem_/);
        expect(mockSaveOutbox).toHaveBeenCalledTimes(1);

        mockFetchRetry
            .mockResolvedValueOnce({ ok: true, json: async () => ({ revision: 5 }) }) // POST /ingest
            .mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({}) }) // PATCH /ops 404
            .mockResolvedValueOnce({ ok: true, json: async () => ({ revision: 6 }) }); // DELETE /ingest

        const out = await pushOutboxItemWithIdempotency({
            endpointUrl: 'https://api.test',
            apiToken: 'tok_1',
            item: entry,
        });
        expect(out.revision).toBe(6);
        expect(mockFetchRetry.mock.calls[2][0]).toContain('type=journalEntries&id=j1');
        expect(mockSetRev).toHaveBeenCalledWith('tokyo', 6);
    });

    it('drops poison-pill 400 items and pauses on revision conflict during flush', async () => {
        mockGetPending.mockResolvedValue([
            { id: 'ob_poison', channel: 'tokyo', baseRevision: 0, payload: { places: [] }, createdAt: 1, idempotencyKey: 'k1' },
            { id: 'ob_conflict', channel: 'tokyo', baseRevision: 2, payload: { places: [] }, createdAt: 2, idempotencyKey: 'k2' },
        ]);
        mockFetchRetry.mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ error: 'bad json' }) });
        mockPull.mockResolvedValueOnce({ hasUpdate: true, revision: 5, data: {} });

        const res = await flushOfflineOutbox({ endpointUrl: 'https://api.test', apiToken: 'tok_1' });
        expect(res.failed[0].dropped).toBe(true);
        expect(mockDeleteOutbox).toHaveBeenCalledWith('ob_poison');
        expect(res.conflicts).toHaveLength(1);
    });

    it('keep-mine clears _remoteVersion on STORES.TRIPS and STORES.PLACE_ITEMS; keep-theirs preserves channel revision on item CAS conflict', async () => {
        mockDbGet.mockImplementation(async (store, id) => ({ id, _remoteVersion: 2, name: 'x' }));
        mockFetchRetry.mockResolvedValueOnce({ ok: true, json: async () => ({ revision: 12 }) });

        const clearedEvent = vi.fn();
        window.addEventListener('treklite:remote-versions-synced', clearedEvent);

        await resolveOutboxConflict({
            choice: 'keep-mine',
            endpointUrl: 'https://api.test',
            apiToken: 'tok_1',
            conflict: {
                item: {
                    id: 'ob_1',
                    channel: 'tokyo',
                    idempotencyKey: 'k3',
                    payload: { trip: { id: 'trip_1' }, places: [{ id: 'p_1' }] },
                },
                remote: { revision: 9 },
            },
        });
        expect(mockDbPut).toHaveBeenCalledWith('trips', { id: 'trip_1', name: 'x' });
        expect(mockDbPut).toHaveBeenCalledWith('placeItems', { id: 'p_1', name: 'x' });
        expect(clearedEvent).toHaveBeenCalled();

        // keep-theirs on item CAS conflict must NOT downgrade channel lastSyncedRevision
        mockSetRev.mockClear();
        await resolveOutboxConflict({
            choice: 'keep-theirs',
            endpointUrl: 'https://api.test',
            apiToken: 'tok_1',
            conflict: {
                item: { id: 'ob_2', channel: 'tokyo' },
                remote: { revision: 3, data: {} },
                rawConflict: { type: 'places', id: 'p_1', currentVersion: 3 },
            },
        });
        expect(mockSetRev).not.toHaveBeenCalled();
        window.removeEventListener('treklite:remote-versions-synced', clearedEvent);
    });
});
