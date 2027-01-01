import { describe, it, expect } from 'vitest';
import { parseMultiDayTextItinerary } from '../textItineraryParser';
import {
    normalizeShoppingList,
    computeShoppingSummary,
    buildExpenseFromShoppingItem,
} from '../shoppingList';
import { getFlightTrackingLinks, isFlightToday } from '../flightStatusHelper';
import { resolvePlaceThumbnail } from '../../services/places/placeThumbnailService';
import { buildFinanceWorkbookXml } from '../financeReportExporter';
import { getNearbyGoogleMapsUrl } from '../../services/map/nearbyRadarService';
import { computeDelayRecovery, computeRainyRecovery } from '../scheduleRecovery';
import { sanitizeTripForPublicTemplate } from '../privacySanitizer';
import { filterPublicTemplates, PUBLIC_TEMPLATE_CATALOG } from '../../services/trips/publicTemplatesCatalog';
import { validateWebhookUrl, signWebhookPayload, formatWebhookPayload } from '../../../cloudflare-worker/lib/webhookService.js';
import { parseShareTargetParams } from '../shareTarget';
import { generateAutoJournalDraft } from '../autoJournalBuilder';
import { normalizeTodo } from '../../services/import/entityNormalizers';
import { parseQuickConfirmationText } from '../../components/trek/BookingDropzoneModal';
import { buildFullJsonExport, parseUnifiedJsonInput } from '../../services/import/jsonTripImportService';
import { MCP_TOOLS, handleMcpRpc } from '../../../cloudflare-worker/lib/mcpHandler.js';

