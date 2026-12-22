/**
 * db/index.js
 * IndexedDB 驅動核心，提供各業務實體的非同步 CRUD 與批次交易操作
 */

import { openDB } from 'idb';
import { DB_NAME, DB_VERSION, STORES, setupIndexedDBSchema } from './schema';

export { STORES, DB_NAME, DB_VERSION };

let dbPromise = null;
let dbBroadcastChannel = null;

function getDbBroadcastChannel() {
    if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return null;
    if (!dbBroadcastChannel) {
        try {
            dbBroadcastChannel = new BroadcastChannel('treklite-db-sync');
        } catch {
            return null;
        }
    }
    return dbBroadcastChannel;
}

function handleStorageQuotaError(err, storeName) {
    if (err && (err.name === 'QuotaExceededError' || err.code === 22)) {
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('treklite:storage-quota-exceeded', {
                detail: { storeName, message: err.message || 'IndexedDB storage quota exceeded' },
            }));
        }
    }
    throw err;
}

export async function getDB() {
    if (!dbPromise) {
        dbPromise = openDB(DB_NAME, DB_VERSION, {
            upgrade(db) {
                setupIndexedDBSchema(db);
            },
            blocking() {
                // M2：當其他分頁升級或刪除資料庫時主動釋放連線，避免 onblocked 永久卡死
                if (dbPromise) {
                    dbPromise.then((db) => { try { db.close(); } catch { /* ignore */ } }).catch(() => {});
                    dbPromise = null;
                }
            },
            terminated() {
                dbPromise = null;
            },
        });
    }
    return dbPromise;
}

/**
 * 安全關閉現有 IndexedDB 連線並等待資料庫徹底刪除（供 ErrorBoundary 自癒重設使用，避免 onblocked）
 */
export async function closeAndDeleteDB() {
    try {
        if (dbPromise) {
            const db = await dbPromise.catch(() => null);
            if (db && typeof db.close === 'function') {
                db.close();
            }
            dbPromise = null;
        }
    } catch {
        dbPromise = null;
    }

    if (typeof window === 'undefined' || !window.indexedDB) return true;
    return new Promise((resolve) => {
        const req = window.indexedDB.deleteDatabase(DB_NAME);
        req.onsuccess = () => resolve(true);
        req.onerror = () => resolve(false);
        req.onblocked = () => resolve(false);
    });
}

// 明確排除 SYNC_OUTBOX（裝置本機未送出佇列不可污染跨裝置 Drive 備份）
export const SYNCABLE_IDB_STORES = [
    STORES.TRIPS,
    STORES.DAY_PLANS,
    STORES.PLACE_ITEMS,
    STORES.DAY_NOTES,
    STORES.RESERVATIONS,
    STORES.EXPENSES,
    STORES.PACKING_ITEMS,
    STORES.TODOS,
    STORES.ATTACHED_FILES,
    STORES.SETTLEMENT_LOGS,
    STORES.FILE_TRASH,
    STORES.COLLAB_ITEMS,
    STORES.SAVED_TOURS,
    STORES.COLLECTIONS,
    STORES.JOURNAL_ENTRIES,
    STORES.VACAY_LEAVES,
    STORES.ATLAS_BUCKET,
];

/**
 * 匯出所有 IndexedDB 核心旅程 Stores（供 Google Drive 完整備份使用）
 */
export async function exportAllIndexedDBData() {
    const db = await getDB();
    const bundle = {};
    for (const storeName of SYNCABLE_IDB_STORES) {
        bundle[storeName] = await db.getAll(storeName).catch(() => []);
    }
    return bundle;
}

/**
 * 在單一跨 Store 原子交易中還原所有 IndexedDB 核心旅程資料
 */
export async function restoreAllIndexedDBData(bundle) {
    if (!bundle || typeof bundle !== 'object') return false;
    const db = await getDB();
    const targetStores = SYNCABLE_IDB_STORES.filter((s) => Array.isArray(bundle[s]));
    if (targetStores.length === 0) return false;

    const tx = db.transaction(targetStores, 'readwrite');
    for (const storeName of targetStores) {
        const store = tx.objectStore(storeName);
        await store.clear();
        for (const item of bundle[storeName]) {
            if (item && item.id) {
                await store.put(item);
            }
        }
    }
    await tx.done;
    return true;
}

// ── R-11：單點本機異動通知與遠端拉取靜音防迴圈守衛 (Echo-Loop Guard) ──────
let remoteSyncDepth = 0;

