import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const mockOfflineState = { offline: false };

vi.mock('../../sync/offlineModeService.js', () => ({
    isEffectivelyOffline: () => mockOfflineState.offline,
}));

const mockEnqueueOfflineWrite = vi.fn(async () => ({
    id: 'ob_1',
    idempotencyKey: 'idem_1',
}));

vi.mock('../../sync/offlineOutboxService.js', () => ({
    enqueueOfflineWrite: (...args) => mockEnqueueOfflineWrite(...args),
}));

vi.mock('../../auth/teamAuthService.js', () => ({
    getStoredTeamJwt: () => 'team-jwt-token',
    fetchWithTeamAuthRetry: (url, init) => global.fetch(url, init),
}));

import { STORAGE_KEYS } from '../../../constants/storageKeys.js';
import {
    getDefaultApiSyncConfig,
    getStoredApiSyncConfig,
    saveApiSyncConfig,
    getLastSyncedRevision,
    setLastSyncedRevision,
    pullFromIngestApi,
    pushToIngestApi,
    listSubKeys,
    createSubKey,
    revokeSubKey,
    listRemoteChannels,
    checkApiWhoAmI,
    patchIngestItem,
    deleteIngestItem,
    buildCategorizedCurlExamples,
    buildIngestCurlExamples,
    uploadMediaToR2,
    listMediaFromR2,
    deleteMediaFromR2,
    signMediaBatch,
    parseReceiptWithWorkersAI,
    parseBookingWithWorkersAI,
    requestRealtimeTicket,
    pullTripOps,
    patchTripOps,
    connectTripRealtime,
    createLiveShareLink,
    fetchLiveTripOps,
    connectLiveViewerRealtime,
} from '../ingestApiService.js';