describe('Wave 2–4 Commercial Features (F07–F24)', () => {
    it('F07: parseMultiDayTextItinerary splits multi-day itinerary text into structured days', () => {
        const text = `
Day 1 東京抵達
09:30 淺草寺（停留 60 分鐘）
12:00 一蘭拉麵
Day 2 越後湯澤雪景
08:30 上越新幹線 Tanigawa 81
- 湯澤高原纜車（90 分）
`;
        const res = parseMultiDayTextItinerary(text);
        expect(res.days).toHaveLength(2);
        expect(res.totalPlaces).toBe(4);
        expect(res.days[0].places[0].time).toBe('09:30');
        expect(res.days[0].places[0].durationMin).toBe(60);
        expect(res.days[1].places[1].durationMin).toBe(90);
    });

    it('F09: shoppingList computes tax-free progress, converts to scaled expense, and round-trips via JSON export/import', () => {
        const list = normalizeShoppingList([
            { name: '合利他命', estimatedPrice: 4000, currency: 'JPY', quantity: 1, requestedBy: '媽媽', taxFreeEligible: true },
            { name: '眼藥水', estimatedPrice: 2000, currency: 'JPY', quantity: 1, requestedBy: '自己', taxFreeEligible: true },
        ]);
        const summary = computeShoppingSummary(list, 'TWD');
        expect(summary.taxFreeJpyTotal).toBe(6000);
        expect(summary.taxFreeRemainingJpy).toBe(0);
        expect(summary.byRequester).toHaveLength(2);

        const exp = buildExpenseFromShoppingItem(list[0], { tripId: 't1', baseCurrency: 'TWD', paidBy: '我' });
        expect(exp.currency).toBe('JPY');
        expect(exp.amount).toBe(4000);
        expect(Object.values(exp.shares).reduce((a, b) => a + b, 0)).toBe(exp.baseAmount);

        const exported = buildFullJsonExport({
            trip: { id: 't1', title: 'Tokyo', startDate: '2026-12-23', endDate: '2026-12-27', shoppingList: list },
        });
        const parsed = parseUnifiedJsonInput(JSON.stringify(exported));
        expect(parsed.normalized.trip.shoppingList).toHaveLength(2);
    });

    it('F11: flightStatusHelper generates tracking URLs and detects today flights', () => {
        const links = getFlightTrackingLinks('CI 222');
        expect(links.length).toBe(3);
        expect(links[0].url).toContain('CI222');
        expect(isFlightToday({ type: 'flight', startDate: '2026-12-23' }, '2026-12-23')).toBe(true);
        expect(isFlightToday({ type: 'flight', startDate: '2026-12-24' }, '2026-12-23')).toBe(false);
    });

    it('F13: resolvePlaceThumbnail falls back cleanly across photo → enrichment → category visual', () => {
        expect(resolvePlaceThumbnail({ customPhotoUrl: 'https://example.com/a.jpg' }).layer).toBe('custom_photo');
        expect(resolvePlaceThumbnail({ enrichment: { thumbnailUrl: 'https://upload.wikimedia.org/a.jpg' } }).layer).toBe('enrichment_thumb');
        const vis = resolvePlaceThumbnail({ name: '一蘭拉麵' });
        expect(vis.layer).toBe('category_visual');
        expect(vis.visual.id).toBe('food');
    });

    it('F15: buildFinanceWorkbookXml generates escaped multi-sheet SpreadsheetML', () => {
        const xml = buildFinanceWorkbookXml({
            tripTitle: 'Tokyo & Osaka',
            expenses: [{ date: '2026-12-23', title: 'Ramen <Shibuya>', amount: 1200, currency: 'JPY', baseAmount: 252 }],
            settleTransactions: [{ from: 'A', to: 'B', amount: 126 }],
            shoppingList: [{ name: '抹茶', quantity: 2, estimatedPrice: 800, currency: 'JPY' }],
            baseCurrency: 'TWD',
        });
        expect(xml).toContain('Tokyo &amp; Osaka');
        expect(xml).toContain('Ramen &lt;Shibuya&gt;');
        expect(xml).toContain('ss:Name="總覽與結算"');
        expect(xml).toContain('ss:Name="購物與代購清單"');
    });

    it('F17: nearbyRadarService builds safe Google Maps fallback URL', () => {
        const url = getNearbyGoogleMapsUrl(35.6812, 139.7671, 'locker');
        expect(url).toContain('35.68120,139.76710');
        expect(url).toContain('locker');
    });

    it('F18: scheduleRecovery protects locked stops and proposes indoor Plan B', () => {
        const res = computeDelayRecovery([
            { id: 'p1', orderIndex: 0, name: '淺草寺', time: '09:00', durationMin: 90, isLocked: false },
            { id: 'p2', orderIndex: 1, name: '新幹線', time: '10:30', durationMin: 60, isLocked: true },
        ], 45);
        expect(res.shiftedCount).toBe(1);
        expect(res.updatedPlaces[0].time).toBe('09:45');
        expect(res.updatedPlaces[1].time).toBe('10:30');
        expect(res.collisions).toHaveLength(1);

        const rainy = computeRainyRecovery([
            {
                id: 'p1',
                name: '上野公園',
                alternatives: [
                    { id: 'a1', name: '東京國立博物館', notes: '室內推薦', votes: [] },
                    { id: 'a2', name: '其他公園', notes: '戶外', votes: ['u1'] },
                ],
            },
        ]);
        expect(rainy[0].recommendedAlt.name).toBe('東京國立博物館');
    });

    it('F19: privacySanitizer strips all PII/PNR/expenses and publicTemplatesCatalog filters cleanly', () => {
        const clean = sanitizeTripForPublicTemplate({
            trip: { title: 'Tokyo', members: ['Alice'], syncChannel: 'secret', budget: 99999 },
            days: [{
                dayIndex: 0,
                theme: 'Arrival',
                places: [{ name: 'Airport', notes: 'Email me a@b.com PNR: ABC12345 Phone 0912345678' }],
            }],
            reservations: [{ confirmationCode: 'SECRET' }],
            expenses: [{ amount: 5000 }],
        });
        expect(clean.trip.members).toBeUndefined();
        expect(clean.trip.budget).toBeUndefined();
        expect(clean.reservations).toBeUndefined();
        expect(clean.expenses).toBeUndefined();
        expect(clean.days[0].places[0].notes).not.toContain('a@b.com');
        expect(clean.days[0].places[0].notes).not.toContain('ABC12345');
        expect(filterPublicTemplates({ region: 'japan', maxDays: 4 }).length).toBeGreaterThanOrEqual(2);
        // Every official template must carry real multi-day places payload
        expect(PUBLIC_TEMPLATE_CATALOG).toHaveLength(10);
        for (const tpl of PUBLIC_TEMPLATE_CATALOG) {
            expect(tpl.payload?.days?.length).toBeGreaterThanOrEqual(3);
            expect(tpl.payload.days[0].places.length).toBeGreaterThanOrEqual(1);
        }
    });

    it('Security & Sync Regressions: strips javascript: bookingUrl, keeps urgent priority, exports empty arrays, avoids false-positive flights', () => {
        const cleanTodo = normalizeTodo({ title: 'Test', priority: 'urgent', bookingUrl: 'javascript:alert(1)' }, 0);
        expect(cleanTodo.priority).toBe('urgent');
        expect(cleanTodo.bookingUrl).toBeUndefined();

        const exp = buildFullJsonExport({
            trip: { id: 't1', title: 'Tokyo', startDate: '2026-12-23', endDate: '2026-12-27', meetingPoints: [], shoppingList: [] },
        });
        expect(exp.trip.meetingPoints).toEqual([]);
        expect(exp.trip.shoppingList).toEqual([]);

        const hotel = parseQuickConfirmationText('Agoda Hotel Confirmation\nCheck-in: 2026-12-23\nCheck-out: 2026-12-25\nTotal: NT 5000\nIN 2026');
        expect(hotel.type).toBe('accommodation');
        expect(hotel.flightNumber).toBe('');
        expect(hotel.checkOutDate).toBe('2026-12-25');
    });

    it('F21: webhookService enforces HTTPS SSRF blocklist and signs HMAC-SHA256', async () => {
        expect(validateWebhookUrl('http://example.com/hook').ok).toBe(false);
        expect(validateWebhookUrl('https://127.0.0.1/hook').ok).toBe(false);
        expect(validateWebhookUrl('https://169.254.169.254/latest/meta-data').ok).toBe(false);
        expect(validateWebhookUrl('https://192.168.1.10/hook').ok).toBe(false);
        expect(validateWebhookUrl('https://100.64.0.1/hook').ok).toBe(false);
        expect(validateWebhookUrl('https://[::ffff:127.0.0.1]/hook').ok).toBe(false);
        expect(validateWebhookUrl('https://user:pass@example.com/hook').ok).toBe(false);
        expect(validateWebhookUrl('https://example.com:8443/hook').ok).toBe(false);
        expect(validateWebhookUrl('https://2130706433/hook').ok).toBe(false);
        expect(validateWebhookUrl('https://metadata/hook').ok).toBe(false);
        expect(validateWebhookUrl('https://discord.com/api/webhooks/123/abc').ok).toBe(true);

        const sig = await signWebhookPayload('secret-key', '{"event":"trip.updated"}');
        expect(sig).toMatch(/^sha256=[0-9a-f]{64}$/);
        expect(formatWebhookPayload('discord', 'trip.updated', { summary: 'Hello' }).content).toContain('Hello');
    });

    it('F22: parseShareTargetParams extracts shared Google Maps links', () => {
        const res = parseShareTargetParams('?title=Senso-ji&text=Check+this+https://maps.app.goo.gl/xyz');
        expect(res.source).toBe('google_maps');
        expect(res.url).toBe('https://maps.app.goo.gl/xyz');
    });

    it('F24: generateAutoJournalDraft builds offline markdown journal draft', () => {
        const draft = generateAutoJournalDraft({
            trip: { title: 'Tokyo Winter', baseCurrency: 'JPY' },
            places: [{ id: 'p1', dayIndex: 0, orderIndex: 0, time: '09:30', name: '淺草寺', notes: '雷門拍照' }],
            expenses: [{ id: 'e1', date: '2026-12-23', baseAmount: 1500 }],
            dayIndex: 0,
            date: '2026-12-23',
        });
        expect(draft.stopCount).toBe(1);
        expect(draft.expenseTotal).toBe(1500);
        expect(draft.content).toContain('淺草寺');
    });

    it('F23: MCP 2.0 exposes 34 tools and supports shopping/votes/comments/templates', async () => {
        expect(MCP_TOOLS).toHaveLength(34);
        const store = {
            trip: { title: 'Tokyo', shoppingList: [] },
            places: [{ id: 'p1', dayIndex: 0, orderIndex: 0, name: 'Senso-ji', time: '09:00', durationMin: 60 }],
            todos: [],
        };
        const helpers = {
            readChannel: async () => ({ revision: 1, payload: store }),
            writeChannel: async (_ch, partial) => {
                if (partial.trip) store.trip = { ...store.trip, ...partial.trip };
                if (partial.places) {
                    for (const pl of partial.places) {
                        const idx = store.places.findIndex((x) => x.id === pl.id);
                        if (idx >= 0) store.places[idx] = pl;
                        else store.places.push(pl);
                    }
                }
                if (partial.todo) store.todos.push(partial.todo);
                return { revision: 2, summary: {} };
            },
            checkKeyAuthorization: async () => ({ allowed: true }),
            sanitizeChannel: (c) => String(c || '').trim(),
            allowedItemTypes: new Set(['places', 'todos']),
        };

        await handleMcpRpc(
            {
                jsonrpc: '2.0',
                id: 1,
                method: 'tools/call',
                params: { name: 'manage_shopping_list', arguments: { channel: 't', action: 'add', name: 'Matcha', estimatedPrice: 1000 } },
            },
            { auth: { role: 'owner' }, env: {}, helpers }
        );
        expect(store.trip.shoppingList).toHaveLength(1);

        await handleMcpRpc(
            {
                jsonrpc: '2.0',
                id: 2,
                method: 'tools/call',
                params: { name: 'vote_place', arguments: { channel: 't', placeId: 'p1', voter: 'alice', kind: 'up' } },
            },
            { auth: { role: 'owner' }, env: {}, helpers }
        );
        expect(store.places[0].reactions.up).toEqual(['alice']);

        await handleMcpRpc(
            {
                jsonrpc: '2.0',
                id: 3,
                method: 'tools/call',
                params: { name: 'add_place_comment', arguments: { channel: 't', placeId: 'p1', author: 'alice', text: 'Must go!' } },
            },
            { auth: { role: 'owner' }, env: {}, helpers }
        );
        expect(store.places[0].comments).toHaveLength(1);

        const tplRes = await handleMcpRpc(
            {
                jsonrpc: '2.0',
                id: 4,
                method: 'tools/call',
                params: { name: 'list_public_templates', arguments: { region: 'japan', maxDays: 5 } },
            },
            { auth: { role: 'owner' }, env: {}, helpers }
        );
        expect(JSON.parse(tplRes.body.result.content[0].text).count).toBeGreaterThanOrEqual(4);

        // Read-only key can list shopping items & prep tasks without write permission
        const roHelpers = {
            ...helpers,
            checkKeyAuthorization: async (_a, perm) => ({ allowed: perm === 'read', status: 403, error: 'read only' }),
        };
        const roShop = await handleMcpRpc(
            { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'manage_shopping_list', arguments: { channel: 't', action: 'list' } } },
            { auth: { role: 'subkey', permissions: ['read'] }, env: {}, helpers: roHelpers }
        );
        expect(roShop.status).toBe(200);
        const roPrep = await handleMcpRpc(
            { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'manage_prep_tasks', arguments: { channel: 't', action: 'list' } } },
            { auth: { role: 'subkey', permissions: ['read'] }, env: {}, helpers: roHelpers }
        );
        expect(roPrep.status).toBe(200);
    });
});
