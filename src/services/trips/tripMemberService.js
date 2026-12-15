/**
 * tripMemberService.js
 * 旅程同行成員統一管理服務（SSOT）：
 * - 向下相容雙軌資料模型：保留 trip.members (string[]) 並輔以可選 trip.memberProfiles ({ name, email?, userId?, role?, avatarUrl? })
 * - 改名全旅程級聯更新（嚴格僅寫入實際含舊名的列，涵蓋 places / reservations / expenses / settlementLogs / packingItems / todos 與本趟共用票券）
 * - 軟移除保護歷史帳務不破壞
 * - 雲端 RBAC (trip_members) 自動比對與同步補齊
 */

import {
    tripRepo,
    placeItemRepo,
    reservationRepo,
    expenseRepo,
    settlementLogRepo,
    packingRepo,
    todoRepo,
} from '../db';
import { normalizeMembers } from '../../utils/memberFilter';

const normKey = (s) => String(s || '').trim().toLowerCase();
const normEmail = (s) => String(s || '').trim().toLowerCase();

/**
 * 正規化並對齊 trip.members 與 trip.memberProfiles（去重、維持順序）
 */
export function normalizeMemberProfiles(members = [], memberProfiles = []) {
    const cleanNames = normalizeMembers(members);
    const byNameKey = new Map();
    const orderedKeys = [];

    const upsertProfile = (raw) => {
        if (!raw) return;
        const name = typeof raw === 'string' ? raw.trim() : String(raw.name || '').trim();
        if (!name) return;
        const key = normKey(name);
        const existing = byNameKey.get(key);
        const nextEmail = typeof raw === 'object' && raw.email ? normEmail(raw.email) : (existing?.email || '');
        const nextUserId = typeof raw === 'object' && raw.userId ? String(raw.userId).trim() : (existing?.userId || '');
        const nextRole = typeof raw === 'object' && raw.role ? String(raw.role).trim() : (existing?.role || '');
        const nextAvatar = typeof raw === 'object' && raw.avatarUrl ? String(raw.avatarUrl).trim() : (existing?.avatarUrl || '');
        const merged = {
            name: existing?.name || name,
            ...(nextEmail ? { email: nextEmail } : {}),
            ...(nextUserId ? { userId: nextUserId } : {}),
            ...(nextRole ? { role: nextRole } : {}),
            ...(nextAvatar ? { avatarUrl: nextAvatar } : {}),
        };
        if (!existing) orderedKeys.push(key);
        byNameKey.set(key, merged);
    };

    for (const n of cleanNames) upsertProfile(n);
    for (const p of Array.isArray(memberProfiles) ? memberProfiles : []) upsertProfile(p);

    const profiles = orderedKeys.map((k) => byNameKey.get(k));
    return {
        members: profiles.map((p) => p.name),
        memberProfiles: profiles,
    };
}

/**
 * 新增單筆或逗號分隔之成員至旅程（可附帶雲端帳號綁定資訊）
 */
export function addMemberToTrip(trip, input) {
    const base = normalizeMemberProfiles(trip?.members, trip?.memberProfiles);
    const list = Array.isArray(input) ? input : [input];
    const nextProfiles = [...base.memberProfiles];

    const addSingle = (item) => {
        if (!item) return;
        if (typeof item === 'string') {
            const split = normalizeMembers(item);
            split.forEach((name) => addSingle({ name }));
            return;
        }
        const name = String(item.name || '').trim();
        if (!name) return;
        const email = item.email ? normEmail(item.email) : '';
        const userId = item.userId ? String(item.userId).trim() : '';
        const role = item.role ? String(item.role).trim() : '';
        const avatarUrl = item.avatarUrl ? String(item.avatarUrl).trim() : '';

        const matchIdx = nextProfiles.findIndex((p) => (
            (email && p.email && normEmail(p.email) === email)
            || (userId && p.userId && p.userId === userId)
            || normKey(p.name) === normKey(name)
        ));
        if (matchIdx >= 0) {
            nextProfiles[matchIdx] = {
                ...nextProfiles[matchIdx],
                ...(email ? { email } : {}),
                ...(userId ? { userId } : {}),
                ...(role ? { role } : {}),
                ...(avatarUrl ? { avatarUrl } : {}),
            };
        } else {
            nextProfiles.push({
                name,
                ...(email ? { email } : {}),
                ...(userId ? { userId } : {}),
                ...(role ? { role } : {}),
                ...(avatarUrl ? { avatarUrl } : {}),
            });
        }
    };

    list.forEach(addSingle);
    return normalizeMemberProfiles(nextProfiles.map((p) => p.name), nextProfiles);
}

