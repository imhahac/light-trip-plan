/**
 * syncParityContract.test.js
 * P2 全系統同步與刪除對齊合約測試（永久防呆護欄）：
 * 確保每一個納入 Auto-Push (STORE_TO_OP_TYPE) 的旅程實體，都 100% 同時打通：
 * 1. 全量匯出 -> 解析 -> 新裝置拉取匯入（buildFullJsonExport / parseUnifiedJsonInput / executeUnifiedJsonImport）
 * 2. Cloudflare Worker 合併與白名單（sharedUtils.js: ALLOWED_ITEM_TYPES & mergeIngestPayloads）
 * 3. 旅程刪除與成員撤銷淨化（tripRepo.delete 必須清空所有 11 個具 tripId 之 Store，含 FILE_TRASH 與 SAVED_TOURS）
 */

import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import {
    getDB,
    STORES,
    tripRepo,
    dayPlanRepo,
    placeItemRepo,
    reservationRepo,
    expenseRepo,
    packingRepo,
    todoRepo,
    journalRepo,
    collabItemRepo,
    settlementLogRepo,
    fileTrashRepo,
    savedTourRepo,
} from '../../db';
import { STORE_TO_OP_TYPE } from '../autoPushSyncService';
import {
    buildFullJsonExport,
    parseUnifiedJsonInput,
    executeUnifiedJsonImport,
} from '../../import/jsonTripImportService';
import {
    ALLOWED_ITEM_TYPES,
    mergeIngestPayload,
} from '../../../../cloudflare-worker/lib/sharedUtils.js';

