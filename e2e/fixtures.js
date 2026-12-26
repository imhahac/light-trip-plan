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
            pageErrors.push(err?.message || String(err));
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

        // Stub 本機與正式預設 Worker URL，確保 E2E 決定性零外部 flake，同時保留真實前端 console/page/same-origin HTTP 斷言
        const fulfillStub = async (route) => {
            const origin = route.request().headers().origin || 'http://127.0.0.1:4173';
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                headers: {
                    'Access-Control-Allow-Origin': origin,
                    'Access-Control-Allow-Credentials': 'true',
                },
                body: JSON.stringify({ authenticated: false, user: null, ok: true }),
            });
        };
        await page.route(/^https?:\/\/(127\.0\.0\.1|localhost):8787\//, fulfillStub);
        await page.route(/^https:\/\/flight-api-proxy\.imhahac\.workers\.dev\//, fulfillStub);

        await use(page);

        expect(pageErrors, `Uncaught page errors:\n${pageErrors.join('\n')}`).toEqual([]);
        expect(sameOriginFailures, `Same-origin HTTP errors:\n${sameOriginFailures.join('\n')}`).toEqual([]);
        expect(consoleErrors, `Console errors:\n${consoleErrors.join('\n')}`).toEqual([]);
    },
});

export { expect };