/**
 * 比對雲端 RBAC (trip_members) 與本機旅程成員清單：
 * - 以 email / userId / 同名配對，保留使用者已自訂的顯示暱稱
 * - 回傳同步合併後的結果與尚未加入同行名單之雲端成員清單
 */
export function reconcileCloudRbacMembers(trip, rbacMembers = []) {
    const base = normalizeMemberProfiles(trip?.members, trip?.memberProfiles);
    const profiles = base.memberProfiles.map((p) => ({ ...p }));
    const missingFromRoster = [];
    const addedNames = [];
    let updatedCount = 0;

    for (const rm of Array.isArray(rbacMembers) ? rbacMembers : []) {
        const email = normEmail(rm?.email);
        const userId = String(rm?.user_id || rm?.userId || '').trim();
        const displayName = String(rm?.display_name || rm?.displayName || (email ? email.split('@')[0] : '')).trim();
        const role = String(rm?.role || 'viewer').trim();
        const avatarUrl = String(rm?.avatar_url || rm?.avatarUrl || '').trim();
        if (!displayName && !email) continue;

        const idx = profiles.findIndex((p) => (
            (email && p.email && normEmail(p.email) === email)
            || (userId && p.userId && p.userId === userId)
            || (displayName && normKey(p.name) === normKey(displayName))
        ));
        if (idx >= 0) {
            const cur = profiles[idx];
            const changed = (email && cur.email !== email)
                || (userId && cur.userId !== userId)
                || (role && cur.role !== role)
                || (avatarUrl && cur.avatarUrl !== avatarUrl);
            if (changed) {
                profiles[idx] = {
                    ...cur,
                    ...(email ? { email } : {}),
                    ...(userId ? { userId } : {}),
                    ...(role ? { role } : {}),
                    ...(avatarUrl ? { avatarUrl } : {}),
                };
                updatedCount += 1;
            }
        } else {
            missingFromRoster.push({
                name: displayName || email.split('@')[0],
                email,
                userId,
                role,
                avatarUrl,
            });
        }
    }

    const mergedWithAdded = [...profiles];
    for (const m of missingFromRoster) {
        mergedWithAdded.push({
            name: m.name,
            ...(m.email ? { email: m.email } : {}),
            ...(m.userId ? { userId: m.userId } : {}),
            ...(m.role ? { role: m.role } : {}),
            ...(m.avatarUrl ? { avatarUrl: m.avatarUrl } : {}),
        });
        addedNames.push(m.name);
    }

    const synced = normalizeMemberProfiles(mergedWithAdded.map((p) => p.name), mergedWithAdded);
    return {
        members: synced.members,
        memberProfiles: synced.memberProfiles,
        missingFromRoster,
        addedNames,
        updatedCount,
    };
}

/**
 * 統計單一成員於本趟旅程中的關聯筆數（供移除提示）
 */
export function getTripMemberUsageStats({
    memberName,
    places = [],
    reservations = [],
    expenses = [],
    settlementLogs = [],
    packingItems = [],
    todos = [],
} = {}) {
    const target = normKey(memberName);
    if (!target) {
        return { places: 0, reservations: 0, expenses: 0, settlements: 0, prep: 0, total: 0 };
    }
    const hasInArr = (arr) => Array.isArray(arr) && arr.some((x) => normKey(x) === target);

    const placesCount = (places || []).filter((p) => hasInArr(p?.members)).length;
    const resCount = (reservations || []).filter((r) => hasInArr(r?.members) || hasInArr(r?.travellers)).length;
    const expCount = (expenses || []).filter((e) => (
        normKey(e?.paidBy) === target
        || (Array.isArray(e?.payers) && e.payers.some((p) => normKey(p?.userId) === target))
        || hasInArr(e?.participants)
        || (e?.shares && typeof e.shares === 'object' && Object.keys(e.shares).some((k) => normKey(k) === target))
    )).length;
    const settleCount = (settlementLogs || []).filter((s) => normKey(s?.from) === target || normKey(s?.to) === target).length;
    const prepCount = (packingItems || []).filter((p) => normKey(p?.assignee) === target).length
        + (todos || []).filter((t) => normKey(t?.assignee) === target).length;

    return {
        places: placesCount,
        reservations: resCount,
        expenses: expCount,
        settlements: settleCount,
        prep: prepCount,
        total: placesCount + resCount + expCount + settleCount + prepCount,
    };
}

