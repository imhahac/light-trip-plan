import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const mockParseReceiptWithWorkersAI = vi.fn();
const mockStoredApiSyncConfig = {
    endpointUrl: 'https://worker.test',
    apiToken: 'tok-1',
    channel: 'tokyo',
};

vi.mock('../api/ingestApiService', async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...actual,
        getStoredApiSyncConfig: () => ({ ...mockStoredApiSyncConfig }),
        parseReceiptWithWorkersAI: (...args) => mockParseReceiptWithWorkersAI(...args),
    };
});

import { CONFIG } from '../../constants/config.js';
import { getOffsetDate, lookupFlight } from '../flightService.js';
import {
    getByokAiConfig,
    saveByokAiConfig,
    extractJsonFromAiText,
    scanReceiptWithByokAI,
} from '../ai/byokVisionService.js';
import { uploadLargeFileToDrive } from '../files/gdriveUploadService.js';
import {
    SAFE_GOOGLE_MAPS_URI_RE,
    isCancelledItem,
    roundForCurrency,
    splitEqualScaled,
    buildBalancedShares,
    haversineMeters,
} from '@shared';
import { handleMcpRpc } from '../../../cloudflare-worker/lib/mcpHandler.js';

function jsonResponse(body, status = 200, headers = {}) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json', ...headers },
    });
}

describe('flightService coverage', () => {
    let originalFetch;
    let origProxyUrl;

    beforeEach(() => {
        window.localStorage.clear();
        originalFetch = global.fetch;
        global.fetch = vi.fn();
        origProxyUrl = CONFIG.flightProxyUrl;
        CONFIG.flightProxyUrl = 'https://proxy.test';
    });

    afterEach(() => {
        global.fetch = originalFetch;
        CONFIG.flightProxyUrl = origProxyUrl;
        vi.restoreAllMocks();
    });

    it('calculates date offsets including month/year rollover and invalid input', () => {
        expect(getOffsetDate('2026-12-31', 1)).toBe('2027-01-01');
        expect(getOffsetDate('2026-03-01', -1)).toBe('2026-02-28');
        expect(getOffsetDate('', 1)).toBe('');
        expect(getOffsetDate('2026-12-31', NaN)).toBe('2026-12-31');
    });

    it('reads valid cache, clears corrupt cache, queries AviationStack then falls back to AirLabs', async () => {
        // Valid cache hit
        window.localStorage.setItem('fcache_CI222', JSON.stringify({
            timestamp: Date.now(),
            data: { depTime: '18:25', arrTime: '22:15', dayOffset: 0, source: 'AviationStack (Proxy)' },
        }));
        const cached = await lookupFlight('ci222', '2026-12-23');
        expect(cached.isCache).toBe(true);
        expect(cached.depTime).toBe('18:25');
        expect(global.fetch).not.toHaveBeenCalled();

        // Corrupt cache removed -> AviationStack proxy success
        window.localStorage.setItem('fcache_NH852', '{broken-json');
        global.fetch.mockResolvedValueOnce(jsonResponse({
            data: [{
                flight_date: '2026-12-23',
                airline: { name: 'ANA' },
                flight: { icao: 'ANA852' },
                departure: { scheduled: '2026-12-23T13:30:00+09:00', iata: 'HND', airport: 'Haneda' },
                arrival: { scheduled: '2026-12-23T16:30:00+08:00', iata: 'TSA', airport: 'Songshan' },
            }],
        }));
        const av = await lookupFlight('NH852', '2026-12-23');
        expect(av.isCache).toBe(false);
        expect(av.airline).toBe('ANA');
        expect(av.originIata).toBe('HND');

        // AviationStack empty -> fallback to AirLabs with overnight dayOffset = 1
        global.fetch
            .mockResolvedValueOnce(jsonResponse({ data: [] }))
            .mockResolvedValueOnce(jsonResponse({
                response: [{
                    dep_time: '23:10',
                    arr_time: '03:20',
                    airline_iata: 'JL',
                    flight_icao: 'JAL99',
                    dep_iata: 'HND',
                    arr_iata: 'SIN',
                }],
            }));
        const al = await lookupFlight('JL99', '2026-12-23');
        expect(al.dayOffset).toBe(1);
        expect(al.source).toBe('AirLabs (Proxy)');

        // Both empty -> throws
        global.fetch
            .mockResolvedValueOnce(jsonResponse({}, 500))
            .mockResolvedValueOnce(jsonResponse({ response: [] }));
        await expect(lookupFlight('XX999', '2026-12-23')).rejects.toThrow('找不到航班 XX999');
    });
});