describe('Sync Parity Contract (全系統同步與級聯刪除防呆護欄)', () => {
    beforeEach(async () => {
        const db = await getDB();
        const allStores = Object.values(STORES);
        const tx = db.transaction(allStores, 'readwrite');
        for (const s of allStores) {
            await tx.objectStore(s).clear();
        }
        await tx.done;
    });

    it('preserves EVERY trip-scoped Auto-Push entity across Export -> Worker Merge -> New Device Import', async () => {
        const sourceTrip = {
            id: 'trip_source_a',
            title: '2026 Tokyo Parity Test',
            startDate: '2026-12-23',
            endDate: '2026-12-25',
            baseCurrency: 'TWD',
        };

        const fullPayload = buildFullJsonExport({
            trip: sourceTrip,
            dayPlans: [{ id: 'dp_1', tripId: sourceTrip.id, dayIndex: 0, date: '2026-12-23', theme: '抵達東京' }],
            places: [{ id: 'pl_1', tripId: sourceTrip.id, dayIndex: 0, name: '淺草寺', time: '14:00', orderIndex: 0 }],
            reservations: [{ id: 'res_1', tripId: sourceTrip.id, type: 'hotel', title: '東橫INN', startDate: '2026-12-23' }],
            expenses: [{ id: 'exp_1', tripId: sourceTrip.id, title: '一蘭拉麵', amount: 1200, currency: 'JPY', date: '2026-12-23' }],
            packingItems: [{ id: 'pack_1', tripId: sourceTrip.id, itemName: '護照', category: 'essential', isPacked: true }],
            todos: [{ id: 'todo_1', tripId: sourceTrip.id, title: '買 eSIM', completed: false }],
            journalEntries: [{ id: 'jrn_1', tripId: sourceTrip.id, date: '2026-12-23', title: '第一天遊記', content: '超開心' }],
            collabItems: [{ id: 'collab_1', tripId: sourceTrip.id, kind: 'note', title: '必買清單', content: '抹茶餅乾', votes: 3 }],
            settlementLogs: [{ id: 'settle_1', tripId: sourceTrip.id, from: 'Haha Chou', to: 'Haha C', amount: 500, currency: 'TWD' }],
        });

        // 1. Worker ALLOWED_ITEM_TYPES & mergeIngestPayloads must accept and preserve every entity
        const requiredWorkerTypes = [
            'places', 'days', 'reservations', 'expenses',
            'packingItems', 'todos', 'journalEntries', 'collabItems', 'settlementLogs',
        ];
        for (const t of requiredWorkerTypes) {
            expect(ALLOWED_ITEM_TYPES.has(t), `Worker ALLOWED_ITEM_TYPES missing: ${t}`).toBe(true);
        }

        const workerMerged = mergeIngestPayload({}, fullPayload, 'replace');
        expect(workerMerged.days).toHaveLength(3);
        expect(workerMerged.reservations).toHaveLength(1);
        expect(workerMerged.expenses).toHaveLength(1);
        expect(workerMerged.packingItems).toHaveLength(1);
        expect(workerMerged.todos).toHaveLength(1);
        expect(workerMerged.journalEntries).toHaveLength(1);
        expect(workerMerged.collabItems).toHaveLength(1);
        expect(workerMerged.settlementLogs).toHaveLength(1);

        // 2. New device full pull (parseUnifiedJsonInput -> executeUnifiedJsonImport) must restore ALL 9 entity stores
        const parsed = parseUnifiedJsonInput(JSON.stringify(workerMerged));
        const { targetTripId } = await executeUnifiedJsonImport({
            parsed,
            activeTrip: null,
            mode: 'merge',
            tripTarget: 'new',
        });

        expect(await dayPlanRepo.getByTrip(targetTripId)).toHaveLength(3);
        expect(await placeItemRepo.getByTrip(targetTripId)).toHaveLength(1);
        expect(await reservationRepo.getByTrip(targetTripId)).toHaveLength(1);
        expect(await expenseRepo.getByTrip(targetTripId)).toHaveLength(1);
        expect(await packingRepo.getByTrip(targetTripId)).toHaveLength(1);
        expect(await todoRepo.getByTrip(targetTripId)).toHaveLength(1);
        expect(await journalRepo.getByTrip(targetTripId)).toHaveLength(1);
        expect(await collabItemRepo.getByTrip(targetTripId)).toHaveLength(1);
        expect(await settlementLogRepo.getByTrip(targetTripId)).toHaveLength(1);

        // 3. Verify every synced store in STORE_TO_OP_TYPE (except TRIPS itself) has a corresponding saveBatch repo
        expect(Object.keys(STORE_TO_OP_TYPE)).toEqual(expect.arrayContaining([
            STORES.TRIPS,
            STORES.DAY_PLANS,
            STORES.PLACE_ITEMS,
            STORES.RESERVATIONS,
            STORES.EXPENSES,
            STORES.PACKING_ITEMS,
            STORES.TODOS,
            STORES.JOURNAL_ENTRIES,
            STORES.COLLAB_ITEMS,
            STORES.SETTLEMENT_LOGS,
        ]));
        expect(typeof journalRepo.saveBatch).toBe('function');
        expect(typeof collabItemRepo.saveBatch).toBe('function');
        expect(typeof settlementLogRepo.saveBatch).toBe('function');
    });

    it('cascade-deletes ALL trip-scoped stores including FILE_TRASH and SAVED_TOURS on tripRepo.delete', async () => {
        const tripId = 'trip_purge_check';
        await tripRepo.save({ id: tripId, title: 'Purge Test', startDate: '2026-12-23', endDate: '2026-12-24' });
        await dayPlanRepo.save({ id: 'dp_p', tripId, dayIndex: 0, date: '2026-12-23' });
        await placeItemRepo.save({ id: 'pl_p', tripId, dayIndex: 0, name: 'Test Place' });
        await reservationRepo.save({ id: 'res_p', tripId, type: 'hotel', title: 'Test Hotel' });
        await expenseRepo.save({ id: 'exp_p', tripId, title: 'Coffee', amount: 100 });
        await packingRepo.save({ id: 'pack_p', tripId, itemName: 'Socks' });
        await todoRepo.save({ id: 'todo_p', tripId, title: 'Check-in' });
        await journalRepo.save({ id: 'jrn_p', tripId, title: 'Day 1' });
        await collabItemRepo.save({ id: 'col_p', tripId, title: 'Idea' });
        await settlementLogRepo.save({ id: 'stl_p', tripId, from: 'A', to: 'B', amount: 50 });
        await fileTrashRepo.save({ id: 'trash_p', tripId, fileName: 'old.pdf' });
        await savedTourRepo.save({ id: 'tour_p', tripId, name: 'Mt Takao', points: [] });

        await tripRepo.delete(tripId);

        expect(await tripRepo.get(tripId)).toBeUndefined();
        expect(await dayPlanRepo.getByTrip(tripId)).toHaveLength(0);
        expect(await placeItemRepo.getByTrip(tripId)).toHaveLength(0);
        expect(await reservationRepo.getByTrip(tripId)).toHaveLength(0);
        expect(await expenseRepo.getByTrip(tripId)).toHaveLength(0);
        expect(await packingRepo.getByTrip(tripId)).toHaveLength(0);
        expect(await todoRepo.getByTrip(tripId)).toHaveLength(0);
        expect(await journalRepo.getByTrip(tripId)).toHaveLength(0);
        expect(await collabItemRepo.getByTrip(tripId)).toHaveLength(0);
        expect(await settlementLogRepo.getByTrip(tripId)).toHaveLength(0);
        expect(await fileTrashRepo.getByTrip(tripId)).toHaveLength(0);
        expect(await savedTourRepo.getByTrip(tripId)).toHaveLength(0);
    });
});
