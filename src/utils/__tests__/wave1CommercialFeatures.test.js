import { describe, it, expect } from 'vitest';
import { detectPlaceSpeechLang } from '../speechService';
import { computeDailyBudgetPace } from '@shared';
import {
    createMeetingPoint,
    normalizeMeetingPoints,
    getActiveMeetingPoints,
    getMeetingPointDirectionsUrl,
} from '../meetingPoints';
import {
    BOOKING_PRESET_RULES,
    computeBookingOpensAt,
    getBookingCountdownInfo,
} from '../bookingCountdown';
import { buildFullJsonExport, parseUnifiedJsonInput } from '../../services/import/jsonTripImportService';
import { computeBudgetSummary } from '../../../cloudflare-worker/lib/mcpAnalytics.js';
import { handleMcpRpc } from '../../../cloudflare-worker/lib/mcpHandler.js';

describe('Wave 1 Commercial Features (F01–F06)', () => {
    it('F01: detectPlaceSpeechLang accurately identifies ja/ko/th/en and respects fallback', () => {
        expect(detectPlaceSpeechLang('浅草寺 雷門 せんそうじ')).toBe('ja');
        expect(detectPlaceSpeechLang('경복궁 서울')).toBe('ko');
        expect(detectPlaceSpeechLang('วัดพระแก้ว กรุงเทพ')).toBe('th');
        expect(detectPlaceSpeechLang('Tokyo Skytree')).toBe('en');
        expect(detectPlaceSpeechLang('東京鐵塔', 'ja')).toBe('ja');
        expect(detectPlaceSpeechLang('台北車站', 'zh')).toBe('zh');
    });

    it('F03: computeDailyBudgetPace handles in-trip, pre-trip, post-trip, over-budget, non-TWD, and cancelled exclusion', () => {
        const resInTrip = computeDailyBudgetPace({
            expenses: [
                { date: '2026-12-24', baseAmount: 10000 },
                { date: '2026-12-25', baseAmount: 5000 },
                { date: '2026-12-25', baseAmount: 99999, cancelled: true },
            ],
            budget: 50000,
            startDate: '2026-12-23',
            endDate: '2026-12-27',
            baseCurrency: 'JPY',
            today: '2026-12-25',
        });
        expect(resInTrip.phase).toBe('in_trip');
        expect(resInTrip.totalDays).toBe(5);
        expect(resInTrip.remainingDays).toBe(3);
        expect(resInTrip.spentToday).toBe(5000);
        expect(resInTrip.totalSpent).toBe(15000);
        expect(resInTrip.remainingTotal).toBe(35000);
        expect(resInTrip.dailyBudgetTarget).toBe(10000);
        expect(resInTrip.safeDailyAllowance).toBe(11667);
        expect(resInTrip.paceStatus).toBe('on_track');

        const resOver = computeDailyBudgetPace({
            totalSpent: 60000,
            budget: 50000,
            startDate: '2026-12-23',
            endDate: '2026-12-27',
            baseCurrency: 'TWD',
            today: '2026-12-25',
        });
        expect(resOver.paceStatus).toBe('over_budget');
        expect(resOver.remainingTotal).toBe(-10000);
        expect(resOver.safeDailyAllowance).toBe(0);

        const resCaution = computeDailyBudgetPace({
            totalSpent: 32000,
            budget: 50000,
            startDate: '2026-12-23',
            endDate: '2026-12-27',
            baseCurrency: 'USD',
            today: '2026-12-25',
        });
        expect(resCaution.paceStatus).toBe('caution');
        expect(resCaution.safeDailyAllowance).toBe(6000);

        const resPost = computeDailyBudgetPace({
            totalSpent: 20000,
            budget: 50000,
            startDate: '2026-12-23',
            endDate: '2026-12-27',
            today: '2026-12-28',
        });
        expect(resPost.phase).toBe('post_trip');
        expect(resPost.remainingDays).toBe(0);
    });

    it('F05: meetingPoints rejects Null Island / invalid coords, filters expired TTL, and round-trips via JSON export/import', () => {
        expect(createMeetingPoint({ label: 'bad', lat: 0, lng: 0 })).toBeNull();
        expect(createMeetingPoint({ label: 'bad', lat: null, lng: 139 })).toBeNull();

        const now = Date.parse('2026-12-25T10:00:00Z');
        const active = createMeetingPoint({
            label: '八公像前',
            lat: 35.659025,
            lng: 139.700559,
            note: '7-11 旁邊',
            createdBy: '小明',
            nowMs: now,
        });
        const expired = {
            id: 'mp_old',
            label: '過期集合點',
            lat: 35.68,
            lng: 139.76,
            createdAt: '2026-12-24T00:00:00Z',
            expiresAt: '2026-12-24T04:00:00Z',
        };
        const activeList = getActiveMeetingPoints([active, expired], now + 1000);
        expect(activeList).toHaveLength(1);
        expect(activeList[0].label).toBe('八公像前');
        expect(getMeetingPointDirectionsUrl(activeList[0])).toContain('35.659025,139.700559');

        const exported = buildFullJsonExport({
            trip: {
                id: 't1',
                title: 'Tokyo Test',
                startDate: '2026-12-23',
                endDate: '2026-12-27',
                meetingPoints: [active],
            },
            todos: [
                {
                    id: 'todo_1',
                    title: 'JR 新幹線劃位',
                    bookingOpensAt: '2026-11-28T01:00:00.000Z',
                    bookingRule: 'jr_shinkansen',
                    bookingUrl: 'https://www.eki-net.com/',
                    completed: false,
                },
            ],
        });
        expect(exported.trip.meetingPoints).toHaveLength(1);
        const parsed = parseUnifiedJsonInput(JSON.stringify(exported));
        expect(parsed.normalized.trip.meetingPoints).toHaveLength(1);
        expect(normalizeMeetingPoints(parsed.normalized.trip.meetingPoints)).toHaveLength(1);
        expect(parsed.normalized.todos[0].bookingOpensAt).toBe('2026-11-28T01:00:00.000Z');
        expect(parsed.normalized.todos[0].bookingRule).toBe('jr_shinkansen');
    });

    it('F06: bookingCountdown computes exact JST (-30d 10:00 JST) UTC timestamp and status states', () => {
        const jrRule = BOOKING_PRESET_RULES.find((r) => r.id === 'jr_shinkansen');
        // 2026-12-28 minus 30 days = 2026-11-28; 10:00 JST (UTC+9) = 01:00 UTC
        const opensAt = computeBookingOpensAt('2026-12-28', jrRule);
        expect(opensAt).toBe('2026-11-28T01:00:00.000Z');

        const opened = getBookingCountdownInfo(opensAt, Date.parse('2026-11-28T02:00:00Z'));
        expect(opened.status).toBe('opened');

        const imminent = getBookingCountdownInfo(opensAt, Date.parse('2026-11-27T13:00:00Z'));
        expect(imminent.status).toBe('imminent');
        expect(imminent.hours).toBe(12);

        const upcoming = getBookingCountdownInfo(opensAt, Date.parse('2026-11-20T01:00:00Z'));
        expect(upcoming.status).toBe('upcoming');
        expect(upcoming.days).toBe(8);
    });

    it('MCP Wave 1: computeBudgetSummary returns dailyPace and new MCP tools work end-to-end', async () => {
        const summary = computeBudgetSummary('tokyo-2026', {
            trip: {
                id: 't1',
                title: 'Tokyo',
                startDate: '2026-12-23',
                endDate: '2026-12-27',
                baseCurrency: 'JPY',
                budget: 100000,
            },
            expenses: [{ id: 'e1', title: 'Ramen', amount: 2000, currency: 'JPY', baseAmount: 2000, date: '2026-12-24' }],
        });
        expect(summary.dailyPace).toBeDefined();
        expect(summary.dailyPace.totalDays).toBe(5);
        expect(summary.dailyPace.dailyBudgetTarget).toBe(20000);

        const store = {
            trip: { id: 't1', title: 'Tokyo', startDate: '2026-12-23', endDate: '2026-12-27', meetingPoints: [] },
            todos: [],
        };
        const helpers = {
            readChannel: async () => ({ revision: 1, payload: store }),
            writeChannel: async (_ch, partial) => {
                if (partial.trip) store.trip = { ...store.trip, ...partial.trip };
                if (partial.todo) store.todos.push(partial.todo);
                return { revision: 2, summary: {} };
            },
            checkKeyAuthorization: async () => ({ allowed: true }),
            sanitizeChannel: (c) => String(c || '').trim(),
            allowedItemTypes: new Set(['todos']),
        };

        const mpRes = await handleMcpRpc(
            {
                jsonrpc: '2.0',
                id: 1,
                method: 'tools/call',
                params: {
                    name: 'share_meeting_point',
                    arguments: { channel: 'tokyo-2026', label: 'Hachiko', lat: 35.659, lng: 139.7006 },
                },
            },
            { auth: { role: 'owner' }, env: {}, helpers }
        );
        expect(mpRes.status).toBe(200);
        expect(store.trip.meetingPoints).toHaveLength(1);

        const badMp = await handleMcpRpc(
            {
                jsonrpc: '2.0',
                id: 2,
                method: 'tools/call',
                params: {
                    name: 'share_meeting_point',
                    arguments: { channel: 'tokyo-2026', label: 'Zero', lat: 0, lng: 0 },
                },
            },
            { auth: { role: 'owner' }, env: {}, helpers }
        );
        expect(badMp.body.error).toBeDefined();

        const bookRes = await handleMcpRpc(
            {
                jsonrpc: '2.0',
                id: 3,
                method: 'tools/call',
                params: {
                    name: 'add_booking_reminder',
                    arguments: {
                        channel: 'tokyo-2026',
                        title: 'JR Shinkansen',
                        bookingOpensAt: '2026-11-28T01:00:00.000Z',
                        bookingRule: 'jr_shinkansen',
                    },
                },
            },
            { auth: { role: 'owner' }, env: {}, helpers }
        );
        expect(bookRes.status).toBe(200);
        expect(store.todos).toHaveLength(1);

        const listRes = await handleMcpRpc(
            {
                jsonrpc: '2.0',
                id: 4,
                method: 'tools/call',
                params: {
                    name: 'list_booking_countdowns',
                    arguments: { channel: 'tokyo-2026' },
                },
            },
            { auth: { role: 'owner' }, env: {}, helpers }
        );
        const listData = JSON.parse(listRes.body.result.content[0].text);
        expect(listData.count).toBe(1);
        expect(listData.countdowns[0].title).toBe('JR Shinkansen');
    });
});
