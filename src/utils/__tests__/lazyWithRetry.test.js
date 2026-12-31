import React, { Suspense } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import {
    isChunkLoadError,
    lazyWithRetry,
    recoverFromStaleChunkError,
    RELOAD_GUARD_KEY,
} from '../lazyWithRetry.js';
import { SectionErrorBoundary } from '../../ErrorBoundary.jsx';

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

    it('shares a single in-flight recovery across concurrent chunk failures', async () => {
        const [first, second] = await Promise.all([
            recoverFromStaleChunkError(),
            recoverFromStaleChunkError(),
        ]);

        expect(first).toBe(true);
        expect(second).toBe(true);
        expect(unregisterMock).toHaveBeenCalledTimes(1);
        expect(replaceMock).toHaveBeenCalledTimes(1);
    });

    it('retries when dynamic importer resolves undefined and recovers as ChunkLoadError if still empty', async () => {
        const Dummy = () => React.createElement('div', null, 'loaded-ok');
        const flakyImporter = vi.fn()
            .mockResolvedValueOnce(undefined)
            .mockResolvedValueOnce({ default: Dummy });

        const LazyFlaky = lazyWithRetry(flakyImporter);
        const { getByText } = render(
            React.createElement(
                Suspense,
                { fallback: React.createElement('div', null, 'loading') },
                React.createElement(LazyFlaky)
            )
        );
        await waitFor(() => expect(getByText('loaded-ok')).toBeTruthy(), { timeout: 2000 });
        expect(flakyImporter).toHaveBeenCalledTimes(2);

        // Always undefined during cooldown -> throws ChunkLoadError (never reading 'default')
        const consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        window.sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
        const emptyImporter = vi.fn().mockResolvedValue(undefined);
        const LazyEmpty = lazyWithRetry(emptyImporter);
        let caught = null;
        class CatchBoundary extends React.Component {
            constructor(props) {
                super(props);
                this.state = { err: null };
            }
            static getDerivedStateFromError(err) {
                return { err };
            }
            render() {
                if (this.state.err) {
                    caught = this.state.err;
                    return React.createElement('div', null, 'caught');
                }
                return this.props.children;
            }
        }
        render(
            React.createElement(
                CatchBoundary,
                null,
                React.createElement(
                    Suspense,
                    { fallback: React.createElement('div', null, 'loading') },
                    React.createElement(LazyEmpty)
                )
            )
        );
        await waitFor(() => expect(caught).not.toBeNull(), { timeout: 2000 });
        consoleErrSpy.mockRestore();
        expect(emptyImporter).toHaveBeenCalledTimes(2);
        expect(isChunkLoadError(caught)).toBe(true);
    });

    it('skips automatic cache clear & reload when navigator.onLine is false', async () => {
        const origOnLine = navigator.onLine;
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
        try {
            const triggered = await recoverFromStaleChunkError({ force: false });
            expect(triggered).toBe(false);
            expect(unregisterMock).not.toHaveBeenCalled();
            expect(replaceMock).not.toHaveBeenCalled();
        } finally {
            Object.defineProperty(navigator, 'onLine', { configurable: true, value: origOnLine });
        }
    });

    it('SectionErrorBoundary shows stale-chunk recovery button for dynamic import errors', () => {
        const consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const Boom = () => {
            throw new TypeError('Failed to fetch dynamically imported module: https://trip.imcloud.dev/assets/JourneyView-Cd0tnp9X.js');
        };
        const { getByText, getByRole } = render(
            React.createElement(SectionErrorBoundary, { label: 'Journey' }, React.createElement(Boom))
        );
        consoleErrSpy.mockRestore();
        expect(getByText(/偵測到新版本已上線/)).toBeTruthy();
        expect(getByRole('button', { name: /清除舊版快取並載入最新版/ })).toBeTruthy();
    });
});
