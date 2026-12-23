import { defineConfig, devices } from '@playwright/test';

const E2E_PORT = process.env.E2E_PORT || '4173';
const BASE_URL = `http://127.0.0.1:${E2E_PORT}/light-trip-plan/`;

const chromiumLaunchOptions = {
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
};

export default defineConfig({
    testDir: './e2e',
    timeout: 30_000,
    globalTimeout: process.env.CI ? 5 * 60 * 1000 : undefined,
    workers: process.env.CI ? 2 : undefined,
    retries: process.env.CI ? 1 : 0,
    reporter: process.env.CI ? [['github'], ['list'], ['html', { open: 'never' }]] : 'list',
    use: {
        baseURL: BASE_URL,
        trace: 'on-first-retry',
        screenshot: 'only-on-failure',
        video: 'retain-on-failure',
    },
    projects: [
        {
            name: 'chromium-desktop',
            use: {
                ...devices['Desktop Chrome'],
                launchOptions: chromiumLaunchOptions,
            },
        },
        {
            name: 'chromium-mobile-390',
            use: {
                ...devices['Pixel 7'],
                viewport: { width: 390, height: 844 },
                launchOptions: chromiumLaunchOptions,
            },
        },
        {
            name: 'chromium-mobile-pixel',
            use: {
                ...devices['Pixel 7'],
                viewport: { width: 412, height: 915 },
                launchOptions: chromiumLaunchOptions,
            },
        },
        {
            name: 'webkit-iphone',
            use: { ...devices['iPhone 14'] },
        },
    ],
    webServer: {
        command: `./node_modules/.bin/vite preview --host 127.0.0.1 --port ${E2E_PORT} --strictPort`,
        url: BASE_URL,
        reuseExistingServer: !process.env.CI,
        timeout: 60_000,
        stdout: 'pipe',
        stderr: 'pipe',
    },
});
