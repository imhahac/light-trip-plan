import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { syncToCalendar } from '../calendar';
import { syncTodosToGoogleTasks } from '../tasks';
import {
    loadGoogleSyncMap,
    saveGoogleSyncMap,
    loadGoogleSyncHistory,
    appendGoogleSyncHistory,
    addUtcDays,
    toGoogleTaskDue,
    isTodoDone,
} from '../syncState';

function mockJsonResponse(body, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
        text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    };
}

describe('Google Calendar & Tasks Sync Upgrade (v2)', () => {
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        localStorage.clear();
        vi.restoreAllMocks();
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
    });

    it('addUtcDays, toGoogleTaskDue, and isTodoDone handle edge cases safely', () => {
        expect(addUtcDays('2026-12-31', 1)).toBe('2027-01-01');
        expect(addUtcDays('2028-02-28', 1)).toBe('2028-02-29');
        expect(toGoogleTaskDue('2026-12-23')).toBe('2026-12-23T00:00:00.000Z');
        expect(toGoogleTaskDue('invalid-date')).toBeUndefined();
        expect(isTodoDone({ completed: true })).toBe(true);
        expect(isTodoDone({ isDone: true })).toBe(true);
        expect(isTodoDone({ completed: false, isDone: false })).toBe(false);
    });

    it('Calendar sync: auto-recreates on 404/410, skips unchanged via fingerprint, and keeps todo objects clean', async () => {
        const todo = { id: 'td_1', tripId: 'trip_1', title: '買 eSIM', dueDate: '2026-12-20', priority: 'high', assignee: '我', completed: false };
        const trips = [{ id: 'trip_1', title: '2026 Tokyo' }];

        // 預先寫入本機舊 eventId（模擬用戶曾在 Google 日曆手動刪除該事件）
        saveGoogleSyncMap({
            version: 1,
            calendar: {
                'todo:td_1': { eventId: 'deleted_ev_999', fingerprint: 'old_fp' },
            },
            tasks: { lists: {}, items: {} },
        });

        const calls = [];
        globalThis.fetch = vi.fn(async (url, opts = {}) => {
            const method = opts.method || 'GET';
            calls.push({ method, url: String(url), body: opts.body ? JSON.parse(opts.body) : null });
            if (method === 'GET' && String(url).includes('/events?')) {
                return mockJsonResponse({ items: [] });
            }
            if (method === 'PUT' && String(url).includes('/deleted_ev_999')) {
                return mockJsonResponse({ error: { code: 410 } }, 410);
            }
            if (method === 'POST' && String(url).endsWith('/events')) {
                return mockJsonResponse({ id: 'recreated_ev_1001' }, 200);
            }
            return mockJsonResponse({}, 200);
        });

        const res1 = await syncToCalendar([], [], [], 'tok_1', { todos: [todo], trips, syncTodos: true });
        expect(res1.success).toBe(true);
        expect(res1.recreated).toBe(1);
        expect(res1.byType.todos).toBe(1);
        // 確認未汙染共享 todo 物件（R-02 多租戶隔離）
        expect(todo.calendarEventId).toBeUndefined();

        const mapAfter = loadGoogleSyncMap();
        expect(mapAfter.calendar['todo:td_1'].eventId).toBe('recreated_ev_1001');

        // 確認全天事件 end.date 為隔天 (2026-12-21)
        const postCall = calls.find((c) => c.method === 'POST');
        expect(postCall.body.start).toEqual({ date: '2026-12-20' });
        expect(postCall.body.end).toEqual({ date: '2026-12-21' });

        // 第二次同步且遠端仍存在：指紋相同，應完全跳過 PUT/POST（unchanged = 1）
        calls.length = 0;
        globalThis.fetch = vi.fn(async (url, opts = {}) => {
            const method = opts.method || 'GET';
            calls.push({ method, url: String(url) });
            if (method === 'GET') {
                return mockJsonResponse({
                    items: [{
                        id: 'recreated_ev_1001',
                        extendedProperties: { private: { reverseTicketApp: 'true', reverseTicketTodoId: 'td_1' } },
                    }],
                });
            }
            return mockJsonResponse({}, 200);
        });

        const res2 = await syncToCalendar([], [], [], 'tok_1', { todos: [todo], trips, syncTodos: true });
        expect(res2.success).toBe(true);
        expect(res2.unchanged).toBe(1);
        expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
    });

    it('Calendar sync: paginates cleanup, removes completed todos, and never deletes private events', async () => {
        const deletedIds = [];
        globalThis.fetch = vi.fn(async (url, opts = {}) => {
            const method = opts.method || 'GET';
            const u = String(url);
            if (method === 'GET' && !u.includes('pageToken=p2')) {
                return mockJsonResponse({
                    items: [
                        { id: 'ev_done_todo', summary: '⏰ [待辦] 已完成', extendedProperties: { private: { reverseTicketApp: 'true', reverseTicketTodoId: 'td_done' } } },
                        { id: 'ev_private', summary: '私人牙醫預約' },
                    ],
                    nextPageToken: 'p2',
                });
            }
            if (method === 'GET' && u.includes('pageToken=p2')) {
                return mockJsonResponse({
                    items: [
                        { id: 'ev_orphan_hotel', summary: '[住宿] 已取消飯店', extendedProperties: { private: { reverseTicketApp: 'true', reverseTicketHotelId: 'h_old' } } },
                    ],
                });
            }
            if (method === 'DELETE') {
                deletedIds.push(u.split('/').pop());
                return mockJsonResponse({}, 204);
            }
            return mockJsonResponse({}, 200);
        });

        const res = await syncToCalendar([], [], [], 'tok_1', {
            todos: [{ id: 'td_done', tripId: 't1', title: '已完成', dueDate: '2026-12-20', completed: true }],
            trips: [{ id: 't1', title: 'Tokyo' }],
        });
        expect(res.success).toBe(true);
        expect(res.deletedCount).toBe(2);
        expect(deletedIds).toEqual(['ev_done_todo', 'ev_orphan_hotel']);
        expect(deletedIds).not.toContain('ev_private');
    });

    it('Google Tasks sync: per-trip list rename, 3-way merge completion (pull & reopen), and orphan safety', async () => {
        const trip = { id: 'trip_tokyo', title: '2026 東京跨年 (改名)' };
        const todos = [
            // 情況 1：上次同步未完成，手機 Google Tasks 已打勾 -> 應拉回 App completed: true
            { id: 'td_pull', tripId: 'trip_tokyo', title: '換日幣', dueDate: '2026-12-20', completed: false, updatedAt: 1000 },
            // 情況 2：上次同步已完成，使用者在 App 取消勾選重開 -> 應推上 Google needsAction（不可被蓋回完成）
            { id: 'td_reopen', tripId: 'trip_tokyo', title: '買保險', dueDate: '2026-12-21', completed: false, updatedAt: 2000 },
        ];

        saveGoogleSyncMap({
            version: 1,
            calendar: {},
            tasks: {
                lists: { trip_tokyo: { taskListId: 'list_1', title: '✈️ 2026 東京舊名稱' } },
                items: {
                    td_pull: { taskId: 'gt_1', taskListId: 'list_1', fingerprint: 'fp_old_1', lastSyncedCompleted: false },
                    td_reopen: { taskId: 'gt_2', taskListId: 'list_1', fingerprint: 'fp_old_2', lastSyncedCompleted: true },
                },
            },
        });

        let listPatchedTitle = '';
        let reopenedStatusSent = '';
        const deletedTaskIds = [];

        globalThis.fetch = vi.fn(async (url, opts = {}) => {
            const method = opts.method || 'GET';
            const u = String(url);
            const body = opts.body ? JSON.parse(opts.body) : null;

            if (method === 'GET' && u.includes('/users/@me/lists')) {
                return mockJsonResponse({ items: [{ id: 'list_1', title: '✈️ 2026 東京舊名稱' }] });
            }
            if (method === 'PATCH' && u.includes('/users/@me/lists/list_1')) {
                listPatchedTitle = body.title;
                return mockJsonResponse({ id: 'list_1', title: body.title });
            }
            if (method === 'GET' && u.includes('/lists/list_1/tasks')) {
                return mockJsonResponse({
                    items: [
                        { id: 'gt_1', title: '換日幣', status: 'completed', notes: '旅程：...\n[ltp-todo:td_pull]', updated: '2026-12-16T01:00:00.000Z' },
                        { id: 'gt_2', title: '買保險', status: 'completed', notes: '旅程：...\n[ltp-todo:td_reopen]', updated: '2026-12-16T01:00:00.000Z' },
                        { id: 'gt_orphan', title: '已刪待辦', status: 'needsAction', notes: '[ltp-todo:td_deleted]' },
                        { id: 'gt_manual', title: '用戶手動任務', status: 'needsAction', notes: '個人備忘' },
                    ],
                });
            }
            if (method === 'DELETE') {
                deletedTaskIds.push(u.split('/').pop());
                return mockJsonResponse({}, 204);
            }
            if (method === 'PATCH' && u.includes('/tasks/gt_2')) {
                reopenedStatusSent = body.status;
                expect(body.due).toBe('2026-12-21T00:00:00.000Z');
                return mockJsonResponse({ id: 'gt_2', ...body });
            }
            if (method === 'PATCH' && u.includes('/tasks/gt_1')) {
                return mockJsonResponse({ id: 'gt_1', ...body });
            }
            return mockJsonResponse({}, 200);
        });

        const res = await syncTodosToGoogleTasks({ todos, trips: [trip], targetTripId: 'trip_tokyo', accessToken: 'tok_1' });
        expect(res.success).toBe(true);
        expect(listPatchedTitle).toBe('✈️ 2026 東京跨年 (改名)');
        expect(res.pulledCompleted).toBe(1);
        expect(res.todosToUpdateLocally).toHaveLength(1);
        expect(res.todosToUpdateLocally[0]).toMatchObject({ id: 'td_pull', completed: true, isDone: true });
        expect(reopenedStatusSent).toBe('needsAction');
        expect(deletedTaskIds).toEqual(['gt_orphan']);
        expect(deletedTaskIds).not.toContain('gt_manual');
    });

    it('Google Tasks sync returns needsScopeUpgrade on 403 insufficientPermissions', async () => {
        globalThis.fetch = vi.fn(async () =>
            mockJsonResponse({ error: { status: 'PERMISSION_DENIED', message: 'Request had insufficient authentication scopes.' } }, 403)
        );
        const res = await syncTodosToGoogleTasks({
            todos: [{ id: 'td_1', tripId: 't1', title: '辦簽證' }],
            trips: [{ id: 't1', title: 'Tokyo' }],
            accessToken: 'old_token',
        });
        expect(res.success).toBe(false);
        expect(res.needsScopeUpgrade).toBe(true);
    });

    it('GOOGLE_SYNC_HISTORY caps stored records at 20 entries (FIFO)', () => {
        for (let i = 0; i < 25; i++) {
            appendGoogleSyncHistory({ target: i % 2 === 0 ? 'calendar' : 'tasks', success: true, created: i });
        }
        const history = loadGoogleSyncHistory();
        expect(history).toHaveLength(20);
        expect(history[0].created).toBe(24);
    });
});
