import React, { useState } from 'react';
import { describe, it, expect } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { useAccessibleDialog } from '../../components/common/AccessibleModal.jsx';
import {
    parseUnifiedJsonInput,
    executeUnifiedJsonImport,
    buildFullJsonExport,
} from '../import/jsonTripImportService.js';
import {
    buildBalancedShares,
    parseOptionalDayIndex,
} from '@shared';
import {
    computeTripHealth,
    computeBudgetSummary,
    calcDateFromTripStart,
} from '../../../cloudflare-worker/lib/mcpAnalytics.js';
import { handleMcpRpc } from '../../../cloudflare-worker/lib/mcpHandler.js';
import { readJsonBodyWithLimit } from '../../../cloudflare-worker/lib/sharedUtils.js';

function createMemoryRepo(initial = []) {
    let rows = initial.map((r) => ({ ...r }));
    return {
        getAll: async () => rows.map((r) => ({ ...r })),
        getByTrip: async (tripId) => rows.filter((r) => r.tripId === tripId).map((r) => ({ ...r })),
        save: async (item) => {
            const idx = rows.findIndex((r) => r.id === item.id);
            if (idx >= 0) rows[idx] = { ...item };
            else rows.push({ ...item });
            return item;
        },
        saveBatch: async (items) => {
            for (const item of items) {
                const idx = rows.findIndex((r) => r.id === item.id);
                if (idx >= 0) rows[idx] = { ...item };
                else rows.push({ ...item });
            }
        },
        delete: async (id) => {
            rows = rows.filter((r) => r.id !== id);
        },
        clearByTrip: async (tripId) => {
            rows = rows.filter((r) => r.tripId !== tripId);
        },
        _dump: () => rows,
    };
}

