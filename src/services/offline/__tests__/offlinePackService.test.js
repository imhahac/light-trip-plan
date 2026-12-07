import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    buildStableMediaCacheKey,
    buildOfflineTaxiCards,
    downloadOfflinePack,
    matchCachedOfflineMedia,
    clearOfflinePack,
    getOfflinePackManifest,
} from '../offlinePackService';

function createMemoryCacheStorage() {
    const store = new Map();
    return {
        async open() {
            return {
                async put(key, resp) {
                    store.set(key, resp);
                },
                async match(key) {
                    return store.get(key) || undefined;
                },
                async delete(key) {
                    return store.delete(key);
                },
            };
        },
        _store: store,
    };
}

describe('F3: offlinePackService (R3 stable Cache Storage key & taxi cards)', () => {
    beforeEach(() => {
        if (typeof localStorage !== 'undefined') localStorage.clear();
    });

    it('builds stable normalized Cache Storage key immune to 24h signed URL exp/sig params', () => {
        expect(buildStableMediaCacheKey('med_abc_123')).toBe('https://offline-pack.local/media/med_abc_123');
    });

    it('deduplicates hotels and places into offline taxi address cards', () => {
        const cards = buildOfflineTaxiCards({
            hotels: [{ name: '東橫INN 馬喰町', address: '東京都中央區日本橋馬喰町 1-1', confirmationNo: '6461161' }],
            reservations: [
                { type: 'hotel', hotelName: '東橫INN 馬喰町', address: '東京都中央區日本橋馬喰町 1-1' },
            ],
            places: [
                { name: '淺草寺', address: '東京都台東區淺草 2-3-1', notes: '雷門正門' },
                { name: '無地址景點', address: '' },
            ],
        });
        expect(cards).toHaveLength(2);
        expect(cards[0].type).toBe('hotel');
        expect(cards[1].name).toBe('淺草寺');
    });

    it('caches R2 signed URLs under stable mediaId key and clears cleanly', async () => {
        const memCaches = createMemoryCacheStorage();
        const mockFetch = vi.fn(async () => new Response(new Blob(['fake-pdf-bytes'], { type: 'application/pdf' }), { status: 200 }));

        const manifest = await downloadOfflinePack({
            trip: { id: 'trip_tokyo', title: '東京跨年' },
            hotels: [{ name: '東橫INN', address: 'Tokyo Chuo-ku 1-1' }],
            places: [{ name: '晴空塔', address: 'Tokyo Sumida-ku 1-1-2' }],
            mediaItems: [
                {
                    id: 'med_ticket_1',
                    filename: 'boarding-pass.pdf',
                    signedUrl: 'https://worker.example/api/v1/media/med_ticket_1?exp=1700000000&sig=expired_later',
                },
            ],
            fetchImpl: mockFetch,
            cacheStorage: memCaches,
        });

        expect(manifest.mediaCount).toBe(1);
        expect(manifest.taxiCards).toHaveLength(2);
        expect(memCaches._store.has('https://offline-pack.local/media/med_ticket_1')).toBe(true);

        const cachedResp = await matchCachedOfflineMedia('med_ticket_1', memCaches);
        expect(cachedResp).toBeTruthy();

        const cleared = await clearOfflinePack('trip_tokyo', memCaches);
        expect(cleared.clearedMedia).toBe(1);
        expect(getOfflinePackManifest('trip_tokyo')).toBeNull();
    });
});
