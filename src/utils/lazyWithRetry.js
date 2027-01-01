/**
 * lazyWithRetry.js
 * P2 防發版白屏：包裝 React.lazy，遇到暫時性網路抖動自動重試一次；
 * 若因新版本部署替換舊 chunk hash 導致 ChunkLoadError / Failed to fetch dynamically imported module，
 * 先解除舊版 Service Worker 並清除過期 Workbox/PWA 快取（保留離線票券包 ltp-offline-pack-v1），
 * 再以 cache-busting 導向重新載入最新版 index.html（15 秒內最多自動重整一次）。
 */

import { lazy } from 'react';
import { STORAGE_KEYS } from '../constants/storageKeys';

export const RELOAD_GUARD_KEY = STORAGE_KEYS.CHUNK_RELOAD_TS;
export const RELOAD_COOLDOWN_MS = 15_000;
export const PRESERVED_CACHE_NAMES = new Set(['ltp-offline-pack-v1', 'ltp-map-tiles-cache']);

export function isChunkLoadError(err) {
    const msg = String(err?.message || err || '');
    return /ChunkLoadError|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i.test(msg);
}

let recoveryInFlight = null;

/**
 * 清除過期 Service Worker 與非票券快取後重新載入最新版頁面。
 * 不會清除 IndexedDB、localStorage 或離線票券快取（ltp-offline-pack-v1）。
 * @param {{ force?: boolean }} [options]
 * @returns {Promise<boolean>} 是否已觸發重新載入
 */
export function recoverFromStaleChunkError({ force = false } = {}) {
    if (typeof window === 'undefined') return Promise.resolve(false);
    if (!force && typeof navigator !== 'undefined' && navigator.onLine === false) {
        return Promise.resolve(false);
    }
    if (recoveryInFlight) return recoveryInFlight;

    recoveryInFlight = (async () => {
        const now = Date.now();
        if (!force) {
            try {
                const lastTs = Number(window.sessionStorage?.getItem(RELOAD_GUARD_KEY) || 0);
                if (lastTs && now - lastTs <= RELOAD_COOLDOWN_MS) {
                    return false;
                }
            } catch {
                // ignore sessionStorage errors
            }
        }

        try {
            window.sessionStorage?.setItem(RELOAD_GUARD_KEY, String(now));
        } catch {
            // ignore sessionStorage errors
        }

        // 1. 解除舊版 Service Worker，避免 reload 繼續讀到舊版 precache index.html
        try {
            if (typeof navigator !== 'undefined' && navigator.serviceWorker?.getRegistrations) {
                const regs = await navigator.serviceWorker.getRegistrations();
                await Promise.allSettled(regs.map((reg) => reg.unregister()));
            }
        } catch {
            // ignore SW unregister errors
        }

        // 2. 清除 Workbox / PWA 舊靜態快取，但完整保留離線票券包
        try {
            if (typeof caches !== 'undefined' && caches?.keys) {
                const keys = await caches.keys();
                await Promise.allSettled(
                    keys
                        .filter((key) => !PRESERVED_CACHE_NAMES.has(key))
                        .map((key) => caches.delete(key))
                );
            }
        } catch {
            // ignore Cache Storage errors
        }

        // 3. 以 cache-busting query 強制向伺服器抓取最新 index.html
        try {
            const url = new URL(window.location.href);
            url.searchParams.set('_refresh', String(now));
            window.location.replace(url.toString());
        } catch {
            window.location.reload();
        }

        return true;
    })().finally(() => {
        recoveryInFlight = null;
    });

    return recoveryInFlight;
}

async function loadAndValidate(importer) {
    const mod = await importer();
    if (!mod || mod.default === undefined) {
        throw new Error('ChunkLoadError: Dynamic module resolved empty or missing default export');
    }
    return mod;
}

export function lazyWithRetry(importer) {
    return lazy(async () => {
        try {
            return await loadAndValidate(importer);
        } catch (firstErr) {
            // 單次短延遲重試（應對行動網路瞬斷）
            await new Promise((r) => setTimeout(r, 400));
            try {
                return await loadAndValidate(importer);
            } catch (secondErr) {
                if (typeof window !== 'undefined' && isChunkLoadError(secondErr)) {
                    const triggered = await recoverFromStaleChunkError();
                    if (triggered) {
                        return new Promise(() => {}); // 等待瀏覽器重新載入，避免拋出錯誤閃爍
                    }
                }
                throw secondErr || firstErr;
            }
        }
    });
}
