/**
 * TrekContext.jsx
 * TREK-Lite 全域旅程與規劃狀態中心
 * 負責 IndexedDB 資料響應式同步、Trip 切換、以及舊版外站票無縫遷移
 */

import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { toast } from 'sonner';
import { tripRepo, reservationRepo, dayPlanRepo, placeItemRepo, packingRepo, expenseRepo } from '../services/db';
import { runLegacyMigration } from '../services/migration/legacyMigration';
import { sortTripsByTime, isTripArchivedOrEnded } from '../services/trips/tripStatusService';
import { fetchShareSnapshot } from '../services/shareService';
import { STORAGE_KEYS } from '../constants/storageKeys';
import { useLocalStorage } from '../hooks/useLocalStorage';
import { logger } from '../utils/logger';
import { getStoredApiSyncConfig, saveApiSyncConfig, getLastSyncedRevision } from '../services/api/ingestApiService';
import { isValidSyncChannel, sanitizeChannelSlug } from '../utils/channelSlug';

const TrekContext = createContext(null);
const VALID_VIEW_MODES = new Set(['split', 'planner-only', 'map-only']);

export function TrekProvider({ children }) {
    const [trips, setTrips] = useState([]);
    const [activeTripId, setActiveTripId] = useLocalStorage(STORAGE_KEYS.TREK_ACTIVE_TRIP_ID, null);
    const [activeTrip, setActiveTrip] = useState(null);
    const [reservations, setReservations] = useState([]);
    const [dayPlans, setDayPlans] = useState([]);
    const [dataVersion, setDataVersion] = useState(0);
    const [isLoading, setIsLoading] = useState(true);
    const [storedViewMode, setStoredViewMode] = useLocalStorage(STORAGE_KEYS.TREK_VIEW_MODE, 'split'); // 'split' | 'planner-only' | 'map-only'
    const [sharedTripData, setSharedTripData] = useState(null);

    const viewMode = VALID_VIEW_MODES.has(storedViewMode) ? storedViewMode : 'split';
    const setViewMode = useCallback((nextModeOrUpdater) => {
        setStoredViewMode((prev) => {
            const current = VALID_VIEW_MODES.has(prev) ? prev : 'split';
            const resolved = typeof nextModeOrUpdater === 'function' ? nextModeOrUpdater(current) : nextModeOrUpdater;
            return VALID_VIEW_MODES.has(resolved) ? resolved : 'split';
        });
    }, [setStoredViewMode]);

    const activeTripIdRef = useRef(activeTripId);
    activeTripIdRef.current = activeTripId;

    const sharedTripDataRef = useRef(sharedTripData);
    sharedTripDataRef.current = sharedTripData;
    // M2：單調遞增序號防護，快速切換旅程時捨棄過期亂序回傳
    const refreshSeqRef = useRef(0);

    const refreshTrips = useCallback(async (preferredTripId = null) => {
        const mySeq = ++refreshSeqRef.current;
        try {
            const allTrips = await tripRepo.getAll();
            if (mySeq !== refreshSeqRef.current) return;
            const { activeTrips, sortedTrips } = sortTripsByTime(allTrips);
            setTrips(sortedTrips);

            // 若目前為分享預覽模式，維持分享旅程
            if (sharedTripDataRef.current?.trip && !preferredTripId) {
                return;
            }

            // 優先選擇指定旅程或上次記憶的旅程，否則優先選取進行中/即將出發之旅程
            const defaultTarget = activeTrips[0]?.id || sortedTrips[0]?.id || null;
            const candidateId = preferredTripId || activeTripIdRef.current || defaultTarget;
            let selected = sortedTrips.find(t => t.id === candidateId)
                || sortedTrips.find(t => t.id === defaultTarget)
                || sortedTrips[0]
                || null;

            // v0.4.2 一次性平滑繼承：若既有主旅程尚未寫入 syncChannel，且全域設定已有同步過之頻道（如 tokyo-2026），自動繼承一次
            if (selected && selected.syncChannel === undefined) {
                const cfg = getStoredApiSyncConfig();
                const legacyCh = String(cfg?.channel || '').trim();
                const alreadyBoundElsewhere = sortedTrips.some(
                    (t) => t.id !== selected.id && t.syncChannel && t.syncChannel.toLowerCase() === legacyCh.toLowerCase()
                );
                if (
                    isValidSyncChannel(legacyCh)
                    && !alreadyBoundElsewhere
                    && (getLastSyncedRevision(legacyCh) > 0 || (legacyCh !== 'default' && Boolean(cfg?.apiToken)))
                ) {
                    const migrated = { ...selected, syncChannel: legacyCh, updatedAt: Date.now() };
                    await tripRepo.save(migrated);
                    selected = migrated;
                    setTrips((prev) => prev.map((t) => (t.id === migrated.id ? migrated : t)));
                }
            }

            const finalTargetId = selected ? selected.id : null;
            setActiveTripId(finalTargetId);
            setActiveTrip(selected);

            // 同步執行期有效頻道：若已綁定 syncChannel 則自動對齊 api_sync_config.channel，純本地草稿則保持不覆蓋舊設定並廣播空頻道
            const effectiveChannel = isValidSyncChannel(selected?.syncChannel) ? selected.syncChannel.trim() : '';
            if (effectiveChannel) {
                const cfg = getStoredApiSyncConfig();
                if (cfg.channel !== effectiveChannel) {
                    saveApiSyncConfig({ ...cfg, channel: effectiveChannel });
                }
            }
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('treklite:active-channel-changed', {
                    detail: { tripId: finalTargetId, channel: effectiveChannel },
                }));
            }

            if (selected) {
                const resList = await reservationRepo.getByTrip(selected.id);
                if (mySeq !== refreshSeqRef.current) return;
                setReservations(resList);

                const plans = await dayPlanRepo.getByTrip(selected.id);
                if (mySeq !== refreshSeqRef.current) return;
                plans.sort((a, b) => (a.dayIndex || 0) - (b.dayIndex || 0));
                setDayPlans(plans);
            } else {
                setReservations([]);
                setDayPlans([]);
            }
            if (mySeq !== refreshSeqRef.current) return;
            setDataVersion((v) => v + 1);
        } catch (err) {
            logger.error('Failed to load trips from IndexedDB:', err);
        } finally {
            if (mySeq === refreshSeqRef.current) setIsLoading(false);
        }
    }, []);

    const refreshTripsRef = useRef(refreshTrips);
    refreshTripsRef.current = refreshTrips;

    // M2：監聽其他分頁透過 BroadcastChannel 發送之 IndexedDB 異動，僅執行唯讀狀態重載（嚴禁回寫）
    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        const onRemoteSyncApplied = () => {
            refreshTripsRef.current?.();
        };
        window.addEventListener('treklite:remote-sync-applied', onRemoteSyncApplied);
        if (typeof BroadcastChannel === 'undefined') {
            return () => window.removeEventListener('treklite:remote-sync-applied', onRemoteSyncApplied);
        }
        let bc = null;
        let timer = null;
        try {
            bc = new BroadcastChannel('treklite-db-sync');
            bc.onmessage = () => {
                if (timer) clearTimeout(timer);
                timer = setTimeout(() => {
                    refreshTripsRef.current?.();
                }, 250);
            };
        } catch {
            return () => window.removeEventListener('treklite:remote-sync-applied', onRemoteSyncApplied);
        }
        return () => {
            window.removeEventListener('treklite:remote-sync-applied', onRemoteSyncApplied);
            if (timer) clearTimeout(timer);
            try { bc?.close(); } catch { /* ignore */ }
        };
    }, []);

    // 啟動時檢查是否含有 ?view= 分享連結，或執行平滑遷移並載入旅程 (僅在掛載時執行一次)
    useEffect(() => {
        let isMounted = true;
        async function init() {
            // 1. 優先檢查網址是否有 ?view=<UUID> 分享行程識別碼
            const queryParams = new URLSearchParams(window.location.search);
            const viewId = queryParams.get('view');

            if (viewId) {
                try {
                    const normalized = await fetchShareSnapshot(viewId);
                    if (isMounted) {
                        setSharedTripData(normalized);
                        setActiveTrip(normalized.trip);
                        setActiveTripId(normalized.trip.id);
                        setReservations(normalized.reservations || []);
                        setDayPlans(normalized.dayPlans || []);
                        setIsLoading(false);
                        toast.info(`👀 正在檢視唯讀分享行程：${normalized.trip.title}`, {
                            description: '可點擊上方橫幅「📥 匯入至我的旅程」進行儲存與編輯。',
                            duration: 6000
                        });

                        // 同步載入本機旅程清單供下拉切換
                        const allTrips = await tripRepo.getAll();
                        const { sortedTrips } = sortTripsByTime(allTrips);
                        setTrips(sortedTrips);
                        return;
                    }
                } catch (err) {
                    toast.error('無法載入分享行程', {
                        description: err.message || '該分享連結可能已過期或不存在，已為您載入本地旅程。',
                        duration: 6000
                    });
                }
            }

            // 2. 常規模式：平滑遷移並載入本地 IndexedDB 旅程
            try {
                const migrationRes = await runLegacyMigration();
                if (migrationRes.migrated && isMounted) {
                    toast.success(`✨ 舊版外站票已無損升級至全新旅程 (${migrationRes.tripsCount} 趟旅程)`);
                }
            } catch (err) {
                logger.error('Migration error:', err);
            }
            if (isMounted) {
                await refreshTripsRef.current();
            }
        }
        init();
        return () => { isMounted = false; };
    }, []);

    const exitSharedView = useCallback(() => {
        const cleanUrl = window.location.protocol + "//" + window.location.host + window.location.pathname;
        window.history.replaceState({ path: cleanUrl }, '', cleanUrl);
        // FE-P0-4：同步清空 ref，避免 refreshTrips 讀到過期 sharedTripDataRef 直接 early-return
        sharedTripDataRef.current = null;
        setSharedTripData(null);
        refreshTrips();
        toast.info('已退出唯讀分享模式，回到本地旅程');
    }, [refreshTrips]);

    const importSharedTripToLocal = useCallback(async () => {
        if (!sharedTripData?.trip) return;
        const toastId = toast.loading('正在將分享行程匯入至本地旅程庫...');
        try {
            const rawTrip = sharedTripData.trip;
            const newTripId = `trip_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
            const clonedTrip = {
                ...rawTrip,
                id: newTripId,
                title: `${rawTrip.title.replace(/^分享的\s*/, '')} (匯入副本)`,
                isShared: false,
                syncChannel: '', // R-07：匯入分享副本一律純本地起步，避免衝突原頻道
                createdAt: Date.now(),
                updatedAt: Date.now()
            };
            await tripRepo.save(clonedTrip);

            // 儲存預訂項目
            if (Array.isArray(sharedTripData.reservations)) {
                for (const res of sharedTripData.reservations) {
                    await reservationRepo.save({
                        ...res,
                        id: `res_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                        tripId: newTripId
                    });
                }
            }

            // 儲存日程安排
            if (Array.isArray(sharedTripData.dayPlans)) {
                for (const plan of sharedTripData.dayPlans) {
                    await dayPlanRepo.save({
                        ...plan,
                        id: `day_${newTripId}_${plan.dayIndex}`,
                        tripId: newTripId
                    });
                }
            }

            // 儲存每日排程景點
            if (Array.isArray(sharedTripData.places)) {
                for (const place of sharedTripData.places) {
                    await placeItemRepo.save({
                        ...place,
                        id: `place_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                        tripId: newTripId,
                    });
                }
            }

            // 儲存行李清單與費用（若分享範圍有勾選）
            if (Array.isArray(sharedTripData.packingItems)) {
                for (const item of sharedTripData.packingItems) {
                    await packingRepo.save({
                        ...item,
                        id: `pack_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                        tripId: newTripId,
                    });
                }
            }
            if (Array.isArray(sharedTripData.expenses)) {
                for (const exp of sharedTripData.expenses) {
                    await expenseRepo.save({
                        ...exp,
                        id: `exp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                        tripId: newTripId,
                    });
                }
            }

            // 清除 URL 參數
            const cleanUrl = window.location.protocol + "//" + window.location.host + window.location.pathname;
            window.history.replaceState({ path: cleanUrl }, '', cleanUrl);

            setSharedTripData(null);
            await refreshTrips(newTripId);

            toast.success(`✨ 已成功匯入「${clonedTrip.title}」至您的旅程庫！`, {
                id: toastId,
                description: '您現在可以自由編輯與規劃這趟旅程。'
            });
        } catch (err) {
            toast.error('匯入分享行程失敗', { id: toastId, description: err.message });
        }
    }, [sharedTripData, refreshTrips]);

    const selectTrip = useCallback((tripId) => {
        if (sharedTripData) {
            const cleanUrl = window.location.protocol + "//" + window.location.host + window.location.pathname;
            window.history.replaceState({ path: cleanUrl }, '', cleanUrl);
            sharedTripDataRef.current = null;
            setSharedTripData(null);
        }
        refreshTrips(tripId);
    }, [sharedTripData, refreshTrips]);

    const createTrip = useCallback(async (tripData) => {
        const id = `trip_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const cleanChannel = tripData.syncChannel ? sanitizeChannelSlug(tripData.syncChannel) : '';
        const newTrip = {
            id,
            title: tripData.title || '新旅程',
            startDate: tripData.startDate || new Date().toISOString().slice(0, 10),
            endDate: tripData.endDate || new Date().toISOString().slice(0, 10),
            baseCurrency: tripData.baseCurrency || 'TWD',
            budget: Number(tripData.budget) || 0,
            status: 'planning',
            syncChannel: cleanChannel,
            createdAt: Date.now(),
            updatedAt: Date.now()
        };
        await tripRepo.save(newTrip);
        toast.success(`已建立旅程：${newTrip.title}`);
        await refreshTrips(id);
        return newTrip;
    }, [refreshTrips]);

    const updateTrip = useCallback(async (tripData, options = {}) => {
        if (!tripData?.id) return;
        await tripRepo.save({
            ...tripData,
            updatedAt: Date.now()
        });
        if (!options?.silent) {
            toast.success('旅程資訊已儲存');
        }
        await refreshTrips(tripData.id);
    }, [refreshTrips]);

    const deleteTrip = useCallback(async (tripId) => {
        const target = trips.find(t => t.id === tripId);
        await tripRepo.delete(tripId);
        // CR-P2-3：刪除旅程時同步清理該頻道未補送之 syncOutbox 佇列，防幽靈資料回寫雲端
        const channel = String(target?.syncChannel || '').trim();
        if (channel) {
            try {
                const { syncOutboxRepo } = await import('../services/db');
                const pending = await syncOutboxRepo.getPending();
                for (const item of pending || []) {
                    if (item?.channel === channel) {
                        await syncOutboxRepo.delete(item.id);
                    }
                }
            } catch { /* ignore outbox cleanup errors */ }
        }
        toast.info('旅程已刪除');
        await refreshTrips();
    }, [trips, refreshTrips]);

    const toggleArchiveTrip = useCallback(async (tripId) => {
        const target = trips.find(t => t.id === tripId);
        if (!target) return;
        const isCurrentlyArchived = isTripArchivedOrEnded(target);
        const newStatus = isCurrentlyArchived ? 'planning' : 'archived';
        await tripRepo.save({
            ...target,
            status: newStatus,
            updatedAt: Date.now()
        });
        toast.success(newStatus === 'archived' ? `已將「${target.title}」封存` : `已取消「${target.title}」的封存狀態`);
        await refreshTrips(target.id);
    }, [trips, refreshTrips]);

    const value = React.useMemo(() => ({
        trips,
        activeTripId,
        activeTrip,
        reservations,
        dayPlans,
        dataVersion,
        isLoading,
        viewMode,
        setViewMode,
        sharedTripData,
        sharedScopes: sharedTripData?.shareScopes || null,
        isSharedView: Boolean(sharedTripData),
        importSharedTripToLocal,
        exitSharedView,
        selectTrip,
        createTrip,
        updateTrip,
        deleteTrip,
        toggleArchiveTrip,
        refreshTrips
    }), [
        trips,
        activeTripId,
        activeTrip,
        reservations,
        dayPlans,
        dataVersion,
        isLoading,
        viewMode,
        setViewMode,
        sharedTripData,
        importSharedTripToLocal,
        exitSharedView,
        selectTrip,
        createTrip,
        updateTrip,
        deleteTrip,
        toggleArchiveTrip,
        refreshTrips,
    ]);

    return (
        <TrekContext.Provider value={value}>
            {children}
        </TrekContext.Provider>
    );
}

export function useTrek() {
    const ctx = useContext(TrekContext);
    if (!ctx) {
        throw new Error('useTrek must be used within a TrekProvider');
    }
    return ctx;
}

export function useOptionalTrek() {
    return useContext(TrekContext) || {};
}
