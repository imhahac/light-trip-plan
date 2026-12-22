/**
 * useGoogleSync.js ── Google Drive & Calendar 同步 Hook
 *
 * 封裝所有雲端同步操作，依賴外部傳入的認證資訊。
 *
 * @param {Object} params
 * @param {string|null} params.accessToken        - 目前的 Google access token
 * @param {any}         params.accessTokenState   - 原始 token state（含 expiresAt）
 * @param {Function}    params.trySilentRefresh   - 嘗試靜默更新 token，回傳 Promise<boolean>
 * @param {Function}    params.logout             - 登出函式
 * @param {Array}       params.tickets            - 機票資料陣列
 * @param {Object}      params.tripLabels         - 行程標籤 map
 * @param {Function}    params.setTickets         - 更新 tickets 的 setter
 * @param {Function}    params.setTripLabels      - 更新 tripLabels 的 setter
 * @param {Object}      params.tripBudgets        - 行程預算 map
 * @param {Function}    params.setTripBudgets     - 更新 tripBudgets 的 setter
 * @param {Array}       params.hotels             - 食店住宿資料（已裝飾）
 * @param {Array}       params.rawHotels          - 食店住宿原始資料（不含衍生欄位）
 * @param {Function}    params.setHotels          - 更新 hotels 的 setter
 * @param {Function}    params.updateHotelCalendarIds - 回寫日曆事件 ID
 *
 * export：{ isSyncing, handleSyncToDrive, handleLoadFromDrive, handleSyncToCalendar }
 */
import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
    syncToDrive,
    loadFromDrive,
    syncToCalendar,
    syncTodosToGoogleTasks,
    loadGoogleSyncHistory,
    appendGoogleSyncHistory,
} from '../utils/googleSync';
import { createRefreshTokenManager, runSyncActionSafely } from '../utils/googleSync/guard';
import { tripRepo, todoRepo, restoreAllIndexedDBData } from '../services/db';

