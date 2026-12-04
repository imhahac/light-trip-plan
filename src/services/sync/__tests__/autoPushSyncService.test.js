import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createAutoPushController, STORE_TO_OP_TYPE } from '../autoPushSyncService';
import { STORES } from '../../db';

vi.mock('../../db', async () => {
    const mockDb = {
        get: vi.fn(async () => ({ id: 'trip_1', title: 'Tokyo' })),
        put: vi.fn(async () => {}),
        delete: vi.fn(async () => {}),
    };
    return {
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
        getDB: vi.fn(async () => mockDb),
        withRemoteSyncGuard: vi.fn(async (fn) => fn()),
    };
});

const mockPatchTripOps = vi.fn();
vi.mock('../../api/ingestApiService', () => ({
    getStoredApiSyncConfig: () => ({ endpointUrl: 'https://trip-api.example.com', apiToken: 'ltp_sk_test' }),
    patchTripOps: (...args) => mockPatchTripOps(...args),
    setLastSyncedRevision: vi.fn(),
}));

vi.mock('../../auth/teamAuthService', () => ({
    getStoredTeamJwt: () => '',
    getStoredTeamUser: () => null,
    resolveTeamApiBaseUrl: (u) => u || 'https://trip-api.example.com',
}));

vi.mock('../offlineModeService', () => ({
    isEffectivelyOffline: () => false,
}));

const mockEnqueueOfflineWrite = vi.fn(async (arg) => ({
    id: 'outbox_mock_1',
    idempotencyKey: 'idem_mock_1',
    ...arg,
}));
vi.mock('../offlineOutboxService', () => ({
    enqueueOfflineWrite: (...args) => mockEnqueueOfflineWrite(...args),
}));

describe('autoPushSyncService (F-04 & F-05 regressions)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('maps STORES.TRIPS to ops type "trips" and sends baseVersion when _remoteVersion is present (F-05 & F-04)', async () => {
        expect(STORE_TO_OP_TYPE[STORES.TRIPS]).toBe('trips');
        mockPatchTripOps.mockResolvedValueOnce({
            success: true,
            revision: 5,
            ops: [{ op: 'upsert', type: 'trips', id: 'trip_1', version: 3 }],
        });

        const onRevisionSynced = vi.fn();
        const ctrl = createAutoPushController({
            tripId: 'trip_1',
            channel: 'tokyo-2026',
            onRevisionSynced,
        });

        window.dispatchEvent(new CustomEvent('treklite:local-mutation', {
            detail: {
                storeName: STORES.TRIPS,
                id: 'trip_1',
                op: 'put',
                data: { id: 'trip_1', title: 'Tokyo 2026', budget: 90000, _remoteVersion: 2 },
            },
        }));

        await ctrl.flushNow();
        ctrl.stop();

        expect(mockPatchTripOps).toHaveBeenCalledTimes(1);
        expect(mockPatchTripOps.mock.calls[0][0].ops[0]).toMatchObject({
            op: 'upsert',
            type: 'trips',
            id: 'trip_1',
            baseVersion: 2,
        });
        expect(onRevisionSynced).toHaveBeenCalledWith(5);
    });

    it('invokes onConflict and queues to syncOutbox on 409 CAS conflict instead of silently swallowing (F-04)', async () => {
        const conflictErr = new Error('單筆版本衝突');
        conflictErr.status = 409;
        conflictErr.conflict = {
            type: 'places',
            id: 'p_1',
            expectedVersion: 2,
            currentVersion: 3,
            currentData: { id: 'p_1', name: '雲端新版景點' },
        };
        mockPatchTripOps.mockRejectedValueOnce(conflictErr);

        const onConflict = vi.fn();
        const onOutboxQueued = vi.fn();
        const ctrl = createAutoPushController({
            tripId: 'trip_1',
            channel: 'tokyo-2026',
            onConflict,
            onOutboxQueued,
        });

        window.dispatchEvent(new CustomEvent('treklite:local-mutation', {
            detail: {
                storeName: STORES.PLACE_ITEMS,
                id: 'p_1',
                op: 'put',
                data: { id: 'p_1', tripId: 'trip_1', name: '本機離線修改', _remoteVersion: 2 },
            },
        }));

        await ctrl.flushNow();
        ctrl.stop();

        expect(mockEnqueueOfflineWrite).toHaveBeenCalledTimes(1);
        expect(onOutboxQueued).toHaveBeenCalledTimes(1);
        expect(onConflict).toHaveBeenCalledTimes(1);
        expect(onConflict.mock.calls[0][0].remote.revision).toBe(3);
    });

    it('queues failed ops to syncOutbox on network error (F-04)', async () => {
        mockPatchTripOps.mockRejectedValueOnce(new TypeError('Failed to fetch'));

        const onOutboxQueued = vi.fn();
        const ctrl = createAutoPushController({
            tripId: 'trip_1',
            channel: 'tokyo-2026',
            onOutboxQueued,
        });

        window.dispatchEvent(new CustomEvent('treklite:local-mutation', {
            detail: {
                storeName: STORES.PLACE_ITEMS,
                id: 'p_2',
                op: 'put',
                data: { id: 'p_2', tripId: 'trip_1', name: '弱網編輯' },
            },
        }));

        await ctrl.flushNow();
        ctrl.stop();

        expect(mockEnqueueOfflineWrite).toHaveBeenCalledTimes(1);
        expect(onOutboxQueued).toHaveBeenCalledTimes(1);
    });

    it('preserves deleteOps in syncOutbox when delete mutations fail offline or on network error', async () => {
        mockPatchTripOps.mockRejectedValueOnce(new TypeError('Failed to fetch'));

        const ctrl = createAutoPushController({
            tripId: 'trip_1',
            channel: 'tokyo-2026',
        });

        window.dispatchEvent(new CustomEvent('treklite:local-mutation', {
            detail: {
                storeName: STORES.PLACE_ITEMS,
                id: 'p_del_1',
                op: 'delete',
                data: { id: 'p_del_1', tripId: 'trip_1' },
            },
        }));

        await ctrl.flushNow();
        ctrl.stop();

        expect(mockEnqueueOfflineWrite).toHaveBeenCalledTimes(1);
        expect(mockEnqueueOfflineWrite.mock.calls[0][0].deleteOps).toEqual([
            { type: 'places', id: 'p_del_1' },
        ]);
    });
});
