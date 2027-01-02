/**
 * teamAuthService.js
 * Light Trip Plan v4.0 多租戶團隊認證、邀請碼與行程成員 RBAC 前端服務
 * - 優先使用 First-Party HttpOnly Cookie (`credentials: 'include'`)
 * - 跨網域（如 localhost / GitHub Pages）自動回退使用 sessionStorage JWT Bearer
 * - 同時相容既有 Master Token / Sub-Key（供管理員產生邀請碼與指派成員）
 */

import { CONFIG } from '../../constants/config';
import { STORAGE_KEYS } from '../../constants/storageKeys';
import { getStoredApiSyncConfig } from '../api/ingestApiService';

const SESSION_JWT_KEY = STORAGE_KEYS.TEAM_SESSION_JWT;
const SESSION_USER_KEY = STORAGE_KEYS.TEAM_SESSION_USER;

export function resolveTeamApiBaseUrl(explicitUrl = '') {
    const stored = getStoredApiSyncConfig();
    const raw = (explicitUrl || stored.endpointUrl || CONFIG.flightProxyUrl || '').trim();
    return raw.replace(/\/+$/, '');
}

/**
 * 統一解析雲端同步認證上下文（全站 SSOT）：
 * - 若本機已配置 API Token（Master / Sub-Key），優先作為 apiToken 以保留擁有者對歷史行程之存取權
 * - 否則使用團隊帳號 JWT（跨網域）或 First-Party HttpOnly Cookie Session（同網域）
 */
export function resolveSyncAuthContext({ explicitEndpointUrl = '', overrideTeamUser = undefined } = {}) {
    const cfg = getStoredApiSyncConfig();
    const endpointUrl = resolveTeamApiBaseUrl(explicitEndpointUrl || cfg?.endpointUrl || '');
    const storedApiToken = String(cfg?.apiToken || '').trim();
    const teamJwt = getStoredTeamJwt().trim();
    const teamUser = overrideTeamUser !== undefined ? overrideTeamUser : getStoredTeamUser();
    const hasTeamSession = Boolean(teamUser || teamJwt);
    const apiToken = storedApiToken || (hasTeamSession ? teamJwt : '');
    const hasAuth = Boolean(apiToken || hasTeamSession);
    const authCacheKey = `${endpointUrl}|${storedApiToken ? `tok:${storedApiToken.slice(0, 6)}:${storedApiToken.length}` : 'notok'}|${teamUser?.id || teamUser?.email || (teamJwt ? 'jwt' : 'anon')}`;
    return {
        cfg,
        endpointUrl,
        storedApiToken,
        teamJwt,
        teamUser,
        hasTeamSession,
        apiToken,
        hasAuth,
        authCacheKey,
    };
}

export function getStoredTeamJwt() {
    try {
        if (typeof sessionStorage === 'undefined') return '';
        return sessionStorage.getItem(SESSION_JWT_KEY) || '';
    } catch {
        return '';
    }
}

export function getStoredTeamUser() {
    try {
        if (typeof sessionStorage === 'undefined') return null;
        const raw = sessionStorage.getItem(SESSION_USER_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch {
        return null;
    }
}

export function setStoredTeamSession({ accessToken = '', user = null } = {}) {
    try {
        if (typeof sessionStorage === 'undefined') return;
        if (accessToken) {
            sessionStorage.setItem(SESSION_JWT_KEY, accessToken);
        } else {
            sessionStorage.removeItem(SESSION_JWT_KEY);
        }
        if (user) {
            sessionStorage.setItem(SESSION_USER_KEY, JSON.stringify(user));
        } else {
            sessionStorage.removeItem(SESSION_USER_KEY);
        }
    } catch {
        // ignore storage errors
    }
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('treklite:team-auth-changed', { detail: { user } }));
    }
}

export function clearStoredTeamSession() {
    setStoredTeamSession({ accessToken: '', user: null });
}

