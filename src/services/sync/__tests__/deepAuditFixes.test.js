import { describe, it, expect, vi, beforeEach } from 'vitest';
import { sanitizeSafeHref } from '../../../utils/imageSafety';
import { parseUnifiedJsonInput } from '../../import/jsonTripImportService';
import { STORAGE_KEYS } from '../../../constants/storageKeys';

const {
    mockPut,
    mockEmitLocalMutation,
    mockTripRepo,
    mockDayPlanRepo,
    mockPlaceItemRepo,
    mockPackingRepo,
    mockReservationRepo,
    mockTodoRepo,
    mockGetDB,
} = vi.hoisted(() => {
    const put = vi.fn().mockResolvedValue(undefined);
    const emit = vi.fn();
    const tripRepo = { get: vi.fn(), save: vi.fn().mockResolvedValue(undefined) };
    const dayPlanRepo = { getByTrip: vi.fn(), saveBatch: vi.fn().mockResolvedValue(undefined) };
    const placeItemRepo = { getByTrip: vi.fn(), saveBatch: vi.fn().mockResolvedValue(undefined) };
    const packingRepo = { getByTrip: vi.fn(), saveBatch: vi.fn().mockResolvedValue(undefined) };
    const reservationRepo = { getByTrip: vi.fn() };
    const todoRepo = { getByTrip: vi.fn() };
    const getDB = vi.fn().mockResolvedValue({
        transaction: vi.fn(() => ({
            objectStore: vi.fn(() => ({ put })),
            done: Promise.resolve(),
        })),
    });
    return {
        mockPut: put,
        mockEmitLocalMutation: emit,
        mockTripRepo: tripRepo,
        mockDayPlanRepo: dayPlanRepo,
        mockPlaceItemRepo: placeItemRepo,
        mockPackingRepo: packingRepo,
        mockReservationRepo: reservationRepo,
        mockTodoRepo: todoRepo,
        mockGetDB: getDB,
    };
});

vi.mock('../../db', () => ({
    STORES: {
        TRIPS: 'trips',
        DAY_PLANS: 'dayPlans',
        RESERVATIONS: 'reservations',
        TODOS: 'todos',
    },
    getDB: mockGetDB,
    emitLocalMutation: mockEmitLocalMutation,
    tripRepo: mockTripRepo,
    dayPlanRepo: mockDayPlanRepo,
    placeItemRepo: mockPlaceItemRepo,
    packingRepo: mockPackingRepo,
    reservationRepo: mockReservationRepo,
    todoRepo: mockTodoRepo,
}));

import { shiftTripDates } from '../../trips/tripShiftService';
import { duplicateTrip } from '../../trips/tripDuplicateService';

