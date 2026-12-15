import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import {
    getDB,
    STORES,
    tripRepo,
    placeItemRepo,
    reservationRepo,
    expenseRepo,
    settlementLogRepo,
    packingRepo,
    todoRepo,
} from '../../db';
import {
    normalizeMemberProfiles,
    addMemberToTrip,
    reconcileCloudRbacMembers,
    getTripMemberUsageStats,
    renameTripMemberCascade,
    removeMemberFromTrip,
    findOrphanMemberTags,
    removeOrphanMemberTagCascade,
} from '../tripMemberService';
import { buildFilteredShareSnapshot } from '../../shareService';

describe('tripMemberService (統一旅程成員中心)', () => {
    beforeEach(async () => {
        const db = await getDB();
        const stores = [
            STORES.TRIPS,
            STORES.PLACE_ITEMS,
            STORES.RESERVATIONS,
            STORES.EXPENSES,
            STORES.SETTLEMENT_LOGS,
            STORES.PACKING_ITEMS,
            STORES.TODOS,
        ];
        const tx = db.transaction(stores, 'readwrite');
        for (const s of stores) {
            await tx.objectStore(s).clear();
        }
        await tx.done;
    });

    it('supports dual-track members + memberProfiles and preserves custom nickname on RBAC reconciliation', () => {
        const trip = {
            id: 'trip_1',
            members: ['Haha C', '小周'],
            memberProfiles: [
                { name: 'Haha C', email: 'owner@example.com', role: 'owner' },
                { name: '小周', email: 'friend@example.com', role: 'editor' },
            ],
        };
        const rbac = [
            { user_id: 'u1', email: 'owner@example.com', display_name: 'Haha C', role: 'owner' },
            { user_id: 'u2', email: 'friend@example.com', display_name: 'Haha Chou', role: 'editor' },
            { user_id: 'u3', email: 'new@example.com', display_name: '阿美', role: 'viewer' },
        ];
        const res = reconcileCloudRbacMembers(trip, rbac);
        expect(res.members).toEqual(['Haha C', '小周', '阿美']);
        expect(res.addedNames).toEqual(['阿美']);
        // 自訂暱稱「小周」必須保留且成功綁定 userId
        expect(res.memberProfiles.find((p) => p.email === 'friend@example.com')?.name).toBe('小周');
        expect(res.memberProfiles.find((p) => p.email === 'friend@example.com')?.userId).toBe('u2');
    });

    it('cascades rename across places, reservations, expenses (incl. shares), settlementLogs, packing, todos and scoped activities while preventing collision', async () => {
        const trip = {
            id: 'trip_tokyo',
            title: '2026 Tokyo',
            startDate: '2026-12-23',
            endDate: '2026-12-30',
            ...addMemberToTrip({}, ['Haha C', 'Haha Chou']),
        };
        await tripRepo.save(trip);
        await placeItemRepo.save({ id: 'p1', tripId: 'trip_tokyo', dayIndex: 0, name: '淺草寺', members: ['Haha Chou'] });
        await placeItemRepo.save({ id: 'p2', tripId: 'trip_tokyo', dayIndex: 0, name: '晴空塔', members: ['Haha C'] });
        await reservationRepo.save({ id: 'r1', tripId: 'trip_tokyo', title: '新幹線', travellers: ['Haha C', 'Haha Chou'] });
        await expenseRepo.save({
            id: 'e1',
            tripId: 'trip_tokyo',
            title: '燒肉',
            paidBy: 'Haha Chou',
            payers: [{ userId: 'Haha Chou', amount: 10000 }],
            participants: ['Haha C', 'Haha Chou'],
            shares: { 'Haha C': 5000, 'Haha Chou': 5000 },
        });
        await settlementLogRepo.save({ id: 's1', tripId: 'trip_tokyo', from: 'Haha C', to: 'Haha Chou', amount: 5000 });
        await packingRepo.save({ id: 'pk1', tripId: 'trip_tokyo', itemName: '雪鏡', assignee: 'Haha Chou' });
        await todoRepo.save({ id: 'td1', tripId: 'trip_tokyo', title: '買保險', assignee: 'Haha Chou' });

        // 撞名防護
        const collisionRes = await renameTripMemberCascade({ trip, oldName: 'Haha Chou', newName: 'haha c' });
        expect(collisionRes.ok).toBe(false);

        let activitiesState = [
            { id: 'a1', title: '東京活動', startDate: '2026-12-25', members: ['Haha Chou'] },
            { id: 'a_other_trip', title: '明年大阪活動', startDate: '2027-04-02', members: ['Haha Chou'] },
        ];
        const renameRes = await renameTripMemberCascade({
            trip,
            oldName: 'Haha Chou',
            newName: '小周',
            dataSetters: {
                setActivities: (updater) => { activitiesState = updater(activitiesState); },
            },
        });
        expect(renameRes.ok).toBe(true);
        expect(renameRes.updatedCounts).toEqual({
            places: 1,
            reservations: 1,
            expenses: 1,
            settlementLogs: 1,
            packingItems: 1,
            todos: 1,
        });

        const updatedTrip = await tripRepo.get('trip_tokyo');
        expect(updatedTrip.members).toEqual(['Haha C', '小周']);
        expect((await placeItemRepo.get('p1')).members).toEqual(['小周']);
        expect((await reservationRepo.get('r1')).travellers).toEqual(['Haha C', '小周']);
        const exp = await expenseRepo.get('e1');
        expect(exp.paidBy).toBe('小周');
        expect(exp.payers[0].userId).toBe('小周');
        expect(exp.participants).toEqual(['Haha C', '小周']);
        expect(exp.shares['小周']).toBe(5000);
        expect(exp.shares['Haha Chou']).toBeUndefined();
        expect((await settlementLogRepo.getByTrip('trip_tokyo'))[0].to).toBe('小周');
        expect((await packingRepo.getByTrip('trip_tokyo'))[0].assignee).toBe('小周');
        expect((await todoRepo.getByTrip('trip_tokyo'))[0].assignee).toBe('小周');
        // 僅更新本趟日期區間內活動，不誤改其他旅程活動
        expect(activitiesState.find((a) => a.id === 'a1').members).toEqual(['小周']);
        expect(activitiesState.find((a) => a.id === 'a_other_trip').members).toEqual(['Haha Chou']);

        // 統計與軟移除
        const stats = getTripMemberUsageStats({
            memberName: '小周',
            places: await placeItemRepo.getByTrip('trip_tokyo'),
            reservations: await reservationRepo.getByTrip('trip_tokyo'),
            expenses: await expenseRepo.getByTrip('trip_tokyo'),
            settlementLogs: await settlementLogRepo.getByTrip('trip_tokyo'),
            packingItems: await packingRepo.getByTrip('trip_tokyo'),
            todos: await todoRepo.getByTrip('trip_tokyo'),
        });
        expect(stats.total).toBe(6);

        const removed = removeMemberFromTrip(updatedTrip, '小周');
        expect(removed.members).toEqual(['Haha C']);
        // 歷史帳務仍完好保留
        expect((await expenseRepo.get('e1')).paidBy).toBe('小周');
    });

    it('strips memberProfiles (emails/userIds) from public share snapshots while preserving display members', () => {
        const normalized = normalizeMemberProfiles(['Haha C'], [{ name: 'Haha C', email: 'secret@example.com', userId: 'u1', role: 'owner' }]);
        const snap = buildFilteredShareSnapshot({
            trip: { id: 't1', title: 'Tokyo', budget: 80000, ...normalized },
            places: [],
            hotels: [],
            activities: [],
            reservations: [],
        }, { includeCosts: true });
        expect(snap.trip.members).toEqual(['Haha C']);
        expect(snap.trip.memberProfiles).toBeUndefined();
    });

    it('detects orphan member tags, merges them into an existing member with allowMerge, and removes orphan tags cleanly', async () => {
        const trip = {
            id: 'trip_orphan',
            title: 'Tokyo',
            members: ['Haha Chou', 'Haha C'],
            memberProfiles: [{ name: 'Haha Chou' }, { name: 'Haha C' }],
        };
        await tripRepo.save(trip);
        await placeItemRepo.save({ id: 'p_orf_1', tripId: 'trip_orphan', name: '淺草寺', members: ['Haha'] });
        await reservationRepo.save({ id: 'r_orf_1', tripId: 'trip_orphan', title: '飯店', travellers: ['Haha', 'Haha Chou'] });

        const places = await placeItemRepo.getByTrip('trip_orphan');
        const reservations = await reservationRepo.getByTrip('trip_orphan');
        expect(findOrphanMemberTags({ trip, places, reservations })).toEqual(['Haha']);

        // 1. Merge orphan 'Haha' -> existing 'Haha C'
        const mergeRes = await renameTripMemberCascade({
            trip,
            oldName: 'Haha',
            newName: 'Haha C',
            allowMerge: true,
        });
        expect(mergeRes.ok).toBe(true);
        expect(mergeRes.trip.members).toEqual(['Haha Chou', 'Haha C']);
        expect((await placeItemRepo.get('p_orf_1')).members).toEqual(['Haha C']);
        expect((await reservationRepo.get('r_orf_1')).travellers).toEqual(['Haha C', 'Haha Chou']);

        // 2. Remove another orphan tag without deleting the item itself
        await placeItemRepo.save({ id: 'p_orf_2', tripId: 'trip_orphan', name: '澀谷', members: ['GhostTag', 'Haha C'] });
        const rmRes = await removeOrphanMemberTagCascade({
            trip: mergeRes.trip,
            tagName: 'GhostTag',
        });
        expect(rmRes.ok).toBe(true);
        expect(rmRes.updatedCounts.places).toBe(1);
        expect((await placeItemRepo.get('p_orf_2')).members).toEqual(['Haha C']);
    });
});
