import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockPut, mockTransaction } = vi.hoisted(() => {
    const put = vi.fn().mockResolvedValue(undefined);
    const transaction = vi.fn(() => ({
        store: { put },
        done: Promise.resolve(),
    }));
    return { mockPut: put, mockTransaction: transaction };
});

vi.mock('idb', () => ({
    openDB: vi.fn().mockResolvedValue({
        transaction: (...args) => mockTransaction(...args),
        put: mockPut,
        getAll: vi.fn().mockResolvedValue([]),
    }),
}));

import {
    STORES,
    packingRepo,
    todoRepo,
    expenseRepo,
    placeItemRepo,
    dayPlanRepo,
    reservationRepo,
    withRemoteSyncGuard,
} from '../index.js';

describe('db saveBatch auto-push mutation notifications', () => {
    let events;
    let handler;

    beforeEach(() => {
        events = [];
        mockPut.mockClear();
        mockTransaction.mockClear();
        handler = (ev) => events.push(ev.detail);
        window.addEventListener('treklite:local-mutation', handler);
    });

    afterEach(() => {
        window.removeEventListener('treklite:local-mutation', handler);
    });

    it('emits treklite:local-mutation for every item saved via packingRepo.saveBatch', async () => {
        const items = [
            { id: 'pack-1', tripId: 'trip-1', name: '護照', isPacked: false },
            { id: 'pack-2', tripId: 'trip-1', name: '行動電源', isPacked: true },
        ];
        const saved = await packingRepo.saveBatch(items);

        expect(saved).toHaveLength(2);
        expect(mockTransaction).toHaveBeenCalledWith(STORES.PACKING_ITEMS, 'readwrite');
        expect(mockPut).toHaveBeenCalledTimes(2);
        expect(events).toHaveLength(2);
        expect(events[0]).toMatchObject({
            storeName: STORES.PACKING_ITEMS,
            op: 'upsert',
            id: 'pack-1',
        });
        expect(events[1]).toMatchObject({
            storeName: STORES.PACKING_ITEMS,
            op: 'upsert',
            id: 'pack-2',
        });
        expect(events[0].data.updatedAt).toBeTypeOf('number');
    });

    it('emits treklite:local-mutation across todo, expense, place, dayPlan, and reservation saveBatch', async () => {
        await todoRepo.saveBatch([{ id: 'todo-1', tripId: 'trip-1', title: '買網卡' }]);
        await expenseRepo.saveBatch([{ id: 'exp-1', tripId: 'trip-1', title: '拉麵', amount: 1200 }]);
        await placeItemRepo.saveBatch([{ id: 'pl-1', tripId: 'trip-1', title: '淺草寺' }]);
        await dayPlanRepo.saveBatch([{ id: 'dp-1', tripId: 'trip-1', dayIndex: 1 }]);
        await reservationRepo.saveBatch([{ id: 'res-1', tripId: 'trip-1', title: '東橫INN' }]);

        expect(events.map((e) => `${e.storeName}:${e.id}`)).toEqual([
            `${STORES.TODOS}:todo-1`,
            `${STORES.EXPENSES}:exp-1`,
            `${STORES.PLACE_ITEMS}:pl-1`,
            `${STORES.DAY_PLANS}:dp-1`,
            `${STORES.RESERVATIONS}:res-1`,
        ]);
    });

    it('suppresses mutation events when saveBatch runs inside withRemoteSyncGuard (no echo loop)', async () => {
        await withRemoteSyncGuard(async () => {
            await packingRepo.saveBatch([
                { id: 'pack-remote-1', tripId: 'trip-1', name: '雨傘', isPacked: false },
            ]);
        });

        expect(mockPut).toHaveBeenCalledTimes(1);
        expect(events).toHaveLength(0);
    });
});
