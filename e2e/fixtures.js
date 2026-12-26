import { test as base, expect } from '@playwright/test';

/**
 * Shared Playwright fixture that automatically enforces:
 * 1. Zero uncaught page errors (`pageerror`)
 * 2. Zero console.error messages (excluding benign external third-party map tile / font noise)
 * 3. Zero same-origin HTTP 4xx/5xx responses (catches broken JS chunks, CSS, manifest, assets)
 */
function isBenignExternalUrl(urlStr) {
    if (!urlStr) return false;
    return (
        urlStr.includes('arcgisonline.com') ||
        urlStr.includes('openstreetmap.org') ||
        urlStr.includes('openfreemap.org') ||
        urlStr.includes('open-meteo.com') ||
        urlStr.includes('api.met.no') ||
        urlStr.includes('exchangerate-api.com') ||
        urlStr.includes('date.nager.at') ||
        urlStr.includes('cdn.jsdelivr.net') ||
        urlStr.includes('raw.githubusercontent.com') ||
        urlStr.includes('fonts.googleapis.com') ||
        urlStr.includes('fonts.gstatic.com') ||
        urlStr.includes('amazonaws.com/elevation-tiles-prod') ||
        urlStr.includes('wikipedia.org') ||
        urlStr.includes('overpass-api.de') ||
        urlStr.includes('photon.komoot.io') ||
        urlStr.includes('openstreetmap.de') ||
        urlStr.includes('project-osrm.org') ||
        urlStr.includes('api.transitous.org')
    );
}

export const test = base.extend({
    page: async ({ page }, use) => {
        const pageErrors = [];
        const consoleErrors = [];
        const sameOriginFailures = [];

        const isSameOrigin = (urlStr) => {
            try {
                const u = new URL(urlStr);
                return u.hostname === '127.0.0.1' || u.hostname === 'localhost';
            } catch {
                return false;
            }
        };

        page.on('pageerror', (err) => {
            const msg = err?.message || String(err);
            // WebKit emits third-party CORS/network rejections as pageerror even when caught by fetch callers
            if (/due to access control checks\./i.test(msg) && isBenignExternalUrl(msg)) return;
            pageErrors.push(msg);
        });

        page.on('console', (msg) => {
            if (msg.type() !== 'error') return;
            const text = msg.text();
            const locUrl = msg.location()?.url || '';
            if (isBenignExternalUrl(locUrl) || isBenignExternalUrl(text)) return;
            if (/Failed to load resource: net::ERR_INTERNET_DISCONNECTED/i.test(text)) return;
            consoleErrors.push(`${text}${locUrl ? ` (${locUrl})` : ''}`);
        });

        page.on('response', (res) => {
            if (res.status() >= 400 && isSameOrigin(res.url())) {
                sameOriginFailures.push(`${res.status()} ${res.url()}`);
            }
        });

        // Stub 本機與正式預設 Worker URL，確保 E2E 決定性零外部 flake，同時完整回應 CORS / OPTIONS 預檢供 WebKit 嚴格驗證
        const fulfillStub = async (route) => {
            const req = route.request();
            const reqHeaders = req.headers();
            const origin = reqHeaders.origin || 'http://127.0.0.1:4173';
            const corsHeaders = {
                'Access-Control-Allow-Origin': origin,
                'Access-Control-Allow-Credentials': 'true',
                'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
                'Access-Control-Allow-Headers': reqHeaders['access-control-request-headers'] || 'Content-Type, Authorization, X-Request-Id, If-Match, If-None-Match',
                'Vary': 'Origin',
            };
            if (req.method() === 'OPTIONS') {
                await route.fulfill({ status: 204, headers: corsHeaders, body: '' });
                return;
            }
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                headers: corsHeaders,
                body: JSON.stringify({ authenticated: false, user: null, ok: true }),
            });
        };
        await page.route(/^https?:\/\/(127\.0\.0\.1|localhost):8787\//, fulfillStub);
        await page.route(/^https:\/\/flight-api-proxy\.imhahac\.workers\.dev\//, fulfillStub);
        await page.route(/^https:\/\/trip-api\.imcloud\.dev\//, fulfillStub);

        // Stub external weather APIs with permissive CORS so WebKit/CI never flake on third-party weather checks
        const fulfillWeatherStub = async (route) => {
            const req = route.request();
            const weatherHeaders = {
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Methods': 'GET, OPTIONS',
                'Access-Control-Allow-Headers': req.headers()['access-control-request-headers'] || 'Content-Type',
            };
            if (req.method() === 'OPTIONS') {
                await route.fulfill({ status: 204, headers: weatherHeaders, body: '' });
                return;
            }
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                headers: weatherHeaders,
                body: '{}',
            });
        };
        await page.route(/^https:\/\/api\.met\.no\//, fulfillWeatherStub);
        await page.route(/^https:\/\/(archive-api|api)\.open-meteo\.com\//, fulfillWeatherStub);

        await use(page);

        expect(pageErrors, `Uncaught page errors:\n${pageErrors.join('\n')}`).toEqual([]);
        expect(sameOriginFailures, `Same-origin HTTP errors:\n${sameOriginFailures.join('\n')}`).toEqual([]);
        expect(consoleErrors, `Console errors:\n${consoleErrors.join('\n')}`).toEqual([]);
    },
});

export { expect };
