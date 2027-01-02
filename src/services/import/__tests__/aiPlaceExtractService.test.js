import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockGetStoredApiSyncConfig = vi.fn();
const mockGetStoredTeamJwt = vi.fn();
const mockResolveSyncAuthContext = vi.fn();
const mockResolveTeamApiBaseUrl = vi.fn();
const mockSearchPlaces = vi.fn();

vi.mock('../../api/ingestApiService', () => ({
    getStoredApiSyncConfig: () => mockGetStoredApiSyncConfig(),
}));

vi.mock('../../auth/teamAuthService', () => ({
    getStoredTeamJwt: () => mockGetStoredTeamJwt(),
    resolveSyncAuthContext: () => mockResolveSyncAuthContext(),
    resolveTeamApiBaseUrl: (u) => mockResolveTeamApiBaseUrl(u),
}));

vi.mock('../../places/placeSearchService', () => ({
    searchPlaces: (q) => mockSearchPlaces(q),
}));

import {
    extractPlacesWithAI,
    geocodeExtractedPlaces,
    parseItineraryWithAI,
} from '../aiPlaceExtractService';

describe('aiPlaceExtractService', () => {
    const origFetch = global.fetch;

    beforeEach(() => {
        vi.clearAllMocks();
        mockGetStoredApiSyncConfig.mockReturnValue({ endpointUrl: 'https://api.test', apiToken: 'tok_123' });
        mockGetStoredTeamJwt.mockReturnValue('');
        mockResolveSyncAuthContext.mockReturnValue({ endpointUrl: 'https://api.test', apiToken: 'tok_123', hasAuth: true });
        mockResolveTeamApiBaseUrl.mockImplementation((u) => u || 'https://api.test');
    });

    afterEach(() => {
        global.fetch = origFetch;
    });

    it('extractPlacesWithAI posts payload with channel and returns places', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({
                places: [{ name: '淺草寺', city: '東京' }],
                fetchedTitle: '東京三日遊',
                remainingToday: 19,
            }),
        });
        global.fetch = fetchMock;

        const res = await extractPlacesWithAI({ text: 'Day 1 淺草寺', channel: 'tokyo-2026' });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [calledUrl, init] = fetchMock.mock.calls[0];
        expect(calledUrl).toBe('https://api.test/api/v1/ai/extract-places?channel=tokyo-2026');
        expect(init.headers.Authorization).toBe('Bearer tok_123');
        expect(init.credentials).toBe('include');
        expect(res.places).toHaveLength(1);
        expect(res.fetchedTitle).toBe('東京三日遊');
    });

    it('extractPlacesWithAI throws clear error on 401 and missing endpoint', async () => {
        mockResolveTeamApiBaseUrl.mockReturnValue('');
        await expect(extractPlacesWithAI({ text: 'hello' })).rejects.toThrow('尚未設定雲端 Worker API 端點');

        mockResolveTeamApiBaseUrl.mockReturnValue('https://api.test');
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 401,
            json: async () => ({}),
        });
        await expect(extractPlacesWithAI({ text: 'hello' })).rejects.toThrow('請先點擊右上角登入團隊帳號');
    });

    it('parseItineraryWithAI validates length, sends POST, and normalizes multi-day output', async () => {
        await expect(parseItineraryWithAI({ text: 'short' })).rejects.toThrow('至少 10 個字');

        global.fetch = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({
                provider: 'workers-ai',
                remainingToday: 18,
                days: [
                    {
                        dayIndex: 0,
                        theme: '東京下町',
                        places: [
                            { name: '淺草寺', time: '09:30', durationMin: 60, address: '台東區', notes: '雷門' },
                            { name: '   ' }, // filtered out
                        ],
                    },
                    {
                        dayIndex: 1,
                        theme: '空天數',
                        places: [], // filtered out
                    },
                ],
            }),
        });

        const res = await parseItineraryWithAI({ text: 'Day 1 09:30 淺草寺\nDay 2 自由活動' });
        expect(res.provider).toBe('workers-ai');
        expect(res.remainingToday).toBe(18);
        expect(res.days).toHaveLength(1);
        expect(res.totalPlaces).toBe(1);
        expect(res.days[0].places[0]).toMatchObject({
            name: '淺草寺',
            time: '09:30',
            durationMin: 60,
            address: '台東區',
            notes: '雷門',
        });
    });

    it('geocodeExtractedPlaces preserves null-coord items and honors AbortSignal', async () => {
        mockSearchPlaces.mockResolvedValueOnce([]);
        const progress = vi.fn();
        const res = await geocodeExtractedPlaces(
            [{ name: '不存在的秘境餐廳XYZ', city: '東京' }],
            { onProgress: progress }
        );
        expect(res).toHaveLength(1);
        expect(res[0].geocoded).toBe(false);
        expect(res[0].lat).toBeNull();
        expect(res[0].lng).toBeNull();
        expect(progress).toHaveBeenCalledTimes(1);

        const controller = new AbortController();
        controller.abort();
        const aborted = await geocodeExtractedPlaces(
            [{ name: '新宿御苑', city: '東京' }],
            { signal: controller.signal }
        );
        expect(aborted).toEqual([]);
    });
});
