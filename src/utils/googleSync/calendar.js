import { getFlightAwareUrl } from '../flightUtils';
import { addHoursToLocalStr, getAirportTimeZone } from './mapper';
import { logger } from '../logger';
import {
    loadGoogleSyncMap,
    saveGoogleSyncMap,
    addUtcDays,
    isTodoDone,
    computeSyncFingerprint,
    fetchGoogleApiWithRetry,
} from './syncState';

const CALENDAR_API_BASE = 'https://www.googleapis.com/calendar/v3/calendars';
const MAX_CALENDAR_PAGES = 20;

const PRIORITY_LABELS = {
    high: '高',
    medium: '中',
    low: '低',
};

function getActivityTimeZone(activity, segments) {
    if (!segments || segments.length === 0) return 'Asia/Taipei';
    const actDateStr = activity.startDate;

    // 找出所有在活動日期之前或當天的航段，取最後一個的抵達機場作為參考時區
    const pastOrCurrentSegs = segments
        .filter((s) => s.date <= actDateStr)
        .sort((a, b) => a.date.localeCompare(b.date));

    if (pastOrCurrentSegs.length > 0) {
        const referenceSeg = pastOrCurrentSegs[pastOrCurrentSegs.length - 1];
        return getAirportTimeZone(referenceSeg.to);
    }

    // 如果活動在所有航班之前，使用第一個航班的出發機場時區
    return getAirportTimeZone(segments[0].from);
}

function resolveManagedEventKey(props = {}) {
    if (props.reverseTicketSegId) return `seg:${props.reverseTicketSegId}`;
    if (props.reverseTicketHotelId) return `hotel:${props.reverseTicketHotelId}`;
    if (props.reverseTicketActivityId) return `act:${props.reverseTicketActivityId}`;
    if (props.reverseTicketTodoId) return `todo:${props.reverseTicketTodoId}`;
    return null;
}

/**
 * 翻頁讀取所有由本 App 建立的受管日曆事件（reverseTicketApp=true）並建立遠端對照表
 */