const replaceInStringArray = (arr, oldName, newName) => {
    if (!Array.isArray(arr) || arr.length === 0) return { changed: false, next: arr };
    const oldK = normKey(oldName);
    const newK = normKey(newName);
    let changed = false;
    const seen = new Set();
    const next = [];
    for (const item of arr) {
        const str = String(item || '').trim();
        if (!str) continue;
        const k = normKey(str);
        if (k === oldK) {
            changed = true;
            if (!seen.has(newK)) {
                seen.add(newK);
                next.push(newName);
            }
        } else if (!seen.has(k)) {
            seen.add(k);
            next.push(str);
        }
    }
    return { changed, next };
};

const isInTripDateRange = (dateStr, startDate, endDate) => {
    const d = String(dateStr || '').slice(0, 10);
    if (!d || !startDate || !endDate) return true;
    return d >= startDate && d <= endDate;
};

/**
 * 改名全旅程級聯更新（嚴格僅寫入實際含 oldName 的資料列，不浪費 Auto-Push 配額）
 */
export async function renameTripMemberCascade({
    trip,
    oldName,
    newName,
    allowMerge = false,
    repos = {
        tripRepo,
        placeItemRepo,
        reservationRepo,
        expenseRepo,
        settlementLogRepo,
        packingRepo,
        todoRepo,
    },
    dataSetters = {},
} = {}) {
    const cleanOld = String(oldName || '').trim();
    const cleanNew = String(newName || '').trim();
    if (!trip?.id || !cleanOld || !cleanNew) {
        return { ok: false, error: '成員名稱不可為空' };
    }
    if (cleanOld === cleanNew) {
        return { ok: true, updatedCounts: {}, trip };
    }

    const base = normalizeMemberProfiles(trip.members, trip.memberProfiles);
    const oldK = normKey(cleanOld);
    const newK = normKey(cleanNew);

    // 防止改名為與既有其他成員撞名（僅允許同名的大小寫調整，或明確指定 allowMerge 合併孤兒標籤）
    const collision = base.memberProfiles.some((p) => normKey(p.name) === newK && normKey(p.name) !== oldK);
    if (collision && !allowMerge) {
        return { ok: false, error: `成員「${cleanNew}」已存在，請使用不同名稱` };
    }

    // 1. 更新 trip.members 與 trip.memberProfiles
    const updatedProfiles = base.memberProfiles.map((p) => (
        normKey(p.name) === oldK ? { ...p, name: cleanNew } : p
    ));
    if (!updatedProfiles.some((p) => normKey(p.name) === newK)) {
        updatedProfiles.push({ name: cleanNew });
    }
    const normalizedTripMembers = normalizeMemberProfiles(updatedProfiles.map((p) => p.name), updatedProfiles);
    const nextTrip = {
        ...trip,
        members: normalizedTripMembers.members,
        memberProfiles: normalizedTripMembers.memberProfiles,
        updatedAt: Date.now(),
    };
    await repos.tripRepo.save(nextTrip);

    const updatedCounts = {
        places: 0,
        reservations: 0,
        expenses: 0,
        settlementLogs: 0,
        packingItems: 0,
        todos: 0,
    };

    // 2. Places
    if (repos.placeItemRepo) {
        const allPlaces = await repos.placeItemRepo.getByTrip(trip.id).catch(() => []);
        const changedPlaces = [];
        for (const p of allPlaces || []) {
            const res = replaceInStringArray(p?.members, cleanOld, cleanNew);
            if (res.changed) {
                changedPlaces.push({ ...p, members: res.next });
            }
        }
        if (changedPlaces.length > 0) {
            await repos.placeItemRepo.saveBatch(changedPlaces);
            updatedCounts.places = changedPlaces.length;
        }
    }

    // 3. Reservations (members & travellers)
    if (repos.reservationRepo) {
        const allRes = await repos.reservationRepo.getByTrip(trip.id).catch(() => []);
        const changedRes = [];
        for (const r of allRes || []) {
            const mRes = replaceInStringArray(r?.members, cleanOld, cleanNew);
            const tRes = replaceInStringArray(r?.travellers, cleanOld, cleanNew);
            if (mRes.changed || tRes.changed) {
                changedRes.push({
                    ...r,
                    ...(mRes.changed ? { members: mRes.next } : {}),
                    ...(tRes.changed ? { travellers: tRes.next } : {}),
                });
            }
        }
        if (changedRes.length > 0) {
            if (typeof repos.reservationRepo.saveBatch === 'function') {
                await repos.reservationRepo.saveBatch(changedRes);
            } else {
                for (const item of changedRes) await repos.reservationRepo.save(item);
            }
            updatedCounts.reservations = changedRes.length;
        }
    }

    // 4. Expenses (paidBy, payers[].userId, participants, shares)
    if (repos.expenseRepo) {
        const allExp = await repos.expenseRepo.getByTrip(trip.id).catch(() => []);
        const changedExp = [];
        for (const exp of allExp || []) {
            let changed = false;
            let nextPaidBy = exp.paidBy;
            if (normKey(exp.paidBy) === oldK) {
                nextPaidBy = cleanNew;
                changed = true;
            }
            let nextPayers = exp.payers;
            if (Array.isArray(exp.payers)) {
                let payersChanged = false;
                nextPayers = exp.payers.map((py) => {
                    if (normKey(py?.userId) === oldK) {
                        payersChanged = true;
                        return { ...py, userId: cleanNew };
                    }
                    return py;
                });
                if (payersChanged) changed = true;
            }
            const pRes = replaceInStringArray(exp.participants, cleanOld, cleanNew);
            if (pRes.changed) changed = true;

            let nextShares = exp.shares;
            if (exp.shares && typeof exp.shares === 'object') {
                const rebuilt = {};
                let sharesChanged = false;
                for (const [k, v] of Object.entries(exp.shares)) {
                    if (normKey(k) === oldK) {
                        sharesChanged = true;
                        rebuilt[cleanNew] = (Number(rebuilt[cleanNew]) || 0) + (Number(v) || 0);
                    } else {
                        rebuilt[k] = (Number(rebuilt[k]) || 0) + (Number(v) || 0);
                    }
                }
                if (sharesChanged) {
                    nextShares = rebuilt;
                    changed = true;
                }
            }

            if (changed) {
                changedExp.push({
                    ...exp,
                    paidBy: nextPaidBy,
                    ...(Array.isArray(nextPayers) ? { payers: nextPayers } : {}),
                    participants: pRes.changed ? pRes.next : exp.participants,
                    ...(nextShares ? { shares: nextShares } : {}),
                });
            }
        }
        if (changedExp.length > 0) {
            if (typeof repos.expenseRepo.saveBatch === 'function') {
                await repos.expenseRepo.saveBatch(changedExp);
            } else {
                for (const item of changedExp) await repos.expenseRepo.save(item);
            }
            updatedCounts.expenses = changedExp.length;
        }
    }

    // 5. Settlement Logs (from / to)
    if (repos.settlementLogRepo) {
        const allLogs = await repos.settlementLogRepo.getByTrip(trip.id).catch(() => []);
        for (const log of allLogs || []) {
            const matchFrom = normKey(log?.from) === oldK;
            const matchTo = normKey(log?.to) === oldK;
            if (matchFrom || matchTo) {
                await repos.settlementLogRepo.save({
                    ...log,
                    ...(matchFrom ? { from: cleanNew } : {}),
                    ...(matchTo ? { to: cleanNew } : {}),
                });
                updatedCounts.settlementLogs += 1;
            }
        }
    }

    // 6. Packing Items & Todos (assignee)
    if (repos.packingRepo) {
        const allPack = await repos.packingRepo.getByTrip(trip.id).catch(() => []);
        const changedPack = (allPack || [])
            .filter((p) => normKey(p?.assignee) === oldK)
            .map((p) => ({ ...p, assignee: cleanNew }));
        if (changedPack.length > 0) {
            if (typeof repos.packingRepo.saveBatch === 'function') {
                await repos.packingRepo.saveBatch(changedPack);
            } else {
                for (const item of changedPack) await repos.packingRepo.save(item);
            }
            updatedCounts.packingItems = changedPack.length;
        }
    }
    if (repos.todoRepo) {
        const allTodos = await repos.todoRepo.getByTrip(trip.id).catch(() => []);
        const changedTodos = (allTodos || [])
            .filter((t) => normKey(t?.assignee) === oldK)
            .map((t) => ({ ...t, assignee: cleanNew }));
        if (changedTodos.length > 0) {
            if (typeof repos.todoRepo.saveBatch === 'function') {
                await repos.todoRepo.saveBatch(changedTodos);
            } else {
                for (const item of changedTodos) await repos.todoRepo.save(item);
            }
            updatedCounts.todos = changedTodos.length;
        }
    }

    // 7. 共用 DataContext 票券／住宿／活動（僅限落於本趟日期區間內，絕不跨旅程誤改）
    const startStr = String(trip.startDate || '').slice(0, 10);
    const endStr = String(trip.endDate || '').slice(0, 10);
    if (typeof dataSetters.setActivities === 'function') {
        dataSetters.setActivities((prev) => {
            if (!Array.isArray(prev)) return prev;
            let any = false;
            const next = prev.map((act) => {
                if (!isInTripDateRange(act?.startDate, startStr, endStr)) return act;
                const res = replaceInStringArray(act?.members, cleanOld, cleanNew);
                if (!res.changed) return act;
                any = true;
                return { ...act, members: res.next };
            });
            return any ? next : prev;
        });
    }
    if (typeof dataSetters.setHotels === 'function') {
        dataSetters.setHotels((prev) => {
            if (!Array.isArray(prev)) return prev;
            let any = false;
            const next = prev.map((h) => {
                if (!isInTripDateRange(h?.checkIn || h?.checkInDate, startStr, endStr)) return h;
                const res = replaceInStringArray(h?.members, cleanOld, cleanNew);
                if (!res.changed) return h;
                any = true;
                return { ...h, members: res.next };
            });
            return any ? next : prev;
        });
    }
    if (typeof dataSetters.setTickets === 'function') {
        dataSetters.setTickets((prev) => {
            if (!Array.isArray(prev)) return prev;
            let any = false;
            const next = prev.map((tk) => {
                if (!isInTripDateRange(tk?.outboundDate || tk?.date, startStr, endStr)) return tk;
                const res = replaceInStringArray(tk?.members, cleanOld, cleanNew);
                if (!res.changed) return tk;
                any = true;
                return { ...tk, members: res.next };
            });
            return any ? next : prev;
        });
    }

    return { ok: true, trip: nextTrip, updatedCounts };
}