function buildAuthHeaders({ adminToken = '', includeJson = false } = {}) {
    const headers = {};
    if (includeJson) headers['Content-Type'] = 'application/json';
    const token = (adminToken || getStoredTeamJwt() || '').trim();
    if (token) {
        headers.Authorization = `Bearer ${token}`;
    }
    return headers;
}

async function parseJsonSafe(res) {
    try {
        return await res.json();
    } catch {
        return {};
    }
}

let activeRefreshPromise = null;

/**
 * M1：單飛鎖靜默刷新 Access JWT（跨分頁 navigator.locks + 同分頁 Promise 複用，避免多分頁同時 401 觸發重放撤銷）
 */
export async function refreshTeamSession({ endpointUrl = '' } = {}) {
    const base = resolveTeamApiBaseUrl(endpointUrl);
    if (!base) return { ok: false };
    if (activeRefreshPromise) return activeRefreshPromise;

    const runRefresh = async () => {
        try {
            const res = await fetch(`${base}/api/v1/auth/refresh`, {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: '{}',
            });
            const data = await parseJsonSafe(res);
            if (!res.ok || !data?.success) {
                if (res.status === 401) clearStoredTeamSession();
                return { ok: false, status: res.status, replayDetected: Boolean(data?.replayDetected) };
            }
            setStoredTeamSession({ accessToken: data.accessToken || '', user: data.user || getStoredTeamUser() });
            return { ok: true, user: data.user || null, accessToken: data.accessToken || '' };
        } catch {
            return { ok: false };
        }
    };

    activeRefreshPromise = (async () => {
        if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
            return navigator.locks.request('ltp-auth-refresh', runRefresh);
        }
        return runRefresh();
    })().finally(() => {
        activeRefreshPromise = null;
    });

    return activeRefreshPromise;
}

/**
 * CR-02：共用 Team Session 401 自動單飛續簽重試封裝（解決 30 分鐘 Access JWT 過期後背景同步／API 中斷）
 * 若為手動 API Secret Token（非 Team JWT / Cookie）則不觸發續簽。
 */
export async function fetchWithTeamAuthRetry(url, init = {}, { endpointUrl = '', isManualApiToken = false } = {}) {
    const res = await fetch(url, init);
    if (res.status !== 401 || isManualApiToken) {
        return res;
    }
    const refreshed = await refreshTeamSession({ endpointUrl });
    if (!refreshed?.ok) {
        return res;
    }
    const nextHeaders = new Headers(init?.headers || {});
    if (refreshed.accessToken) {
        nextHeaders.set('Authorization', `Bearer ${refreshed.accessToken}`);
        if (nextHeaders.has('X-API-Key')) {
            nextHeaders.set('X-API-Key', refreshed.accessToken);
        }
    }
    return fetch(url, {
        ...init,
        headers: nextHeaders,
    });
}

/**
 * 查詢目前團隊登入狀態 (`GET /api/v1/auth/me`)
 */
export async function fetchTeamAuthMe({ endpointUrl = '', adminToken = '' } = {}) {
    const base = resolveTeamApiBaseUrl(endpointUrl);
    if (!base) return { authenticated: false, user: null, unconfigured: true };
    const res = await fetch(`${base}/api/v1/auth/me`, {
        method: 'GET',
        credentials: 'include',
        headers: buildAuthHeaders({ adminToken }),
    });
    const data = await parseJsonSafe(res);
    if (!res.ok) {
        return { authenticated: false, user: null, error: data.error || `HTTP ${res.status}` };
    }
    if (data.authenticated && data.user) {
        setStoredTeamSession({ accessToken: getStoredTeamJwt(), user: data.user });
        return {
            authenticated: true,
            user: data.user,
        };
    }
    // M1：30 分鐘 Access JWT 過期時，若仍有有效 30 天 Refresh Cookie，自動靜默續簽並維持登入狀態
    if (!adminToken) {
        const refreshed = await refreshTeamSession({ endpointUrl: base });
        if (refreshed?.ok && refreshed.user) {
            return {
                authenticated: true,
                user: refreshed.user,
                refreshed: true,
            };
        }
    }
    return {
        authenticated: false,
        user: null,
    };
}