export function useGoogleSync({
    accessToken,
    accessTokenState,
    getLatestAccessToken,
    trySilentRefresh,
    isTokenExpired,
    login,
    logout,
    tickets,
    tripLabels,
    setTickets,
    setTripLabels,
    tripBudgets,
    setTripBudgets,
    hotels = [],
    rawHotels = [],
    activities = [],
    segments = [],
    setHotels,
    setActivities,
    updateHotelCalendarIds,
    updateActivityCalendarId,
    tripOverrides,
    setTripOverrides,
}) {
    const [isSyncing, setIsSyncing] = useState(false);
    const [syncHistory, setSyncHistory] = useState(() => loadGoogleSyncHistory());
    const syncInFlightRef = useRef(false);
    const refreshTokenOnce = useMemo(
        () => createRefreshTokenManager(async () => trySilentRefresh()),
        [trySilentRefresh]
    );

    // 取得當前最新 token（優先讀取 ref 最新值，避免 silentRefresh 後閉包讀到過期舊值）
    const getCurrentToken = () =>
        getLatestAccessToken?.() ||
        (typeof accessTokenState === 'string'
            ? accessTokenState
            : accessTokenState?.token || accessToken);

    const notifyExpiredAndPromptRelogin = (toastId) => {
        toast.error('Google 授權已過期（1 小時效期）', {
            id: toastId,
            description: '點擊右側按鈕即可一鍵續登 Google；日常行程同步建議使用 Cloudflare Worker 頻道免重複登入。',
            duration: 8000,
            ...(login ? { action: { label: '立即重新登入', onClick: () => login() } } : {}),
        });
        logout();
    };

    // ── 高階函式：封裝 Token 檢查、防重入鎖與 Refresh 重試邏輯 ──────────
    const withAuthGuard = async (actionFn, loadMsg) => {
        if (syncInFlightRef.current) {
            toast.info('正在進行 Google 同步，請稍候完成…');
            return null;
        }
        if (!getCurrentToken()) {
            toast.error('請先登入 Google', {
                ...(login ? { action: { label: '立即登入', onClick: () => login() } } : {}),
            });
            return null;
        }

        if (isTokenExpired?.()) {
            const ok = await refreshTokenOnce();
            if (!ok) {
                notifyExpiredAndPromptRelogin();
                return null;
            }
        }

        syncInFlightRef.current = true;
        setIsSyncing(true);
        const toastId = toast.loading(loadMsg);
        let res;
        try {
            res = await runSyncActionSafely(actionFn, getCurrentToken());

            if (!res.success && res.expired) {
                const ok = await refreshTokenOnce();
                if (ok) {
                    res = await runSyncActionSafely(actionFn, getCurrentToken());
                } else {
                    notifyExpiredAndPromptRelogin(toastId);
                    return null;
                }
            }
        } finally {
            syncInFlightRef.current = false;
            setIsSyncing(false);
        }

        return { res, toastId };
    };

    // ── 備份到 Drive ──────────────────────────────────────────────────────
    const handleSyncToDrive = async () => {
        const guard = await withAuthGuard(
            (token) => syncToDrive(tickets, tripLabels, rawHotels, token, activities, tripBudgets, tripOverrides),
            '正在備份至 Google Drive…'
        );
        if (!guard) return;
        const { res, toastId } = guard;

        if (res.success) {
            toast.success('雲端備份成功！', {
                id: toastId,
                description: `資料已備份至 Google Drive。(檔案 ID: ${res.fileId})`,
            });
        } else {
            toast.error('雲端備份失敗', { id: toastId, description: res.error });
        }
    };

    // ── 從 Drive 載入 ─────────────────────────────────────────────────────
    const handleLoadFromDrive = async () => {
        const guard = await withAuthGuard(
            (token) => loadFromDrive(token),
            '正在從 Google Drive 載入…'
        );
        if (!guard) return;
        const { res, toastId } = guard;

        const confirmImport = (result) => {
            toast.dismiss(toastId);
            toast(`雲端讀取成功，共 ${result.tickets.length} 筆趟次`, {
                description: `找到的檔案：${result.foundFilesLog}`,
                action: {
                    label: '確認覆寫',
                    onClick: async () => {
                        setTickets(result.tickets);
                        setTripLabels(result.tripLabels || {});
                        if (setTripBudgets) setTripBudgets(result.tripBudgets || {});
                        if (setHotels) {
                            setHotels(Array.isArray(result.hotels) ? result.hotels : []);
                        }
                        if (setActivities) {
                            setActivities(Array.isArray(result.activities) ? result.activities : []);
                        }
                        if (setTripOverrides) {
                            setTripOverrides(result.tripOverrides || {});
                        }
                        if (result.trekData && typeof result.trekData === 'object') {
                            try {
                                await restoreAllIndexedDBData(result.trekData);
                                if (typeof window !== 'undefined') {
                                    window.dispatchEvent(new CustomEvent('treklite:remote-sync-applied', { detail: { source: 'gdrive-restore' } }));
                                }
                            } catch {
                                // ignore partial restore error
                            }
                        }
                        toast.success('雲端資料載入成功！');
                    },
                },
                cancel: { label: '取消', onClick: () => {} },
                duration: 12000,
            });
        };

        if (res.success) {
            confirmImport(res);
        } else {
            toast.error('雲端載入失敗', { id: toastId, description: res.error });
        }
    };

    // ── 同步到 Google Calendar（含航班、住宿、活動與未完成待辦） ──────────
    const handleSyncToCalendar = async () => {
        const [allTrips, allTodos] = await Promise.all([
            tripRepo.getAll().catch(() => []),
            todoRepo.getAll().catch(() => []),
        ]);
        const guard = await withAuthGuard(
            (token) => syncToCalendar(segments, hotels, activities, token, {
                todos: allTodos,
                trips: allTrips,
                syncTodos: true,
            }),
            '正在同步至 Google Calendar…'
        );
        if (!guard) return;
        const { res, toastId } = guard;

        setSyncHistory(appendGoogleSyncHistory({
            target: 'calendar',
            success: Boolean(res.success),
            created: res.created || 0,
            updated: res.updated || 0,
            recreated: res.recreated || 0,
            unchanged: res.unchanged || 0,
            deleted: res.deletedCount || 0,
            byType: res.byType || null,
            errorSummary: res.error || '',
        }));

        if (res.success) {
            // 向下相容：回寫既有 calendarIds
            if (res.updatedCalendarIds && Object.keys(res.updatedCalendarIds).length > 0) {
                setTickets((prev) => prev.map((t) =>
                    res.updatedCalendarIds[t.id]
                        ? { ...t, calendarIds: { ...(t.calendarIds || {}), ...res.updatedCalendarIds[t.id] } }
                        : t
                ));
            }
            if (res.updatedHotelCalendarIds && updateHotelCalendarIds) {
                Object.entries(res.updatedHotelCalendarIds).forEach(([hotelId, ids]) => {
                    updateHotelCalendarIds(hotelId, ids.checkInId, ids.checkOutId);
                });
            }
            if (res.updatedActivityCalendarIds && updateActivityCalendarId) {
                Object.entries(res.updatedActivityCalendarIds).forEach(([activityId, calendarId]) => {
                    updateActivityCalendarId(activityId, calendarId);
                });
            }

            const parts = [];
            if (res.created > 0) parts.push(`新增 ${res.created}`);
            if (res.updated > 0) parts.push(`更新 ${res.updated}`);
            if (res.recreated > 0) parts.push(`重建 ${res.recreated}`);
            if (res.unchanged > 0) parts.push(`未變 ${res.unchanged}`);
            if (res.deletedCount > 0) parts.push(`清除 ${res.deletedCount}`);
            const bt = res.byType || {};
            const typeSummary = `航班 ${bt.flights || 0} / 住宿 ${bt.hotels || 0} / 活動 ${bt.activities || 0} / 待辦 ${bt.todos || 0}`;

            toast.success('日曆同步成功！', {
                id: toastId,
                description: `${parts.join('、') || `共 ${res.count} 筆`}（${typeSummary}）。${res.error ? `\n⚠️ 部分警告：${res.error}` : ''}`,
                duration: 7000,
            });
        } else {
            toast.error('日曆同步失敗', {
                id: toastId,
                description: res.error || '同步過程中發生錯誤，請稍後再試。',
            });
        }
    };

    // ── 同步行前待辦至 Google Tasks（每趟旅程獨立清單 ＋ 雙向完成狀態） ──
    const handleSyncToTasks = async (targetTripId = null) => {
        const [allTrips, allTodos] = await Promise.all([
            tripRepo.getAll().catch(() => []),
            todoRepo.getAll().catch(() => []),
        ]);
        const guard = await withAuthGuard(
            (token) => syncTodosToGoogleTasks({
                todos: allTodos,
                trips: allTrips,
                targetTripId,
                accessToken: token,
            }),
            '正在同步行前待辦至 Google Tasks…'
        );
        if (!guard) return;
        const { res, toastId } = guard;

        if (!res.success && res.needsScopeUpgrade) {
            toast.error('需重新授權 Google Tasks 權限', {
                id: toastId,
                description: '您先前的 Google 授權僅包含雲端硬碟與日曆，點擊右側按鈕即可一鍵補授權 Google Tasks。',
                duration: 9000,
                ...(login ? { action: { label: '立即重新授權', onClick: () => login() } } : {}),
            });
            return;
        }

        // 若 Google Tasks 端有新勾選完成（或重開），回寫 IndexedDB（自動觸發 UI 刷新與雲端同步）
        if (Array.isArray(res.todosToUpdateLocally) && res.todosToUpdateLocally.length > 0) {
            try {
                await todoRepo.saveBatch(res.todosToUpdateLocally);
            } catch {
                // ignore local write failure, error will be visible in console
            }
        }

        setSyncHistory(appendGoogleSyncHistory({
            target: 'tasks',
            success: Boolean(res.success),
            created: res.created || 0,
            updated: res.updated || 0,
            recreated: res.recreated || 0,
            unchanged: res.unchanged || 0,
            deleted: res.deletedCount || 0,
            pulledCompleted: res.pulledCompleted || 0,
            errorSummary: res.error || '',
        }));

        if (res.success) {
            const parts = [];
            if (res.created > 0) parts.push(`新增 ${res.created}`);
            if (res.updated > 0) parts.push(`更新 ${res.updated}`);
            if (res.recreated > 0) parts.push(`重建 ${res.recreated}`);
            if (res.unchanged > 0) parts.push(`未變 ${res.unchanged}`);
            if (res.pulledCompleted > 0) parts.push(`自手機同步完成 ${res.pulledCompleted}`);
            if (res.deletedCount > 0) parts.push(`清除 ${res.deletedCount}`);

            toast.success('Google Tasks 同步成功！', {
                id: toastId,
                description: `已同步 ${res.listCount || 1} 個旅程清單：${parts.join('、') || `共 ${res.count} 筆`}。${res.error ? `\n⚠️ 部分警告：${res.error}` : ''}`,
                duration: 7000,
            });
        } else {
            toast.error('Google Tasks 同步失敗', {
                id: toastId,
                description: res.error || '同步過程中發生錯誤，請稍後再試。',
            });
        }
    };

    return {
        isSyncing,
        syncHistory,
        handleSyncToDrive,
        handleLoadFromDrive,
        handleSyncToCalendar,
        handleSyncToTasks,
    };
}
