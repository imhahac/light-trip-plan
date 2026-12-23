import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
    testDir: './e2e',
    timeout: 30_000,
    retries: process.env.CI ? 1 : 0,
    reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
    use: {
        baseURL: 'http://127.0.0.1:4173/light-trip-plan/',
        trace: 'on-first-retry',
        screenshot: 'only-on-failure',
        video: 'retain-on-failure',
    },
    projects: [
        {
            name: 'chromium-desktop',
            use: { ...devices['Desktop Chrome'] },
        },
        {
            name: 'chromium-mobile-390',
            use: {
                ...devices['Pixel 7'],
                viewport: { width: 390, height: 844 },
            },
        },
        {
            name: 'chromium-mobile-pixel',
            use: {
                ...devices['Pixel 7'],
                viewport: { width: 412, height: 915 },
            },
        },
        {
            name: 'webkit-iphone',
            use: { ...devices['iPhone 14'] },
        },
    ],
    webServer: {
        command: 'npm run preview -- --host 127.0.0.1 --port 4173',
        url: 'http://127.0.0.1:4173/light-trip-plan/',
        reuseExistingServer: !process.env.CI,
        timeout: 60_000,
    },
});