/**
 * Google ID Token (RS256) 登入 (`POST /api/v1/auth/google`)
 */
export async function loginWithGoogleIdToken({ idToken, inviteCode = '', endpointUrl = '' }) {
    const base = resolveTeamApiBaseUrl(endpointUrl);
    if (!base) throw new Error('尚未設定 Worker API 端點網址');
    if (!idToken) throw new Error('缺少 Google 身分憑證 (ID Token)');

    const res = await fetch(`${base}/api/v1/auth/google`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            idToken,
            inviteCode: String(inviteCode || '').trim(),
        }),
    });
    const data = await parseJsonSafe(res);
    if (!res.ok) {
        throw new Error(data.error || `Google 登入失敗 (HTTP ${res.status})`);
    }
    setStoredTeamSession({ accessToken: data.accessToken || '', user: data.user || null });
    return data;
}

/**
 * 寄送 Email Magic Link (`POST /api/v1/auth/magic-link`)
 */
export async function requestEmailMagicLink({ email, inviteCode = '', turnstileToken = '', endpointUrl = '' }) {
    const base = resolveTeamApiBaseUrl(endpointUrl);
    if (!base) throw new Error('尚未設定 Worker API 端點網址');
    const normalizedEmail = String(email || '').trim().toLowerCase();
    if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
        throw new Error('請輸入有效的 Email 信箱');
    }

    const basePath = (import.meta?.env?.BASE_URL || '/').replace(/\/+$/, '');
    const redirectOrigin = typeof window !== 'undefined'
        ? `${window.location.origin}${basePath}`
        : 'https://trip.imcloud.dev';

    const res = await fetch(`${base}/api/v1/auth/magic-link`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            email: normalizedEmail,
            inviteCode: String(inviteCode || '').trim(),
            redirectOrigin,
            ...(turnstileToken ? { turnstileToken } : {}),
        }),
    });
    const data = await parseJsonSafe(res);
    if (!res.ok) {
        throw new Error(data.error || `寄送登入連結失敗 (HTTP ${res.status})`);
    }
    return data;
}

/**
 * 核銷 Email Magic Link (`POST /api/v1/auth/magic-link/verify`)
 */
export async function verifyEmailMagicLink({ token, inviteCode = '', displayName = '', endpointUrl = '' }) {
    const base = resolveTeamApiBaseUrl(endpointUrl);
    if (!base) throw new Error('尚未設定 Worker API 端點網址');
    const cleanToken = String(token || '').trim();
    if (!cleanToken) throw new Error('缺少登入連結 Token');

    const res = await fetch(`${base}/api/v1/auth/magic-link/verify`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            token: cleanToken,
            ...(inviteCode ? { inviteCode: String(inviteCode).trim() } : {}),
            ...(displayName ? { displayName: String(displayName).trim() } : {}),
        }),
    });
    const data = await parseJsonSafe(res);
    if (!res.ok) {
        throw new Error(data.error || `登入連結驗證失敗 (HTTP ${res.status})`);
    }
    setStoredTeamSession({ accessToken: data.accessToken || '', user: data.user || null });
    return data;
}

/**
 * 登出並清除 First-Party Cookie (`POST /api/v1/auth/logout`)
 */
export async function logoutTeamSession({ endpointUrl = '' } = {}) {
    const base = resolveTeamApiBaseUrl(endpointUrl);
    clearStoredTeamSession();
    if (!base) return { success: true };
    try {
        await fetch(`${base}/api/v1/auth/logout`, {
            method: 'POST',
            credentials: 'include',
        });
    } catch {
        // local session already cleared
    }
    return { success: true };
}

/**
 * Phase 3 GA 合規：自助永久刪除帳號與個人雲端資料（需二次確認 Email）
 */