/**
 * 軟移除成員：僅從旅程名單與 memberProfiles 移除，完整保留既有歷史帳務與行程紀錄
 */
export function removeMemberFromTrip(trip, memberName) {
    const base = normalizeMemberProfiles(trip?.members, trip?.memberProfiles);
    const targetK = normKey(memberName);
    const removedProfile = base.memberProfiles.find((p) => normKey(p.name) === targetK) || null;
    const remaining = base.memberProfiles.filter((p) => normKey(p.name) !== targetK);
    return {
        members: remaining.map((p) => p.name),
        memberProfiles: remaining,
        removedProfile,
    };
}

/**
 * 找出出現在當前旅程項目（景點／預訂／機票／活動）但不在正式 trip.members 名單上的孤兒標籤
 */
export function findOrphanMemberTags({
    trip = null,
    places = [],
    reservations = [],
    tickets = [],
    activities = [],
} = {}) {
    const official = normalizeMemberProfiles(trip?.members, trip?.memberProfiles).members;
    const officialKeys = new Set(official.map(normKey));
    const seen = new Set();
    const orphans = [];

    const scanList = (arr) => {
        for (const item of Array.isArray(arr) ? arr : []) {
            const tags = [
                ...(Array.isArray(item?.members) ? item.members : []),
                ...(Array.isArray(item?.travellers) ? item.travellers : []),
            ];
            for (const raw of normalizeMembers(tags)) {
                const k = normKey(raw);
                if (!k || officialKeys.has(k) || seen.has(k)) continue;
                seen.add(k);
                orphans.push(raw);
            }
        }
    };

    scanList(places);
    scanList(reservations);
    scanList(tickets);
    scanList(activities);
    return orphans;
}

