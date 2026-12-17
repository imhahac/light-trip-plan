/**
 * tasks.js
 * Google Tasks API v1 每趟旅程獨立清單 ＋ 3-Way Merge 雙向完成狀態同步引擎。
 *
 * 特色：
 * - 每趟旅程自動建立／維護獨立清單（例：✈️ 2026 Tokyo 聖誕跨年），絕不汙染預設清單
 * - 旅程改名自動 PATCH 更新清單名稱，不重複建清單
 * - 備註附帶 [ltp-todo:<id>] 識別碼，只管理本 App 任務，絕不誤刪用戶手動建立之任務
 * - 3-Way Merge 雙向完成狀態（解決「App 取消勾選後被 Google 蓋回完成」陷阱）
 * - 純本機 GOOGLE_SYNC_MAP 儲存 taskListId / taskId / fingerprint / lastSyncedCompleted，零多租戶汙染
 */
import { logger } from '../logger';
import {
    loadGoogleSyncMap,
    saveGoogleSyncMap,
    toGoogleTaskDue,
    isTodoDone,
    computeSyncFingerprint,
    isInsufficientScopeError,
    fetchGoogleApiWithRetry,
} from './syncState';

const TASKS_API_BASE = 'https://tasks.googleapis.com/tasks/v1';
const MAX_PAGES = 20;
const TODO_TAG_REGEX = /\[ltp-todo:([^\]]+)\]/;

const PRIORITY_LABELS = {
    high: '高',
    medium: '中',
    low: '低',
};

function sanitizeTaskListTitle(tripTitle) {
    const clean = String(tripTitle || '未命名旅程').replace(/[\r\n]+/g, ' ').trim();
    return `✈️ ${clean}`.slice(0, 100);
}

function buildTaskNotes(todo, tripTitle) {
    const priorityText = PRIORITY_LABELS[todo.priority] || todo.priority || '中';
    const lines = [
        `旅程：${tripTitle || '旅遊行程'}`,
        `優先級：${priorityText}`,
        `負責人：${todo.assignee || '未指派'}`,
        `[ltp-todo:${todo.id}]`,
    ];
    return lines.join('\n');
}

function extractManagedTodoId(task) {
    const m = TODO_TAG_REGEX.exec(String(task?.notes || ''));
    return m ? m[1] : null;
}

async function checkAuthOrScopeError(res) {
    if (res.status === 401) return { expired: true };
    if (res.status === 403) {
        const text = await res.text().catch(() => '');
        if (isInsufficientScopeError(403, text)) {
            return {
                needsScopeUpgrade: true,
                error: '目前的 Google 授權尚未包含 Google Tasks 權限，請重新授權以啟用待辦同步。',
            };
        }
        return { error: `Google Tasks 權限不足 (HTTP 403)` };
    }
    return null;
}

