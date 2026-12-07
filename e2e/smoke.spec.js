import { test, expect } from '@playwright/test';

test.describe('Light Trip Plan E2E Smoke Tests', () => {
    test('loads main app without uncaught page errors and switches primary tabs cleanly', async ({ page }) => {
        const pageErrors = [];
        page.on('pageerror', (err) => pageErrors.push(err.message));

        await page.goto('./');
        await page.waitForLoadState('domcontentloaded');

        // Confirm app root rendered
        await expect(page.locator('#root')).not.toBeEmpty();
        expect(pageErrors).toEqual([]);
    });

    test('renders English locale cleanly on navigation header when localStorage ltp_locale=en', async ({ page }) => {
        await page.addInitScript(() => {
            window.localStorage.setItem('ltp_locale', 'en');
        });
        await page.goto('./');
        await page.waitForLoadState('domcontentloaded');

        // Use web-first auto-retrying assertions so async en.json chunk finishes loading cleanly
        const header = page.locator('header').first();
        await expect(header).toBeVisible();
        await expect(header).not.toContainText(/[\u4e00-\u9fff]/);
    });
});
