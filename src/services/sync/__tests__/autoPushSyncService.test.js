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

    it('applyRemoteOps syncs remote MCP activities op to onGlobalDataOps and updates linked place_<actId> with boundTripId', async () => {
        const { getDB } = await import('../../db');
        const mockDb = await getDB();
        mockDb.get.mockImplementation(async (storeName, id) => {
            if (storeName === STORES.TRIPS && id === 'trip_local_1') {
                return { id: 'trip_local_1', title: 'Tokyo', startDate: '2026-12-23' };
            }
            if (storeName === STORES.PLACE_ITEMS && id === 'place_act-1224-05') {
                return {
                    id: 'place_act-1224-05',
                    tripId: 'trip_local_1',
                    dayIndex: 1,
                    name: '丸之內點燈',
                    lat: 35.6812,
                    lng: 139.7649,
                    time: '20:15',
                    notes: '舊版備註',
                    alternatives: [{ id: 'alt1', name: '東京車站地下街' }],
                };
            }
            return null;
        });

        const onGlobalDataOps = vi.fn();
        const onRemoteApplied = vi.fn();
        const ctrl = createAutoPushController({
            tripId: 'trip_local_1',
            channel: 'tokyo-2026',
            onGlobalDataOps,
            onRemoteApplied,
        });

        await ctrl.applyRemoteOps({
            type: 'op_applied',
            channel: 'tokyo-2026',
            revision: 34,
            actor: 'mcp:Master Admin Token',
            ops: [
                {
                    op: 'upsert',
                    type: 'activities',
                    id: 'act-1224-05',
                    data: {
                        id: 'act-1224-05',
                        title: '丸之內點燈',
                        startDate: '2026-12-24',
                        time: '20:00',
                        notes: 'WebSocket 秒同步：21:00–22:00 收攤',
                    },
                },
            ],
        });
        ctrl.stop();

        expect(onGlobalDataOps).toHaveBeenCalledTimes(1);
        expect(onRemoteApplied).toHaveBeenCalledTimes(1);
        const placePutCall = mockDb.put.mock.calls.find(
            ([store, rec]) => store === STORES.PLACE_ITEMS && rec?.id === 'place_act-1224-05'
        );
        expect(placePutCall).toBeTruthy();
        expect(placePutCall[1]).toMatchObject({
            id: 'place_act-1224-05',
            tripId: 'trip_local_1',
            time: '20:00',
            notes: 'WebSocket 秒同步：21:00–22:00 收攤',
            lat: 35.6812,
            lng: 139.7649,
        });
        expect(placePutCall[1].alternatives).toHaveLength(1);
    });

    it('CR-P0-1: maps trips/dayPlans/packing/journals to /api/v1/ingest schema keys when queueing outbox', async () => {
        mockPatchTripOps.mockRejectedValueOnce(new TypeError('Failed to fetch'));

        const ctrl = createAutoPushController({
            tripId: 'trip_1',
            channel: 'tokyo-2026',
        });

        window.dispatchEvent(new CustomEvent('treklite:local-mutation', {
            detail: { storeName: STORES.TRIPS, id: 'trip_1', op: 'put', data: { id: 'trip_1', title: 'Updated Tokyo' } },
        }));
        window.dispatchEvent(new CustomEvent('treklite:local-mutation', {
            detail: { storeName: STORES.DAY_PLANS, id: 'day_1', op: 'put', data: { id: 'day_1', tripId: 'trip_1', title: 'Day 1' } },
        }));
        window.dispatchEvent(new CustomEvent('treklite:local-mutation', {
            detail: { storeName: STORES.PACKING_ITEMS, id: 'pk_1', op: 'put', data: { id: 'pk_1', tripId: 'trip_1', itemName: 'Passport' } },
        }));
        window.dispatchEvent(new CustomEvent('treklite:local-mutation', {
            detail: { storeName: STORES.JOURNAL_ENTRIES, id: 'j_1', op: 'put', data: { id: 'j_1', tripId: 'trip_1', title: 'Great ramen' } },
        }));

        await ctrl.flushNow();
        ctrl.stop();

        expect(mockEnqueueOfflineWrite).toHaveBeenCalledTimes(1);
        const queuedPayload = mockEnqueueOfflineWrite.mock.calls[0][0].payload;
        expect(queuedPayload.trip).toEqual({ id: 'trip_1', title: 'Updated Tokyo' });
        expect(queuedPayload.days).toEqual([{ id: 'day_1', tripId: 'trip_1', title: 'Day 1' }]);
        expect(queuedPayload.packingItems).toEqual([{ id: 'pk_1', tripId: 'trip_1', itemName: 'Passport' }]);
        expect(queuedPayload.journalEntries).toEqual([{ id: 'j_1', tripId: 'trip_1', title: 'Great ramen' }]);
        expect(queuedPayload.trips).toBeUndefined();
        expect(queuedPayload.dayPlans).toBeUndefined();
        expect(queuedPayload.packing).toBeUndefined();
        expect(queuedPayload.journals).toBeUndefined();
    });

    it('QA-P1-3: covers 401/403 outbox + auth error event, stop() mid-debounce flush, R-02 cross-trip isolation, R-07 dirty guard, and remote activity delete cascade', async () => {
        // 1. 401 queues to outbox and dispatches treklite:sync-auth-error
        const authErr = new Error('expired');
        authErr.status = 401;
        mockPatchTripOps.mockRejectedValueOnce(authErr);
        const authErrListener = vi.fn();
        window.addEventListener('treklite:sync-auth-error', authErrListener);

        const ctrl = createAutoPushController({ tripId: 'trip_1', channel: 'tokyo-2026' });
        window.dispatchEvent(new CustomEvent('treklite:local-mutation', {
            detail: { storeName: STORES.PLACE_ITEMS, id: 'p_auth', op: 'put', data: { id: 'p_auth', tripId: 'trip_1', name: 'Tokyo Tower' } },
        }));
        await ctrl.flushNow();
        window.removeEventListener('treklite:sync-auth-error', authErrListener);
        expect(authErrListener).toHaveBeenCalledTimes(1);
        expect(mockEnqueueOfflineWrite).toHaveBeenCalledTimes(1);

        // 2. R-02 cross-trip isolation: mutation for another tripId must be ignored
        window.dispatchEvent(new CustomEvent('treklite:local-mutation', {
            detail: { storeName: STORES.PLACE_ITEMS, id: 'p_other', op: 'put', data: { id: 'p_other', tripId: 'trip_other', name: 'Osaka Castle' } },
        }));
        expect(ctrl.isPendingKey('places', 'p_other')).toBe(false);

        // 3. R-07 Local Dirty Guard: pending key must NOT be overwritten by remote op_applied
        const { getDB } = await import('../../db');
        const mockDb = await getDB();
        mockDb.put.mockClear();
        window.dispatchEvent(new CustomEvent('treklite:local-mutation', {
            detail: { storeName: STORES.PLACE_ITEMS, id: 'p_dirty', op: 'put', data: { id: 'p_dirty', tripId: 'trip_1', name: 'Local Edit' } },
        }));
        await ctrl.applyRemoteOps({
            channel: 'tokyo-2026',
            revision: 99,
            ops: [{ op: 'upsert', type: 'places', id: 'p_dirty', data: { id: 'p_dirty', name: 'Remote Old' } }],
        });
        expect(mockDb.put).not.toHaveBeenCalled();

        // 4. Remote activity delete cascades to place_<actId>
        mockDb.delete.mockClear();
        await ctrl.applyRemoteOps({
            channel: 'tokyo-2026',
            revision: 100,
            ops: [{ op: 'delete', type: 'activities', id: 'act_del_99' }],
        });
        expect(mockDb.delete).toHaveBeenCalledWith(STORES.PLACE_ITEMS, 'place_act_del_99');

        // 5. stop() mid-debounce flushes pending ops into syncOutbox instead of dropping
        mockEnqueueOfflineWrite.mockClear();
        ctrl.stop();
        expect(mockEnqueueOfflineWrite).toHaveBeenCalledTimes(1);
        expect(mockEnqueueOfflineWrite.mock.calls[0][0].payload.places[0].id).toBe('p_dirty');
    });

    it('prevents infinite 409 loop: never downgrades itemVersions, stamps _remoteVersion on 409, and honors treklite:remote-versions-synced', async () => {
        const conflictErr = new Error('conflict');
        conflictErr.status = 409;
        conflictErr.conflict = {
            type: 'places',
            id: 'place_loop',
            expectedVersion: 2,
            currentVersion: 9,
            currentData: { id: 'place_loop', tripId: 'trip_1', name: 'Cloud v9' },
        };
        mockPatchTripOps.mockRejectedValueOnce(conflictErr);
        const onConflict = vi.fn();

        const ctrl = createAutoPushController({ tripId: 'trip_1', channel: 'tokyo-2026', onConflict });

        // 1. Trigger 409 conflict -> remote.data carries _remoteVersion: 9 & itemVersions updated to 9
        window.dispatchEvent(new CustomEvent('treklite:local-mutation', {
            detail: { storeName: STORES.PLACE_ITEMS, id: 'place_loop', op: 'put', data: { id: 'place_loop', tripId: 'trip_1', name: 'Local v2', _remoteVersion: 2 } },
        }));
        await ctrl.flushNow();

        expect(onConflict).toHaveBeenCalledTimes(1);
        expect(onConflict.mock.calls[0][0].remote.data.places[0]._remoteVersion).toBe(9);

        // 2. Subsequent edit with stale React state (_remoteVersion: 2) must send baseVersion: 9 (never downgrade)
        mockPatchTripOps.mockResolvedValueOnce({ revision: 10, ops: [{ op: 'upsert', type: 'places', id: 'place_loop', version: 10 }] });
        window.dispatchEvent(new CustomEvent('treklite:local-mutation', {
            detail: { storeName: STORES.PLACE_ITEMS, id: 'place_loop', op: 'put', data: { id: 'place_loop', tripId: 'trip_1', name: 'Local Retry', _remoteVersion: 2 } },
        }));
        await ctrl.flushNow();
        expect(mockPatchTripOps.mock.calls[1][0].ops[0].baseVersion).toBe(9);

        // 3. After keep-mine / full import clears versions, next mutation without _remoteVersion sends NO stale baseVersion
        window.dispatchEvent(new CustomEvent('treklite:remote-versions-synced', { detail: { clearAll: true } }));
        mockPatchTripOps.mockResolvedValueOnce({ revision: 11, ops: [{ op: 'upsert', type: 'places', id: 'place_loop', version: 11 }] });
        window.dispatchEvent(new CustomEvent('treklite:local-mutation', {
            detail: { storeName: STORES.PLACE_ITEMS, id: 'place_loop', op: 'put', data: { id: 'place_loop', tripId: 'trip_1', name: 'Local Fresh' } },
        }));
        await ctrl.flushNow();
        expect(mockPatchTripOps.mock.calls[2][0].ops[0].baseVersion).toBeUndefined();

        ctrl.stop();
    });
});
