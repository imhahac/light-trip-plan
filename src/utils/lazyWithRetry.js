/**
 * lazyWithRetry.js
 * P2 防發版白屏：包裝 React.lazy，遇到暫時性網路抖動自動重試一次；
 * 若因新版本部署替換舊 chunk hash 導致 ChunkLoadError，15 秒內最多安全重整一次載入最新版。
 */

import { lazy } from 'react';

const RELOAD_GUARD_KEY = 'ltp_chunk_reload_ts';
const RELOAD_COOLDOWN_MS = 15_000;

function isChunkLoadError(err) {
    const msg = String(err?.message || err || '');
    return /ChunkLoadError|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(msg);
}

export function lazyWithRetry(importer) {
    return lazy(async () => {
        try {
            return await importer();
        } catch (firstErr) {
            // 單次短延遲重試（應對行動網路瞬斷）
            await new Promise((r) => setTimeout(r, 400));
            try {
                return await importer();
            } catch (secondErr) {
                if (typeof window !== 'undefined' && isChunkLoadError(secondErr)) {
                    try {
                        const lastTs = Number(window.sessionStorage?.getItem(RELOAD_GUARD_KEY) || 0);
                        const now = Date.now();
                        if (!lastTs || now - lastTs > RELOAD_COOLDOWN_MS) {
                            window.sessionStorage?.setItem(RELOAD_GUARD_KEY, String(now));
                            window.location.reload();
                            return new Promise(() => {}); // 等待瀏覽器重新載入，避免拋出錯誤閃爍
                        }
                    } catch {
                        // ignore sessionStorage errors
                    }
                }
                throw secondErr || firstErr;
            }
        }
    });
}