export function isInRemoteSyncGuard() {
    return remoteSyncDepth > 0;
}

export async function withRemoteSyncGuard(fn) {
    remoteSyncDepth += 1;
    try {
        return await fn();
    } finally {
        remoteSyncDepth = Math.max(0, remoteSyncDepth - 1);
    }
}

export function emitLocalMutation(storeName, op, id, data = null) {
    if (remoteSyncDepth > 0) return;
    if (typeof window === 'undefined' || !id) return;
    try {
        window.dispatchEvent(new CustomEvent('treklite:local-mutation', {
            detail: { storeName, op, id: String(id), data },
        }));
    } catch {
        // ignore in non-browser environments
    }
    // M2：多分頁唯讀同步廣播（接收端僅重載 UI 狀態，絕不回寫 IndexedDB 或觸發 autoPush）
    try {
        const bc = getDbBroadcastChannel();
        if (bc) {
            bc.postMessage({
                storeName,
                op,
                id: String(id),
                tripId: data?.tripId ? String(data.tripId) : null,
                ts: Date.now(),
            });
        }
    } catch {
        // ignore BroadcastChannel failures
    }
}

// ── Generic Store Operations ──────────────────────────────────────────

async function getAll(storeName) {
    const db = await getDB();
    return db.getAll(storeName);
}

async function getById(storeName, id) {
    const db = await getDB();
    return db.get(storeName, id);
}

async function putItem(storeName, item, options = {}) {
    const db = await getDB();
    const preserveUpdatedAt = Boolean(options?.preserveUpdatedAt || (remoteSyncDepth > 0 && item?.updatedAt));
    const itemWithTimestamp = {
        ...item,
        updatedAt: preserveUpdatedAt ? (item.updatedAt || Date.now()) : Date.now(),
    };
    try {
        await db.put(storeName, itemWithTimestamp);
    } catch (err) {
        handleStorageQuotaError(err, storeName);
    }
    emitLocalMutation(storeName, 'upsert', itemWithTimestamp.id || itemWithTimestamp.countryCode, itemWithTimestamp);
    return itemWithTimestamp;
}

async function deleteItem(storeName, id) {
    const db = await getDB();
    let existingTripId = null;
    try {
        const existing = await db.get(storeName, id);
        if (existing?.tripId) existingTripId = String(existing.tripId);
    } catch { /* ignore */ }
    const res = await db.delete(storeName, id);
    emitLocalMutation(storeName, 'delete', id, existingTripId ? { id, tripId: existingTripId } : null);
    return res;
}

async function putItemsBatch(storeName, items = [], { requireId = false, preserveUpdatedAt = false } = {}) {
    if (!Array.isArray(items) || items.length === 0) return [];
    const db = await getDB();
    const tx = db.transaction(storeName, 'readwrite');
    const now = Date.now();
    const saved = [];
    try {
        for (const item of items) {
            if (!item || (requireId && !item.id)) continue;
            const itemWithTimestamp = {
                ...item,
                updatedAt: preserveUpdatedAt ? (item.updatedAt || now) : now,
            };
            await tx.store.put(itemWithTimestamp);
            saved.push(itemWithTimestamp);
        }
        await tx.done;
    } catch (err) {
        handleStorageQuotaError(err, storeName);
    }
    for (const savedItem of saved) {
        emitLocalMutation(storeName, 'upsert', savedItem.id || savedItem.countryCode, savedItem);
    }
    return saved;
}

async function getByIndex(storeName, indexName, value) {
    const db = await getDB();
    return db.getAllFromIndex(storeName, indexName, value);
}

// ── Repositories ──────────────────────────────────────────────────────