export async function deleteTeamAccount({ confirmEmail, endpointUrl = '' }) {
    const base = resolveTeamApiBaseUrl(endpointUrl);
    if (!base) throw new Error('尚未設定 Worker API 端點網址');
    const res = await fetchWithTeamAuthRetry(`${base}/api/v1/auth/account`, {
        method: 'DELETE',
        credentials: 'include',
        headers: buildAuthHeaders({ includeJson: true }),
        body: JSON.stringify({ confirmEmail: String(confirmEmail || '').trim().toLowerCase() }),
    }, { endpointUrl: base, isManualApiToken: false });
    const data = await parseJsonSafe(res);
    if (!res.ok) throw new Error(data.error || `刪除帳號失敗 (HTTP ${res.status})`);
    clearStoredTeamSession();
    return data;
}

/**
 * 邀請碼管理（僅 Admin / Master Token）
 */
export async function listInviteCodes({ endpointUrl = '', adminToken = '' } = {}) {
    const base = resolveTeamApiBaseUrl(endpointUrl);
    if (!base) throw new Error('尚未設定 Worker API 端點網址');
    const res = await fetchWithTeamAuthRetry(`${base}/api/v1/invites`, {
        method: 'GET',
        credentials: 'include',
        headers: buildAuthHeaders({ adminToken }),
    }, { endpointUrl: base, isManualApiToken: Boolean(adminToken) });
    const data = await parseJsonSafe(res);
    if (!res.ok) throw new Error(data.error || `讀取邀請碼失敗 (HTTP ${res.status})`);
    return data.invites || [];
}

export async function createInviteCode({ code = '', maxUses = 10, expiresInDays = 30, endpointUrl = '', adminToken = '' } = {}) {
    const base = resolveTeamApiBaseUrl(endpointUrl);
    if (!base) throw new Error('尚未設定 Worker API 端點網址');
    const res = await fetchWithTeamAuthRetry(`${base}/api/v1/invites`, {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders({ adminToken, includeJson: true }),
        body: JSON.stringify({
            ...(code.trim() ? { code: code.trim() } : {}),
            maxUses: Number(maxUses) || 10,
            ...(expiresInDays ? { expiresInDays: Number(expiresInDays) } : {}),
        }),
    }, { endpointUrl: base, isManualApiToken: Boolean(adminToken) });
    const data = await parseJsonSafe(res);
    if (!res.ok) throw new Error(data.error || `建立邀請碼失敗 (HTTP ${res.status})`);
    return data.invite;
}

