/**
 * useGoogleAuth.js ── Google OAuth 認證 Hook
 *
 * 封裝所有與 Google 登入/登出相關的邏輯：
 *   - 跨分頁持久化儲存於 localStorage（關閉/另開分頁不會立即登出）
 *   - login()：觸發 OAuth 彈窗
 *   - logout()：清除 token（同步清除 localStorage / sessionStorage）
 *   - trySilentRefresh()：按需靜默更新 token（Promise<boolean>）
 *   - getLatestAccessToken()：透過 ref 同步讀取最新 token（避免 refresh 後閉包拿到舊值）
 *   - 不再於背景 interval 強制登出，僅於使用者實際操作且 token 過期時按需續登
 */
import { useRef, useEffect, useState, useCallback } from 'react';
import { toast } from 'sonner';
import { useGoogleLogin, googleLogout } from '@react-oauth/google';
import { logger } from '../utils/logger';
import { TIMING } from '../constants/timing';
import { STORAGE_KEYS } from '../constants/storageKeys';

const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/tasks';

function readPersistedToken(key) {
    if (typeof window === 'undefined') return null;
    try {
        const fromLocal = window.localStorage?.getItem(key);
        if (fromLocal) {
            return JSON.parse(fromLocal);
        }
        // 相容先前存於 sessionStorage 的 Token，自動遷移回 localStorage 讓跨分頁保持登入
        const fromSession = window.sessionStorage?.getItem(key);
        if (fromSession) {
            window.localStorage?.setItem(key, fromSession);
            window.sessionStorage?.removeItem(key);
            return JSON.parse(fromSession);
        }
        return null;
    } catch {
        return null;
    }
}

function extractTokenValue(state) {
    if (!state) return null;
    return typeof state === 'string' ? state : state?.token || null;
}