export const tripRepo = {
    getAll: () => getAll(STORES.TRIPS),
    get: (id) => getById(STORES.TRIPS, id),
    save: (trip) => putItem(STORES.TRIPS, trip),
    delete: async (id) => {
        const db = await getDB();
        const tx = db.transaction([
            STORES.TRIPS,
            STORES.DAY_PLANS,
            STORES.PLACE_ITEMS,
            STORES.DAY_NOTES,
            STORES.RESERVATIONS,
            STORES.EXPENSES,
            STORES.SETTLEMENT_LOGS,
            STORES.COLLAB_ITEMS,
            STORES.PACKING_ITEMS,
            STORES.TODOS,
            STORES.ATTACHED_FILES,
            STORES.FILE_TRASH,
            STORES.SAVED_TOURS,
            STORES.JOURNAL_ENTRIES,
            STORES.VACAY_LEAVES,
        ], 'readwrite');

        await tx.objectStore(STORES.TRIPS).delete(id);

        // 1. 級聯刪除日程 (DayPlans) 並蒐集其 ID，以連鎖清理隨手筆記 (DayNotes)
        const dayPlanIds = [];
        const dayPlanIndex = tx.objectStore(STORES.DAY_PLANS).index('tripId');
        let cursor = await dayPlanIndex.openCursor(id);
        while (cursor) {
            dayPlanIds.push(cursor.primaryKey);
            await cursor.delete();
            cursor = await cursor.continue();
        }

        // 2. 級聯刪除日程筆記 (DayNotes)
        if (dayPlanIds.length > 0) {
            const dayNoteIndex = tx.objectStore(STORES.DAY_NOTES).index('dayPlanId');
            for (const planId of dayPlanIds) {
                let noteCursor = await dayNoteIndex.openCursor(planId);
                while (noteCursor) {
                    await noteCursor.delete();
                    noteCursor = await noteCursor.continue();
                }
            }
        }

        // 3. 級聯刪除具備 tripId 索引的其餘 11 個 Store（含結算日誌、共筆、回收桶、GPX 軌跡與 v5 旅途日誌）
        const storesWithTripIdIndex = [
            STORES.PLACE_ITEMS,
            STORES.RESERVATIONS,
            STORES.EXPENSES,
            STORES.SETTLEMENT_LOGS,
            STORES.COLLAB_ITEMS,
            STORES.PACKING_ITEMS,
            STORES.TODOS,
            STORES.ATTACHED_FILES,
            STORES.FILE_TRASH,
            STORES.SAVED_TOURS,
            STORES.JOURNAL_ENTRIES,
        ];

        for (const storeName of storesWithTripIdIndex) {
            const index = tx.objectStore(storeName).index('tripId');
            let itemCursor = await index.openCursor(id);
            while (itemCursor) {
                await itemCursor.delete();
                itemCursor = await itemCursor.continue();
            }
        }

        // 4. 解除關聯之特休請假紀錄 linkedTripId（保留使用者特休資料不誤刪）
        const vacayIndex = tx.objectStore(STORES.VACAY_LEAVES).index('linkedTripId');
        let vacayCursor = await vacayIndex.openCursor(id);
        while (vacayCursor) {
            await vacayCursor.update({ ...vacayCursor.value, linkedTripId: null, updatedAt: Date.now() });
            vacayCursor = await vacayCursor.continue();
        }

        await tx.done;
        return true;
    }
};

export const dayPlanRepo = {
    getByTrip: (tripId) => getByIndex(STORES.DAY_PLANS, 'tripId', tripId),
    get: (id) => getById(STORES.DAY_PLANS, id),
    save: (dayPlan) => putItem(STORES.DAY_PLANS, dayPlan),
    delete: (id) => deleteItem(STORES.DAY_PLANS, id),
    saveBatch: (dayPlans) => putItemsBatch(STORES.DAY_PLANS, dayPlans),
};

export const placeItemRepo = {
    getAll: () => getAll(STORES.PLACE_ITEMS),
    get: (id) => getById(STORES.PLACE_ITEMS, id),
    getByDayPlan: (dayPlanId) => getByIndex(STORES.PLACE_ITEMS, 'dayPlanId', dayPlanId),
    getByTrip: (tripId) => getByIndex(STORES.PLACE_ITEMS, 'tripId', tripId),
    save: (place) => putItem(STORES.PLACE_ITEMS, place),
    delete: (id) => deleteItem(STORES.PLACE_ITEMS, id),
    saveBatch: (places) => putItemsBatch(STORES.PLACE_ITEMS, places),
};

export const dayNoteRepo = {
    getByDayPlan: (dayPlanId) => getByIndex(STORES.DAY_NOTES, 'dayPlanId', dayPlanId),
    save: (note) => putItem(STORES.DAY_NOTES, note),
    delete: (id) => deleteItem(STORES.DAY_NOTES, id)
};

