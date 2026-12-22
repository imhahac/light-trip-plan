import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { syncToDrive, loadFromDrive } from '../drive';

vi.mock('../../../services/db', () => ({
    exportAllIndexedDBData: vi.fn(async () => ({ trips: [{ id: 'trip_1', title: 'Tokyo' }] })),
}));

describe('Google Drive backup & restore (drive.js)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('syncToDrive creates a new file via POST and renames it via PATCH including trekData', async () => {
        const fetchMock = vi.fn()
            // 1. findDriveFile -> none
            .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ files: [] }) })
            // 2. POST upload
            .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ id: 'drive_new_1' }) })
            // 3. PATCH rename
            .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ id: 'drive_new_1', name: 'reverse-tickets.json' }) });
        vi.stubGlobal('fetch', fetchMock);

        const res = await syncToDrive([{ id: 't1' }], { t1: 'Tokyo' }, [{ id: 'h1' }], 'tok_123', [], {}, {});
        expect(res).toEqual({ success: true, fileId: 'drive_new_1' });
        expect(fetchMock).toHaveBeenCalledTimes(3);

        const uploadedBody = JSON.parse(fetchMock.mock.calls[1][1].body);
        expect(uploadedBody.schemaVersion).toBe(2);
        expect(uploadedBody.trekData).toEqual({ trips: [{ id: 'trip_1', title: 'Tokyo' }] });
    });

    it('syncToDrive updates existing file via PATCH and returns expired=true on 401', async () => {
        const fetchPatch = vi.fn()
            .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ files: [{ id: 'existing_1', name: 'reverse-tickets.json' }] }) })
            .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ id: 'existing_1' }) });
        vi.stubGlobal('fetch', fetchPatch);

        const okRes = await syncToDrive([], {}, [], 'tok_123');
        expect(okRes).toEqual({ success: true, fileId: 'existing_1' });
        expect(fetchPatch.mock.calls[1][1].method).toBe('PATCH');

        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({ ok: false, status: 401 }));
        const expiredRes = await syncToDrive([], {}, [], 'tok_old');
        expect(expiredRes).toEqual({ success: false, expired: true });
    });

    it('loadFromDrive supports v2 object schema, legacy array schema, missing file, corrupt JSON, and 401', async () => {
        // v2 schema with trekData
        vi.stubGlobal('fetch', vi.fn()
            .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ files: [{ id: 'f1', name: 'reverse-tickets.json' }] }) })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    tickets: [{ id: 't1' }],
                    tripLabels: { t1: 'Osaka' },
                    hotels: [{ id: 'h1' }],
                    activities: [{ id: 'a1' }],
                    tripBudgets: { t1: 50000 },
                    tripOverrides: { version: 1 },
                    trekData: { trips: [{ id: 'trip_osaka' }] },
                }),
            }));
        const v2 = await loadFromDrive('tok');
        expect(v2.success).toBe(true);
        expect(v2.tickets).toHaveLength(1);
        expect(v2.trekData).toEqual({ trips: [{ id: 'trip_osaka' }] });

        // legacy array schema
        vi.stubGlobal('fetch', vi.fn()
            .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ files: [{ id: 'f2', name: 'reverse-tickets.json' }] }) })
            .mockResolvedValueOnce({ ok: true, status: 200, json: async () => [{ id: 'legacy_1' }] }));
        const legacy = await loadFromDrive('tok');
        expect(legacy.success).toBe(true);
        expect(legacy.tickets).toEqual([{ id: 'legacy_1' }]);
        expect(legacy.trekData).toBeNull();

        // missing file
        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ files: [] }) }));
        const missing = await loadFromDrive('tok');
        expect(missing.success).toBe(false);
        expect(missing.error).toContain('找不到');

        // corrupt JSON
        vi.stubGlobal('fetch', vi.fn()
            .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ files: [{ id: 'f3', name: 'reverse-tickets.json' }] }) })
            .mockResolvedValueOnce({ ok: true, status: 200, json: async () => { throw new Error('bad json'); } }));
        const corrupt = await loadFromDrive('tok');
        expect(corrupt.success).toBe(false);
        expect(corrupt.error).toContain('非有效 JSON');

        // 401 expired
        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({ ok: false, status: 401 }));
        const expired = await loadFromDrive('tok');
        expect(expired).toEqual({ success: false, expired: true });
    });
});