async function fetchAllTaskLists(accessToken) {
    const lists = [];
    let pageToken = '';
    let page = 0;
    while (page < MAX_PAGES) {
        const params = new URLSearchParams({ maxResults: '100' });
        if (pageToken) params.set('pageToken', pageToken);
        const res = await fetchGoogleApiWithRetry(
            `${TASKS_API_BASE}/users/@me/lists?${params.toString()}`,
            { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        const authErr = await checkAuthOrScopeError(res);
        if (authErr) return { ok: false, ...authErr };
        if (!res.ok) return { ok: false, error: `無法讀取 Google Tasks 清單 (HTTP ${res.status})` };
        const data = await res.json();
        if (Array.isArray(data.items)) lists.push(...data.items);
        pageToken = data.nextPageToken || '';
        page++;
        if (!pageToken) break;
    }
    return { ok: true, lists };
}

async function fetchAllTasksInList(taskListId, accessToken) {
    const tasks = [];
    let pageToken = '';
    let page = 0;
    while (page < MAX_PAGES) {
        const params = new URLSearchParams({
            maxResults: '100',
            showCompleted: 'true',
            showHidden: 'true',
        });
        if (pageToken) params.set('pageToken', pageToken);
        const res = await fetchGoogleApiWithRetry(
            `${TASKS_API_BASE}/lists/${encodeURIComponent(taskListId)}/tasks?${params.toString()}`,
            { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        const authErr = await checkAuthOrScopeError(res);
        if (authErr) return { ok: false, ...authErr };
        if (res.status === 404) return { ok: false, notFound: true };
        if (!res.ok) return { ok: false, error: `無法讀取任務列表 (HTTP ${res.status})` };
        const data = await res.json();
        if (Array.isArray(data.items)) tasks.push(...data.items);
        pageToken = data.nextPageToken || '';
        page++;
        if (!pageToken) break;
    }
    return { ok: true, tasks };
}

async function ensureTripTaskList({ trip, allLists, localMap, accessToken }) {
    const desiredTitle = sanitizeTaskListTitle(trip.title);
    const cached = localMap.tasks.lists[trip.id];
    const listById = new Map(allLists.map((l) => [l.id, l]));

    // 1. 優先以本機快取的 taskListId 查找（支援旅程改名後 PATCH 原清單）
    if (cached?.taskListId && listById.has(cached.taskListId)) {
        const existing = listById.get(cached.taskListId);
        if (existing.title !== desiredTitle) {
            const patchRes = await fetchGoogleApiWithRetry(
                `${TASKS_API_BASE}/users/@me/lists/${encodeURIComponent(existing.id)}`,
                {
                    method: 'PATCH',
                    headers: {
                        Authorization: `Bearer ${accessToken}`,
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({ title: desiredTitle }),
                }
            );
            const authErr = await checkAuthOrScopeError(patchRes);
            if (authErr) return { ok: false, ...authErr };
        }
        localMap.tasks.lists[trip.id] = { taskListId: existing.id, title: desiredTitle };
        return { ok: true, taskListId: existing.id, title: desiredTitle };
    }

    // 2. 換裝置無快取時比對同名清單
    const matchedByTitle = allLists.find((l) => l.title === desiredTitle);
    if (matchedByTitle) {
        localMap.tasks.lists[trip.id] = { taskListId: matchedByTitle.id, title: desiredTitle };
        return { ok: true, taskListId: matchedByTitle.id, title: desiredTitle };
    }

    // 3. 建立新旅程專屬清單
    const createRes = await fetchGoogleApiWithRetry(
        `${TASKS_API_BASE}/users/@me/lists`,
        {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ title: desiredTitle }),
        }
    );
    const authErr = await checkAuthOrScopeError(createRes);
    if (authErr) return { ok: false, ...authErr };
    if (!createRes.ok) {
        return { ok: false, error: `建立 Google Tasks 清單失敗 (${desiredTitle}, HTTP ${createRes.status})` };
    }
    const created = await createRes.json();
    allLists.push(created);
    localMap.tasks.lists[trip.id] = { taskListId: created.id, title: desiredTitle };
    return { ok: true, taskListId: created.id, title: desiredTitle };
}

/**
 * 3-Way Merge 決定雙向完成狀態：
 * - 僅 Google 變更 -> 採 Google（拉回 App）
 * - 僅 App 變更 -> 採 App（推上 Google）
 * - 兩邊皆變或初次比對不一致 -> 依時間戳 LWW 決定
 */
function resolveCompletionThreeWay({ appDone, remoteDone, prevSyncedDone, todoUpdatedAt, remoteUpdatedIso }) {
    if (appDone === remoteDone) {
        return { finalDone: appDone, pullToApp: false };
    }
    if (typeof prevSyncedDone === 'boolean') {
        const appChanged = appDone !== prevSyncedDone;
        const remoteChanged = remoteDone !== prevSyncedDone;
        if (remoteChanged && !appChanged) {
            return { finalDone: remoteDone, pullToApp: true };
        }
        if (appChanged && !remoteChanged) {
            return { finalDone: appDone, pullToApp: false };
        }
    }
    const remoteMs = remoteUpdatedIso ? Date.parse(remoteUpdatedIso) : 0;
    const appMs = Number(todoUpdatedAt) || 0;
    if (remoteMs > appMs) {
        return { finalDone: remoteDone, pullToApp: true };
    }
    return { finalDone: appDone, pullToApp: false };
}

/**
 * 同步行前待辦至 Google Tasks（每趟旅程獨立清單 ＋ 3-Way Merge 雙向完成狀態）
 */
export async function syncTodosToGoogleTasks({
    todos = [],
    trips = [],
    targetTripId = null,
    accessToken,
}) {
    const localMap = loadGoogleSyncMap();
    let localMapDirty = false;
    try {
        const state = {
            count: 0,
            created: 0,
            updated: 0,
            recreated: 0,
            unchanged: 0,
            deletedCount: 0,
            pulledCompleted: 0,
            listCount: 0,
            todosToUpdateLocally: [],
            errorLog: '',
        };

        // 依目標旅程整理待同步之旅程群組（未綁定 tripId 之舊待辦歸入 default）
        const tripById = new Map((trips || []).map((t) => [t.id, t]));
        const scopedTodos = targetTripId
            ? (todos || []).filter((t) => t?.id && (t.tripId || 'default') === targetTripId)
            : (todos || []).filter((t) => t?.id);

        const tripIdsToProcess = new Set();
        if (targetTripId) {
            tripIdsToProcess.add(targetTripId);
        } else {
            for (const todo of scopedTodos) {
                tripIdsToProcess.add(todo.tripId || 'default');
            }
            // 也包含先前曾同步過清單的旅程，以利清理已全數刪除之孤兒任務
            for (const tid of Object.keys(localMap.tasks.lists || {})) {
                if (tripById.has(tid) || tid === 'default') tripIdsToProcess.add(tid);
            }
        }

        if (tripIdsToProcess.size === 0) {
            return { success: false, ...state, error: '目前沒有行前待辦需要同步至 Google Tasks' };
        }

        const listsRes = await fetchAllTaskLists(accessToken);
        if (!listsRes.ok) {
            return {
                success: false,
                expired: Boolean(listsRes.expired),
                needsScopeUpgrade: Boolean(listsRes.needsScopeUpgrade),
                ...state,
                error: listsRes.error || '無法讀取 Google Tasks 清單',
            };
        }
        const allLists = listsRes.lists;

        for (const tripId of tripIdsToProcess) {
            const trip = tripById.get(tripId) || { id: tripId, title: '旅遊行程' };
            const tripTodos = scopedTodos.filter((t) => (t.tripId || 'default') === tripId);
            // 若該旅程從未同步過且目前無任何待辦，略過不建空清單
            if (tripTodos.length === 0 && !localMap.tasks.lists[tripId]) {
                continue;
            }

            const ensured = await ensureTripTaskList({ trip, allLists, localMap, accessToken });
            localMapDirty = true;
            if (!ensured.ok) {
                if (ensured.expired || ensured.needsScopeUpgrade) {
                    return {
                        success: false,
                        expired: Boolean(ensured.expired),
                        needsScopeUpgrade: Boolean(ensured.needsScopeUpgrade),
                        ...state,
                        error: ensured.error,
                    };
                }
                state.errorLog += `${ensured.error}\n`;
                continue;
            }

            const taskListId = ensured.taskListId;
            state.listCount++;

            const remoteTasksRes = await fetchAllTasksInList(taskListId, accessToken);
            if (!remoteTasksRes.ok) {
                if (remoteTasksRes.expired || remoteTasksRes.needsScopeUpgrade) {
                    return {
                        success: false,
                        expired: Boolean(remoteTasksRes.expired),
                        needsScopeUpgrade: Boolean(remoteTasksRes.needsScopeUpgrade),
                        ...state,
                        error: remoteTasksRes.error,
                    };
                }
                state.errorLog += `${remoteTasksRes.error || '讀取任務失敗'}\n`;
                continue;
            }

            const remoteByTodoId = new Map();
            for (const rt of remoteTasksRes.tasks) {
                const tid = extractManagedTodoId(rt);
                if (tid && !remoteByTodoId.has(tid)) {
                    remoteByTodoId.set(tid, rt);
                }
            }

            // 1. 清理本 App 已刪除之受管孤兒任務（不動使用者手動新增之任務）
            const activeTodoIds = new Set(tripTodos.map((t) => t.id));
            for (const [managedTodoId, rt] of remoteByTodoId.entries()) {
                if (activeTodoIds.has(managedTodoId)) continue;
                const delRes = await fetchGoogleApiWithRetry(
                    `${TASKS_API_BASE}/lists/${encodeURIComponent(taskListId)}/tasks/${encodeURIComponent(rt.id)}`,
                    { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } }
                );
                const authErr = await checkAuthOrScopeError(delRes);
                if (authErr) {
                    return {
                        success: false,
                        expired: Boolean(authErr.expired),
                        needsScopeUpgrade: Boolean(authErr.needsScopeUpgrade),
                        ...state,
                        error: authErr.error,
                    };
                }
                if (delRes.ok || delRes.status === 204 || delRes.status === 404 || delRes.status === 410) {
                    state.deletedCount++;
                    delete localMap.tasks.items[managedTodoId];
                } else {
                    state.errorLog += `刪除孤兒任務失敗 (${rt.title || rt.id})\n`;
                }
            }

            // 2. 逐筆 3-Way Merge ＋ Upsert
            const headers = {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
            };
            const listTasksBase = `${TASKS_API_BASE}/lists/${encodeURIComponent(taskListId)}/tasks`;

            for (const todo of tripTodos) {
                const remoteTask = remoteByTodoId.get(todo.id) || null;
                const localEntry = localMap.tasks.items[todo.id];
                const appDone = isTodoDone(todo);

                let finalDone = appDone;
                if (remoteTask) {
                    const remoteDone = remoteTask.status === 'completed';
                    const mergeRes = resolveCompletionThreeWay({
                        appDone,
                        remoteDone,
                        prevSyncedDone: localEntry?.lastSyncedCompleted,
                        todoUpdatedAt: todo.updatedAt || todo.createdAt || 0,
                        remoteUpdatedIso: remoteTask.completed || remoteTask.updated || '',
                    });
                    finalDone = mergeRes.finalDone;
                    if (mergeRes.pullToApp) {
                        state.pulledCompleted++;
                        state.todosToUpdateLocally.push({
                            ...todo,
                            completed: finalDone,
                            isDone: finalDone,
                            updatedAt: Date.now(),
                        });
                    }
                }

                const due = toGoogleTaskDue(todo.dueDate);
                const notes = buildTaskNotes(todo, trip.title);
                const status = finalDone ? 'completed' : 'needsAction';
                const payload = {
                    title: String(todo.title || '待辦事項').trim(),
                    notes,
                    status,
                    ...(due ? { due } : { due: null }),
                    ...(finalDone ? {} : { completed: null }),
                };

                const fingerprint = computeSyncFingerprint({
                    title: payload.title,
                    notes: payload.notes,
                    status: payload.status,
                    due: due || '',
                });

                const resolvedTaskId = remoteTask?.id
                    || (localEntry?.taskListId === taskListId ? localEntry.taskId : '');

                // 若遠端存在且指紋一致（包含剛由 Google 拉回完成狀態且其餘欄位無異動），跳過寫入
                if (
                    remoteTask
                    && localEntry?.taskListId === taskListId
                    && (
                        localEntry.fingerprint === fingerprint
                        || (
                            remoteTask.title === payload.title
                            && String(remoteTask.notes || '') === payload.notes
                            && remoteTask.status === payload.status
                            && String(remoteTask.due || '').slice(0, 10) === String(due || '').slice(0, 10)
                        )
                    )
                ) {
                    localMap.tasks.items[todo.id] = {
                        taskId: remoteTask.id,
                        taskListId,
                        fingerprint,
                        lastSyncedCompleted: finalDone,
                    };
                    state.unchanged++;
                    state.count++;
                    continue;
                }

                if (resolvedTaskId) {
                    const patchRes = await fetchGoogleApiWithRetry(
                        `${listTasksBase}/${encodeURIComponent(resolvedTaskId)}`,
                        { method: 'PATCH', headers, body: JSON.stringify(payload) }
                    );
                    const authErr = await checkAuthOrScopeError(patchRes);
                    if (authErr) {
                        return {
                            success: false,
                            expired: Boolean(authErr.expired),
                            needsScopeUpgrade: Boolean(authErr.needsScopeUpgrade),
                            ...state,
                            error: authErr.error,
                        };
                    }
                    if (patchRes.ok) {
                        const d = await patchRes.json();
                        localMap.tasks.items[todo.id] = {
                            taskId: d.id,
                            taskListId,
                            fingerprint,
                            lastSyncedCompleted: finalDone,
                        };
                        state.updated++;
                        state.count++;
                        continue;
                    }
                    if (patchRes.status === 404 || patchRes.status === 410) {
                        const createPayload = { ...payload };
                        if (!due) delete createPayload.due;
                        if (!finalDone) delete createPayload.completed;
                        const postRes = await fetchGoogleApiWithRetry(listTasksBase, {
                            method: 'POST',
                            headers,
                            body: JSON.stringify(createPayload),
                        });
                        const postAuthErr = await checkAuthOrScopeError(postRes);
                        if (postAuthErr) {
                            return {
                                success: false,
                                expired: Boolean(postAuthErr.expired),
                                needsScopeUpgrade: Boolean(postAuthErr.needsScopeUpgrade),
                                ...state,
                                error: postAuthErr.error,
                            };
                        }
                        if (postRes.ok) {
                            const d = await postRes.json();
                            localMap.tasks.items[todo.id] = {
                                taskId: d.id,
                                taskListId,
                                fingerprint,
                                lastSyncedCompleted: finalDone,
                            };
                            state.recreated++;
                            state.count++;
                        } else {
                            state.errorLog += `重建任務失敗 (${payload.title}, HTTP ${postRes.status})\n`;
                        }
                        continue;
                    }
                    state.errorLog += `更新任務失敗 (${payload.title}, HTTP ${patchRes.status})\n`;
                } else {
                    const createPayload = { ...payload };
                    if (!due) delete createPayload.due;
                    if (!finalDone) delete createPayload.completed;
                    const postRes = await fetchGoogleApiWithRetry(listTasksBase, {
                        method: 'POST',
                        headers,
                        body: JSON.stringify(createPayload),
                    });
                    const postAuthErr = await checkAuthOrScopeError(postRes);
                    if (postAuthErr) {
                        return {
                            success: false,
                            expired: Boolean(postAuthErr.expired),
                            needsScopeUpgrade: Boolean(postAuthErr.needsScopeUpgrade),
                            ...state,
                            error: postAuthErr.error,
                        };
                    }
                    if (postRes.ok) {
                        const d = await postRes.json();
                        localMap.tasks.items[todo.id] = {
                            taskId: d.id,
                            taskListId,
                            fingerprint,
                            lastSyncedCompleted: finalDone,
                        };
                        state.created++;
                        state.count++;
                    } else {
                        state.errorLog += `建立任務失敗 (${payload.title}, HTTP ${postRes.status})\n`;
                    }
                }
            }
        }

        if (state.count === 0 && state.deletedCount === 0 && state.errorLog === '') {
            return { success: false, ...state, error: '目前沒有行前待辦需要同步至 Google Tasks' };
        }
        return {
            success: state.errorLog === '' || state.count > 0 || state.deletedCount > 0,
            ...state,
            error: state.errorLog,
        };
    } catch (e) {
        logger.error('Google Tasks Sync Error:', e);
        return { success: false, count: 0, deletedCount: 0, todosToUpdateLocally: [], error: e.message };
    } finally {
        if (localMapDirty) {
            saveGoogleSyncMap(localMap);
        }
    }
}