export async function revokeInviteCode({ code, endpointUrl = '', adminToken = '' }) {
    const base = resolveTeamApiBaseUrl(endpointUrl);
    if (!base) throw new Error('尚未設定 Worker API 端點網址');
    const res = await fetchWithTeamAuthRetry(`${base}/api/v1/invites/${encodeURIComponent(code)}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: buildAuthHeaders({ adminToken }),
    }, { endpointUrl: base, isManualApiToken: Boolean(adminToken) });
    const data = await parseJsonSafe(res);
    if (!res.ok) throw new Error(data.error || `撤銷邀請碼失敗 (HTTP ${res.status})`);
    return data;
}

/**
 * 行程成員 RBAC 管理 (`/api/v1/trips/:channel/members`)
 */
export async function listTripMembers({ channel, endpointUrl = '', adminToken = '' }) {
    const base = resolveTeamApiBaseUrl(endpointUrl);
    if (!base) throw new Error('尚未設定 Worker API 端點網址');
    const safeChannel = encodeURIComponent(String(channel || 'default').trim());
    const res = await fetchWithTeamAuthRetry(`${base}/api/v1/trips/${safeChannel}/members`, {
        method: 'GET',
        credentials: 'include',
        headers: buildAuthHeaders({ adminToken }),
    }, { endpointUrl: base, isManualApiToken: Boolean(adminToken) });
    const data = await parseJsonSafe(res);
    if (!res.ok) throw new Error(data.error || `讀取成員名單失敗 (HTTP ${res.status})`);
    return data.members || [];
}

export async function upsertTripMember({ channel, email, role = 'editor', endpointUrl = '', adminToken = '' }) {
    const base = resolveTeamApiBaseUrl(endpointUrl);
    if (!base) throw new Error('尚未設定 Worker API 端點網址');
    const safeChannel = encodeURIComponent(String(channel || 'default').trim());
    const res = await fetchWithTeamAuthRetry(`${base}/api/v1/trips/${safeChannel}/members`, {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders({ adminToken, includeJson: true }),
        body: JSON.stringify({
            email: String(email || '').trim().toLowerCase(),
            role,
        }),
    }, { endpointUrl: base, isManualApiToken: Boolean(adminToken) });
    const data = await parseJsonSafe(res);
    if (!res.ok) throw new Error(data.error || `設定成員權限失敗 (HTTP ${res.status})`);
    return data.member;
}

export async function removeTripMember({ channel, email, endpointUrl = '', adminToken = '' }) {
    const base = resolveTeamApiBaseUrl(endpointUrl);
    if (!base) throw new Error('尚未設定 Worker API 端點網址');
    const safeChannel = encodeURIComponent(String(channel || 'default').trim());
    const res = await fetchWithTeamAuthRetry(`${base}/api/v1/trips/${safeChannel}/members`, {
        method: 'DELETE',
        credentials: 'include',
        headers: buildAuthHeaders({ adminToken, includeJson: true }),
        body: JSON.stringify({ email: String(email || '').trim().toLowerCase() }),
    }, { endpointUrl: base, isManualApiToken: Boolean(adminToken) });
    const data = await parseJsonSafe(res);
    if (!res.ok) throw new Error(data.error || `移除成員失敗 (HTTP ${res.status})`);
    return data;
}

/**
 * 組合一鍵邀請連結 (?invite=CODE&ch=CHANNEL)
 */
export function buildInviteLinkUrl(code, channel = '') {
    if (typeof window === 'undefined') return '';
    const params = new URLSearchParams();
    params.set('invite', String(code || '').trim());
    const ch = String(channel || '').trim();
    if (ch) params.set('ch', ch);
    return `${window.location.origin}${window.location.pathname}?${params.toString()}`;
}

/**
 * 行程擁有者 / 管理員一鍵產生「綁定此行程」的邀請連結碼 (`POST /api/v1/trips/:channel/invite-link`)
 */
export async function createTripInviteLink({
    channel,
    role = 'editor',
    maxUses = 10,
    expiresInDays = 7,
    endpointUrl = '',
    adminToken = '',
}) {
    const base = resolveTeamApiBaseUrl(endpointUrl);
    if (!base) throw new Error('尚未設定 Worker API 端點網址');
    const safeChannel = encodeURIComponent(String(channel || 'default').trim());
    const res = await fetchWithTeamAuthRetry(`${base}/api/v1/trips/${safeChannel}/invite-link`, {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders({ adminToken, includeJson: true }),
        body: JSON.stringify({
            role: role === 'viewer' ? 'viewer' : 'editor',
            maxUses: Number(maxUses) || 10,
            expiresInDays: Number(expiresInDays) || 7,
        }),
    }, { endpointUrl: base, isManualApiToken: Boolean(adminToken) });
    const data = await parseJsonSafe(res);
    if (!res.ok) throw new Error(data.error || `建立協作邀請連結失敗 (HTTP ${res.status})`);
    return data.invite;
}

/**
 * 已登入成員透過邀請碼自動加入綁定行程 (`POST /api/v1/invites/accept`)
 */
export async function acceptTripInvite({ inviteCode, endpointUrl = '' }) {
    const base = resolveTeamApiBaseUrl(endpointUrl);
    if (!base) throw new Error('尚未設定 Worker API 端點網址');
    const res = await fetchWithTeamAuthRetry(`${base}/api/v1/invites/accept`, {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders({ includeJson: true }),
        body: JSON.stringify({ inviteCode: String(inviteCode || '').trim() }),
    }, { endpointUrl: base });
    const data = await parseJsonSafe(res);
    if (!res.ok) {
        const err = new Error(data.error || `加入行程失敗 (HTTP ${res.status})`);
        err.status = res.status;
        throw err;
    }
    return data;
}