async function fetchManagedCalendarEvents(calendarId, accessToken) {
    const events = [];
    const remoteByKey = new Map();
    let pageToken = '';
    let pageCount = 0;

    while (pageCount < MAX_CALENDAR_PAGES) {
        const params = new URLSearchParams({
            privateExtendedProperty: 'reverseTicketApp=true',
            maxResults: '250',
            singleEvents: 'true',
        });
        if (pageToken) params.set('pageToken', pageToken);

        const res = await fetchGoogleApiWithRetry(
            `${CALENDAR_API_BASE}/${encodeURIComponent(calendarId)}/events?${params.toString()}`,
            { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        if (res.status === 401) return { expired: true };
        if (!res.ok) {
            return { ok: false, events, remoteByKey, errorLog: '無法讀取日曆事件進行比對與清理\n' };
        }
        const data = await res.json();
        const items = Array.isArray(data.items) ? data.items : [];
        for (const ev of items) {
            events.push(ev);
            const props = ev?.extendedProperties?.private || {};
            const key = resolveManagedEventKey(props);
            if (key && !remoteByKey.has(key)) {
                remoteByKey.set(key, ev);
            }
        }
        pageToken = data.nextPageToken || '';
        pageCount++;
        if (!pageToken) break;
    }

    return { ok: true, events, remoteByKey, errorLog: '' };
}

/**
 * 清理本 App 已刪除（或已完成待辦）之孤兒受管事件，絕不動到使用者私人事件
 */
async function cleanupOrphanEvents(
    calendarId,
    accessToken,
    events,
    { activeSegIds, activeHotelIds, activeActivityIds, activeTodoIds },
    localMap
) {
    let deletedCount = 0;
    let errorLog = '';

    for (const ev of events) {
        const props = ev?.extendedProperties?.private || {};
        // 雙重安全確認：只處理本 App 受管事件
        if (props.reverseTicketApp !== 'true') continue;

        const isOrphan =
            (props.reverseTicketSegId && !activeSegIds.has(props.reverseTicketSegId))
            || (props.reverseTicketHotelId && !activeHotelIds.has(props.reverseTicketHotelId))
            || (props.reverseTicketActivityId && !activeActivityIds.has(props.reverseTicketActivityId))
            || (props.reverseTicketTodoId && !activeTodoIds.has(props.reverseTicketTodoId));

        if (!isOrphan) continue;

        const del = await fetchGoogleApiWithRetry(
            `${CALENDAR_API_BASE}/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(ev.id)}`,
            { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } }
        );
        if (del.status === 401) return { expired: true };
        if (del.ok || del.status === 204 || del.status === 410 || del.status === 404) {
            deletedCount++;
            const key = resolveManagedEventKey(props);
            if (key && localMap.calendar[key]) {
                delete localMap.calendar[key];
            }
        } else {
            errorLog += `刪除孤兒事件失敗 (${ev.summary || ev.id})\n`;
        }
    }

    return { deletedCount, errorLog };
}

/**
 * 統一安全寫入日曆事件：
 * - 指紋未變且遠端仍存在 -> 跳過（unchanged）
 * - 有 eventId -> PUT 更新；若遇 404/410（手動刪除）自動降級 POST 重建（recreated）
 * - 無 eventId -> POST 新建（created）
 */
async function upsertCalendarEvent({
    calendarId,
    accessToken,
    key,
    legacyEventId = '',
    body,
    remoteByKey,
    localMap,
}) {
    const fingerprint = computeSyncFingerprint({
        summary: body.summary,
        start: body.start,
        end: body.end,
        description: body.description || '',
    });

    const remoteEvent = remoteByKey.get(key);
    const localEntry = localMap.calendar[key];
    const resolvedEventId = remoteEvent?.id || localEntry?.eventId || legacyEventId || '';

    // 指紋未變更且遠端事件仍存在，跳過無效寫入
    if (remoteEvent && localEntry?.fingerprint === fingerprint) {
        localMap.calendar[key] = { eventId: remoteEvent.id, fingerprint };
        return { ok: true, action: 'unchanged', eventId: remoteEvent.id };
    }

    const headers = {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
    };
    const baseUrl = `${CALENDAR_API_BASE}/${encodeURIComponent(calendarId)}/events`;

    if (resolvedEventId) {
        const putRes = await fetchGoogleApiWithRetry(`${baseUrl}/${encodeURIComponent(resolvedEventId)}`, {
            method: 'PUT',
            headers,
            body: JSON.stringify(body),
        });
        if (putRes.status === 401) return { expired: true };
        if (putRes.ok) {
            const d = await putRes.json();
            localMap.calendar[key] = { eventId: d.id, fingerprint };
            return { ok: true, action: 'updated', eventId: d.id };
        }
        // R-09 / A1：Google 日曆端已被使用者手動刪除 (404/410) -> 自動降級 POST 重建
        if (putRes.status === 404 || putRes.status === 410) {
            const postRes = await fetchGoogleApiWithRetry(baseUrl, {
                method: 'POST',
                headers,
                body: JSON.stringify(body),
            });
            if (postRes.status === 401) return { expired: true };
            if (postRes.ok) {
                const d = await postRes.json();
                localMap.calendar[key] = { eventId: d.id, fingerprint };
                return { ok: true, action: 'recreated', eventId: d.id };
            }
            return { ok: false, error: `重建事件失敗 (${body.summary}, HTTP ${postRes.status})` };
        }
        return { ok: false, error: `更新事件失敗 (${body.summary}, HTTP ${putRes.status})` };
    }

    const postRes = await fetchGoogleApiWithRetry(baseUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
    });
    if (postRes.status === 401) return { expired: true };
    if (postRes.ok) {
        const d = await postRes.json();
        localMap.calendar[key] = { eventId: d.id, fingerprint };
        return { ok: true, action: 'created', eventId: d.id };
    }
    return { ok: false, error: `建立事件失敗 (${body.summary}, HTTP ${postRes.status})` };
}

function applyUpsertStats(state, category, res) {
    if (res.action === 'created') state.created++;
    else if (res.action === 'updated') state.updated++;
    else if (res.action === 'recreated') state.recreated++;
    else if (res.action === 'unchanged') state.unchanged++;
    state.count++;
    state.byType[category]++;
}