describe('Deep Audit Fixes (P0 + P1 + P2 Regression Guards)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    describe('P0-1: tripShiftService emits treklite:local-mutation after tx.done', () => {
        it('emits upsert mutations for shifted trip, dayPlans, reservations, and todos', async () => {
            mockTripRepo.get.mockResolvedValue({
                id: 'trip_1',
                title: 'Tokyo',
                startDate: '2026-12-23',
                endDate: '2026-12-25',
            });
            mockDayPlanRepo.getByTrip.mockResolvedValue([
                { id: 'day_1', tripId: 'trip_1', date: '2026-12-23' },
            ]);
            mockReservationRepo.getByTrip.mockResolvedValue([
                { id: 'res_1', tripId: 'trip_1', date: '2026-12-23' },
            ]);
            mockTodoRepo.getByTrip.mockResolvedValue([
                { id: 'todo_1', tripId: 'trip_1', dueDate: '2026-12-22' },
            ]);

            const result = await shiftTripDates('trip_1', '2026-12-25');
            expect(result.success).toBe(true);
            expect(result.dayDiff).toBe(2);
            expect(mockPut).toHaveBeenCalledTimes(4);
            expect(mockEmitLocalMutation).toHaveBeenCalledTimes(4);
            expect(mockEmitLocalMutation).toHaveBeenCalledWith('trips', 'upsert', 'trip_1', expect.objectContaining({ id: 'trip_1', startDate: '2026-12-25', endDate: '2026-12-27' }));
            expect(mockEmitLocalMutation).toHaveBeenCalledWith('dayPlans', 'upsert', 'day_1', expect.objectContaining({ id: 'day_1', date: '2026-12-25' }));
            expect(mockEmitLocalMutation).toHaveBeenCalledWith('reservations', 'upsert', 'res_1', expect.objectContaining({ id: 'res_1', date: '2026-12-25' }));
            expect(mockEmitLocalMutation).toHaveBeenCalledWith('todos', 'upsert', 'todo_1', expect.objectContaining({ id: 'todo_1', dueDate: '2026-12-24' }));
        });
    });

    describe('P0-2: jsonTripImportService aligns collabItems detail / url / content', () => {
        it('normalizes detail from detail, url, or content without dropping link/note body', () => {
            const payload = JSON.stringify({
                trip: { title: 'Collab Test', startDate: '2026-12-23', endDate: '2026-12-25' },
                collabItems: [
                    { kind: 'note', title: '備註 A', detail: '這是 detail 內容' },
                    { kind: 'link', title: '拉麵清單', url: 'https://example.com/ramen' },
                    { kind: 'note', title: '舊格式', content: '這是舊 content 欄位' },
                ],
            });
            const parsed = parseUnifiedJsonInput(payload);
            expect(parsed.normalized.collabItems).toHaveLength(3);
            expect(parsed.normalized.collabItems[0].detail).toBe('這是 detail 內容');
            expect(parsed.normalized.collabItems[1].detail).toBe('https://example.com/ramen');
            expect(parsed.normalized.collabItems[2].detail).toBe('這是舊 content 欄位');
        });
    });

    describe('P1-3: tripDuplicateService clears dangling linkedReservationIds & linkedMediaIds', () => {
        it('resets linkedReservationIds and linkedMediaIds to empty arrays on cloned places', async () => {
            mockTripRepo.get.mockResolvedValue({
                id: 'trip_src',
                title: 'Original Tokyo',
                startDate: '2026-12-23',
                endDate: '2026-12-25',
                syncChannel: 'tokyo-2026',
            });
            mockDayPlanRepo.getByTrip.mockResolvedValue([
                { id: 'day_src_1', tripId: 'trip_src', date: '2026-12-23', dayNumber: 1 },
            ]);
            mockPlaceItemRepo.getByTrip.mockResolvedValue([
                {
                    id: 'place_src_1',
                    tripId: 'trip_src',
                    dayPlanId: 'day_src_1',
                    name: 'Shibuya Sky',
                    linkedReservationIds: ['res_secret_1'],
                    linkedMediaIds: ['media_secret_1'],
                },
            ]);
            mockPackingRepo.getByTrip.mockResolvedValue([]);

            await duplicateTrip('trip_src');
            expect(mockPlaceItemRepo.saveBatch).toHaveBeenCalledTimes(1);
            const savedPlaces = mockPlaceItemRepo.saveBatch.mock.calls[0][0];
            expect(savedPlaces).toHaveLength(1);
            expect(savedPlaces[0].linkedReservationIds).toEqual([]);
            expect(savedPlaces[0].linkedMediaIds).toEqual([]);
            expect(savedPlaces[0].dayPlanId).not.toBe('day_src_1');
        });
    });

    describe('P1-4: sanitizeSafeHref protocol whitelist against XSS', () => {
        it('allows https, http, blob, data:image/*, and data:application/pdf', () => {
            expect(sanitizeSafeHref('https://trip.imcloud.dev/a')).toBe('https://trip.imcloud.dev/a');
            expect(sanitizeSafeHref('http://localhost:5173/test')).toBe('http://localhost:5173/test');
            expect(sanitizeSafeHref('blob:https://trip.imcloud.dev/1234')).toBe('blob:https://trip.imcloud.dev/1234');
            expect(sanitizeSafeHref('data:image/png;base64,iVBORw0KGgo=')).toBe('data:image/png;base64,iVBORw0KGgo=');
            expect(sanitizeSafeHref('data:application/pdf;base64,JVBERi0xLjQ=')).toBe('data:application/pdf;base64,JVBERi0xLjQ=');
        });

        it('blocks javascript:, vbscript:, data:text/html, and data:image/svg+xml', () => {
            expect(sanitizeSafeHref('javascript:alert(1)')).toBe('');
            expect(sanitizeSafeHref('  JAVASCRIPT:alert(document.cookie)  ')).toBe('');
            expect(sanitizeSafeHref('vbscript:msgbox(1)')).toBe('');
            expect(sanitizeSafeHref('data:text/html,<script>alert(1)</script>')).toBe('');
            expect(sanitizeSafeHref('data:image/svg+xml,<svg onload=alert(1)>')).toBe('');
            expect(sanitizeSafeHref('')).toBe('');
            expect(sanitizeSafeHref(null)).toBe('');
        });
    });

    describe('P2-6: STORAGE_KEYS registers Vacay & AI Assistant keys', () => {
        it('exports unified storage key constants', () => {
            expect(STORAGE_KEYS.VACAY_QUOTA).toBe('ltp_vacay_quota');
            expect(STORAGE_KEYS.VACAY_CARRY).toBe('ltp_vacay_carry');
            expect(STORAGE_KEYS.AI_ASSISTANT_BYOK).toBe('ltp_ai_assistant_byok');
            expect(STORAGE_KEYS.AI_PRIVACY_OK).toBe('ltp_ai_privacy_ok');
        });
    });
});
