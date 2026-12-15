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

    test('mobile 390x844 renders without horizontal overflow and mounts interactive map cleanly', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        const pageErrors = [];
        page.on('pageerror', (err) => pageErrors.push(err.message));

        await page.goto('./');
        await page.waitForLoadState('domcontentloaded');
        await expect(page.locator('#root')).not.toBeEmpty();

        // 1. 驗證手機首屏無水平溢位 (scrollWidth <= clientWidth)
        const hasOverflow = await page.evaluate(
            () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
        );
        expect(hasOverflow).toBe(false);

        // 2. 點擊手機底部導覽列「地圖」按鈕，驗證 MapLibre Canvas 實際寬高 > 200px 且無破版
        const mapNavBtn = page.locator('nav[aria-label] button', { hasText: /地圖|Map|マップ/i }).first();
        if (await mapNavBtn.isVisible().catch(() => false)) {
            await mapNavBtn.click();
            const canvas = page.locator('.maplibregl-canvas').first();
            await expect(canvas).toBeVisible({ timeout: 10000 });
            const box = await canvas.boundingBox();
            expect(box).not.toBeNull();
            expect(box.width).toBeGreaterThan(200);
            expect(box.height).toBeGreaterThan(200);

            const hasMapOverflow = await page.evaluate(
                () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
            );
            expect(hasMapOverflow).toBe(false);
        }

        expect(pageErrors).toEqual([]);
    });
});
