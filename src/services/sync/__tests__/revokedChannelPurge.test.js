import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { purgeRevokedLocalChannels } from '../revokedChannelPurge';
import { tripRepo, placeItemRepo, syncOutboxRepo } from '../../db';

describe('revokedChannelPurge', () => {
    beforeEach(async () => {
        const all = await tripRepo.getAll();
        for (const t of all) {
            await tripRepo.delete(t.id);
        }
        const allOutbox = await syncOutboxRepo.getAll();
        for (const o of allOutbox) {
            await syncOutboxRepo.delete(o.id);
        }
    });

    it('purges revoked synced trip (9-store cascade + SYNC_OUTBOX + revision) and clears global caches when no trips remain', async () => {
        const trip = await tripRepo.save({
            id: 'trip_revoked_1',
            title: '2026 Tokyo 聖誕跨年',
            startDate: '2026-12-23',
            endDate: '2027-01-03',
            syncChannel: 'tokyo-2026',
            createdAt: Date.now(),
            updatedAt: Date.now(),
        });
        await placeItemRepo.save({
            id: 'place_revoked_1',
            tripId: trip.id,
            dayIndex: 0,
            name: '淺草寺',
            orderIndex: 0,
        });
        await syncOutboxRepo.save({
            id: 'outbox_1',
            channel: 'tokyo-2026',
            status: 'pending',
            payload: { places: [] },
        });
        await syncOutboxRepo.save({
            id: 'outbox_other',
            channel: 'other-trip',
            status: 'pending',
            payload: { places: [] },
        });

        const setTickets = vi.fn();
        const setHotels = vi.fn();
        const setActivities = vi.fn();
        const setTripLabels = vi.fn();
        const setTripBudgets = vi.fn();
        const setOverrides = vi.fn();
        const refreshTrips = vi.fn();
        const resetRevision = vi.fn();

        const res = await purgeRevokedLocalChannels({
            channels: ['tokyo-2026'],
            dataSetters: { setTickets, setHotels, setActivities, setTripLabels, setTripBudgets, setOverrides },
            refreshTrips,
            resetRevision,
        });

        expect(res.purgedChannels).toEqual(['tokyo-2026']);
        expect(res.clearedGlobalCaches).toBe(true);
        expect(await tripRepo.get(trip.id)).toBeUndefined();
        expect(await placeItemRepo.getByTrip(trip.id)).toHaveLength(0);

        const remainingOutbox = await syncOutboxRepo.getAll();
        expect(remainingOutbox.map((o) => o.id)).toEqual(['outbox_other']);

        expect(resetRevision).toHaveBeenCalledWith('tokyo-2026', 0);
        expect(setTickets).toHaveBeenCalledWith([]);
        expect(setHotels).toHaveBeenCalledWith([]);
        expect(setActivities).toHaveBeenCalledWith([]);
        expect(refreshTrips).toHaveBeenCalledWith(null);
    });

    it('preserves pure local drafts and other trips bookings while filtering only revoked trip activities', async () => {
        await tripRepo.save({
            id: 'trip_local_draft',
            title: '純本地草稿',
            startDate: '2026-10-16',
            endDate: '2026-10-22',
            syncChannel: '',
            createdAt: Date.now(),
            updatedAt: Date.now(),
        });
        await tripRepo.save({
            id: 'trip_revoked_2',
            title: '2026 Tokyo 聖誕跨年',
            startDate: '2026-12-23',
            endDate: '2027-01-03',
            syncChannel: 'tokyo-2026',
            createdAt: Date.now(),
            updatedAt: Date.now(),
        });

        let activitiesState = [
            { id: 'a_oct', title: '馬拉松領物資', startDate: '2026-10-17' },
            { id: 'a_dec', title: '熱海花火大會', startDate: '2026-12-25' },
        ];
        const setTickets = vi.fn();
        const setHotels = vi.fn();
        const setActivities = vi.fn((updater) => {
            activitiesState = typeof updater === 'function' ? updater(activitiesState) : updater;
        });

        const res = await purgeRevokedLocalChannels({
            channels: ['tokyo-2026'],
            dataSetters: { setTickets, setHotels, setActivities },
            resetRevision: vi.fn(),
        });

        expect(res.clearedGlobalCaches).toBe(false);
        expect(await tripRepo.get('trip_local_draft')).toBeDefined();
        expect(await tripRepo.get('trip_revoked_2')).toBeUndefined();
        // 絕不清空其他旅程的機票與飯店
        expect(setTickets).not.toHaveBeenCalled();
        expect(setHotels).not.toHaveBeenCalled();
        // 僅精準過濾掉 12/23~01/03 區間的活動，保留 10 月純本地草稿活動
        expect(activitiesState.map((a) => a.id)).toEqual(['a_oct']);
    });
});