export const reservationRepo = {
    getAll: () => getAll(STORES.RESERVATIONS),
    getByTrip: (tripId) => getByIndex(STORES.RESERVATIONS, 'tripId', tripId),
    get: (id) => getById(STORES.RESERVATIONS, id),
    save: (reservation) => putItem(STORES.RESERVATIONS, reservation),
    delete: (id) => deleteItem(STORES.RESERVATIONS, id),
    saveBatch: (reservations) => putItemsBatch(STORES.RESERVATIONS, reservations),
};

export const expenseRepo = {
    getAll: () => getAll(STORES.EXPENSES),
    getByTrip: (tripId) => getByIndex(STORES.EXPENSES, 'tripId', tripId),
    get: (id) => getById(STORES.EXPENSES, id),
    save: (expense) => putItem(STORES.EXPENSES, expense),
    delete: (id) => deleteItem(STORES.EXPENSES, id),
    saveBatch: (expenses) => putItemsBatch(STORES.EXPENSES, expenses),
};

export const packingRepo = {
    getAll: () => getAll(STORES.PACKING_ITEMS),
    getByTrip: (tripId) => getByIndex(STORES.PACKING_ITEMS, 'tripId', tripId),
    save: (item) => putItem(STORES.PACKING_ITEMS, item),
    delete: (id) => deleteItem(STORES.PACKING_ITEMS, id),
    saveBatch: (items) => putItemsBatch(STORES.PACKING_ITEMS, items),
};

export const todoRepo = {
    getAll: () => getAll(STORES.TODOS),
    getByTrip: (tripId) => getByIndex(STORES.TODOS, 'tripId', tripId),
    save: (todo) => putItem(STORES.TODOS, todo),
    delete: (id) => deleteItem(STORES.TODOS, id),
    saveBatch: (todos) => putItemsBatch(STORES.TODOS, todos),
};

export const fileRepo = {
    getAll: () => getAll(STORES.ATTACHED_FILES),
    getByParent: (parentId) => getByIndex(STORES.ATTACHED_FILES, 'parentId', parentId),
    getByTrip: (tripId) => getByIndex(STORES.ATTACHED_FILES, 'tripId', tripId),
    save: (file) => putItem(STORES.ATTACHED_FILES, file),
    moveToTrash: async (id) => {
        const file = await getById(STORES.ATTACHED_FILES, id);
        if (file) {
            await putItem(STORES.ATTACHED_FILES, {
                ...file,
                isTrash: true,
                trashedAt: Date.now()
            });
        }
    },
    restore: async (id) => {
        const file = await getById(STORES.ATTACHED_FILES, id);
        if (file) {
            await putItem(STORES.ATTACHED_FILES, {
                ...file,
                isTrash: false,
                trashedAt: null
            });
        }
    },
    permanentDelete: (id) => deleteItem(STORES.ATTACHED_FILES, id)
};

export const settingsRepo = {
    get: async (key, defaultValue = null) => {
        const db = await getDB();
        const res = await db.get(STORES.APP_SETTINGS, key);
        return res ? res.value : defaultValue;
    },
    set: async (key, value) => {
        const db = await getDB();
        await db.put(STORES.APP_SETTINGS, { key, value, updatedAt: Date.now() });
        return value;
    }
};

export const backupRepo = {
    getAll: () => getAll(STORES.BACKUPS),
    createBackup: async (label, payload) => {
        const db = await getDB();
        const id = 'backup_' + Date.now();
        const item = {
            id,
            label,
            createdAt: Date.now(),
            payload
        };
        await db.put(STORES.BACKUPS, item);
        return item;
    },
    get: (id) => getById(STORES.BACKUPS, id),
    delete: (id) => deleteItem(STORES.BACKUPS, id)
};

export const settlementLogRepo = {
    getByTrip: (tripId) => getByIndex(STORES.SETTLEMENT_LOGS, 'tripId', tripId),
    save: (entry) => putItem(STORES.SETTLEMENT_LOGS, entry),
    delete: (id) => deleteItem(STORES.SETTLEMENT_LOGS, id),
    saveBatch: (entries) => putItemsBatch(STORES.SETTLEMENT_LOGS, entries),
};

export const fileTrashRepo = {
    getByTrip: (tripId) => getByIndex(STORES.FILE_TRASH, 'tripId', tripId),
    getAll: () => getAll(STORES.FILE_TRASH),
    save: (item) => putItem(STORES.FILE_TRASH, { ...item, trashedAt: item.trashedAt || Date.now() }),
    delete: (id) => deleteItem(STORES.FILE_TRASH, id),
};