function removeFromStringArray(arr, targetName) {
    if (!Array.isArray(arr) || arr.length === 0) return { next: arr, changed: false };
    const targetK = normKey(targetName);
    let changed = false;
    const next = [];
    for (const raw of arr) {
        const s = String(raw || '').trim();
        if (!s) continue;
        if (normKey(s) === targetK) {
            changed = true;
            continue;
        }
        next.push(s);
    }
    return { next, changed };
}

/**
 * 從當前旅程所有項目中清除指定的孤兒成員標籤（不刪除項目本身）
 */
export async function removeOrphanMemberTagCascade({
    trip,
    tagName,
    repos = {
        placeItemRepo,
        reservationRepo,
        packingRepo,
        todoRepo,
    },
    dataSetters = {},
} = {}) {
    const cleanTag = String(tagName || '').trim();
    if (!trip?.id || !cleanTag) {
        return { ok: false, error: '標籤名稱不可為空' };
    }

    const updatedCounts = {
        places: 0,
        reservations: 0,
        packingItems: 0,
        todos: 0,
    };

    if (repos.placeItemRepo) {
        const allPlaces = await repos.placeItemRepo.getByTrip(trip.id).catch(() => []);
        const changed = [];
        for (const p of allPlaces || []) {
            const res = removeFromStringArray(p?.members, cleanTag);
            if (res.changed) changed.push({ ...p, members: res.next });
        }
        if (changed.length > 0) {
            await repos.placeItemRepo.saveBatch(changed);
            updatedCounts.places = changed.length;
        }
    }

    if (repos.reservationRepo) {
        const allRes = await repos.reservationRepo.getByTrip(trip.id).catch(() => []);
        const changed = [];
        for (const r of allRes || []) {
            const mRes = removeFromStringArray(r?.members, cleanTag);
            const tRes = removeFromStringArray(r?.travellers, cleanTag);
            if (mRes.changed || tRes.changed) {
                changed.push({
                    ...r,
                    ...(mRes.changed ? { members: mRes.next } : {}),
                    ...(tRes.changed ? { travellers: tRes.next } : {}),
                });
            }
        }
        if (changed.length > 0) {
            await repos.reservationRepo.saveBatch(changed);
            updatedCounts.reservations = changed.length;
        }
    }

    if (repos.packingRepo) {
        const allPack = await repos.packingRepo.getByTrip(trip.id).catch(() => []);
        const changed = [];
        for (const pk of allPack || []) {
            if (pk?.assignee && normKey(pk.assignee) === normKey(cleanTag)) {
                changed.push({ ...pk, assignee: '' });
            }
        }
        if (changed.length > 0) {
            await repos.packingRepo.saveBatch(changed);
            updatedCounts.packingItems = changed.length;
        }
    }

    if (repos.todoRepo) {
        const allTodos = await repos.todoRepo.getByTrip(trip.id).catch(() => []);
        const changed = [];
        for (const td of allTodos || []) {
            if (td?.assignee && normKey(td.assignee) === normKey(cleanTag)) {
                changed.push({ ...td, assignee: '' });
            }
        }
        if (changed.length > 0) {
            await repos.todoRepo.saveBatch(changed);
            updatedCounts.todos = changed.length;
        }
    }

    if (typeof dataSetters.setActivities === 'function') {
        dataSetters.setActivities((prev) => (Array.isArray(prev) ? prev.map((act) => {
            const res = removeFromStringArray(act?.members, cleanTag);
            return res.changed ? { ...act, members: res.next } : act;
        }) : prev));
    }
    if (typeof dataSetters.setHotels === 'function') {
        dataSetters.setHotels((prev) => (Array.isArray(prev) ? prev.map((h) => {
            const res = removeFromStringArray(h?.members, cleanTag);
            return res.changed ? { ...h, members: res.next } : h;
        }) : prev));
    }
    if (typeof dataSetters.setTickets === 'function') {
        dataSetters.setTickets((prev) => (Array.isArray(prev) ? prev.map((tk) => {
            const res = removeFromStringArray(tk?.members, cleanTag);
            return res.changed ? { ...tk, members: res.next } : tk;
        }) : prev));
    }

    return { ok: true, updatedCounts };
}
