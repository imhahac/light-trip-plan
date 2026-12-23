import { useState, useCallback, useEffect, useRef } from "react";
import { logger } from '../utils/logger';

const LS_SYNC_EVENT = 'treklite:ls-sync';

/**
 * useLocalStorage ── 帶持久化與同分頁跨元件即時同步的 useState
 *
 * 修正：
 *  - setValue(null) 現在會從 localStorage **移除**該 key，
 *    確保下次初始化能正確回傳 initialValue（不再出現 storedValue 為 null
 *    但 initialValue 為 [] 的不一致狀態）。
 *  - 初始化時，null / undefined 皆 fallback 到 initialValue。
 *  - 透過 queueMicrotask 派發同分頁 treklite:ls-sync 事件，避免 React 18/19
 *    自動批次更新時在 updater 執行前就讀到 undefined。
 */
export function useLocalStorage(key, initialValue) {
    const initialRef = useRef(initialValue);
    initialRef.current = initialValue;
    const instanceIdRef = useRef(Symbol('ls'));
    const mountedRef = useRef(true);

    const [storedValue, setStoredValue] = useState(() => {
        if (typeof window === "undefined") {
            return initialValue;
        }
        try {
            const item = window.localStorage.getItem(key);
            if (item === null || item === undefined) return initialValue;
            const parsed = JSON.parse(item);
            return (parsed === null || parsed === undefined) ? initialValue : parsed;
        } catch (error) {
            logger.warn(`Error reading localStorage key "${key}":`, error);
            return initialValue;
        }
    });
    const currentRef = useRef(storedValue);
    currentRef.current = storedValue;

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    useEffect(() => {
        if (typeof window === "undefined") return undefined;
        const onSync = (e) => {
            if (e?.detail?.key !== key) return;
            if (e?.detail?.sourceId === instanceIdRef.current) return;
            const next = e.detail.value;
            const resolved = (next === null || next === undefined) ? initialRef.current : next;
            if (Object.is(currentRef.current, resolved)) return;
            try {
                if (JSON.stringify(currentRef.current) === JSON.stringify(resolved)) return;
            } catch {
                // ignore non-serializable comparison fallback
            }
            setStoredValue(resolved);
        };
        window.addEventListener(LS_SYNC_EVENT, onSync);
        return () => window.removeEventListener(LS_SYNC_EVENT, onSync);
    }, [key]);

    const setValue = useCallback((value) => {
        try {
            setStoredValue((prevStoredValue) => {
                const valueToStore = value instanceof Function ? value(prevStoredValue) : value;

                if (typeof window !== "undefined") {
                    if (valueToStore === null || valueToStore === undefined) {
                        window.localStorage.removeItem(key);
                    } else {
                        window.localStorage.setItem(key, JSON.stringify(valueToStore));
                    }
                    const sourceId = instanceIdRef.current;
                    queueMicrotask(() => {
                        if (!mountedRef.current) return;
                        window.dispatchEvent(new CustomEvent(LS_SYNC_EVENT, {
                            detail: { key, value: valueToStore, sourceId },
                        }));
                    });
                }

                currentRef.current = valueToStore;
                return valueToStore;
            });
        } catch (error) {
            logger.warn(`Error setting localStorage key "${key}":`, error);
        }
    }, [key]);

    return [storedValue, setValue];
}
