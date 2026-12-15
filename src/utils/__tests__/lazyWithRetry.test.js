import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    isChunkLoadError,
    recoverFromStaleChunkError,
    RELOAD_GUARD_KEY,
} from '../lazyWithRetry.js';

describe('lazyWithRetry stale chunk recovery', () => {
    const originalLocation = window.location;
    const originalCaches = globalThis.caches;
    const originalServiceWorker = navigator.serviceWorker;

    let replaceMock;
    let reloadMock;
    let unregisterMock;
    let deleteCacheMock;

    beforeEach(() => {
        window.sessionStorage.clear();
        replaceMock = vi.fn();
        reloadMock = vi.fn();
        unregisterMock = vi.fn().mockResolvedValue(true);
        deleteCacheMock = vi.fn().mockResolvedValue(true);

        Object.defineProperty(window, 'location', {
            configurable: true,
            value: {
                href: 'https://trip.imcloud.dev/?trip=tokyo-2026#day-2',
                replace: replaceMock,
                reload: reloadMock,
            },
        });

        Object.defineProperty(navigator, 'serviceWorker', {
            configurable: true,
            value: {
                getRegistrations: vi.fn().mockResolvedValue([
                    { unregister: unregisterMock },
                ]),
            },
        });

        Object.defineProperty(globalThis, 'caches', {
            configurable: true,
            value: {
                keys: vi.fn().mockResolvedValue([
                    'workbox-precache-v2-https://trip.imcloud.dev/',
                    'ltp-offline-pack-v1',
                    'runtime-assets-v1',
                ]),
                delete: deleteCacheMock,
            },
        });
    });

    afterEach(() => {
        Object.defineProperty(window, 'location', {
            configurable: true,
            value: originalLocation,
        });
        Object.defineProperty(navigator, 'serviceWorker', {
            configurable: true,
            value: originalServiceWorker,
        });
        Object.defineProperty(globalThis, 'caches', {
            configurable: true,
            value: originalCaches,
        });
        vi.restoreAllMocks();
    });

    it('detects Vite / browser dynamic import & chunk load errors accurately', () => {
        expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://trip.imcloud.dev/assets/SplitPlannerView-Wp_GoGL5.js'))).toBe(true);
        expect(isChunkLoadError(new Error('ChunkLoadError: Loading chunk 12 failed'))).toBe(true);
        expect(isChunkLoadError(new Error('Importing a module script failed.'))).toBe(true);
        expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/foo.css'))).toBe(true);
        expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
    });

    it('unregisters stale SWs, clears non-ticket caches, preserves ltp-offline-pack-v1, and replaces URL with _refresh', async () => {
        const triggered = await recoverFromStaleChunkError();

        expect(triggered).toBe(true);
        expect(unregisterMock).toHaveBeenCalledTimes(1);
        expect(deleteCacheMock).toHaveBeenCalledWith('workbox-precache-v2-https://trip.imcloud.dev/');
        expect(deleteCacheMock).toHaveBeenCalledWith('runtime-assets-v1');
        expect(deleteCacheMock).not.toHaveBeenCalledWith('ltp-offline-pack-v1');
        expect(replaceMock).toHaveBeenCalledTimes(1);

        const replacedUrl = new URL(replaceMock.mock.calls[0][0]);
        expect(replacedUrl.searchParams.get('trip')).toBe('tokyo-2026');
        expect(replacedUrl.searchParams.get('_refresh')).toBeTruthy();
        expect(replacedUrl.hash).toBe('#day-2');
    });

    it('respects 15s cooldown unless force is true', async () => {
        window.sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));

        const skipped = await recoverFromStaleChunkError();
        expect(skipped).toBe(false);
        expect(unregisterMock).not.toHaveBeenCalled();
        expect(replaceMock).not.toHaveBeenCalled();

        const forced = await recoverFromStaleChunkError({ force: true });
        expect(forced).toBe(true);
        expect(unregisterMock).toHaveBeenCalledTimes(1);
        expect(replaceMock).toHaveBeenCalledTimes(1);
    });
});