export const syncOutboxRepo = {
    getAll: () => getAll(STORES.SYNC_OUTBOX),
    getPending: () => getByIndex(STORES.SYNC_OUTBOX, 'status', 'pending'),
    save: (item) => putItem(STORES.SYNC_OUTBOX, { ...item, status: item.status || 'pending', createdAt: item.createdAt || Date.now() }),
    delete: (id) => deleteItem(STORES.SYNC_OUTBOX, id),
    clearAll: async () => {
        const db = await getDB();
        await db.clear(STORES.SYNC_OUTBOX);
    },
};

export const collabItemRepo = {
    getByTrip: (tripId) => getByIndex(STORES.COLLAB_ITEMS, 'tripId', tripId),
    save: (item) => putItem(STORES.COLLAB_ITEMS, item),
    delete: (id) => deleteItem(STORES.COLLAB_ITEMS, id),
    saveBatch: (items) => putItemsBatch(STORES.COLLAB_ITEMS, items),
};

export const savedTourRepo = {
    getAll: () => getAll(STORES.SAVED_TOURS),
    getByTrip: (tripId) => getByIndex(STORES.SAVED_TOURS, 'tripId', tripId),
    save: (tour) => {
        const pts = Array.isArray(tour?.points) ? tour.points : [];
        let leanPoints = pts;
        if (pts.length > 500) {
            const step = (pts.length - 1) / 499;
            leanPoints = Array.from({ length: 500 }, (_, i) => pts[Math.round(i * step)]);
        }
        return putItem(STORES.SAVED_TOURS, { ...tour, points: leanPoints, createdAt: tour.createdAt || Date.now() });
    },
    delete: (id) => deleteItem(STORES.SAVED_TOURS, id),
};

export const collectionRepo = {
    getAll: () => getAll(STORES.COLLECTIONS),
    get: (id) => getById(STORES.COLLECTIONS, id),
    save: (item) => putItem(STORES.COLLECTIONS, {
        ...item,
        id: item.id || `col_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        listName: item.listName || '預設清單',
        status: item.status || 'want',
        createdAt: item.createdAt || Date.now(),
        updatedAt: Date.now(),
    }),
    saveBatch: (items = []) => putItemsBatch(STORES.COLLECTIONS, items, { requireId: true, preserveUpdatedAt: true }),
    delete: (id) => deleteItem(STORES.COLLECTIONS, id),
};

export const journalRepo = {
    getAll: () => getAll(STORES.JOURNAL_ENTRIES),
    getByTrip: (tripId) => getByIndex(STORES.JOURNAL_ENTRIES, 'tripId', tripId),
    get: (id) => getById(STORES.JOURNAL_ENTRIES, id),
    save: (entry) => putItem(STORES.JOURNAL_ENTRIES, {
        ...entry,
        id: entry.id || `jrn_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        createdAt: entry.createdAt || Date.now(),
        updatedAt: Date.now(),
    }),
    saveBatch: (entries) => putItemsBatch(STORES.JOURNAL_ENTRIES, entries),
    delete: (id) => deleteItem(STORES.JOURNAL_ENTRIES, id),
};

export const vacayLeaveRepo = {
    getAll: () => getAll(STORES.VACAY_LEAVES),
    getByYear: (year) => getByIndex(STORES.VACAY_LEAVES, 'year', Number(year)),
    save: (leave) => putItem(STORES.VACAY_LEAVES, {
        ...leave,
        id: leave.id || `vac_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        year: Number(leave.year || (leave.startDate ? leave.startDate.slice(0, 4) : new Date().getFullYear())),
        createdAt: leave.createdAt || Date.now(),
        updatedAt: Date.now(),
    }),
    delete: (id) => deleteItem(STORES.VACAY_LEAVES, id),
};

export const atlasBucketRepo = {
    getAll: () => getAll(STORES.ATLAS_BUCKET),
    get: (countryCode) => getById(STORES.ATLAS_BUCKET, String(countryCode || '').toUpperCase()),
    save: (entry) => {
        const code = String(entry.countryCode || entry.id || '').trim().toUpperCase();
        return putItem(STORES.ATLAS_BUCKET, {
            ...entry,
            id: code,
            countryCode: code,
            status: entry.status || 'bucket',
            updatedAt: Date.now(),
        });
    },
    delete: (countryCode) => deleteItem(STORES.ATLAS_BUCKET, String(countryCode || '').toUpperCase()),
};
