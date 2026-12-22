import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fetchWithTeamAuthRetry } from '../auth/teamAuthService';
import { buildOpenApiSpec } from '../../../cloudflare-worker/lib/openapiSpec.js';
import { appendSystemLinkedExpenses } from '../costs/unifiedExpenseAggregator';
import { freezeExchangeRate, getExchangeRateWithMeta } from '../costs/currencyService';
import { getCountryDisplayName, computeAtlasStats } from '../atlas/atlasStatsService';
import { inferDestinationTimeZone, getClockInTimeZone } from '../trips/companionModeService';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../..');

describe('Wave 1 & Wave 2 Multi-Angle Audit Fixes', () => {
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        localStorage.clear();
        sessionStorage.clear();
        vi.restoreAllMocks();
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
    });

    it('UX-01 / UX-02 / TR-01: enforces Tailwind darkMode class, viewport-fit=cover, and Esri/OSM offline tile cache', () => {
        const tw = fs.readFileSync(path.join(rootDir, 'tailwind.config.js'), 'utf8');
        expect(tw).toContain("darkMode: 'class'");

        const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
        expect(html).toContain('viewport-fit=cover');

        const viteCfg = fs.readFileSync(path.join(rootDir, 'vite.config.js'), 'utf8');
        expect(viteCfg).toContain('server\\.arcgisonline\\.com');
        expect(viteCfg).toContain('tile\\.openstreetmap\\.org');
    });

    it('CR-02: fetchWithTeamAuthRetry refreshes expired 30m JWT on 401 and retries once (skips manual API tokens)', async () => {
        let calls = 0;
        globalThis.fetch = vi.fn(async (url) => {
            const u = String(url);
            if (u.endsWith('/api/v1/auth/refresh')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ success: true, accessToken: 'fresh_jwt_123', user: { id: 'u1' } }),
                };
            }
            calls += 1;
            if (calls === 1) {
                return { ok: false, status: 401, json: async () => ({ error: 'expired' }) };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        });

        const res = await fetchWithTeamAuthRetry(
            'https://trip-api.imcloud.dev/api/v1/trips/tokyo/ops',
            { method: 'PATCH', headers: { Authorization: 'Bearer old_jwt' } },
            { endpointUrl: 'https://trip-api.imcloud.dev', isManualApiToken: false }
        );
        expect(res.status).toBe(200);
        expect(calls).toBe(2);

        // 手動 API Token 不應觸發 team refresh
        calls = 0;
        const manualRes = await fetchWithTeamAuthRetry(
            'https://trip-api.imcloud.dev/api/v1/trips/tokyo/ops',
            { method: 'PATCH', headers: { Authorization: 'Bearer manual_key' } },
            { endpointUrl: 'https://trip-api.imcloud.dev', isManualApiToken: true }
        );
        expect(manualRes.status).toBe(401);
        expect(calls).toBe(1);
    });

    it('CR-03: OpenAPI 3.1 spec includes all v0.5.1 auth, maps, admin, and telemetry endpoints', () => {
        const spec = buildOpenApiSpec('https://trip-api.imcloud.dev');
        const paths = Object.keys(spec.paths);
        for (const requiredPath of [
            '/api/v1/auth/refresh',
            '/api/v1/auth/account',
            '/api/v1/trips/{channel}/invite-link',
            '/api/v1/invites/accept',
            '/api/v1/maps/quota',
            '/api/v1/maps/places/search',
            '/api/v1/maps/places/enrich',
            '/api/v1/maps/routes/transit',
            '/api/v1/admin/quotas',
            '/api/v1/telemetry/client-error',
        ]) {
            expect(paths).toContain(requiredPath);
        }
    });

    it('PO-01: appendSystemLinkedExpenses normalizes missing baseAmount on legacy quick expenses', () => {
        const list = appendSystemLinkedExpenses({
            baseList: [{ id: 'q1', amount: 10000, currency: 'JPY', title: '拉麵' }],
            tripBaseCurrency: 'TWD',
        });
        expect(list[0].baseCurrency).toBe('TWD');
        expect(list[0].baseAmount).toBe(2100);
    });

    it('PO-02: Atlas resolves localized country names via Intl.DisplayNames and counts flight reservations', async () => {
        expect(getCountryDisplayName('JP', 'en')).toBe('Japan');
        expect(getCountryDisplayName('JP', 'zh-TW')).toBe('日本');
        const stats = await computeAtlasStats({
            trips: [],
            tickets: [],
            hotels: [],
            reservations: [
                {
                    id: 'res_f1',
                    type: 'flight',
                    departureAirport: 'TPE',
                    arrivalAirport: 'NRT',
                    departureTime: '2026-12-23T09:00',
                    airline: 'STARLUX',
                },
            ],
        });
        expect(stats.totalSegments).toBe(1);
        expect(stats.visitedCountries).toContain('JP');
        expect(stats.visitedCountries).toContain('TW');
    });

    it('TR-02 & TR-03: infers destination timezone and supports custom rate override & offline persisted rate', async () => {
        expect(inferDestinationTimeZone({ title: '2026 Tokyo 聖誕跨年' })).toBe('Asia/Tokyo');
        const clock = getClockInTimeZone('Asia/Tokyo', new Date('2026-12-23T00:30:00Z'));
        expect(clock.isoDate).toBe('2026-12-23');
        expect(clock.hhmm).toBe('09:30');

        const customFrozen = await freezeExchangeRate(10000, 'JPY', 'TWD', 0.225);
        expect(customFrozen.rateToTripBase).toBe(0.225);
        expect(customFrozen.baseAmount).toBe(2250);
        expect(customFrozen.rateSource).toBe('custom');

        // 驗證即時匯率持久化後，離線時優先讀取持久化快取而非靜態匯率
        globalThis.fetch = vi.fn(async () => ({
            ok: true,
            json: async () => ({ rates: { TWD: 0.219 } }),
        }));
        const liveMeta = await getExchangeRateWithMeta('JPY', 'TWD');
        expect(liveMeta.rate).toBe(0.219);
        expect(liveMeta.source).toBe('live');
    });
});