describe('byokVisionService coverage', () => {
    let originalFetch;
    let originalFileReader;
    let originalImage;
    let originalCreateElement;

    beforeEach(() => {
        window.sessionStorage.clear();
        mockParseReceiptWithWorkersAI.mockReset();
        mockStoredApiSyncConfig.endpointUrl = 'https://worker.test';
        mockStoredApiSyncConfig.apiToken = 'tok-1';
        originalFetch = global.fetch;
        originalFileReader = global.FileReader;
        originalImage = global.Image;
        originalCreateElement = document.createElement.bind(document);
        global.fetch = vi.fn();

        // Stub FileReader, Image, and Canvas for deterministic JPEG base64 compression
        global.FileReader = class {
            readAsDataURL() {
                this.result = 'data:image/png;base64,iVBORw0KGgo=';
                setTimeout(() => this.onload?.(), 0);
            }
        };
        global.Image = class {
            set src(_val) {
                this.width = 2000;
                this.height = 1000;
                setTimeout(() => this.onload?.(), 0);
            }
        };
        vi.spyOn(document, 'createElement').mockImplementation((tag, ...rest) => {
            if (tag === 'canvas') {
                return {
                    width: 0,
                    height: 0,
                    getContext: () => ({ drawImage: vi.fn() }),
                    toDataURL: () => 'data:image/jpeg;base64,TESTBASE64',
                };
            }
            return originalCreateElement(tag, ...rest);
        });
    });

    afterEach(() => {
        global.fetch = originalFetch;
        global.FileReader = originalFileReader;
        global.Image = originalImage;
        vi.restoreAllMocks();
    });

    it('persists and clears BYOK AI config in sessionStorage', () => {
        expect(getByokAiConfig()).toEqual({ provider: 'gemini', apiKey: '', baseUrl: '' });
        saveByokAiConfig({ provider: 'openai', apiKey: '  sk-abc  ', baseUrl: '  https://my.ai/v1  ' });
        expect(getByokAiConfig()).toEqual({ provider: 'openai', apiKey: 'sk-abc', baseUrl: 'https://my.ai/v1' });
        saveByokAiConfig({ provider: 'gemini', apiKey: '', baseUrl: '' });
        expect(getByokAiConfig()).toEqual({ provider: 'gemini', apiKey: '', baseUrl: '' });
    });

    it('extracts JSON from fenced markdown and plain text or returns null', () => {
        expect(extractJsonFromAiText('```json\n{"title":"Sushi","amount":2500}\n```')).toEqual({
            title: 'Sushi',
            amount: 2500,
        });
        expect(extractJsonFromAiText('Result: {"title":"Tea"} done')).toEqual({ title: 'Tea' });
        expect(extractJsonFromAiText('no braces here')).toBeNull();
        expect(extractJsonFromAiText(null)).toBeNull();
    });

    it('scans receipts via workers-ai, gemini (with fallback & 401 stop), and openai', async () => {
        const fakeFile = new Blob(['img'], { type: 'image/jpeg' });

        // workers-ai missing config
        mockStoredApiSyncConfig.apiToken = '';
        await expect(scanReceiptWithByokAI(fakeFile, { provider: 'workers-ai' })).rejects.toThrow('雲端 API 同步');

        // workers-ai success
        mockStoredApiSyncConfig.apiToken = 'tok-1';
        mockParseReceiptWithWorkersAI.mockResolvedValueOnce({
            remainingToday: 18,
            receipt: { title: 'Ichiran', amount: 1480, currency: 'JPY', date: '2026-12-25', category: 'food', notes: 'Shinjuku' },
        });
        const wRes = await scanReceiptWithByokAI(fakeFile, { provider: 'workers-ai' });
        expect(wRes.title).toBe('Ichiran');
        expect(wRes.notes).toContain('18');

        // missing api key
        await expect(scanReceiptWithByokAI(fakeFile, { provider: 'gemini', apiKey: '' })).rejects.toThrow('API Key');

        // gemini model fallback 404 -> 200
        global.fetch
            .mockResolvedValueOnce(jsonResponse({ error: { message: 'Model not found' } }, 404))
            .mockResolvedValueOnce(jsonResponse({
                candidates: [{ content: { parts: [{ text: '```json\n{"title":"Lawson","amount":540,"currency":"JPY","date":"2026-12-26","category":"food"}\n```' }] } }],
            }));
        const gRes = await scanReceiptWithByokAI(fakeFile, { provider: 'gemini', apiKey: 'gm-key' });
        expect(gRes.title).toBe('Lawson');
        expect(gRes.amount).toBe(540);
        expect(global.fetch).toHaveBeenCalledTimes(2);

        // gemini 401 stops immediately
        global.fetch.mockResolvedValueOnce(jsonResponse({ error: { message: 'Bad key' } }, 401));
        await expect(scanReceiptWithByokAI(fakeFile, { provider: 'gemini', apiKey: 'bad' })).rejects.toThrow('Bad key');

        // openai custom baseUrl trailing slash trimmed + invalid JSON error
        global.fetch.mockResolvedValueOnce(jsonResponse({
            choices: [{ message: { content: '{"title":"Suica","amount":2000,"currency":"JPY"}' } }],
        }));
        const oRes = await scanReceiptWithByokAI(fakeFile, { provider: 'openai', apiKey: 'sk-1', baseUrl: 'https://oa.test/v1///' });
        expect(oRes.title).toBe('Suica');
        expect(global.fetch.mock.calls[3][0]).toBe('https://oa.test/v1/chat/completions');

        global.fetch.mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: 'not json at all' } }] }));
        await expect(scanReceiptWithByokAI(fakeFile, { provider: 'openai', apiKey: 'sk-1' })).rejects.toThrow('JSON');
    });
});