describe('Code Review Regression Fixes', () => {
    it('P0: useAccessibleDialog does not steal input focus when onClose identity changes on keystrokes', () => {
        function ModalHost() {
            const [isOpen, setIsOpen] = useState(false);
            const [text, setText] = useState('');
            const { dialogProps } = useAccessibleDialog({
                isOpen,
                onClose: () => setIsOpen(false),
            });
            return (
                <div>
                    <button type="button" onClick={() => setIsOpen(true)}>open</button>
                    {isOpen && (
                        <div {...dialogProps}>
                            <input
                                aria-label="expense-title"
                                value={text}
                                onChange={(e) => setText(e.target.value)}
                            />
                        </div>
                    )}
                </div>
            );
        }

        const { getByText, getByLabelText } = render(<ModalHost />);
        const openBtn = getByText('open');
        openBtn.focus();
        fireEvent.click(openBtn);

        const input = getByLabelText('expense-title');
        input.focus();
        expect(document.activeElement).toBe(input);

        fireEvent.change(input, { target: { value: 'R' } });
        expect(document.activeElement).toBe(input);
        fireEvent.change(input, { target: { value: 'Ramen' } });
        expect(document.activeElement).toBe(input);

        // Escape still invokes the latest onClose
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(() => getByLabelText('expense-title')).toThrow();
    });

    it('P1: jsonTripImportService preserves settlementLogs transactions, data.packing, baggageAllowance, and cancelled place flags', async () => {
        const inputJson = JSON.stringify({
            trip: {
                title: 'Tokyo Test',
                startDate: '2026-12-23',
                endDate: '2026-12-25',
                baseCurrency: 'TWD',
                baggageAllowance: { checkedKg: 23, carryOnKg: 7 },
            },
            packing: [{ id: 'pk_1', itemName: 'Passport', category: 'doc' }],
            settlementLogs: [
                {
                    id: 'sl_1',
                    settledAt: 1760000000000,
                    currency: 'TWD',
                    settledCount: 3,
                    transactions: [{ from: 'A', to: 'B', amount: 500 }],
                },
            ],
            places: [
                {
                    id: 'pl_1',
                    name: 'Cancelled Stop',
                    dayIndex: 0,
                    status: 'cancelled',
                    cancelled: true,
                    googleEnrichedAt: '2026-12-20T00:00:00Z',
                },
            ],
        });

        const parsed = parseUnifiedJsonInput(inputJson);
        expect(parsed.normalized.packingItems).toHaveLength(1);
        expect(parsed.normalized.settlementLogs).toHaveLength(1);
        expect(parsed.normalized.settlementLogs[0].transactions).toEqual([{ from: 'A', to: 'B', amount: 500 }]);
        expect(parsed.normalized.trip.baggageAllowance).toEqual({ checkedKg: 23, carryOnKg: 7 });

        const repos = {
            tripRepo: createMemoryRepo(),
            dayPlanRepo: createMemoryRepo(),
            placeItemRepo: createMemoryRepo(),
            reservationRepo: createMemoryRepo(),
            expenseRepo: createMemoryRepo(),
            packingRepo: createMemoryRepo(),
            todoRepo: createMemoryRepo(),
            journalRepo: createMemoryRepo(),
            collabItemRepo: createMemoryRepo(),
            settlementLogRepo: createMemoryRepo(),
        };

        await executeUnifiedJsonImport({
            parsed,
            activeTrip: null,
            mode: 'replace',
            tripTarget: 'new',
            repos,
        });

        expect(repos.packingRepo._dump()).toHaveLength(1);
        expect(repos.settlementLogRepo._dump()).toHaveLength(1);
        expect(repos.tripRepo._dump()[0].baggageAllowance).toEqual({ checkedKg: 23, carryOnKg: 7 });

        const exported = buildFullJsonExport({
            trip: repos.tripRepo._dump()[0],
            places: repos.placeItemRepo._dump(),
            packingItems: repos.packingRepo._dump(),
            settlementLogs: repos.settlementLogRepo._dump(),
        });
        expect(exported.days[0].places[0].cancelled).toBe(true);
        expect(exported.days[0].places[0].status).toBe('cancelled');
        expect(exported.days[0].places[0].googleEnrichedAt).toBe('2026-12-20T00:00:00Z');
    });

    it('P1: sharedFinance deduplicates buildBalancedShares participants and parseOptionalDayIndex rejects null/empty/bool', () => {
        const shares = buildBalancedShares(100, ['我', '我', 'A'], 'TWD');
        expect(shares).toEqual({ 我: 50, A: 50 });
        expect(Object.values(shares).reduce((s, v) => s + v, 0)).toBe(100);

        expect(parseOptionalDayIndex(null)).toBeNull();
        expect(parseOptionalDayIndex('')).toBeNull();
        expect(parseOptionalDayIndex('   ')).toBeNull();
        expect(parseOptionalDayIndex(false)).toBeNull();
        expect(parseOptionalDayIndex(true)).toBeNull();
        expect(parseOptionalDayIndex(-1)).toBeNull();
        expect(parseOptionalDayIndex(3651)).toBeNull();
        expect(parseOptionalDayIndex(0)).toBe(0);
        expect(parseOptionalDayIndex('3')).toBe(3);
    });

    it('P1: mcpAnalytics excludes cancelled hotels, converts totalExpenseTWD properly, and avoids double division', () => {
        expect(calcDateFromTripStart('2026-12-23', 999999999)).toBe('');

        const health = computeTripHealth('tokyo', {
            trip: { startDate: '2026-12-23', endDate: '2026-12-25' },
            hotels: [
                { id: 'h_cancel', name: 'Hotel X', checkIn: '2026-12-23', checkOut: '2026-12-25', status: 'cancelled' },
            ],
            places: [],
        });
        expect(health.counts.missingHotelNights).toBe(2);

        const budget = computeBudgetSummary('us-trip', {
            trip: { baseCurrency: 'USD', budget: 1000, startDate: '2026-12-01', endDate: '2026-12-05' },
            expenses: [{ id: 'e1', amount: 100, currency: 'USD', baseCurrency: 'USD', baseAmount: 100 }],
            tickets: [{ id: 't1', price: 10000, currency: 'JPY', outboundDate: '2026-12-01', rateToTripBase: 0.0065 }],
        });
        // 10000 JPY * 0.0065 = 65 USD (NOT divided by 32.2 a second time!)
        expect(budget.breakdown.tickets).toBe(65);
        expect(budget.totalSpent).toBe(165);
        // totalExpenseTWD must be converted from USD to TWD (165 * 32.2 = 5313)
        expect(budget.totalExpenseTWD).toBe(5313);
    });

    it('P1: MCP keeps unscheduled places out of Day 0, moves existing place by dayIndex in batch_upsert_places, and isolates add_expense by paidBy & cancelled', async () => {
        const db = {
            revision: 1,
            payload: {
                trip: { startDate: '2026-12-23', endDate: '2026-12-26', baseCurrency: 'TWD' },
                places: [
                    { id: 'unsched', name: 'Someday Cafe', dayIndex: null, orderIndex: 0 },
                    { id: 'p_move', name: 'Ueno Park', dayIndex: 0, sourceDate: '2026-12-23', orderIndex: 0 },
                ],
                expenses: [
                    { id: 'e_cancel', title: 'Ramen', amount: 1200, currency: 'JPY', date: '2026-12-23', paidBy: 'Alice', status: 'cancelled' },
                ],
            },
        };
        const helpers = {
            sanitizeChannel: (c) => String(c || 'default').trim(),
            checkKeyAuthorization: async () => ({ allowed: true }),
            readChannel: async () => ({ revision: db.revision, payload: db.payload }),
            writeChannel: async (_ch, delta) => {
                if (delta.places) {
                    for (const pl of delta.places) {
                        const idx = db.payload.places.findIndex((x) => x.id === pl.id);
                        if (idx >= 0) db.payload.places[idx] = pl;
                        else db.payload.places.push(pl);
                    }
                }
                if (delta.expenses) {
                    for (const ex of delta.expenses) {
                        const idx = db.payload.expenses.findIndex((x) => x.id === ex.id);
                        if (idx >= 0) db.payload.expenses[idx] = ex;
                        else db.payload.expenses.push(ex);
                    }
                }
                db.revision += 1;
                return { revision: db.revision, summary: {} };
            },
            deleteItem: async () => ({ revision: db.revision }),
            listChannels: async () => ['tokyo'],
            listChannelsWithMeta: async () => [],
            summarizePayload: () => ({}),
            allowedItemTypes: new Set(['places', 'expenses']),
        };

        // Day 0 must NOT include unscheduled place (dayIndex: null)
        const day0Res = await handleMcpRpc({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'get_day_plan', arguments: { channel: 'tokyo', date: '2026-12-23' } },
        }, { auth: { role: 'admin' }, env: {}, helpers });
        const day0Data = JSON.parse(day0Res.body.result.content[0].text);
        expect(day0Data.places.map((p) => p.id)).toEqual(['p_move']);

        // batch_upsert_places moves existing p_move to dayIndex 2 even though old sourceDate exists
        await handleMcpRpc({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: {
                name: 'batch_upsert_places',
                arguments: {
                    channel: 'tokyo',
                    places: [
                        { id: 'p_move', name: 'Ueno Park', dayIndex: 2 },
                        { id: 'p_move', name: 'Ueno Park Updated', dayIndex: 2 },
                    ],
                },
            },
        }, { auth: { role: 'admin' }, env: {}, helpers });
        const moved = db.payload.places.filter((p) => p.id === 'p_move');
        expect(moved).toHaveLength(1);
        expect(moved[0].dayIndex).toBe(2);
        expect(moved[0].sourceDate).toBe('2026-12-25');
        expect(moved[0].name).toBe('Ueno Park Updated');

        // add_expense must NOT resurrect cancelled expense or clobber different paidBy
        await handleMcpRpc({
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: {
                name: 'add_expense',
                arguments: { channel: 'tokyo', title: 'Ramen', amount: 1200, currency: 'JPY', date: '2026-12-23', paidBy: 'Alice' },
            },
        }, { auth: { role: 'admin' }, env: {}, helpers });
        await handleMcpRpc({
            jsonrpc: '2.0',
            id: 4,
            method: 'tools/call',
            params: {
                name: 'add_expense',
                arguments: { channel: 'tokyo', title: 'Ramen', amount: 1200, currency: 'JPY', date: '2026-12-23', paidBy: 'Bob' },
            },
        }, { auth: { role: 'admin' }, env: {}, helpers });
        expect(db.payload.expenses).toHaveLength(3);
        const aliceActive = db.payload.expenses.find((e) => e.id !== 'e_cancel' && e.paidBy === 'Alice');
        const bobActive = db.payload.expenses.find((e) => e.paidBy === 'Bob');
        expect(aliceActive?.status).toBeUndefined();
        expect(bobActive?.amount).toBe(1200);
    });

    it('P2: readJsonBodyWithLimit enforces actual byte length even without Content-Length', async () => {
        const bigBody = JSON.stringify({ text: 'a'.repeat(200) });
        const req = new Request('https://worker.test/api/v1/ai/chat', {
            method: 'POST',
            body: bigBody,
        });
        req.headers.delete('content-length');
        const res = await readJsonBodyWithLimit(req, 100);
        expect(res.ok).toBe(false);
        expect(res.status).toBe(413);

        const badReq = new Request('https://worker.test/api/v1/ai/chat', {
            method: 'POST',
            body: '{bad',
        });
        const badRes = await readJsonBodyWithLimit(badReq, 100);
        expect(badRes.ok).toBe(false);
        expect(badRes.status).toBe(400);
    });
});