export function useGoogleAuth() {
    const [accessTokenState, setAccessTokenStateRaw] = useState(() =>
        readPersistedToken(STORAGE_KEYS.GOOGLE_ACCESS_TOKEN)
    );
    const latestTokenRef = useRef(extractTokenValue(accessTokenState));

    const setAccessTokenState = useCallback((value) => {
        setAccessTokenStateRaw((prev) => {
            const next = typeof value === 'function' ? value(prev) : value;
            latestTokenRef.current = extractTokenValue(next);
            if (typeof window !== 'undefined') {
                if (next === null || next === undefined) {
                    window.localStorage?.removeItem(STORAGE_KEYS.GOOGLE_ACCESS_TOKEN);
                    window.sessionStorage?.removeItem(STORAGE_KEYS.GOOGLE_ACCESS_TOKEN);
                } else {
                    window.localStorage?.setItem(STORAGE_KEYS.GOOGLE_ACCESS_TOKEN, JSON.stringify(next));
                    window.sessionStorage?.removeItem(STORAGE_KEYS.GOOGLE_ACCESS_TOKEN);
                }
            }
            return next;
        });
    }, []);

    // 多分頁同步 Google 登入／登出狀態
    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        const onStorage = (e) => {
            if (e.key !== STORAGE_KEYS.GOOGLE_ACCESS_TOKEN) return;
            try {
                const next = e.newValue ? JSON.parse(e.newValue) : null;
                latestTokenRef.current = extractTokenValue(next);
                setAccessTokenStateRaw(next);
            } catch {
                latestTokenRef.current = null;
                setAccessTokenStateRaw(null);
            }
        };
        window.addEventListener('storage', onStorage);
        return () => window.removeEventListener('storage', onStorage);
    }, []);

    // 舊版存純 string，新版存 { token, expiresAt }
    const accessToken = extractTokenValue(accessTokenState);
    const accessTokenExpiresAt = typeof accessTokenState === 'object'
        ? accessTokenState?.expiresAt || null
        : null;

    // 用 ref 儲存 silentRefresh 的 resolve callback，避免閉包問題
    const refreshResolverRef = useRef(null);
    const lastSilentRefreshFailRef = useRef(0);

    const parseTokenResponse = useCallback((codeResponse) => {
        const expiresAt = Date.now() + Number(codeResponse.expires_in || TIMING.AUTH_DEFAULT_EXPIRES_IN_S) * 1000;
        const nextState = { token: codeResponse.access_token, expiresAt };
        latestTokenRef.current = codeResponse.access_token || null;
        setAccessTokenState(nextState);
    }, [setAccessTokenState]);

    // ── silentLogin：按需靜默更新（不彈窗，best-effort）────────────────────
    const refreshTimeoutRef = useRef(null);
    const clearRefreshTimer = useCallback(() => {
        if (refreshTimeoutRef.current) {
            clearTimeout(refreshTimeoutRef.current);
            refreshTimeoutRef.current = null;
        }
    }, []);
    useEffect(() => clearRefreshTimer, [clearRefreshTimer]);

    const silentLoginRaw = useGoogleLogin({
        prompt: 'none',
        scope: GOOGLE_SCOPE,
        onSuccess: (codeResponse) => {
            clearRefreshTimer();
            parseTokenResponse(codeResponse);
            refreshResolverRef.current?.(true);
            refreshResolverRef.current = null;
        },
        onError: (error) => {
            clearRefreshTimer();
            lastSilentRefreshFailRef.current = Date.now();
            logger.warn('Silent refresh failed:', error);
            refreshResolverRef.current?.(false);
            refreshResolverRef.current = null;
        },
    });

    // ── login：主動登入（彈窗，支援選擇性傳入 { hint } 預選 Google 帳號）────
    const loginRaw = useGoogleLogin({
        scope: GOOGLE_SCOPE,
        onSuccess: (codeResponse) => {
            parseTokenResponse(codeResponse);
            toast.success('Google Drive & 日曆已連結！');
        },
        onError: (error) => {
            logger.error('Login Failed:', error);
            if (error?.error === 'popup_closed_by_user') {
                toast.error('您已取消 Google 雲端授權', { duration: 4000 });
            } else {
                toast.error('Google 雲端授權失敗', {
                    description: `錯誤訊息: ${error?.error_description || error?.error || '未知錯誤'}。請確認 Client ID 與已授權的 JavaScript 來源。`,
                    duration: 8000,
                });
            }
        },
    });

    const login = useCallback((overrideConfig) => {
        if (overrideConfig && typeof overrideConfig === 'object' && !('nativeEvent' in overrideConfig)) {
            loginRaw(overrideConfig);
        } else {
            loginRaw();
        }
    }, [loginRaw]);

    const silentLogin = useCallback((overrideConfig) => {
        if (overrideConfig && typeof overrideConfig === 'object') {
            silentLoginRaw(overrideConfig);
        } else {
            silentLoginRaw();
        }
    }, [silentLoginRaw]);

    // ── logout ────────────────────────────────────────────────────────────
    const logout = useCallback(() => {
        googleLogout();
        setAccessTokenState(null);
    }, [setAccessTokenState]);

    const getLatestAccessToken = useCallback(() => latestTokenRef.current, []);

    /**
     * isTokenExpired：檢查目前 token 是否已過期。
     * 回傳 true 表示 token 不可用，應先 refresh 再操作。
     */
    const isTokenExpired = useCallback(() => {
        if (!latestTokenRef.current) return true;
        if (!accessTokenExpiresAt || isNaN(accessTokenExpiresAt)) return false;
        return Date.now() >= accessTokenExpiresAt;
    }, [accessTokenExpiresAt]);

    /**
     * trySilentRefresh：嘗試靜默更新，回傳 Promise<boolean>。
     * 超過 8 秒視為失敗，避免永久 hang。
     */
    const trySilentRefresh = useCallback(() => {
        if (refreshResolverRef.current) {
            return Promise.resolve(false);
        }

        const now = Date.now();
        if (now - lastSilentRefreshFailRef.current < 60000) {
            logger.info('Silent refresh in cooldown, skipping...');
            return Promise.resolve(false);
        }

        return new Promise((resolve) => {
            refreshResolverRef.current = resolve;

            try {
                silentLogin();
            } catch (e) {
                logger.error('Silent login trigger failed:', e);
                lastSilentRefreshFailRef.current = Date.now();
                refreshResolverRef.current(false);
                refreshResolverRef.current = null;
                return;
            }

            clearRefreshTimer();
            refreshTimeoutRef.current = setTimeout(() => {
                refreshTimeoutRef.current = null;
                if (refreshResolverRef.current) {
                    lastSilentRefreshFailRef.current = Date.now();
                    refreshResolverRef.current(false);
                    refreshResolverRef.current = null;
                    logger.warn('Google Token silent refresh timeout');
                }
            }, TIMING.SILENT_REFRESH_TIMEOUT_MS);
        });
    }, [silentLogin, clearRefreshTimer]);

    return {
        accessToken,
        accessTokenState,
        getLatestAccessToken,
        login,
        logout,
        isTokenExpired,
        trySilentRefresh,
    };
}
