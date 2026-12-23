/**
 * tripTemplateService.js
 * ⭐5「一鍵套用為我的範本（自訂新出發日）」引擎（Trip Templates & Fork）：
 * - 同時相容 IndexedDB 格式（trip / dayPlans / places）與 ?view= 分享快照格式（itinerary / places）
 * - 全量重新生成 UUID 並重映射 tripId / dayPlanId（徹底防 IndexedDB 主鍵覆蓋既有行程）
 * - 強制清空所有個資與敏感欄位（機票、預訂確認號、實際花費、成員名單、syncChannel、憑證綁定）
 * - 自動平移日期對齊新出發日，並重跑本地 0 成本 runTripHealthCheck 偵測新日期公休日衝突
 */

import { getDB, STORES, tripRepo, dayPlanRepo, placeItemRepo, packingRepo, todoRepo, emitLocalMutation } from '../db';
import { calculateDayDifference, shiftDateString } from './tripShiftService';
import { runTripHealthCheck } from './tripHealthCheckService';

function genId(prefix) {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

// 剝除常見個資與敏感憑證行（Email、PNR、門鎖密碼、電話），保留公開旅遊提示（如公休日）
const SENSITIVE_NOTE_RE = /(?:[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|PNR|確認碼|訂位代[號碼]|預約編號|門鎖|密碼|password|pin\s*code|passcode|door\s*code|\+?\d[\d\s-]{7,})/i;
function redactPrivateNotes(raw = '') {
    const s = String(raw || '').trim();
    if (!s) return '';
    return s
        .split(/\r?\n/)
        .filter((line) => !SENSITIVE_NOTE_RE.test(line))
        .join('\n')
        .trim();
}

/**
 * 純函式：從分享快照或既有旅程產出全新獨立範本資料包（不含個資與舊 ID）
 */
export function buildForkedTripBundle({ sourceBundle, newStartDate, newTitle = '', stripPrivateNotes = true }) {
    const srcTrip = sourceBundle?.trip || sourceBundle || {};
    const origStart = String(srcTrip.startDate || '').slice(0, 10) || new Date().toISOString().slice(0, 10);
    const targetStart = String(newStartDate || origStart).slice(0, 10);
    const dayDiff = calculateDayDifference(origStart, targetStart);

    // 計算原天數
    const rawPlaces = Array.isArray(sourceBundle?.places)
        ? sourceBundle.places
        : (Array.isArray(sourceBundle?.placeItems) ? sourceBundle.placeItems : []);
    const rawDayPlans = Array.isArray(sourceBundle?.dayPlans) ? sourceBundle.dayPlans : [];

    let totalDays = 1;
    if (srcTrip.startDate && srcTrip.endDate) {
        const diff = calculateDayDifference(srcTrip.startDate, srcTrip.endDate);
        if (diff >= 0) totalDays = diff + 1;
    } else if (rawDayPlans.length > 0) {
        totalDays = rawDayPlans.length;
    } else if (rawPlaces.length > 0) {
        const maxDayIdx = rawPlaces.reduce((m, p) => Math.max(m, Number(p?.dayIndex ?? 0)), 0);
        totalDays = maxDayIdx + 1;
    }

    const newTripId = genId('trip');
    const newEndDate = shiftDateString(targetStart, Math.max(0, totalDays - 1));

    const newTrip = {
        id: newTripId,
        title: String(newTitle || `${srcTrip.title || '旅程'}（範本複本）`).trim(),
        destination: srcTrip.destination || '',
        startDate: targetStart,
        endDate: newEndDate,
        baseCurrency: srcTrip.baseCurrency || 'TWD',
        defaultCurrency: srcTrip.defaultCurrency || 'JPY',
        budget: Number(srcTrip.budget) || 0,
        // 強制清空所有個人與協作敏感欄位
        members: [],
        memberProfiles: [],
        syncChannel: '',
        isArchived: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
    };

    // 建立或平移 DayPlans（全量新 UUID）
    const dayPlanIdMap = new Map();
    const newDayPlans = [];
    for (let i = 0; i < totalDays; i += 1) {
        const origPlan = rawDayPlans.find((d) => Number(d?.dayIndex) === i) || rawDayPlans[i] || null;
        const nextId = genId(`day${i}`);
        if (origPlan?.id) dayPlanIdMap.set(String(origPlan.id), nextId);
        newDayPlans.push({
            id: nextId,
            tripId: newTripId,
            dayIndex: i,
            date: shiftDateString(targetStart, i),
            title: origPlan?.title || origPlan?.theme || `Day ${i + 1}`,
            theme: origPlan?.theme || origPlan?.title || '',
            notes: stripPrivateNotes ? redactPrivateNotes(origPlan?.notes) : (origPlan?.notes || ''),
        });
    }

    // 複製景點結構（全量新 UUID，剝離 linkedReservationIds / linkedMediaIds / members）
    const newPlaces = rawPlaces.map((p, idx) => {
        const dIdx = Math.max(0, Number(p?.dayIndex ?? 0));
        const mappedDayPlanId = p?.dayPlanId && dayPlanIdMap.has(String(p.dayPlanId))
            ? dayPlanIdMap.get(String(p.dayPlanId))
            : (newDayPlans[dIdx]?.id || null);
        return {
            id: genId('place'),
            tripId: newTripId,
            ...(mappedDayPlanId ? { dayPlanId: mappedDayPlanId } : {}),
            dayIndex: dIdx,
            orderIndex: Number.isFinite(Number(p?.orderIndex)) ? Number(p.orderIndex) : idx,
            name: String(p?.name || '未命名景點'),
            lat: p?.lat ?? null,
            lng: p?.lng ?? null,
            address: p?.address || '',
            time: p?.time || p?.startTime || '',
            durationMin: p?.durationMin ?? null,
            category: p?.category || '',
            notes: stripPrivateNotes ? redactPrivateNotes(p?.notes) : (p?.notes || ''),
            openingHours: p?.openingHours || null,
            alternatives: Array.isArray(p?.alternatives)
                ? p.alternatives.map((a) => ({ ...a, id: genId('alt'), votes: [] }))
                : [],
            googlePlaceId: p?.googlePlaceId || undefined,
            googleMapsUri: p?.googleMapsUri || undefined,
            // 強制清空個人敏感關聯
            members: [],
            linkedReservationIds: [],
            linkedMediaIds: [],
            isLocked: Boolean(p?.isLocked),
            createdAt: Date.now(),
        };
    });

    // 複製通用行李清單（相容 packingItems / packing，重設 isPacked = false）
    const rawPacking = Array.isArray(sourceBundle?.packingItems)
        ? sourceBundle.packingItems
        : (Array.isArray(sourceBundle?.packing) ? sourceBundle.packing : []);
    const newPacking = rawPacking.map((item) => ({
        id: genId('pack'),
        tripId: newTripId,
        category: item.category || 'essential',
        itemName: item.itemName || item.name || '',
        notes: stripPrivateNotes ? redactPrivateNotes(item.notes) : (item.notes || ''),
        isPacked: false,
        assignee: '全體',
        visibilityTier: 'all',
        weightGrams: Number(item.weightGrams) || 0,
        bagName: item.bagName || '託運行李',
        createdAt: Date.now(),
    })).filter((x) => x.itemName);

    // 複製行前待辦（平移到期日、重設 completed = false）
    const rawTodos = Array.isArray(sourceBundle?.todos) ? sourceBundle.todos : [];
    const newTodos = rawTodos.map((item) => ({
        id: genId('todo'),
        tripId: newTripId,
        title: item.title || '',
        priority: item.priority || 'medium',
        dueDate: item.dueDate ? shiftDateString(item.dueDate, dayDiff) : targetStart,
        assignee: '我',
        completed: false,
        createdAt: Date.now(),
    })).filter((x) => x.title);

    // 自動跑 0 成本公休日健檢
    const healthReport = runTripHealthCheck({
        trip: newTrip,
        dayPlans: newDayPlans,
        places: newPlaces,
        hotels: [],
        reservations: [],
        todos: newTodos,
    });
    const closedDayIssues = (healthReport?.issues || []).filter(
        (it) => it.category === 'closed_day' || /公休|休館|closed/i.test(`${it.title || ''} ${it.detail || ''}`)
    );

    return {
        trip: newTrip,
        dayPlans: newDayPlans,
        places: newPlaces,
        packing: newPacking,
        todos: newTodos,
        dayDiff,
        closedDayIssues,
    };
}

/**
 * 寫入 IndexedDB 建立全新範本旅程並回傳結果與公休衝突摘要
 */
export async function forkSharedTripAsTemplate({ sourceBundle, newStartDate, newTitle, stripPrivateNotes = true }) {
    const bundle = buildForkedTripBundle({ sourceBundle, newStartDate, newTitle, stripPrivateNotes });
    try {
        if (typeof getDB === 'function' && STORES?.TRIPS) {
            const db = await getDB();
            const tx = db.transaction(
                [STORES.TRIPS, STORES.DAY_PLANS, STORES.PLACE_ITEMS, STORES.PACKING, STORES.TODOS],
                'readwrite'
            );
            await tx.objectStore(STORES.TRIPS).put(bundle.trip);
            for (const dp of bundle.dayPlans) await tx.objectStore(STORES.DAY_PLANS).put(dp);
            for (const pl of bundle.places) await tx.objectStore(STORES.PLACE_ITEMS).put(pl);
            for (const pk of bundle.packing) await tx.objectStore(STORES.PACKING).put(pk);
            for (const td of bundle.todos) await tx.objectStore(STORES.TODOS).put(td);
            await tx.done;
            emitLocalMutation(STORES.TRIPS, 'upsert', bundle.trip.id, bundle.trip);
            for (const dp of bundle.dayPlans) emitLocalMutation(STORES.DAY_PLANS, 'upsert', dp.id, dp);
            for (const pl of bundle.places) emitLocalMutation(STORES.PLACE_ITEMS, 'upsert', pl.id, pl);
            for (const pk of bundle.packing) emitLocalMutation(STORES.PACKING, 'upsert', pk.id, pk);
            for (const td of bundle.todos) emitLocalMutation(STORES.TODOS, 'upsert', td.id, td);
            return bundle;
        }
    } catch {
        // 單元測試 mock 或舊環境優雅回退至 repo 寫入
    }
    await tripRepo.save(bundle.trip);
    if (bundle.dayPlans.length > 0) await dayPlanRepo.saveBatch(bundle.dayPlans);
    if (bundle.places.length > 0) await placeItemRepo.saveBatch(bundle.places);
    if (bundle.packing.length > 0) await packingRepo.saveBatch(bundle.packing);
    if (bundle.todos.length > 0) await todoRepo.saveBatch(bundle.todos);
    return bundle;
}