/**
 * 同步到 Google Calendar（含航班、住宿、活動與有截止日之未完成待辦）
 */
export const syncToCalendar = async (segments = [], hotels = [], activities = [], accessToken, options = {}) => {
    const localMap = loadGoogleSyncMap();
    let localMapDirty = false;
    try {
        const calendarId = 'primary';
        const { todos = [], trips = [], syncTodos = true } = options || {};
        const tripTitleById = new Map((trips || []).map((t) => [t.id, t.title || '旅遊行程']));

        const syncableTodos = syncTodos
            ? (todos || []).filter((t) => t?.id && !isTodoDone(t) && /^\d{4}-\d{2}-\d{2}$/.test(String(t.dueDate || '').trim()))
            : [];

        const state = {
            count: 0,
            created: 0,
            updated: 0,
            recreated: 0,
            unchanged: 0,
            deletedCount: 0,
            byType: { flights: 0, hotels: 0, activities: 0, todos: 0 },
            errorLog: '',
            updatedCalendarIds: {},
            updatedHotelCalendarIds: {},
            updatedActivityCalendarIds: {},
        };

        // 1. 翻頁讀取受管事件建立遠端對照表
        const remoteFetch = await fetchManagedCalendarEvents(calendarId, accessToken);
        if (remoteFetch.expired) return { success: false, expired: true };
        localMapDirty = true;
        state.errorLog += remoteFetch.errorLog || '';

        // 2. 清理孤兒事件（含已完成／已刪除之待辦）
        if (remoteFetch.ok) {
            const cleanupRes = await cleanupOrphanEvents(
                calendarId,
                accessToken,
                remoteFetch.events,
                {
                    activeSegIds: new Set((segments || []).map((s) => s.id)),
                    activeHotelIds: new Set((hotels || []).map((h) => h.id)),
                    activeActivityIds: new Set((activities || []).map((a) => a.id)),
                    activeTodoIds: new Set(syncableTodos.map((t) => t.id)),
                },
                localMap
            );
            if (cleanupRes.expired) return { success: false, expired: true };
            state.deletedCount = cleanupRes.deletedCount;
            state.errorLog += cleanupRes.errorLog;
        }

        // 3. 同步航班
        for (const seg of segments || []) {
            if (!seg?.id || !seg?.date) continue;
            const startTz = getAirportTimeZone(seg.from);
            const endTz = getAirportTimeZone(seg.to);
            const airline = seg.ticket?.airline || '';
            const summary = `[航班] ${seg.flightNo ? `${airline} (${seg.flightNo})` : airline} ${seg.from}✈️${seg.to}`;
            const start = seg.time
                ? { dateTime: `${seg.date}T${seg.time}:00`, timeZone: startTz }
                : { date: seg.date };
            const end = seg.time
                ? {
                    dateTime: (seg.arrivalDate && seg.arrivalTime)
                        ? `${seg.arrivalDate}T${seg.arrivalTime}:00`
                        : addHoursToLocalStr(`${seg.date}T${seg.time}:00`, 2),
                    timeZone: endTz,
                }
                : { date: addUtcDays(seg.date, 1) };

            const faUrl = getFlightAwareUrl(seg.flightNo);
            const body = {
                summary,
                start,
                end,
                description: `由管理系統自動建立。\n追蹤航班: ${faUrl}`,
                extendedProperties: { private: { reverseTicketApp: 'true', reverseTicketSegId: seg.id } },
            };

            const res = await upsertCalendarEvent({
                calendarId,
                accessToken,
                key: `seg:${seg.id}`,
                legacyEventId: seg.ticket?.calendarIds?.[seg.id] || '',
                body,
                remoteByKey: remoteFetch.remoteByKey,
                localMap,
            });
            if (res.expired) return { success: false, expired: true };
            if (res.ok) {
                applyUpsertStats(state, 'flights', res);
                if (seg.ticket?.id) {
                    if (!state.updatedCalendarIds[seg.ticket.id]) state.updatedCalendarIds[seg.ticket.id] = {};
                    state.updatedCalendarIds[seg.ticket.id][seg.id] = res.eventId;
                }
            } else {
                state.errorLog += `${res.error}\n`;
            }
        }

        // 4. 同步飯店
        for (const hotel of hotels || []) {
            if (!hotel?.id || !hotel.checkIn || !hotel.checkOut) continue;
            const body = {
                summary: `[住宿] ${hotel.name}`,
                description: `Check-in: ${hotel.checkIn}\nCheck-out: ${hotel.checkOut}`,
                start: { date: hotel.checkIn },
                end: { date: hotel.checkOut },
                extendedProperties: { private: { reverseTicketApp: 'true', reverseTicketHotelId: hotel.id } },
            };
            const res = await upsertCalendarEvent({
                calendarId,
                accessToken,
                key: `hotel:${hotel.id}`,
                legacyEventId: hotel.calendarCheckInId || '',
                body,
                remoteByKey: remoteFetch.remoteByKey,
                localMap,
            });
            if (res.expired) return { success: false, expired: true };
            if (res.ok) {
                applyUpsertStats(state, 'hotels', res);
                state.updatedHotelCalendarIds[hotel.id] = { checkInId: res.eventId, checkOutId: null };
            } else {
                state.errorLog += `${res.error}\n`;
            }
        }

        // 5. 同步活動
        for (const activity of activities || []) {
            if (!activity?.id || !activity.startDate) continue;
            const tz = getActivityTimeZone(activity, segments);
            const start = activity.time
                ? { dateTime: `${activity.startDate}T${activity.time}:00`, timeZone: tz }
                : { date: activity.startDate };
            const end = activity.time
                ? { dateTime: addHoursToLocalStr(`${activity.startDate}T${activity.time}:00`, 2), timeZone: tz }
                : { date: addUtcDays(activity.endDate || activity.startDate, 1) };
            const body = {
                summary: `[活動] ${activity.title}`,
                start,
                end,
                extendedProperties: { private: { reverseTicketApp: 'true', reverseTicketActivityId: activity.id } },
            };
            const res = await upsertCalendarEvent({
                calendarId,
                accessToken,
                key: `act:${activity.id}`,
                legacyEventId: activity.calendarId || '',
                body,
                remoteByKey: remoteFetch.remoteByKey,
                localMap,
            });
            if (res.expired) return { success: false, expired: true };
            if (res.ok) {
                applyUpsertStats(state, 'activities', res);
                state.updatedActivityCalendarIds[activity.id] = res.eventId;
            } else {
                state.errorLog += `${res.error}\n`;
            }
        }

        // 6. 同步有截止日之未完成行前待辦（純本機保存 eventId，絕不汙染共享 todoRepo）
        for (const todo of syncableTodos) {
            const tripTitle = tripTitleById.get(todo.tripId) || '旅遊行程';
            const priorityText = PRIORITY_LABELS[todo.priority] || todo.priority || '中';
            const body = {
                summary: `⏰ [待辦] ${todo.title}`,
                description: `旅程：${tripTitle}\n優先級：${priorityText}\n負責人：${todo.assignee || '未指派'}`,
                start: { date: todo.dueDate },
                end: { date: addUtcDays(todo.dueDate, 1) },
                extendedProperties: { private: { reverseTicketApp: 'true', reverseTicketTodoId: todo.id } },
            };
            const res = await upsertCalendarEvent({
                calendarId,
                accessToken,
                key: `todo:${todo.id}`,
                body,
                remoteByKey: remoteFetch.remoteByKey,
                localMap,
            });
            if (res.expired) return { success: false, expired: true };
            if (res.ok) {
                applyUpsertStats(state, 'todos', res);
            } else {
                state.errorLog += `${res.error}\n`;
            }
        }

        if (state.count === 0 && state.deletedCount === 0 && state.errorLog === '') {
            return { success: false, ...state, error: '目前沒有行程事件或待辦需要同步' };
        }
        return {
            success: state.errorLog === '' || state.count > 0 || state.deletedCount > 0,
            ...state,
            error: state.errorLog,
        };
    } catch (e) {
        logger.error('Calendar Sync Error:', e);
        return { success: false, count: 0, deletedCount: 0, error: e.message };
    } finally {
        if (localMapDirty) {
            saveGoogleSyncMap(localMap);
        }
    }
};
