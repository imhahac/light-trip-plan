import { describe, it, expect, vi } from 'vitest';
import { parseUnifiedJsonInput, executeUnifiedJsonImport } from '../jsonTripImportService';
import { normalizeAiBookingResult } from '../pdfParser';

describe('Wave 4A import regressions', () => {
    it('preserves untitled journal entries with bodyMarkdown and exposes both fields', () => {
        const parsed = parseUnifiedJsonInput(JSON.stringify({
            trip: { title: 'Test', startDate: '2026-12-23', endDate: '2026-12-24' },
            journalEntries: [
                { id: 'j1', date: '2026-12-23', title: '', bodyMarkdown: '今天在淺草吃了很好吃的拉麵' },
            ],
        }));
        expect(parsed.normalized.journalEntries).toHaveLength(1);
        expect(parsed.normalized.journalEntries[0].bodyMarkdown).toContain('淺草');
        expect(parsed.normalized.journalEntries[0].content).toContain('淺草');
    });

    it('emits explicitKeys flags when arrays are intentionally empty', () => {
        const parsed = parseUnifiedJsonInput(JSON.stringify({
            trip: { title: 'Test', startDate: '2026-12-23', endDate: '2026-12-24' },
            expenses: [],
            todos: [],
        }));
        expect(parsed.explicitKeys.expenses).toBe(true);
        expect(parsed.explicitKeys.todos).toBe(true);
        expect(parsed.explicitKeys.places).toBe(false);
    });

    it('never deletes two legitimate distinct expenses sharing title|date|amount during merge', async () => {
        const deletedIds = [];
        const savedBatches = [];
        const repos = {
            tripRepo: { save: vi.fn(), get: vi.fn().mockResolvedValue({ id: 't1', startDate: '2026-12-23', endDate: '2026-12-24' }) },
            dayPlanRepo: { getByTrip: vi.fn().mockResolvedValue([]), saveBatch: vi.fn(), delete: vi.fn() },
            placeItemRepo: { getByTrip: vi.fn().mockResolvedValue([]), saveBatch: vi.fn(), delete: vi.fn() },
            reservationRepo: { getByTrip: vi.fn().mockResolvedValue([]), saveBatch: vi.fn(), delete: vi.fn() },
            expenseRepo: {
                getByTrip: vi.fn().mockResolvedValue([
                    { id: 'exp_user_a', title: '地鐵', date: '2026-12-23', amount: 200 },
                    { id: 'exp_user_b', title: '地鐵', date: '2026-12-23', amount: 200 },
                ]),
                delete: vi.fn(async (id) => { deletedIds.push(id); }),
                saveBatch: vi.fn(async (items) => { savedBatches.push(items); }),
            },
            packingRepo: { getByTrip: vi.fn().mockResolvedValue([]), saveBatch: vi.fn(), delete: vi.fn() },
            todoRepo: { getByTrip: vi.fn().mockResolvedValue([]), saveBatch: vi.fn(), delete: vi.fn() },
        };
        const parsed = parseUnifiedJsonInput(JSON.stringify({
            trip: { title: 'Test', startDate: '2026-12-23', endDate: '2026-12-24' },
            expenses: [{ id: 'exp_cloud_c', title: '地鐵', date: '2026-12-23', amount: 200 }],
        }));
        await executeUnifiedJsonImport({
            parsed,
            mode: 'merge',
            tripTarget: 'current',
            activeTrip: { id: 't1', startDate: '2026-12-23', endDate: '2026-12-24' },
            repos,
            dataSetters: {},
        });
        expect(deletedIds).toEqual([]);
        expect(savedBatches.length).toBeGreaterThan(0);
    });

    it('normalizeAiBookingResult outputs ISO T datetime separator for flight reservations', () => {
        const res = normalizeAiBookingResult({
            tickets: [{
                flightNumber: 'BR198',
                from: 'TPE',
                to: 'NRT',
                departureDate: '2026-12-23',
                departureTime: '08:50',
                arrivalDate: '2026-12-23',
                arrivalTime: '13:15',
            }],
        });
        expect(res.flightDetails.departureTime).toBe('2026-12-23T08:50');
        expect(res.flightDetails.arrivalTime).toBe('2026-12-23T13:15');
    });
});
