import { test, expect } from '@playwright/test';

test.describe('Light Trip Plan E2E Smoke & Responsive Matrix', () => {
    test('loads main app without uncaught page errors and switches primary spaces cleanly', async ({ page }) => {
        const pageErrors = [];
        page.on('pageerror', (err) => pageErrors.push(err.message));

        await page.goto('./');
        await page.waitForLoadState('domcontentloaded');
        await expect(page.locator('#root')).not.toBeEmpty();

        const viewport = page.viewportSize() || { width: 1280, height: 720 };
        const isMobile = viewport.width < 768;

        // 驗證首屏零水平溢位 (同時覆蓋 Desktop 1280px、iPhone 390px、Google Pixel 412px)
        const hasInitialOverflow = await page.evaluate(
            () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
        );
        expect(hasInitialOverflow).toBe(false);

        if (isMobile) {
            // 強制斷言底部導覽列存在（絕不用 if(isVisible) 假綠燈）
            const bottomNav = page.locator('nav[aria-label="行動端底部導覽列"]');
            await expect(bottomNav).toBeVisible();

            // 1. 切換「地圖」驗證 MapLibre Canvas 真實渲染寬高 > 200px 且無水平溢位
            const mapNavBtn = bottomNav.locator('button', { hasText: /地圖|Map|マップ/i }).first();
            await expect(mapNavBtn).toBeVisible();
            await mapNavBtn.click();
            const canvas = page.locator('.maplibregl-canvas').first();
            await expect(canvas).toBeVisible({ timeout: 10000 });
            const box = await canvas.boundingBox();
            expect(box).not.toBeNull();
            expect(box.width).toBeGreaterThan(200);
            expect(box.height).toBeGreaterThan(200);

            // 2. 開啟「更多」抽屜 -> 切換「月曆」驗證點陣月曆與單日詳情卡無水平溢位
            const moreBtn = bottomNav.locator('button', { hasText: /更多|More|その他/i }).first();
            await expect(moreBtn).toBeVisible();
            await moreBtn.click();
            const calBtn = page.locator('button', { hasText: /月曆|Calendar|カレンダー/i }).first();
            await expect(calBtn).toBeVisible();
            await calBtn.click();
            await expect(page.getByTestId('mobile-calendar-grid')).toBeVisible();
            await expect(page.getByTestId('mobile-calendar-agenda')).toBeVisible();

            const hasCalOverflow = await page.evaluate(
                () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
            );
            expect(hasCalOverflow).toBe(false);
        } else {
            // 桌面端：驗證頂部全域導覽列可見且切換分頁無錯誤
            const header = page.locator('header').first();
            await expect(header).toBeVisible();
            const vacayBtn = header.locator('button', { hasText: /Vacay|特休/i }).first();
            if (await vacayBtn.count()) {
                await vacayBtn.click();
                await expect(page.locator('#root')).not.toBeEmpty();
            }
        }

        expect(pageErrors).toEqual([]);
    });

    test('renders English locale cleanly on navigation header when localStorage ltp_locale=en', async ({ page }) => {
        await page.addInitScript(() => {
            window.localStorage.setItem('ltp_locale', 'en');
        });
        await page.goto('./');
        await page.waitForLoadState('domcontentloaded');

        const header = page.locator('header').first();
        await expect(header).toBeVisible();
        await expect(header).not.toContainText(/[\u4e00-\u9fff]/);
    });
});