describe('gdriveUploadService coverage', () => {
    let originalFetch;

    beforeEach(() => {
        originalFetch = global.fetch;
        global.fetch = vi.fn();
    });

    afterEach(() => {
        global.fetch = originalFetch;
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    function makeFakeFile(size, name = 'clip.mp4', type = 'video/mp4') {
        return {
            name,
            type,
            size,
            slice: vi.fn((start, end) => new Blob([new Uint8Array(Math.min(16, end - start))])),
        };
    }

    it('rejects missing token, empty file, and >500MB files', async () => {
        expect((await uploadLargeFileToDrive(makeFakeFile(10), '')).success).toBe(false);
        expect((await uploadLargeFileToDrive(makeFakeFile(0), 'tok')).success).toBe(false);
        expect((await uploadLargeFileToDrive(makeFakeFile(501 * 1024 * 1024), 'tok')).success).toBe(false);
    });

    it('handles init failure and missing Location header', async () => {
        global.fetch.mockResolvedValueOnce(new Response('denied', { status: 403 }));
        expect((await uploadLargeFileToDrive(makeFakeFile(100), 'tok')).error).toContain('403');

        global.fetch.mockResolvedValueOnce(new Response('', { status: 200 }));
        expect((await uploadLargeFileToDrive(makeFakeFile(100), 'tok')).error).toContain('Location');
    });

    it('uploads single-chunk and multi-chunk files with progress callbacks', async () => {
        const progress1 = [];
        global.fetch
            .mockResolvedValueOnce(new Response('', { status: 200, headers: { Location: 'https://upload.session/1' } }))
            .mockResolvedValueOnce(jsonResponse({ id: 'file_1' }, 200));
        const res1 = await uploadLargeFileToDrive(makeFakeFile(1024), 'tok', (p) => progress1.push(p));
        expect(res1).toMatchObject({ success: true, fileId: 'file_1' });
        expect(progress1).toEqual([100]);

        const progress2 = [];
        const sixMb = 6 * 1024 * 1024;
        global.fetch
            .mockResolvedValueOnce(new Response('', { status: 200, headers: { Location: 'https://upload.session/2' } }))
            .mockResolvedValueOnce(new Response('', { status: 308 }))
            .mockResolvedValueOnce(jsonResponse({ id: 'file_2' }, 201));
        const res2 = await uploadLargeFileToDrive(makeFakeFile(sixMb), 'tok', (p) => progress2.push(p));
        expect(res2).toMatchObject({ success: true, fileId: 'file_2' });
        expect(progress2).toEqual([83, 100]);
        expect(global.fetch.mock.calls[3][1].headers['Content-Range']).toBe(`bytes 0-${5 * 1024 * 1024 - 1}/${sixMb}`);
        expect(global.fetch.mock.calls[4][1].headers['Content-Range']).toBe(`bytes ${5 * 1024 * 1024}-${sixMb - 1}/${sixMb}`);
    });

    it('resumes upload via Range query after a transient chunk error', async () => {
        vi.useFakeTimers();
        const sixMb = 6 * 1024 * 1024;
        global.fetch
            .mockResolvedValueOnce(new Response('', { status: 200, headers: { Location: 'https://upload.session/3' } }))
            .mockRejectedValueOnce(new Error('network blip'))
            .mockResolvedValueOnce(new Response('', { status: 308, headers: { Range: `bytes=0-${5 * 1024 * 1024 - 1}` } }))
            .mockResolvedValueOnce(jsonResponse({ id: 'file_resumed' }, 200));

        const promise = uploadLargeFileToDrive(makeFakeFile(sixMb), 'tok');
        await vi.runAllTimersAsync();
        const res = await promise;
        expect(res).toMatchObject({ success: true, fileId: 'file_resumed' });
    });
});

describe('@shared sharedFinance & MCP add_expense idempotency regression', () => {
    it('validates cancelled status, currency rounding, balanced shares, haversine & safe URLs', () => {
        expect(isCancelledItem(null)).toBe(true);
        expect(isCancelledItem({ cancelled: true })).toBe(true);
        expect(isCancelledItem({ status: 'cancelled' })).toBe(true);
        expect(isCancelledItem({ status: 'canceled' })).toBe(true);
        expect(isCancelledItem({ title: '已取消：領票' })).toBe(true);
        expect(isCancelledItem({ title: '取消: 訂房' })).toBe(true);
        expect(isCancelledItem({ title: '[已取消] 餐廳' })).toBe(true);
        expect(isCancelledItem({ title: 'Cancelled flight' })).toBe(true);
        expect(isCancelledItem({ title: '淺草寺參拜' })).toBe(false);

        expect(roundForCurrency(123.456, 'TWD')).toBe(123);
        expect(roundForCurrency(123.456, 'JPY')).toBe(123);
        expect(roundForCurrency(123.456, 'USD')).toBe(123.46);

        expect(splitEqualScaled(100, ['a', 'b', 'c'])).toEqual({ a: 34, b: 33, c: 33 });
        const usdShares = buildBalancedShares(10, ['a', 'b', 'c'], 'USD');
        expect(usdShares).toEqual({ a: 3.34, b: 3.33, c: 3.33 });
        expect(Number((usdShares.a + usdShares.b + usdShares.c).toFixed(2))).toBe(10);
        expect(buildBalancedShares(500, [], 'TWD')).toEqual({ 我: 500 });

        expect(haversineMeters(35.6812, 139.7671, 35.6812, 139.7671)).toBe(0);
        const dist = haversineMeters(35.6812, 139.7671, 35.6896, 139.7006);
        expect(dist).toBeGreaterThan(5800);
        expect(dist).toBeLessThan(6500);

        expect(SAFE_GOOGLE_MAPS_URI_RE.test('https://maps.google.com/?cid=1')).toBe(true);
        expect(SAFE_GOOGLE_MAPS_URI_RE.test('https://maps.app.goo.gl/abc')).toBe(true);
        expect(SAFE_GOOGLE_MAPS_URI_RE.test('javascript:alert(1)')).toBe(false);
    });

    it('deduplicates repeated MCP add_expense calls by title+date+amount+currency', async () => {
        const db = {
            payload: {
                trip: { baseCurrency: 'TWD' },
                expenses: [],
            },
            revision: 1,
        };
        const helpers = {
            sanitizeChannel: (c) => String(c || 'default').trim(),
            checkKeyAuthorization: async () => ({ allowed: true }),
            readChannel: async () => ({ revision: db.revision, payload: db.payload }),
            writeChannel: async (_ch, delta) => {
                for (const ex of delta.expenses || []) {
                    const idx = db.payload.expenses.findIndex((item) => item.id === ex.id);
                    if (idx >= 0) db.payload.expenses[idx] = ex;
                    else db.payload.expenses.push(ex);
                }
                db.revision += 1;
                return { revision: db.revision, summary: { expenses: db.payload.expenses.length } };
            },
            deleteItem: async () => ({ revision: db.revision }),
            listChannels: async () => ['tokyo-2026'],
            listChannelsWithMeta: async () => [],
            summarizePayload: (p) => ({ expenses: (p?.expenses || []).length }),
            allowedItemTypes: new Set(['expenses']),
        };

        const rpcArgs = {
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
                name: 'add_expense',
                arguments: {
                    channel: 'tokyo-2026',
                    title: '一蘭拉麵',
                    amount: 1480,
                    currency: 'JPY',
                    date: '2026-12-25',
                    category: 'food',
                    paidBy: '我',
                    participants: ['我', '旅伴A'],
                },
            },
        };

        await handleMcpRpc(rpcArgs, { auth: { role: 'admin' }, env: {}, helpers });
        expect(db.payload.expenses).toHaveLength(1);
        const firstId = db.payload.expenses[0].id;

        await handleMcpRpc({ ...rpcArgs, id: 2 }, { auth: { role: 'admin' }, env: {}, helpers });
        expect(db.payload.expenses).toHaveLength(1);
        expect(db.payload.expenses[0].id).toBe(firstId);
    });
});
