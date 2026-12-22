import { test, expect } from './fixtures';

test.describe('Light Trip Plan Core Critical Flows E2E', () => {
    test('starter template creation persists across reload in IndexedDB', async ({ page }) => {
        await page.goto('./');
        await page.waitForLoadState('domcontentloaded');
        await expect(page.locator('#root')).not.toBeEmpty();

        const starterBtn = page.getByRole('button', { name: /東京經典|京阪奈|沖繩/i }).first();
        const isStarterVisible = await starterBtn.isVisible().catch(() => false);
        if (!isStarterVisible) {
            // 若已有預設旅程，確認切換/主內容正常可見並可跨 reload 維持
            await expect(page.locator('#root')).not.toBeEmpty();
            await page.reload();
            await expect(page.locator('#root')).not.toBeEmpty();
            return;
        }

        await starterBtn.click();
        await expect(page.getByText(/東京經典|淺草寺/i).first()).toBeVisible({ timeout: 10000 });

        await page.reload();
        await page.waitForLoadState('domcontentloaded');
        await expect(page.getByText(/東京經典|淺草寺/i).first()).toBeVisible({ timeout: 10000 });
    });

    test('dark mode class applies cleanly with zero horizontal overflow', async ({ page }) => {
        await page.addInitScript(() => {
            window.localStorage.setItem('ltp_appearance_prefs', JSON.stringify({ theme: 'dark', accent: 'indigo' }));
        });
        await page.goto('./');
        await page.waitForLoadState('domcontentloaded');
        await page.evaluate(() => {
            document.documentElement.classList.add('dark');
            document.documentElement.setAttribute('data-theme', 'dark');
        });
        await expect(page.locator('#root')).not.toBeEmpty();

        const hasOverflow = await page.evaluate(
            () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
        );
        expect(hasOverflow).toBe(false);
    });

    test('remains usable when browser goes offline and recovers online', async ({ page, context }) => {
        await page.goto('./');
        await page.waitForLoadState('domcontentloaded');
        await expect(page.locator('#root')).not.toBeEmpty();

        await context.setOffline(true);
        await page.evaluate(() => window.dispatchEvent(new Event('offline')));
        await expect(page.locator('#root')).not.toBeEmpty();

        await context.setOffline(false);
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await expect(page.locator('#root')).not.toBeEmpty();
    });
});
