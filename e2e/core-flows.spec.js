import { test, expect } from './fixtures';

async function ensureStarterTripLoaded(page) {
    const starterBtn = page.getByRole('button', { name: /東京經典/i }).first();
    await expect(starterBtn).toBeVisible({ timeout: 10000 });
    await starterBtn.click();
    await expect(page.getByText(/淺草寺/i).first()).toBeVisible({ timeout: 10000 });
}

test.describe('Light Trip Plan Core Critical Flows E2E', () => {
    test('starter template creation persists across reload in IndexedDB', async ({ page }) => {
        await page.goto('./');
        await page.waitForLoadState('domcontentloaded');
        await ensureStarterTripLoaded(page);

        await page.reload();
        await page.waitForLoadState('domcontentloaded');
        await expect(page.getByText(/淺草寺|東京經典 5 日自由行/i).first()).toBeVisible({ timeout: 10000 });
    });

    test('dark mode preference applies automatically via ThemeContext with zero overflow', async ({ page }) => {
        await page.addInitScript(() => {
            window.localStorage.setItem('ltp_appearance_prefs', JSON.stringify({ mode: 'dark', accent: 'indigo' }));
        });
        await page.goto('./');
        await page.waitForLoadState('domcontentloaded');
        await expect(page.locator('#root')).not.toBeEmpty();
        await expect(page.locator('html')).toHaveClass(/\bdark\b/, { timeout: 5000 });
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

        const hasOverflow = await page.evaluate(
            () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
        );
        expect(hasOverflow).toBe(false);
    });

    test('switches day tabs and persists loaded trip offline/online', async ({ page, context }) => {
        await page.goto('./');
        await page.waitForLoadState('domcontentloaded');
        await ensureStarterTripLoaded(page);

        // 切換至 Day 2 驗證不同天景點真實渲染
        const day2Tab = page.getByRole('button', { name: /Day\s*2/i }).first();
        await expect(day2Tab).toBeVisible({ timeout: 10000 });
        await day2Tab.click();
        await expect(page.getByText(/明治神宮|SHIBUYA SKY|原宿|竹下通/i).first()).toBeVisible({ timeout: 10000 });

        // 離線狀態仍可瀏覽本機旅程與景點
        await context.setOffline(true);
        await page.evaluate(() => window.dispatchEvent(new Event('offline')));
        await expect(page.getByText(/明治神宮|SHIBUYA SKY|原宿|竹下通/i).first()).toBeVisible();

        await context.setOffline(false);
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await expect(page.getByText(/明治神宮|SHIBUYA SKY|原宿|竹下通/i).first()).toBeVisible();
    });

    test('adds a manual place and persists across reload', async ({ page }) => {
        await page.goto('./');
        await page.waitForLoadState('domcontentloaded');
        await ensureStarterTripLoaded(page);

        const addBtn = page.getByRole('button', { name: /加入景點|新增景點|Add Place|スポット追加/i }).first();
        await expect(addBtn).toBeVisible({ timeout: 10000 });
        await addBtn.click();

        const manualTab = page.getByRole('button', { name: /手動自訂|Manual/i }).first();
        await expect(manualTab).toBeVisible({ timeout: 5000 });
        await manualTab.click();

        const nameInput = page.getByPlaceholder(/銀座秘密拉麵小店|e\.g\./i).first();
        await nameInput.fill('E2E 測試拉麵店');
        await page.getByRole('button', { name: /手動加入至行程/i }).click();

        await expect(page.getByText('E2E 測試拉麵店').first()).toBeVisible({ timeout: 10000 });
        await page.reload();
        await page.waitForLoadState('domcontentloaded');
        await expect(page.getByText('E2E 測試拉麵店').first()).toBeVisible({ timeout: 10000 });
    });

    test('adds an expense in finance hub and persists across reload', async ({ page }) => {
        await page.goto('./');
        await page.waitForLoadState('domcontentloaded');
        await ensureStarterTripLoaded(page);

        const viewport = page.viewportSize() || { width: 1280, height: 720 };
        if (viewport.width < 768) {
            const bottomNav = page.locator('nav[aria-label="行動端底部導覽列"]');
            await bottomNav.locator('button', { hasText: /記帳|Costs|費用/i }).first().click();
        } else {
            await page.getByRole('button', { name: /財務中心|記帳|Finance|Costs/i }).first().click();
        }

        const addExpBtn = page.getByRole('button', { name: /記一筆支出|新增支出/i }).first();
        await expect(addExpBtn).toBeVisible({ timeout: 10000 });
        await addExpBtn.click();

        await page.getByPlaceholder(/拉麵|例如|項目/i).first().fill('E2E 測試午餐');
        await page.getByPlaceholder(/0|金額/i).first().fill('850');
        await page.getByRole('button', { name: /儲存支出|確認新增|儲存/i }).first().click();

        await expect(page.getByText('E2E 測試午餐').first()).toBeVisible({ timeout: 10000 });
        await page.reload();
        await page.waitForLoadState('domcontentloaded');
        if (viewport.width < 768) {
            const bottomNav = page.locator('nav[aria-label="行動端底部導覽列"]');
            await bottomNav.locator('button', { hasText: /記帳|Costs|費用/i }).first().click();
        } else {
            await page.getByRole('button', { name: /財務中心|記帳|Finance|Costs/i }).first().click();
        }
        await expect(page.getByText('E2E 測試午餐').first()).toBeVisible({ timeout: 10000 });
    });

    test('opens Companion mode and SOS Emergency card', async ({ page }) => {
        await page.goto('./');
        await page.waitForLoadState('domcontentloaded');
        await ensureStarterTripLoaded(page);

        const companionBtn = page.getByRole('button', { name: /隨身預演|隨身模式|Companion/i }).first();
        await expect(companionBtn).toBeVisible({ timeout: 10000 });
        await companionBtn.click();
        await expect(page.getByText(/今日隨身模式|Companion/i).first()).toBeVisible({ timeout: 5000 });

        const sosBtn = page.getByRole('button', { name: /SOS/i }).first();
        await expect(sosBtn).toBeVisible({ timeout: 5000 });
        await sosBtn.click();
        await expect(page.getByText(/離線緊急救援|Emergency/i).first()).toBeVisible({ timeout: 5000 });
    });
});