function jsonRes(body, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

describe('ingestApiService extended coverage', () => {
    let originalFetch;
    let originalWebSocket;

    beforeEach(() => {
        mockOfflineState.offline = false;
        mockEnqueueOfflineWrite.mockClear();
        window.localStorage.clear();
        originalFetch = global.fetch;
        originalWebSocket = global.WebSocket;
        global.fetch = vi.fn();
    });

    afterEach(() => {
        global.fetch = originalFetch;
        global.WebSocket = originalWebSocket;
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    describe('config and revision storage', () => {
        it('returns defaults and handles valid/invalid stored JSON', () => {
            const def = getDefaultApiSyncConfig();
            expect(def.channel).toBe('default');
            expect(def.importMode).toBe('merge');
            expect(getStoredApiSyncConfig()).toEqual(def);

            window.localStorage.setItem(STORAGE_KEYS.API_SYNC_CONFIG, '{bad-json');
            expect(getStoredApiSyncConfig()).toEqual(def);

            const saved = saveApiSyncConfig({
                endpointUrl: 'https://api.example.com///',
                apiToken: 'tok-123',
                channel: '  tokyo-2026  ',
            });
            expect(saved.endpointUrl).toBe('https://api.example.com');
            expect(saved.channel).toBe('tokyo-2026');
            expect(getStoredApiSyncConfig().channel).toBe('tokyo-2026');

            const blankCh = saveApiSyncConfig({ endpointUrl: '', channel: '   ' });
            expect(blankCh.channel).toBe('default');
            expect(blankCh.endpointUrl).toBe(def.endpointUrl);
        });

        it('tracks revision per channel and dispatches CustomEvent', () => {
            expect(getLastSyncedRevision('tokyo')).toBe(0);
            const events = [];
            const handler = (e) => events.push(e.detail);
            window.addEventListener('treklite:sync-revision-updated', handler);
            setLastSyncedRevision('tokyo', 42);
            window.removeEventListener('treklite:sync-revision-updated', handler);

            expect(getLastSyncedRevision('tokyo')).toBe(42);
            expect(events).toEqual([{ channel: 'tokyo', revision: 42 }]);

            window.localStorage.setItem(STORAGE_KEYS.API_SYNC_LAST_REVISION, '{oops');
            expect(getLastSyncedRevision('tokyo')).toBe(0);
        });
    });

    describe('pullFromIngestApi & pushToIngestApi', () => {
        it('short-circuits pull when offline and pulls with sinceRevision online', async () => {
            mockOfflineState.offline = true;
            const offlineRes = await pullFromIngestApi({ channel: 'demo' });
            expect(offlineRes.offlineSkipped).toBe(true);
            expect(global.fetch).not.toHaveBeenCalled();

            mockOfflineState.offline = false;
            global.fetch.mockResolvedValueOnce(jsonRes({ success: true, hasUpdate: true, revision: 5, data: {} }));
            const res = await pullFromIngestApi({
                endpointUrl: 'https://w.test/',
                apiToken: 'sec-1',
                channel: 'tokyo',
                sinceRevision: 3,
            });
            expect(res.revision).toBe(5);
            const [calledUrl, calledInit] = global.fetch.mock.calls[0];
            expect(calledUrl).toBe('https://w.test/api/v1/ingest?channel=tokyo&sinceRevision=3');
            expect(calledInit.headers.Authorization).toBe('Bearer sec-1');
            expect(calledInit.headers['X-API-Key']).toBe('sec-1');
        });

        it('throws on missing token without cookie auth and propagates HTTP status', async () => {
            await expect(
                pullFromIngestApi({ apiToken: '', allowCookieAuth: false }),
            ).rejects.toThrow('API Secret Token');

            global.fetch.mockResolvedValueOnce(jsonRes({ error: 'Unauthorized' }, 401));
            await expect(
                pullFromIngestApi({ endpointUrl: 'https://w.test', apiToken: 'bad', channel: 'c1' }),
            ).rejects.toMatchObject({ message: 'Unauthorized', status: 401 });
        });

        it('queues push offline and attaches If-Match & idempotency headers online', async () => {
            mockOfflineState.offline = true;
            const offRes = await pushToIngestApi({
                channel: 'tokyo',
                payload: { activities: [] },
                mode: 'merge',
                baseRevision: 7,
            });
            expect(offRes).toMatchObject({ queuedOffline: true, outboxId: 'ob_1', idempotencyKey: 'idem_1' });
            expect(mockEnqueueOfflineWrite).toHaveBeenCalledTimes(1);

            mockOfflineState.offline = false;
            global.fetch.mockResolvedValueOnce(jsonRes({ success: true, revision: 8 }));
            await pushToIngestApi({
                endpointUrl: 'https://w.test',
                apiToken: 'tok',
                channel: 'tokyo',
                payload: { trip: {} },
                mode: 'replace',
                baseRevision: 7,
                idempotencyKey: 'custom-idem',
            });
            const [url1, init1] = global.fetch.mock.calls[0];
            expect(url1).toBe('https://w.test/api/v1/ingest?channel=tokyo&mode=replace');
            expect(init1.headers['If-Match']).toBe('7');
            expect(init1.headers['X-Idempotency-Key']).toBe('custom-idem');

            // forceOverwrite omits If-Match
            global.fetch.mockResolvedValueOnce(jsonRes({ success: true, revision: 9 }));
            await pushToIngestApi({
                endpointUrl: 'https://w.test',
                apiToken: 'tok',
                channel: 'tokyo',
                payload: {},
                baseRevision: 7,
                forceOverwrite: true,
            });
            expect(global.fetch.mock.calls[1][1].headers['If-Match']).toBeUndefined();

            // 409 conflict
            global.fetch.mockResolvedValueOnce(jsonRes({ error: 'Conflict', currentRevision: 12 }, 409));
            await expect(
                pushToIngestApi({ endpointUrl: 'https://w.test', apiToken: 'tok', channel: 'tokyo', payload: {} }),
            ).rejects.toMatchObject({ status: 409, conflict: true, serverRevision: 12 });
        });
    });

    describe('sub-keys, channels, whoami, patch/delete', () => {
        it('covers listSubKeys, createSubKey, revokeSubKey, checkApiWhoAmI', async () => {
            global.fetch
                .mockResolvedValueOnce(jsonRes({ keys: [{ id: 'k1' }] }))
                .mockResolvedValueOnce(jsonRes({ error: 'Forbidden' }, 403))
                .mockResolvedValueOnce(jsonRes({ key: { id: 'k2', token: 'plain' } }))
                .mockResolvedValueOnce(jsonRes({ error: 'Bad key' }, 400))
                .mockResolvedValueOnce(jsonRes({ success: true }))
                .mockResolvedValueOnce(jsonRes({ error: 'Not found' }, 404))
                .mockResolvedValueOnce(jsonRes({ role: 'admin', permissions: ['*'] }))
                .mockResolvedValueOnce(jsonRes({ error: 'Invalid' }, 401));

            expect(await listSubKeys({ endpointUrl: 'https://w.test', apiToken: 'm' })).toEqual([{ id: 'k1' }]);
            await expect(listSubKeys({ endpointUrl: 'https://w.test', apiToken: 'm' })).rejects.toThrow('Forbidden');

            expect(await createSubKey({ endpointUrl: 'https://w.test', apiToken: 'm', label: 'Agent', expiresInDays: 7 })).toEqual({ id: 'k2', token: 'plain' });
            await expect(createSubKey({ endpointUrl: 'https://w.test', apiToken: 'm', label: 'Bad' })).rejects.toThrow('Bad key');

            expect(await revokeSubKey({ endpointUrl: 'https://w.test', apiToken: 'm', keyId: 'k2' })).toEqual({ success: true });
            await expect(revokeSubKey({ endpointUrl: 'https://w.test', apiToken: 'm', keyId: 'k9' })).rejects.toThrow('Not found');

            expect(await checkApiWhoAmI({ endpointUrl: 'https://w.test', apiToken: 'm' })).toMatchObject({ role: 'admin' });
            await expect(checkApiWhoAmI({ endpointUrl: 'https://w.test', apiToken: 'bad' })).rejects.toThrow('Invalid');
        });

        it('covers listRemoteChannels offline, items fallback, 401 cookie retry, and error', async () => {
            mockOfflineState.offline = true;
            expect(await listRemoteChannels({ endpointUrl: 'https://w.test' })).toEqual({
                channels: [],
                items: [],
                offline: true,
            });

            mockOfflineState.offline = false;
            global.fetch.mockResolvedValueOnce(jsonRes({ channels: ['a', 'b'], authRole: 'admin' }));
            const chRes = await listRemoteChannels({ endpointUrl: 'https://w.test', apiToken: 'tok' });
            expect(chRes.channels).toEqual(['a', 'b']);
            expect(chRes.items).toHaveLength(2);
            expect(chRes.items[0].channel).toBe('a');

            // 401 fallback to cookie retry
            global.fetch
                .mockResolvedValueOnce(jsonRes({ error: 'Expired' }, 401))
                .mockResolvedValueOnce(jsonRes({ channels: ['c'], items: [{ channel: 'c', title: 'C' }] }));
            const retryRes = await listRemoteChannels({
                endpointUrl: 'https://w.test',
                apiToken: 'stale',
                fallbackToCookieOn401: true,
                fallbackToken: 'fresh',
            });
            expect(retryRes.channels).toEqual(['c']);
            expect(global.fetch).toHaveBeenCalledTimes(3);

            // hard failure
            global.fetch.mockResolvedValueOnce(jsonRes({ error: 'Boom' }, 500));
            await expect(listRemoteChannels({ endpointUrl: 'https://w.test', apiToken: 'tok' })).rejects.toMatchObject({ status: 500 });
        });

        it('covers patchIngestItem and deleteIngestItem', async () => {
            global.fetch
                .mockResolvedValueOnce(jsonRes({ success: true, dryRun: true }))
                .mockResolvedValueOnce(jsonRes({ error: 'Patch err' }, 400))
                .mockResolvedValueOnce(jsonRes({ success: true, deleted: true }))
                .mockResolvedValueOnce(jsonRes({ error: 'Del err' }, 403));

            const patched = await patchIngestItem({
                endpointUrl: 'https://w.test',
                apiToken: 'tok',
                channel: 'tokyo',
                payload: { todo: { id: 't1', isDone: true } },
                dryRun: true,
            });
            expect(patched.dryRun).toBe(true);
            expect(global.fetch.mock.calls[0][0]).toContain('dryRun=true');
            await expect(patchIngestItem({ endpointUrl: 'https://w.test', apiToken: 'tok', payload: {} })).rejects.toThrow('Patch err');

            const del = await deleteIngestItem({
                endpointUrl: 'https://w.test',
                apiToken: 'tok',
                channel: 'tokyo',
                type: 'activities',
                id: 'a1',
            });
            expect(del.deleted).toBe(true);
            expect(global.fetch.mock.calls[2][0]).toContain('type=activities&id=a1');
            await expect(deleteIngestItem({ endpointUrl: 'https://w.test', apiToken: 'tok', type: 'activities', id: 'a1' })).rejects.toThrow('Del err');
        });
    });

    describe('cURL builders', () => {
        it('generates categorized and legacy curl examples', () => {
            const cat = buildCategorizedCurlExamples({
                endpointUrl: 'https://w.test/',
                apiToken: 'my-tok',
                channel: 'tokyo-2026',
            });
            expect(Object.keys(cat)).toEqual(['quick_write', 'patch_delete', 'query_export', 'admin_diag']);
            expect(cat.quick_write).toContain('tokyo-2026');
            expect(cat.quick_write).toContain('my-tok');
            expect(cat.patch_delete).toContain('dryRun=true');
            expect(cat.query_export).toContain('format=ics');
            expect(cat.admin_diag).toContain('/api/v1/whoami');

            const legacy = buildIngestCurlExamples({
                endpointUrl: 'https://w.test/',
                apiToken: 'tok2',
                channel: 'osaka',
            });
            expect(legacy).toContain('channel=osaka');
            expect(legacy).toContain('tok2');
        });
    });

    describe('R2 media & Workers AI', () => {
        it('covers uploadMediaToR2, listMediaFromR2, deleteMediaFromR2, signMediaBatch', async () => {
            const file = new Blob(['hello'], { type: 'image/png' });
            mockOfflineState.offline = true;
            await expect(uploadMediaToR2({ endpointUrl: 'https://w.test', file })).rejects.toThrow('離線');
            expect(await listMediaFromR2({ endpointUrl: 'https://w.test' })).toMatchObject({ offline: true, items: [] });
            expect(await deleteMediaFromR2({ endpointUrl: 'https://w.test', mediaId: 'm1' })).toEqual({ success: false });
            expect(await signMediaBatch({ endpointUrl: 'https://w.test', ids: ['m1'] })).toEqual({ urls: {} });

            mockOfflineState.offline = false;
            expect(await deleteMediaFromR2({ endpointUrl: 'https://w.test', mediaId: '' })).toEqual({ success: false });
            expect(await signMediaBatch({ endpointUrl: 'https://w.test', ids: [] })).toEqual({ urls: {} });

            global.fetch
                .mockResolvedValueOnce(jsonRes({ success: true, id: 'm1', url: 'https://signed' }))
                .mockResolvedValueOnce(jsonRes({ error: 'Upload fail' }, 413))
                .mockResolvedValueOnce(jsonRes({ items: [{ id: 'm1' }] }))
                .mockResolvedValueOnce(jsonRes({ error: 'List fail' }, 500))
                .mockResolvedValueOnce(jsonRes({ success: true }))
                .mockResolvedValueOnce(jsonRes({ error: 'Del fail' }, 404))
                .mockResolvedValueOnce(jsonRes({ urls: { m1: 'https://s2' } }))
                .mockResolvedValueOnce(jsonRes({ error: 'nope' }, 500));

            expect(await uploadMediaToR2({ endpointUrl: 'https://w.test', apiToken: 't', channel: 'c', file })).toMatchObject({ id: 'm1' });
            expect(global.fetch.mock.calls[0][1].headers['Content-Type']).toBeUndefined();
            await expect(uploadMediaToR2({ endpointUrl: 'https://w.test', apiToken: 't', file })).rejects.toThrow('Upload fail');

            expect(await listMediaFromR2({ endpointUrl: 'https://w.test', apiToken: 't', channel: 'c' })).toEqual({ success: true, items: [{ id: 'm1' }] });
            await expect(listMediaFromR2({ endpointUrl: 'https://w.test', apiToken: 't' })).rejects.toMatchObject({ status: 500 });

            expect(await deleteMediaFromR2({ endpointUrl: 'https://w.test', apiToken: 't', mediaId: 'm1' })).toEqual({ success: true });
            await expect(deleteMediaFromR2({ endpointUrl: 'https://w.test', apiToken: 't', mediaId: 'm1' })).rejects.toThrow('Del fail');

            expect(await signMediaBatch({ endpointUrl: 'https://w.test', apiToken: 't', ids: ['m1'] })).toEqual({ urls: { m1: 'https://s2' } });
            expect(await signMediaBatch({ endpointUrl: 'https://w.test', apiToken: 't', ids: ['m1'] })).toEqual({ urls: {} });
        });

        it('covers parseReceiptWithWorkersAI and parseBookingWithWorkersAI', async () => {
            mockOfflineState.offline = true;
            await expect(parseReceiptWithWorkersAI({ endpointUrl: 'https://w.test', apiToken: 't', imageBase64: 'abc' })).rejects.toThrow('離線');
            await expect(parseBookingWithWorkersAI({ endpointUrl: 'https://w.test', text: 'CI222' })).rejects.toThrow('離線');

            mockOfflineState.offline = false;
            await expect(parseBookingWithWorkersAI({ endpointUrl: 'https://w.test', text: '   ' })).rejects.toThrow('文字內容不可為空');

            global.fetch
                .mockResolvedValueOnce(jsonRes({ receipt: { title: 'Ramen', amount: 1200 } }))
                .mockResolvedValueOnce(jsonRes({ error: 'Quota exceeded' }, 429))
                .mockResolvedValueOnce(jsonRes({ booking: { type: 'flight' } }))
                .mockResolvedValueOnce(jsonRes({ error: 'AI fail' }, 500));

            expect(await parseReceiptWithWorkersAI({ endpointUrl: 'https://w.test', apiToken: 't', imageBase64: 'abc' })).toMatchObject({ receipt: { title: 'Ramen' } });
            await expect(parseReceiptWithWorkersAI({ endpointUrl: 'https://w.test', apiToken: 't', imageBase64: 'abc' })).rejects.toThrow('Quota exceeded');

            expect(await parseBookingWithWorkersAI({ endpointUrl: 'https://w.test', apiToken: 't', text: 'Flight CI222' })).toMatchObject({ booking: { type: 'flight' } });
            await expect(parseBookingWithWorkersAI({ endpointUrl: 'https://w.test', text: 'Hotel' })).rejects.toThrow('AI fail');
        });
    });

    describe('realtime ticket, ops, live share & WebSocket', () => {
        it('covers requestRealtimeTicket, pullTripOps, patchTripOps, createLiveShareLink, fetchLiveTripOps', async () => {
            global.fetch
                .mockResolvedValueOnce(jsonRes({ ticket: 'wst_1', wsPath: '/api/v1/realtime?ticket=wst_1' }))
                .mockResolvedValueOnce(jsonRes({ error: 'Unauthorized' }, 401));
            expect(await requestRealtimeTicket({ endpointUrl: 'https://w.test', apiToken: 't', channel: 'c' })).toMatchObject({ ticket: 'wst_1' });
            await expect(requestRealtimeTicket({ endpointUrl: 'https://w.test', channel: 'c' })).rejects.toMatchObject({ status: 401 });

            // pullTripOps
            mockOfflineState.offline = true;
            await expect(pullTripOps({ endpointUrl: 'https://w.test', channel: 'c' })).rejects.toThrow('離線');
            mockOfflineState.offline = false;
            global.fetch
                .mockResolvedValueOnce(jsonRes({ ops: [{ id: 'o1' }], revision: 2 }))
                .mockResolvedValueOnce(jsonRes({ error: 'Ops fail' }, 500));
            expect(await pullTripOps({ endpointUrl: 'https://w.test', apiToken: 't', channel: 'c', sinceRevision: 1, type: 'places' })).toMatchObject({ revision: 2 });
            expect(global.fetch.mock.calls[2][0]).toContain('type=places');
            await expect(pullTripOps({ endpointUrl: 'https://w.test', channel: 'c' })).rejects.toThrow('Ops fail');

            // patchTripOps
            expect(await patchTripOps({ ops: [] })).toEqual({ success: true, appliedCount: 0 });
            mockOfflineState.offline = true;
            expect(await patchTripOps({ ops: [{ type: 'places', id: 'p1' }] })).toEqual({ queuedOffline: true, appliedCount: 0 });
            mockOfflineState.offline = false;
            global.fetch
                .mockResolvedValueOnce(jsonRes({ success: true, appliedCount: 1 }))
                .mockResolvedValueOnce(jsonRes({ error: 'Conflict', conflict: { id: 'p1' } }, 409));
            expect(await patchTripOps({ endpointUrl: 'https://w.test', apiToken: 't', channel: 'c', ops: [{ id: 'p1' }] })).toMatchObject({ appliedCount: 1 });
            await expect(patchTripOps({ endpointUrl: 'https://w.test', channel: 'c', ops: [{ id: 'p1' }] })).rejects.toMatchObject({ status: 409, conflict: { id: 'p1' } });

            // live share
            global.fetch
                .mockResolvedValueOnce(jsonRes({ shareUrl: 'https://trip/live' }))
                .mockResolvedValueOnce(jsonRes({ error: 'Forbidden' }, 403))
                .mockResolvedValueOnce(jsonRes({ ops: [], revision: 10 }))
                .mockResolvedValueOnce(jsonRes({ error: 'Expired' }, 410));
            expect(await createLiveShareLink({ endpointUrl: 'https://w.test', apiToken: 't', channel: 'c', includeCosts: true })).toMatchObject({ shareUrl: 'https://trip/live' });
            await expect(createLiveShareLink({ endpointUrl: 'https://w.test', channel: 'c' })).rejects.toThrow('Forbidden');

            await expect(fetchLiveTripOps({ endpointUrl: 'https://w.test', channel: 'c', token: '' })).rejects.toThrow('缺少即時觀看參數');
            expect(await fetchLiveTripOps({ endpointUrl: 'https://w.test', channel: 'c', token: 'lt_1', sinceRevision: 5 })).toMatchObject({ revision: 10 });
            await expect(fetchLiveTripOps({ endpointUrl: 'https://w.test', channel: 'c', token: 'bad' })).rejects.toThrow('Expired');
        });

        it('connects TripRealtime WebSocket, dispatches events, stops on 401 and cleans up', async () => {
            const createdSockets = [];
            class MockWS {
                static OPEN = 1;
                static CONNECTING = 0;
                constructor(url) {
                    this.url = url;
                    this.readyState = 1;
                    this.send = vi.fn();
                    this.close = vi.fn();
                    createdSockets.push(this);
                }
            }
            global.WebSocket = MockWS;

            global.fetch.mockResolvedValueOnce(jsonRes({ ticket: 'tkt_1', wsPath: '/api/v1/realtime?ticket=tkt_1' }));
            const events = [];
            const disconnect = connectTripRealtime({
                endpointUrl: 'https://w.test',
                apiToken: 'tok',
                channel: 'tokyo',
                onStatusChange: (s) => events.push(['status', s]),
                onPresence: (c, m) => events.push(['presence', c, m.length]),
                onOpApplied: (m) => events.push(['op', m.id]),
                onRevisionBumped: (m) => events.push(['rev', m.revision]),
                onMemberRevoked: (m) => events.push(['revoked', m.type]),
            });

            await vi.waitFor(() => expect(createdSockets).toHaveLength(1));
            const ws = createdSockets[0];
            expect(ws.url).toBe('wss://w.test/api/v1/realtime?ticket=tkt_1');
            ws.onopen();
            ws.onmessage({ data: 'pong' });
            ws.onmessage({ data: '{not-json' });
            ws.onmessage({ data: JSON.stringify({ type: 'presence', count: 2, members: ['a', 'b'] }) });
            ws.onmessage({ data: JSON.stringify({ type: 'op_applied', id: 'op1' }) });
            ws.onmessage({ data: JSON.stringify({ type: 'revision_bumped', revision: 9 }) });
            ws.onmessage({ data: JSON.stringify({ type: 'member_revoked' }) });

            expect(events).toContainEqual(['status', 'connected']);
            expect(events).toContainEqual(['presence', 2, 2]);
            expect(events).toContainEqual(['op', 'op1']);
            expect(events).toContainEqual(['rev', 9]);
            expect(events).toContainEqual(['revoked', 'member_revoked']);
            disconnect();

            // 401 stops retries cleanly
            global.fetch.mockResolvedValueOnce(jsonRes({ error: 'No auth' }, 401));
            const statuses401 = [];
            const d2 = connectTripRealtime({
                endpointUrl: 'https://w.test',
                channel: 'tokyo',
                onStatusChange: (s) => statuses401.push(s),
            });
            await vi.waitFor(() => expect(statuses401).toContain('disconnected'));
            expect(createdSockets).toHaveLength(1);
            d2();
        });

        it('connects LiveViewerRealtime WebSocket and handles messages & cleanup', async () => {
            const sockets = [];
            class MockWS {
                static OPEN = 1;
                constructor(url) {
                    this.url = url;
                    this.readyState = 1;
                    this.send = vi.fn();
                    this.close = vi.fn();
                    sockets.push(this);
                }
            }
            global.WebSocket = MockWS;

            // Missing token returns noop cleanup
            const noop = connectLiveViewerRealtime({ endpointUrl: 'https://w.test', token: '' });
            expect(typeof noop).toBe('function');
            noop();

            global.fetch.mockResolvedValueOnce(jsonRes({ ticket: 'vt_1' }));
            const updates = [];
            const presences = [];
            const statuses = [];
            const stop = connectLiveViewerRealtime({
                endpointUrl: 'https://w.test',
                channel: 'tokyo',
                token: 'share-tok',
                onUpdate: (m) => updates.push(m),
                onPresence: (c) => presences.push(c),
                onStatusChange: (s) => statuses.push(s),
            });

            await vi.waitFor(() => expect(sockets).toHaveLength(1));
            const ws = sockets[0];
            expect(ws.url).toBe('wss://w.test/api/v1/realtime?ticket=vt_1');
            ws.onopen();
            ws.onmessage({ data: 'pong' });
            ws.onmessage({ data: JSON.stringify({ type: 'presence', count: 3 }) });
            ws.onmessage({ data: JSON.stringify({ type: 'op_applied', revision: 4 }) });
            ws.onmessage({ data: JSON.stringify({ type: 'revision_bumped', revision: 5 }) });

            expect(statuses).toContain('connected');
            expect(presences).toEqual([3]);
            expect(updates).toHaveLength(2);
            stop();
            expect(ws.close).toHaveBeenCalled();
        });
    });
});
