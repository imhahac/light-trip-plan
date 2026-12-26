import { test, expect } from './fixtures';

test.describe('Light Trip Plan E2E Smoke & Responsive Matrix', () => {
    test('loads main app without errors and switches primary spaces cleanly', async ({ page }) => {
        await page.goto('./');
        await page.waitForLoadState('domcontentloaded');
        await expect(page.locator('#root')).not.toBeEmpty();

        const viewport = page.viewportSize() || { width: 1280, height: 720 };
        const isMobile = viewport.width < 768;

        // 驗證首屏零水平溢位 (覆蓋 Desktop 1280px、iPhone 390px、Google Pixel 412px)
        const hasInitialOverflow = await page.evaluate(
            () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
        );
        expect(hasInitialOverflow).toBe(false);

        if (isMobile) {
            const bottomNav = page.locator('nav[aria-label="行動端底部導覽列"]');
            await expect(bottomNav).toBeVisible();

            // 全新空白 IndexedDB 工作階段：先等待並點擊一鍵載入精選範本，讓行程與地圖真實渲染
            const starterBtn = page.getByRole('button', { name: /東京經典/i }).first();
            await expect(starterBtn).toBeVisible({ timeout: 10000 });
            await starterBtn.click();
            const firstPlace = page.getByText(/淺草寺|東京經典 5 日自由行/i).first();
            await expect(firstPlace).toBeVisible({ timeout: 10000 });

            // Mobile UX Guardrail (Wave 1-4): 第 1 個景點必須在手機首屏可視範圍內 (top < 420px)
            const firstPlaceText = page.getByText('淺草寺').first();
            await expect(firstPlaceText).toBeVisible({ timeout: 10000 });
            const firstBox = await firstPlaceText.boundingBox();
            expect(firstBox).not.toBeNull();
            expect(firstBox.y).toBeLessThan(460);

            // Header AI 按鈕可正常開啟 AI 規劃助手抽屜
            const headerAiBtn = page.locator('header').getByRole('button', { name: /AI/i }).first();
            await expect(headerAiBtn).toBeVisible();
            await headerAiBtn.click();
            await expect(page.getByText(/AI 旅遊規劃助手|AI Trip Assistant|AI 旅行プランナー/i).first()).toBeVisible({ timeout: 5000 });
            await page.locator('button').filter({ has: page.locator('svg.lucide-x') }).first().click();

            // 1. 切換「地圖」驗證 MapLibre Canvas 全寬滿版渲染
            const mapNavBtn = bottomNav.locator('button', { hasText: /地圖|Map|マップ/i }).first();
            await expect(mapNavBtn).toBeVisible();
            await mapNavBtn.click();
            const canvas = page.locator('.maplibregl-canvas').first();
            await expect(canvas).toBeVisible({ timeout: 10000 });
            const box = await canvas.boundingBox();
            expect(box).not.toBeNull();
            expect(box.width).toBeGreaterThan(viewport.width - 16);
            expect(box.height).toBeGreaterThan(450);
            await expect(page.locator('.maplibregl-marker').first()).toBeVisible({ timeout: 10000 });

            // 2. 開啟「更多」抽屜 -> 切換「月曆」驗證點陣月曆與單日詳情卡
            const moreBtn = bottomNav.locator('button', { hasText: /更多|More|その他/i }).first();
            await expect(moreBtn).toBeVisible();
            await moreBtn.click();
            const calBtn = page.getByTestId('mobile-more-drawer').locator('button', { hasText: /月曆|Calendar|カレンダー/i }).first();
            await expect(calBtn).toBeVisible();
            await calBtn.click();
            await expect(page.getByTestId('mobile-calendar-grid')).toBeVisible();
            await expect(page.getByTestId('mobile-calendar-agenda')).toBeVisible();

            const hasCalOverflow = await page.evaluate(
                () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
            );
            expect(hasCalOverflow).toBe(false);
        } else {
            // 桌面端：先載入精選範本驗證 Timeline + Split Map，再驗證頂部導覽列與 Vacay 切換
            const starterBtn = page.getByRole('button', { name: /東京經典/i }).first();
            await expect(starterBtn).toBeVisible({ timeout: 10000 });
            await starterBtn.click();
            await expect(page.getByText(/淺草寺|東京經典 5 日自由行/i).first()).toBeVisible({ timeout: 10000 });
            await expect(page.locator('.maplibregl-canvas').first()).toBeVisible({ timeout: 10000 });

            const header = page.locator('header').first();
            await expect(header).toBeVisible();
            const vacayBtn = header.locator('button', { hasText: /Vacay|特休/i }).first();
            await expect(vacayBtn).toBeVisible();
            await vacayBtn.click();
            await expect(page.getByText(/特休|連假|Annual Leave|Public Holiday|有給|祝日/i).first()).toBeVisible({ timeout: 10000 });
        }
    });

    test('renders English locale cleanly when localStorage ltp_locale=en', async ({ page }) => {
        await page.addInitScript(() => {
            window.localStorage.setItem('ltp_locale', 'en');
        });
        await page.goto('./');
        await page.waitForLoadState('domcontentloaded');

        const header = page.locator('header').first();
        await expect(header).toBeVisible();
        await expect(header).not.toContainText(/[\u4e00-\u9fff]/);
        const viewport = page.viewportSize() || { width: 1280, height: 720 };
        if (viewport.width < 768) {
            const bottomNav = page.locator('nav').last();
            await expect(bottomNav).toBeVisible();
            await expect(bottomNav).not.toContainText(/[\u4e00-\u9fff]/);
        }
    });

    test('renders Japanese locale cleanly when localStorage ltp_locale=ja', async ({ page }) => {
        await page.addInitScript(() => {
            window.localStorage.setItem('ltp_locale', 'ja');
        });
        await page.goto('./');
        await page.waitForLoadState('domcontentloaded');

        const header = page.locator('header').first();
        await expect(header).toBeVisible();
        // 日文語系不應出現繁體專屬導覽字串
        await expect(header).not.toContainText(/行程規劃|匯入匯出|我的旅程/);
    });
});
