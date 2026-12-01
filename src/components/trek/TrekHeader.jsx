/**
 * TrekHeader.jsx
 * 現代化頂部導航列：包含旅程切換器 (Trip Switcher)、新旅程建立、
 * 雙欄佈局視角切換器、以及 Google Drive 雲端同步狀態
 */

import React, { useState, useMemo, useEffect, useRef, lazy, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { 
    Compass, 
    Calendar, 
    Plus, 
    ChevronDown, 
    ChevronRight,
    Cloud, 
    Check, 
    RefreshCw,
    Trash2,
    Share2,
    LogIn,
    LogOut,
    CloudUpload,
    CloudDownload,
    ShieldCheck,
    Info,
    X,
    Edit2,
    Archive,
    ArchiveRestore,
    Wifi,
    WifiOff,
    Palette,
    HelpCircle,
    Bookmark
} from 'lucide-react';
import { toast } from 'sonner';
import { useTrek } from '../../contexts/TrekContext';
import { useUIContext } from '../../contexts/UIContext';
import { useSyncContext } from '../../contexts/SyncContext';
import { getTripStatus, isTripArchivedOrEnded } from '../../services/trips/tripStatusService';
import { isManualOfflineMode, setManualOfflineMode, subscribeOfflineMode, isEffectivelyOffline } from '../../services/sync/offlineModeService';
import { flushOfflineOutbox, resolveOutboxConflict } from '../../services/sync/offlineOutboxService';
import {
    getStoredApiSyncConfig,
    getLastSyncedRevision,
    setLastSyncedRevision,
    pullFromIngestApi,
    pushToIngestApi,
    connectTripRealtime,
} from '../../services/api/ingestApiService';
import {
    parseUnifiedJsonInput,
    executeUnifiedJsonImport,
    buildFullJsonExport,
} from '../../services/import/jsonTripImportService';
import { placeItemRepo, packingRepo, expenseRepo, todoRepo } from '../../services/db';
import {
    useTicketDataContext,
    useHotelDataContext,
    useActivityDataContext,
    useOverrideDataContext,
} from '../../contexts/DataContext';
import { formatDateRangeWithWeekday } from '../../utils/dateHelpers';
import { CONFIG } from '../../constants/config';
import ExportImportModal from './ExportImportModal';
import ConflictResolutionModal from './ConflictResolutionModal';
import AppearanceSettingsModal from './AppearanceSettingsModal';
import QuickHelpModal from './QuickHelpModal';
import { useI18n } from '../../i18n';

const CollectionsDrawer = lazy(() => import('./CollectionsDrawer'));
const VacayModal = lazy(() => import('./VacayModal'));
const AtlasModal = lazy(() => import('./AtlasModal'));

export default function TrekHeader() {
    const { t, lang } = useI18n();
    const { 
        trips, 
        activeTrip, 
        activeTripId, 
        dayPlans = [],
        reservations = [],
        selectTrip, 
        createTrip, 
        updateTrip,
        deleteTrip,
        toggleArchiveTrip,
        refreshTrips,
        isSharedView,
        isLoading
    } = useTrek();

    const { activeTab, setActiveTab, configWarnings } = useUIContext();
    const { 
        accessToken, 
        login, 
        logout, 
        isSyncing, 
        handleSyncToDrive, 
        handleLoadFromDrive, 
        handleSyncToCalendar 
    } = useSyncContext();

    const [isDropdownOpen, setIsDropdownOpen] = useState(false);
    const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
    const [isExportModalOpen, setIsExportModalOpen] = useState(false);
    const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
    const [isStatusModalOpen, setIsStatusModalOpen] = useState(false);
    const [isArchivedExpanded, setIsArchivedExpanded] = useState(true);
    const [manualOffline, setManualOffline] = useState(() => isManualOfflineMode());
    const [activeConflict, setActiveConflict] = useState(null);
    const [isResolvingConflict, setIsResolvingConflict] = useState(false);
    const [isAppearanceOpen, setIsAppearanceOpen] = useState(false);
    const [isHelpOpen, setIsHelpOpen] = useState(false);
    const [isExploreMenuOpen, setIsExploreMenuOpen] = useState(false);
    const [isCollectionsOpen, setIsCollectionsOpen] = useState(false);
    const [isVacayOpen, setIsVacayOpen] = useState(false);
    const [isAtlasOpen, setIsAtlasOpen] = useState(false);
    const [isKvMenuOpen, setIsKvMenuOpen] = useState(false);
    const [isKvSyncing, setIsKvSyncing] = useState(false);
    const [kvSyncMeta, setKvSyncMeta] = useState(() => {
        const cfg = getStoredApiSyncConfig();
        return {
            configured: Boolean(cfg.endpointUrl && cfg.apiToken),
            endpointUrl: cfg.endpointUrl || '',
            channel: cfg.channel || 'default',
            importMode: cfg.importMode || 'merge',
            revision: getLastSyncedRevision(cfg.channel || 'default'),
            storageEngine: null,
            doBound: false,
            cfHealth: null,
            lastSyncTime: null,
        };
    });
    const [onlineCount, setOnlineCount] = useState(0);
    const [isSendingNotifyTest, setIsSendingNotifyTest] = useState(false);

    const ticketContext = useTicketDataContext();
    const hotelContext = useHotelDataContext();
    const activityContext = useActivityDataContext();
    const overrideContext = useOverrideDataContext();

    const refreshKvMeta = () => {
        const cfg = getStoredApiSyncConfig();
        setKvSyncMeta((prev) => ({
            ...prev,
            configured: Boolean(cfg.endpointUrl && cfg.apiToken),
            endpointUrl: cfg.endpointUrl || '',
            channel: cfg.channel || 'default',
            importMode: cfg.importMode || 'merge',
            revision: getLastSyncedRevision(cfg.channel || 'default'),
        }));
    };

    useEffect(() => {
        if (!isExportModalOpen) refreshKvMeta();
    }, [isExportModalOpen]);

    const kvMenuRef = useRef(null);

    // 偵測線上 Worker 實際儲存引擎 (d1-hybrid / kv)，離線時不發送請求並具備 AbortController
    useEffect(() => {
        if (!kvSyncMeta.configured || !kvSyncMeta.endpointUrl || isEffectivelyOffline()) return undefined;
        const controller = new AbortController();
        const base = kvSyncMeta.endpointUrl.replace(/\/+$/, '');
        fetch(`${base}/api/v1/health`, { signal: controller.signal })
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => {
                if (!data) return;
                const engine = data.d1Bound ? 'd1-hybrid' : (data.storageEngine || 'kv');
                const doBound = Boolean(data.doBound);
                setKvSyncMeta((prev) => ({
                    ...prev,
                    storageEngine: engine,
                    doBound,
                    cfHealth: data,
                }));
            })
            .catch(() => {});
        return () => controller.abort();
    }, [kvSyncMeta.configured, kvSyncMeta.endpointUrl, isKvMenuOpen, manualOffline]);

    // 即時監聽全站同步版本更新事件（App 自動拉取或 ExportImportModal 推拉後立即同步頂部 vN 徽章）
    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        const onSyncUpdated = () => refreshKvMeta();
        const onOpenCollections = () => setIsCollectionsOpen(true);
        const onOpenVacay = () => setIsVacayOpen(true);
        const onOpenAtlas = () => setIsAtlasOpen(true);
        window.addEventListener('treklite:sync-revision-updated', onSyncUpdated);
        window.addEventListener('treklite:open-collections', onOpenCollections);
        window.addEventListener('treklite:open-vacay', onOpenVacay);
        window.addEventListener('treklite:open-atlas', onOpenAtlas);
        return () => {
            window.removeEventListener('treklite:sync-revision-updated', onSyncUpdated);
            window.removeEventListener('treklite:open-collections', onOpenCollections);
            window.removeEventListener('treklite:open-vacay', onOpenVacay);
            window.removeEventListener('treklite:open-atlas', onOpenAtlas);
        };
    }, []);

    const realtimePullRef = useRef(null);
    realtimePullRef.current = async (targetRev) => {
        const cfg = getStoredApiSyncConfig();
        if (!cfg.endpointUrl || !cfg.apiToken) return;
        const localRev = getLastSyncedRevision(cfg.channel || 'default');
        if (targetRev && targetRev <= localRev) return;
        try {
            const res = await pullFromIngestApi({
                endpointUrl: cfg.endpointUrl,
                apiToken: cfg.apiToken,
                channel: cfg.channel,
                sinceRevision: localRev,
            });
            if (!res?.data || res.unchanged) return;
            const parsed = parseUnifiedJsonInput(JSON.stringify(res.data), { activeTrip });
            const importRes = await executeUnifiedJsonImport({
                parsed,
                activeTrip,
                mode: cfg.importMode || 'replace',
                tripTarget: activeTrip ? 'current' : 'new',
                dataSetters: {
                    setTickets: ticketContext.setTickets,
                    setTripLabels: ticketContext.setTripLabels,
                    setTripBudgets: ticketContext.setTripBudgets,
                    setHotels: hotelContext.setHotels,
                    setActivities: activityContext.setActivities,
                    setOverrides: overrideContext.setOverrides,
                },
            });
            const rev = res.revision || targetRev || 1;
            setLastSyncedRevision(cfg.channel, rev);
            await refreshTrips?.(importRes.targetTripId || activeTrip?.id || null);
            setKvSyncMeta((prev) => ({
                ...prev,
                revision: rev,
                lastSyncTime: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            }));
            toast.info(`已即時同步雲端最新行程 (v${rev})`);
        } catch {
            // 背景自動拉取失敗時不打斷使用者
        }
    };

    // Phase CF-4：若 Worker 已綁定 Durable Objects (doBound: true)，建立 Hibernatable WebSocket 即時廣播室連線
    useEffect(() => {
        if (!kvSyncMeta.configured || !kvSyncMeta.doBound || isSharedView || manualOffline || isEffectivelyOffline()) {
            setOnlineCount(0);
            return undefined;
        }
        const cfg = getStoredApiSyncConfig();
        if (!cfg.endpointUrl || !cfg.apiToken) return undefined;

        const disconnect = connectTripRealtime({
            endpointUrl: cfg.endpointUrl,
            apiToken: cfg.apiToken,
            channel: cfg.channel || 'default',
            onPresence: (count) => setOnlineCount(Number(count) || 0),
            onRevisionBumped: (msg) => {
                realtimePullRef.current?.(Number(msg?.revision) || 0);
            },
        });
        return () => {
            disconnect();
            setOnlineCount(0);
        };
    }, [kvSyncMeta.configured, kvSyncMeta.doBound, kvSyncMeta.channel, isSharedView, manualOffline]);

    // 點擊氣泡選單外部或按 Esc 自動收合雲端同步選單
    useEffect(() => {
        if (!isKvMenuOpen) return undefined;
        const onPointerDown = (e) => {
            if (kvMenuRef.current && !kvMenuRef.current.contains(e.target)) {
                setIsKvMenuOpen(false);
            }
        };
        const onKeyDown = (e) => {
            if (e.key === 'Escape') setIsKvMenuOpen(false);
        };
        document.addEventListener('mousedown', onPointerDown);
        window.addEventListener('keydown', onKeyDown);
        return () => {
            document.removeEventListener('mousedown', onPointerDown);
            window.removeEventListener('keydown', onKeyDown);
        };
    }, [isKvMenuOpen]);

    const handleQuickKvPull = async () => {
        const cfg = getStoredApiSyncConfig();
        if (!cfg.endpointUrl || !cfg.apiToken) {
            setIsKvMenuOpen(false);
            setIsExportModalOpen(true);
            return;
        }
        setIsKvSyncing(true);
        try {
            const res = await pullFromIngestApi({
                endpointUrl: cfg.endpointUrl,
                apiToken: cfg.apiToken,
                channel: cfg.channel,
                sinceRevision: -1,
            });
            if (!res?.data) {
                toast.info(`雲端頻道 (${cfg.channel}) 目前尚無資料`);
                return;
            }
            const parsed = parseUnifiedJsonInput(JSON.stringify(res.data), { activeTrip });
            const importRes = await executeUnifiedJsonImport({
                parsed,
                activeTrip,
                mode: cfg.importMode || 'replace',
                tripTarget: activeTrip ? 'current' : 'new',
                dataSetters: {
                    setTickets: ticketContext.setTickets,
                    setTripLabels: ticketContext.setTripLabels,
                    setTripBudgets: ticketContext.setTripBudgets,
                    setHotels: hotelContext.setHotels,
                    setActivities: activityContext.setActivities,
                    setOverrides: overrideContext.setOverrides,
                },
            });
            const rev = res.revision || 1;
            setLastSyncedRevision(cfg.channel, rev);
            await refreshTrips?.(importRes.targetTripId || activeTrip?.id || null);
            setKvSyncMeta((prev) => ({ ...prev, revision: rev, lastSyncTime: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }));
            toast.success(`已從雲端 (${cfg.channel}) 拉取同步完成 (v${rev})`);
            setIsKvMenuOpen(false);
        } catch (err) {
            toast.error(`雲端拉取失敗：${err.message}`);
        } finally {
            setIsKvSyncing(false);
        }
    };

    const handleQuickKvPush = async () => {
        const cfg = getStoredApiSyncConfig();
        if (!cfg.endpointUrl || !cfg.apiToken) {
            setIsKvMenuOpen(false);
            setIsExportModalOpen(true);
            return;
        }
        setIsKvSyncing(true);
        try {
            const [places, pItems, expItems, todos] = activeTrip
                ? await Promise.all([
                    placeItemRepo.getByTrip(activeTrip.id).catch(() => []),
                    packingRepo.getByTrip(activeTrip.id).catch(() => []),
                    expenseRepo.getByTrip(activeTrip.id).catch(() => []),
                    todoRepo.getByTrip(activeTrip.id).catch(() => []),
                ])
                : [[], [], [], []];

            const payload = buildFullJsonExport({
                trip: activeTrip,
                dayPlans,
                places,
                reservations,
                expenses: expItems,
                packingItems: pItems,
                todos,
                tickets: ticketContext.tickets,
                hotels: hotelContext.rawHotels,
                activities: activityContext.activities,
                tripLabels: ticketContext.tripLabels,
                tripBudgets: ticketContext.tripBudgets,
                tripOverrides: overrideContext.tripOverrides,
            });
            const res = await pushToIngestApi({
                endpointUrl: cfg.endpointUrl,
                apiToken: cfg.apiToken,
                channel: cfg.channel,
                payload,
                mode: 'replace',
            });
            const rev = res.revision || 1;
            setLastSyncedRevision(cfg.channel, rev);
            setKvSyncMeta((prev) => ({ ...prev, revision: rev, lastSyncTime: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }));
            toast.success(`☁️ 已推送至雲端 (${cfg.channel})！版本 v${rev}`);
            setIsKvMenuOpen(false);
        } catch (err) {
            toast.error(`雲端推送失敗：${err.message}`);
        } finally {
            setIsKvSyncing(false);
        }
    };

    useEffect(() => {
        return subscribeOfflineMode((effectiveOffline, isManual) => {
            setManualOffline(isManual);
            if (!effectiveOffline) {
                const cfg = getStoredApiSyncConfig();
                if (cfg.endpointUrl && cfg.apiToken) {
                    flushOfflineOutbox({ endpointUrl: cfg.endpointUrl, apiToken: cfg.apiToken })
                        .then((res) => {
                            if (res.flushed > 0) toast.success(`已自動同步 ${res.flushed} 筆離線變更`);
                            if (res.conflicts?.length > 0) setActiveConflict(res.conflicts[0]);
                        })
                        .catch(() => {});
                }
            }
        });
    }, []);

    const handleToggleOfflineMode = () => {
        const next = setManualOfflineMode(!manualOffline);
        setManualOffline(next);
        toast.info(next ? '已切換為手動離線模式（僅使用本地與快取資料）' : '已恢復連線模式');
    };

    const handleResolveConflict = async (choice) => {
        if (!activeConflict) return;
        setIsResolvingConflict(true);
        try {
            const cfg = getStoredApiSyncConfig();
            await resolveOutboxConflict({
                choice,
                conflict: activeConflict,
                endpointUrl: cfg.endpointUrl,
                apiToken: cfg.apiToken,
            });
            toast.success(choice === 'keep-mine' ? '已強制推送您的離線版本' : '已採用雲端最新版本');
            setActiveConflict(null);
        } catch (err) {
            toast.error(`衝突解決失敗：${err.message}`);
        } finally {
            setIsResolvingConflict(false);
        }
    };

    const [newTitle, setNewTitle] = useState('');
    const [newStartDate, setNewStartDate] = useState(new Date().toISOString().slice(0, 10));
    const [newEndDate, setNewEndDate] = useState(new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10));
    const [newCurrency, setNewCurrency] = useState('TWD');

    // 編輯現有旅程狀態
    const [editingTrip, setEditingTrip] = useState(null);
    const [editTitle, setEditTitle] = useState('');
    const [editStartDate, setEditStartDate] = useState('');
    const [editEndDate, setEditEndDate] = useState('');
    const [editCurrency, setEditCurrency] = useState('TWD');
    const [editStatus, setEditStatus] = useState('planning');

    // 分組進行中/規劃中 vs 已結束/封存
    const { activeTrips, archivedTrips } = useMemo(() => {
        const active = [];
        const archived = [];
        (trips || []).forEach(trip => {
            if (isTripArchivedOrEnded(trip)) {
                archived.push(trip);
            } else {
                active.push(trip);
            }
        });
        return { activeTrips: active, archivedTrips: archived };
    }, [trips]);

    const handleCreateSubmit = async (e) => {
        e.preventDefault();
        if (!newTitle.trim()) return;
        await createTrip({
            title: newTitle.trim(),
            startDate: newStartDate,
            endDate: newEndDate,
            baseCurrency: newCurrency
        });
        setNewTitle('');
        setIsCreateModalOpen(false);
        setIsDropdownOpen(false);
    };

    const handleOpenEdit = (trip, e) => {
        e.stopPropagation();
        setEditingTrip(trip);
        setEditTitle(trip.title || '');
        setEditStartDate(trip.startDate || '');
        setEditEndDate(trip.endDate || '');
        setEditCurrency(trip.baseCurrency || 'TWD');
        setEditStatus(trip.status || 'planning');
        setIsDropdownOpen(false);
    };

    const handleEditSubmit = async (e) => {
        e.preventDefault();
        if (!editingTrip || !editTitle.trim()) return;
        await updateTrip({
            ...editingTrip,
            title: editTitle.trim(),
            startDate: editStartDate,
            endDate: editEndDate,
            baseCurrency: editCurrency,
            status: editStatus
        });
        setEditingTrip(null);
    };

    return (
        <header className="bg-slate-900 border-b border-slate-800 text-white sticky top-0 z-30 shadow-md">
            <div className="max-w-[1600px] mx-auto px-4 md:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3">
                {/* 1. Brand Logo & Title & System Status */}
                <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-indigo-500 via-indigo-600 to-emerald-400 flex items-center justify-center shadow-lg shadow-indigo-500/20 shrink-0">
                        <Compass className="w-5 h-5 text-white" />
                    </div>
                    <div>
                        <div className="flex items-center gap-2">
                            <span className="font-extrabold text-base sm:text-lg tracking-tight bg-clip-text text-transparent bg-gradient-to-r from-white via-slate-100 to-indigo-200">
                                Light Trip Plan
                            </span>
                            <span className="text-[9px] uppercase font-bold px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-400/30 tracking-widest">
                                Pro
                            </span>
                            {/* 系統運行狀態徽章 (免去刺眼的黃色全域膠帶) */}
                            <button
                                onClick={() => setIsStatusModalOpen(true)}
                                className="hidden md:flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-slate-800/90 hover:bg-slate-700/80 border border-slate-700/60 text-[10px] text-slate-300 font-medium transition"
                                title="檢視系統環境與運行狀態"
                            >
                                <span className={`w-1.5 h-1.5 rounded-full ${accessToken ? 'bg-emerald-400 animate-pulse' : 'bg-indigo-400'}`} />
                                <span>{accessToken ? '雲端就緒' : '離線就緒'}</span>
                                {configWarnings && configWarnings.length > 0 && (
                                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400" title="有配置提示" />
                                )}
                            </button>
                        </div>
                        <p className="text-[10px] text-slate-400 font-medium hidden sm:block">智能離線旅遊規劃系統</p>
                    </div>
                </div>

                {/* 2. Trip Switcher Dropdown */}
                <div className="relative">
                    <button
                        onClick={() => setIsDropdownOpen(!isDropdownOpen)}
                        className="flex items-center gap-2 bg-slate-800 hover:bg-slate-700/80 border border-slate-700 px-3 py-1.5 rounded-lg text-sm transition-all text-slate-200"
                    >
                        <Calendar className="w-4 h-4 text-indigo-400 shrink-0" />
                        <span className="font-semibold max-w-[130px] sm:max-w-[200px] truncate">
                            {activeTrip ? activeTrip.title : (isLoading ? '載入旅程中...' : '選擇或建立旅程')}
                        </span>
                        {activeTrip && (
                            <span className="text-xs text-slate-400 hidden lg:inline">
                                ({formatDateRangeWithWeekday(activeTrip.startDate, activeTrip.endDate, lang, true)})
                            </span>
                        )}
                        {activeTrip && (() => {
                            const st = getTripStatus(activeTrip);
                            if (st === 'ongoing') {
                                return <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 hidden sm:inline">進行中</span>;
                            }
                            if (st === 'completed') {
                                return <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-slate-700/80 text-slate-300 border border-slate-600 hidden sm:inline">已結束</span>;
                            }
                            if (st === 'archived') {
                                return <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40 hidden sm:inline">已封存</span>;
                            }
                            return null;
                        })()}
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                    </button>

                    {isDropdownOpen && (
                        <div className="absolute left-0 sm:left-auto sm:right-0 mt-2 w-80 sm:w-96 bg-slate-800 border border-slate-700 rounded-xl shadow-2xl py-2 z-50 animate-in fade-in zoom-in-95 duration-100">
                            <div className="px-3.5 py-1.5 border-b border-slate-700/60 flex items-center justify-between text-xs text-slate-400 font-bold uppercase tracking-wider">
                                <span>所有旅程 ({trips.length})</span>
                                <button
                                    onClick={() => { setIsCreateModalOpen(true); setIsDropdownOpen(false); }}
                                    className="flex items-center gap-1 text-indigo-400 hover:text-indigo-300"
                                >
                                    <Plus className="w-3.5 h-3.5" /> 新增
                                </button>
                            </div>

                            <div className="max-h-80 overflow-y-auto divide-y divide-slate-700/40">
                                {/* 區塊一：規劃與進行中 */}
                                <div className="py-1">
                                    <div className="px-3 py-1 text-[11px] font-semibold text-slate-400">
                                        規劃與進行中 ({activeTrips.length})
                                    </div>
                                    {activeTrips.length === 0 ? (
                                        <div className="px-4 py-2.5 text-xs text-slate-400 text-center">
                                            無進行或規劃中的旅程
                                        </div>
                                    ) : (
                                        activeTrips.map(trip => {
                                            const status = getTripStatus(trip);
                                            const isActive = trip.id === activeTripId;
                                            return (
                                                <div
                                                    key={trip.id}
                                                    className={`px-3 py-2 flex items-center justify-between hover:bg-slate-700/60 cursor-pointer transition ${isActive ? 'bg-indigo-500/15 text-indigo-200 font-bold border-l-2 border-indigo-500' : 'text-slate-300'}`}
                                                    onClick={() => { selectTrip(trip.id); setIsDropdownOpen(false); }}
                                                >
                                                    <div className="truncate pr-2 flex-1">
                                                        <div className="text-sm truncate flex items-center gap-1.5">
                                                            <span className="truncate">{trip.title}</span>
                                                            {status === 'ongoing' && (
                                                                <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-400/30 shrink-0 font-normal">
                                                                    進行中
                                                                </span>
                                                            )}
                                                        </div>
                                                        <div className="text-[11px] text-slate-400 mt-0.5">{formatDateRangeWithWeekday(trip.startDate, trip.endDate, lang)}</div>
                                                    </div>
                                                    <div className="flex items-center gap-1 shrink-0">
                                                        <button
                                                            onClick={(e) => handleOpenEdit(trip, e)}
                                                            className="text-slate-400 hover:text-indigo-300 p-1.5 rounded hover:bg-slate-600/50 transition"
                                                            title="編輯旅程"
                                                        >
                                                            <Edit2 className="w-3.5 h-3.5" />
                                                        </button>
                                                        <button
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                toggleArchiveTrip(trip.id);
                                                            }}
                                                            className="text-slate-400 hover:text-amber-300 p-1.5 rounded hover:bg-slate-600/50 transition"
                                                            title="封存此旅程"
                                                        >
                                                            <Archive className="w-3.5 h-3.5" />
                                                        </button>
                                                        <button
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                if (confirm(`確定要刪除旅程「${trip.title}」及其所有預訂與日程嗎？此操作無法復原。`)) {
                                                                    deleteTrip(trip.id);
                                                                }
                                                            }}
                                                            className="text-slate-400 hover:text-rose-400 p-1.5 rounded hover:bg-slate-600/50 transition"
                                                            title="刪除旅程"
                                                        >
                                                            <Trash2 className="w-3.5 h-3.5" />
                                                        </button>
                                                    </div>
                                                </div>
                                            );
                                        })
                                    )}
                                </div>

                                {/* 區塊二：已結束與封存旅程 */}
                                {archivedTrips.length > 0 && (
                                    <div className="pt-1 bg-slate-900/40">
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                setIsArchivedExpanded(!isArchivedExpanded);
                                            }}
                                            className="w-full px-3 py-1.5 flex items-center justify-between text-xs text-slate-400 hover:text-slate-200 transition font-medium"
                                        >
                                            <span className="flex items-center gap-1.5">
                                                <Archive className="w-3 h-3 text-slate-400" />
                                                <span>已結束 / 封存 ({archivedTrips.length})</span>
                                            </span>
                                            {isArchivedExpanded ? (
                                                <ChevronDown className="w-3 h-3" />
                                            ) : (
                                                <ChevronRight className="w-3 h-3" />
                                            )}
                                        </button>
                                        {isArchivedExpanded && (
                                            <div className="pb-1">
                                                {archivedTrips.map(trip => {
                                                    const status = getTripStatus(trip);
                                                    const isActive = trip.id === activeTripId;
                                                    return (
                                                        <div
                                                            key={trip.id}
                                                            className={`px-3 py-2 flex items-center justify-between hover:bg-slate-700/50 cursor-pointer transition ${isActive ? 'bg-indigo-500/15 text-indigo-300 font-bold border-l-2 border-indigo-500' : 'text-slate-400 hover:text-slate-200'}`}
                                                            onClick={() => { selectTrip(trip.id); setIsDropdownOpen(false); }}
                                                        >
                                                            <div className="truncate pr-2 flex-1">
                                                                <div className="text-sm truncate flex items-center gap-1.5">
                                                                    <span className="truncate">{trip.title}</span>
                                                                    {status === 'completed' && (
                                                                        <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-slate-700 text-slate-300 border border-slate-600 shrink-0 font-normal">
                                                                            已結束
                                                                        </span>
                                                                    )}
                                                                    {status === 'archived' && (
                                                                        <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-amber-500/20 text-amber-300 border border-amber-400/30 shrink-0 font-normal">
                                                                            已封存
                                                                        </span>
                                                                    )}
                                                                </div>
                                                                <div className="text-[11px] text-slate-500 mt-0.5">{formatDateRangeWithWeekday(trip.startDate, trip.endDate, lang)}</div>
                                                            </div>
                                                            <div className="flex items-center gap-1 shrink-0">
                                                                <button
                                                                    onClick={(e) => handleOpenEdit(trip, e)}
                                                                    className="text-slate-400 hover:text-indigo-300 p-1.5 rounded hover:bg-slate-600/50 transition"
                                                                    title="編輯旅程"
                                                                >
                                                                    <Edit2 className="w-3.5 h-3.5" />
                                                                </button>
                                                                <button
                                                                    onClick={(e) => {
                                                                        e.stopPropagation();
                                                                        toggleArchiveTrip(trip.id);
                                                                    }}
                                                                    className="text-slate-400 hover:text-emerald-300 p-1.5 rounded hover:bg-slate-600/50 transition"
                                                                    title="解除封存（移回規劃中）"
                                                                >
                                                                    <ArchiveRestore className="w-3.5 h-3.5" />
                                                                </button>
                                                                <button
                                                                    onClick={(e) => {
                                                                        e.stopPropagation();
                                                                        if (confirm(`確定要刪除旅程「${trip.title}」及其所有預訂與日程嗎？此操作無法復原。`)) {
                                                                            deleteTrip(trip.id);
                                                                        }
                                                                    }}
                                                                    className="text-slate-400 hover:text-rose-400 p-1.5 rounded hover:bg-slate-600/50 transition"
                                                                    title="刪除旅程"
                                                                >
                                                                    <Trash2 className="w-3.5 h-3.5" />
                                                                </button>
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>
                    )}
                </div>

                {/* 3. Right Toolbar: Offline Toggle, Export/Import & Google Auth Hub */}
                <div className="flex items-center gap-2">
                    {/* 手動離線模式開關 */}
                    <button
                        type="button"
                        onClick={handleToggleOfflineMode}
                        title={manualOffline ? '目前為手動離線模式，點擊恢復連線' : '點擊切換為全 App 離線模式'}
                        className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold border transition ${
                            manualOffline
                                ? 'bg-amber-500/20 text-amber-300 border-amber-400/50 hover:bg-amber-500/30'
                                : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                        }`}
                    >
                        {manualOffline ? <WifiOff className="w-3.5 h-3.5" /> : <Wifi className="w-3.5 h-3.5 text-emerald-400" />}
                        <span className="hidden md:inline">{manualOffline ? t('header.offline', '離線模式') : t('header.online', '線上')}</span>
                    </button>

                    {/* 全域「探索與足跡」下拉選單 (Collections 口袋庫 / Vacay 特休連假) */}
                    {!isSharedView && (
                        <div className="relative">
                            <button
                                type="button"
                                onClick={() => setIsExploreMenuOpen((v) => !v)}
                                title="探索與足跡（Collections 口袋庫 / Vacay 特休連假）"
                                className="flex items-center gap-1 px-2 py-1.5 bg-slate-800 hover:bg-slate-700 border border-amber-500/30 rounded-lg text-xs font-bold text-amber-300 transition"
                            >
                                <Bookmark className="w-3.5 h-3.5 text-amber-400" />
                                <span className="hidden xl:inline">探索</span>
                                <ChevronDown className="w-3 h-3 text-slate-400" />
                            </button>
                            {isExploreMenuOpen && (
                                <div className="absolute right-0 mt-2 w-52 bg-slate-800 border border-slate-700 rounded-xl shadow-2xl py-1.5 px-1.5 z-50 space-y-1">
                                    <button
                                        type="button"
                                        onClick={() => { setIsExploreMenuOpen(false); setIsCollectionsOpen(true); }}
                                        className="w-full px-2.5 py-2 rounded-lg text-left text-xs font-bold text-amber-200 hover:bg-slate-700 flex items-center gap-2"
                                    >
                                        <span>📌</span>
                                        <span>Collections 口袋景點庫</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => { setIsExploreMenuOpen(false); setIsVacayOpen(true); }}
                                        className="w-full px-2.5 py-2 rounded-lg text-left text-xs font-bold text-emerald-200 hover:bg-slate-700 flex items-center gap-2"
                                    >
                                        <span>🗓️</span>
                                        <span>Vacay 特休連假規劃</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => { setIsExploreMenuOpen(false); setIsAtlasOpen(true); }}
                                        className="w-full px-2.5 py-2 rounded-lg text-left text-xs font-bold text-sky-200 hover:bg-slate-700 flex items-center gap-2"
                                    >
                                        <span>🗺️</span>
                                        <span>Atlas 世界足跡統計</span>
                                    </button>
                                </div>
                            )}
                        </div>
                    )}

                    {/* 外觀主題與語系設定 */}
                    <button
                        type="button"
                        onClick={() => setIsAppearanceOpen(true)}
                        title={t('appearance.title', '外觀主題與語系設定')}
                        className="p-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg text-slate-300 hover:text-white transition"
                    >
                        <Palette className="w-3.5 h-3.5" />
                    </button>

                    {/* 頂部 ? 快速上手指南 */}
                    <button
                        type="button"
                        onClick={() => setIsHelpOpen(true)}
                        title={t('help.title', '快速上手指南')}
                        className="p-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg text-slate-300 hover:text-white transition"
                    >
                        <HelpCircle className="w-3.5 h-3.5" />
                    </button>

                    {/* Cloudflare 雲端同步安心狀態膠囊 (自動偵測 D1 Hybrid / KV，僅在已設定 API 頻道且非唯讀模式時顯示) */}
                    {kvSyncMeta.configured && !isSharedView && (
                        <div className="relative" ref={kvMenuRef}>
                            <button
                                type="button"
                                onClick={() => setIsKvMenuOpen((v) => !v)}
                                disabled={isKvSyncing}
                                title={`雲端同步頻道：${kvSyncMeta.channel}（${kvSyncMeta.storageEngine === 'd1-hybrid' ? 'D1 強一致' : 'KV'} · 點擊展開拉取 / 推送選單）`}
                                className="flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700/90 border border-emerald-500/40 rounded-lg text-xs font-bold text-emerald-300 transition shadow-xs disabled:opacity-60"
                            >
                                {isKvSyncing ? (
                                    <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                                ) : (
                                    <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
                                )}
                                <Cloud className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                <span className="hidden md:inline max-w-[96px] truncate">{kvSyncMeta.channel}</span>
                                {kvSyncMeta.revision > 0 && (
                                    <span className="hidden xl:inline font-mono text-[10px] text-emerald-200/80">v{kvSyncMeta.revision}</span>
                                )}
                                {onlineCount > 0 && (
                                    <span className="hidden lg:inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/20 text-[10px] font-bold text-emerald-200">
                                        {onlineCount} 在線
                                    </span>
                                )}
                                <ChevronDown className="w-3 h-3 text-slate-400" />
                            </button>

                            {isKvMenuOpen && (
                                <div className="absolute right-0 mt-2 w-72 bg-slate-800 border border-slate-700 rounded-xl shadow-2xl py-2 z-50 animate-in fade-in zoom-in-95 duration-100">
                                    <div className="px-3.5 py-2 border-b border-slate-700/80">
                                        <div className="flex items-center justify-between gap-2 text-xs font-bold text-white">
                                            <span className="flex items-center gap-1.5 truncate">
                                                <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
                                                <span className="truncate">雲端頻道：{kvSyncMeta.channel}</span>
                                            </span>
                                            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-700 text-emerald-300 shrink-0">
                                                v{kvSyncMeta.revision || 0}
                                            </span>
                                        </div>
                                        <div className="flex items-center justify-between gap-2 mt-1.5">
                                            <span className="text-[11px] text-slate-400">
                                                拉取模式：{kvSyncMeta.importMode === 'replace' ? '覆寫 (replace)' : '合併 (merge)'}
                                                {kvSyncMeta.lastSyncTime ? ` · ${kvSyncMeta.lastSyncTime}` : ''}
                                            </span>
                                            {kvSyncMeta.cfHealth?.version && (
                                                <span className="font-mono text-[10px] text-slate-400 shrink-0">
                                                    Worker v{kvSyncMeta.cfHealth.version}
                                                </span>
                                            )}
                                        </div>
                                        {kvSyncMeta.cfHealth && (
                                            <div className="mt-2 pt-2 border-t border-slate-700/60">
                                                <div className="text-[10px] font-bold text-slate-400 mb-1.5 flex items-center justify-between">
                                                    <span>☁️ Cloudflare 全棧引擎</span>
                                                    {onlineCount > 0 && (
                                                        <span className="text-emerald-300">🟢 {onlineCount} 人即時連線中</span>
                                                    )}
                                                </div>
                                                <div className="flex flex-wrap gap-1">
                                                    {[
                                                        { on: kvSyncMeta.cfHealth.d1Bound, label: 'D1 強一致', cls: 'bg-sky-500/20 text-sky-300 border-sky-400/30' },
                                                        { on: kvSyncMeta.cfHealth.r2Bound, label: 'R2 媒體', cls: 'bg-amber-500/20 text-amber-300 border-amber-400/30' },
                                                        { on: kvSyncMeta.cfHealth.aiBound, label: 'Workers AI', cls: 'bg-violet-500/20 text-violet-300 border-violet-400/30' },
                                                        { on: kvSyncMeta.cfHealth.doBound, label: 'DO 即時室', cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-400/30' },
                                                        { on: kvSyncMeta.cfHealth.lineConfigured, label: 'LINE 推播', cls: 'bg-green-500/20 text-green-300 border-green-400/30' },
                                                        { on: kvSyncMeta.cfHealth.resendConfigured, label: 'Resend 信件', cls: 'bg-indigo-500/20 text-indigo-300 border-indigo-400/30' },
                                                    ].map((item) => (
                                                        <span
                                                            key={item.label}
                                                            className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${
                                                                item.on
                                                                    ? item.cls
                                                                    : 'bg-slate-700/50 text-slate-500 border-slate-700 line-through'
                                                            }`}
                                                        >
                                                            {item.on ? '✓ ' : ''}{item.label}
                                                        </span>
                                                    ))}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                    <div className="py-1 px-1.5 space-y-1">
                                        <button
                                            type="button"
                                            onClick={handleQuickKvPull}
                                            disabled={isKvSyncing}
                                            className="w-full px-2.5 py-2 rounded-lg text-left text-xs font-bold text-indigo-200 hover:bg-indigo-600/30 flex items-center gap-2 transition disabled:opacity-50"
                                        >
                                            <CloudDownload className="w-4 h-4 text-indigo-400 shrink-0" />
                                            <span>立即從雲端拉取同步</span>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={handleQuickKvPush}
                                            disabled={isKvSyncing}
                                            className="w-full px-2.5 py-2 rounded-lg text-left text-xs font-bold text-emerald-200 hover:bg-emerald-600/30 flex items-center gap-2 transition disabled:opacity-50"
                                        >
                                            <CloudUpload className="w-4 h-4 text-emerald-400 shrink-0" />
                                            <span>將目前行程推送至雲端</span>
                                        </button>
                                        {(kvSyncMeta.cfHealth?.lineConfigured || kvSyncMeta.cfHealth?.resendConfigured) && (
                                            <button
                                                type="button"
                                                disabled={isSendingNotifyTest}
                                                onClick={async () => {
                                                    const cfg = getStoredApiSyncConfig();
                                                    if (!cfg.endpointUrl || !cfg.apiToken) return;
                                                    setIsSendingNotifyTest(true);
                                                    try {
                                                        const base = cfg.endpointUrl.replace(/\/+$/, '');
                                                        const res = await fetch(
                                                            `${base}/api/v1/notify/test?channel=${encodeURIComponent(cfg.channel || 'default')}&dryRun=true`,
                                                            {
                                                                method: 'POST',
                                                                headers: { Authorization: `Bearer ${cfg.apiToken}` },
                                                            }
                                                        );
                                                        const data = await res.json().catch(() => ({}));
                                                        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
                                                        const providers = [
                                                            data.configuredProviders?.line && 'LINE',
                                                            data.configuredProviders?.resend && 'Resend',
                                                        ].filter(Boolean).join(' + ');
                                                        toast.success(`推播預檢通過（${providers || '未設定'}）`, {
                                                            description: data.digest?.hasContent
                                                                ? `今日摘要含 ${data.digest.counts?.activities || 0} 活動 / ${data.digest.counts?.flights || 0} 航班`
                                                                : '今日無排定行程（每日 08:15 自動檢查推播）',
                                                        });
                                                    } catch (err) {
                                                        toast.error(`推播預檢失敗：${err.message}`);
                                                    } finally {
                                                        setIsSendingNotifyTest(false);
                                                    }
                                                }}
                                                className="w-full px-2.5 py-2 rounded-lg text-left text-xs font-bold text-amber-200 hover:bg-amber-600/20 flex items-center gap-2 transition disabled:opacity-50"
                                            >
                                                <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0" />
                                                <span>{isSendingNotifyTest ? '檢查推播設定中...' : '預檢每日推播 (LINE / Resend)'}</span>
                                            </button>
                                        )}
                                    </div>
                                    <div className="pt-1 mt-1 border-t border-slate-700/80 px-1.5">
                                        <button
                                            type="button"
                                            onClick={() => { setIsKvMenuOpen(false); setIsExportModalOpen(true); }}
                                            className="w-full px-2.5 py-1.5 rounded-lg text-left text-[11px] font-semibold text-slate-300 hover:bg-slate-700/70 transition"
                                        >
                                            ⚙️ 開啟完整 API 同步設定
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {/* 匯入匯出與手冊按鈕 */}
                    <button
                        onClick={() => setIsExportModalOpen(true)}
                        title="JSON 整包匯入、景點匯入、行事曆/航跡匯出、日期平移與手冊"
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 rounded-lg text-xs font-bold text-white transition shadow-sm"
                    >
                        <Share2 className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">{t('header.exportImport', '匯入匯出 & 手冊')}</span>
                    </button>

                    {/* Google 帳號與雲端同步中心 (未設定 Client ID 或唯讀分享模式時自動隱藏) */}
                    {(Boolean(CONFIG.googleClientId) || Boolean(accessToken)) && !isSharedView && (
                        <div className="flex items-center pl-1 border-l border-slate-800">
                            {!accessToken ? (
                                <button
                                    onClick={() => login()}
                                    className="flex items-center gap-2 px-3 py-1.5 bg-white hover:bg-slate-100 text-slate-800 font-bold text-xs rounded-lg shadow-sm transition active:scale-95 border border-slate-200"
                                    title="登入 Google 帳號以啟用雲端備份與日曆同步"
                                >
                                    <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24">
                                        <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
                                        <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
                                        <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"/>
                                        <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"/>
                                    </svg>
                                    <span>Google 登入</span>
                                </button>
                            ) : (
                                <div className="relative">
                                    <button
                                        onClick={() => setIsUserMenuOpen(!isUserMenuOpen)}
                                        className="flex items-center gap-2 bg-slate-800 hover:bg-slate-700/80 border border-slate-700 px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-200 transition shadow-sm"
                                    >
                                        <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                                        <Cloud className="w-3.5 h-3.5 text-emerald-400" />
                                        <span className="hidden sm:inline">Google 已連結</span>
                                        <ChevronDown className="w-3 h-3 text-slate-400" />
                                    </button>

                                    {isUserMenuOpen && (
                                        <div className="absolute right-0 mt-2 w-64 bg-slate-800 border border-slate-700 rounded-xl shadow-2xl py-2 z-50 animate-in fade-in zoom-in-95 duration-100">
                                            <div className="px-3.5 py-2.5 border-b border-slate-700/80">
                                                <div className="flex items-center gap-2 text-xs font-bold text-white">
                                                    <span className="w-2 h-2 rounded-full bg-emerald-400" />
                                                    <span>Google 雲端帳號已連結</span>
                                                </div>
                                                <p className="text-[11px] text-slate-400 mt-0.5">已授權：Google Drive &amp; Calendar</p>
                                            </div>
                                            <div className="py-1 px-1">
                                                <button
                                                    onClick={() => { handleSyncToDrive(); setIsUserMenuOpen(false); }}
                                                    disabled={isSyncing}
                                                    className="w-full text-left px-3 py-2 text-xs font-medium rounded-lg hover:bg-slate-700 text-slate-200 flex items-center justify-between transition disabled:opacity-50"
                                                >
                                                    <span className="flex items-center gap-2">
                                                        <CloudUpload className="w-4 h-4 text-indigo-400" /> 備份旅程至 Google Drive
                                                    </span>
                                                    {isSyncing && <RefreshCw className="w-3 h-3 animate-spin text-amber-400" />}
                                                </button>
                                                <button
                                                    onClick={() => { handleLoadFromDrive(); setIsUserMenuOpen(false); }}
                                                    disabled={isSyncing}
                                                    className="w-full text-left px-3 py-2 text-xs font-medium rounded-lg hover:bg-slate-700 text-slate-200 flex items-center gap-2 transition disabled:opacity-50"
                                                >
                                                    <CloudDownload className="w-4 h-4 text-emerald-400" /> 從 Google Drive 還原旅程
                                                </button>
                                                <button
                                                    onClick={() => { handleSyncToCalendar(); setIsUserMenuOpen(false); }}
                                                    disabled={isSyncing}
                                                    className="w-full text-left px-3 py-2 text-xs font-medium rounded-lg hover:bg-slate-700 text-slate-200 flex items-center gap-2 transition disabled:opacity-50"
                                                >
                                                    <Calendar className="w-4 h-4 text-blue-400" /> 一鍵同步至 Google 日曆
                                                </button>
                                            </div>
                                            <div className="border-t border-slate-700/80 pt-1 mt-1 px-1">
                                                <button
                                                    onClick={() => { logout(); setIsUserMenuOpen(false); }}
                                                    className="w-full text-left px-3 py-2 text-xs font-semibold rounded-lg hover:bg-red-500/10 text-red-400 flex items-center gap-2 transition"
                                                >
                                                    <LogOut className="w-4 h-4" /> 登出 Google 帳號
                                                </button>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </div>

            {/* 系統運行環境與狀態 Modal */}
            {isStatusModalOpen && typeof document !== 'undefined' && document.body && createPortal(
                <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-[60] flex items-center justify-center p-4">
                    <div className="bg-slate-800 border border-slate-700 rounded-2xl max-w-md w-full p-6 shadow-2xl text-slate-100 animate-in fade-in zoom-in-95 duration-150">
                        <div className="flex items-center justify-between mb-4 pb-2 border-b border-slate-700">
                            <h3 className="text-base font-bold flex items-center gap-2 text-white">
                                <ShieldCheck className="w-5 h-5 text-indigo-400" /> 系統運行環境與就緒狀態
                            </h3>
                            <button onClick={() => setIsStatusModalOpen(false)} className="text-slate-400 hover:text-white">
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        <div className="space-y-3 text-xs">
                            <div className="bg-slate-900/70 p-3 rounded-xl border border-slate-700/60">
                                <div className="font-semibold text-slate-300 mb-1 flex items-center justify-between">
                                    <span>本地沙盒離線存儲</span>
                                    <span className="text-emerald-400 font-bold">100% 離線就緒</span>
                                </div>
                                <p className="text-slate-400 text-[11px] leading-relaxed">
                                    資料優先持久化至本地 IndexedDB 與 LocalStorage，無網路亦可順暢規劃。
                                </p>
                            </div>
                            <div className="bg-slate-900/70 p-3 rounded-xl border border-slate-700/60">
                                <div className="font-semibold text-slate-300 mb-1 flex items-center justify-between">
                                    <span>向量圖資引擎 (MapLibre GL)</span>
                                    <span className="text-emerald-400 font-bold">免 Token 正常運作</span>
                                </div>
                                <p className="text-slate-400 text-[11px] leading-relaxed">
                                    支援 OSM 標準底圖、Carto Voyager 商業街圖與 OpenFreeMap 向量圖資。
                                </p>
                            </div>
                            <div className="bg-slate-900/70 p-3 rounded-xl border border-slate-700/60">
                                <div className="font-semibold text-slate-300 mb-1 flex items-center justify-between">
                                    <span>Google 雲端同步與備份</span>
                                    <span className={accessToken ? 'text-emerald-400 font-bold' : 'text-slate-400'}>
                                        {accessToken ? '已連線' : '未登入 (可選)'}
                                    </span>
                                </div>
                                <p className="text-slate-400 text-[11px] leading-relaxed">
                                    登入 Google 帳號後，可手動將所有行程備份至 Google Drive 或同步至 Google Calendar。
                                </p>
                            </div>
                            {configWarnings && configWarnings.length > 0 && (
                                <div className="bg-amber-950/30 p-3 rounded-xl border border-amber-500/30 text-amber-200">
                                    <div className="font-bold flex items-center gap-1.5 mb-1 text-amber-300">
                                        <Info className="w-3.5 h-3.5" /> 系統配置提示
                                    </div>
                                    <ul className="list-disc pl-4 space-y-1 text-[11px]">
                                        {configWarnings.map((warn, i) => (
                                            <li key={i}>{warn}</li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                        </div>
                        <div className="mt-5 pt-3 border-t border-slate-700 flex justify-end">
                            <button
                                onClick={() => setIsStatusModalOpen(false)}
                                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white font-bold rounded-lg text-xs transition"
                            >
                                關閉
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* Create Trip Modal */}
            {isCreateModalOpen && typeof document !== 'undefined' && document.body && createPortal(
                <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-[60] flex items-center justify-center p-4">
                    <div className="bg-slate-800 border border-slate-700 rounded-2xl max-w-md w-full p-6 shadow-2xl text-slate-100 animate-in fade-in zoom-in-95 duration-150">
                        <h3 className="text-lg font-bold mb-4 flex items-center gap-2">
                            <Calendar className="w-5 h-5 text-indigo-400" /> 建立新旅程
                        </h3>
                        <form onSubmit={handleCreateSubmit} className="space-y-4">
                            <div>
                                <label className="block text-xs font-bold text-slate-400 mb-1">旅程名稱</label>
                                <input
                                    type="text"
                                    required
                                    placeholder="例如：2025 東京富士山賞櫻"
                                    value={newTitle}
                                    onChange={(e) => setNewTitle(e.target.value)}
                                    className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
                                />
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs font-bold text-slate-400 mb-1">出發日期</label>
                                    <input
                                        type="date"
                                        required
                                        value={newStartDate}
                                        onChange={(e) => setNewStartDate(e.target.value)}
                                        className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-slate-400 mb-1">回程日期</label>
                                    <input
                                        type="date"
                                        required
                                        value={newEndDate}
                                        onChange={(e) => setNewEndDate(e.target.value)}
                                        className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
                                    />
                                </div>
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-slate-400 mb-1">結算基準幣別</label>
                                <select
                                    value={newCurrency}
                                    onChange={(e) => setNewCurrency(e.target.value)}
                                    className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
                                >
                                    <option value="TWD">TWD - 新台幣 (預設)</option>
                                    <option value="JPY">JPY - 日圓</option>
                                    <option value="USD">USD - 美元</option>
                                    <option value="EUR">EUR - 歐元</option>
                                    <option value="KRW">KRW - 韓元</option>
                                    <option value="THB">THB - 泰銖</option>
                                </select>
                            </div>
                            <div className="flex justify-end gap-3 pt-3 border-t border-slate-700/60">
                                <button
                                    type="button"
                                    onClick={() => setIsCreateModalOpen(false)}
                                    className="px-4 py-2 rounded-lg text-sm text-slate-400 hover:text-white"
                                >
                                    取消
                                </button>
                                <button
                                    type="submit"
                                    className="px-5 py-2 bg-indigo-600 hover:bg-indigo-500 rounded-lg text-sm font-bold text-white shadow-lg shadow-indigo-600/30 transition"
                                >
                                    建立旅程
                                </button>
                            </div>
                        </form>
                    </div>
                </div>,
                document.body
            )}

            {/* 編輯現有旅程 Modal */}
            {editingTrip && typeof document !== 'undefined' && document.body && createPortal(
                <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[60] flex items-center justify-center p-4">
                    <div className="bg-slate-800 border border-slate-700 rounded-2xl max-w-md w-full p-6 shadow-2xl text-white animate-in fade-in zoom-in-95 duration-150">
                        <div className="flex items-center justify-between mb-4 border-b border-slate-700/60 pb-3">
                            <h3 className="font-bold text-base flex items-center gap-2">
                                <Edit2 className="w-4 h-4 text-indigo-400" />
                                <span>編輯旅程資訊</span>
                            </h3>
                            <button
                                onClick={() => setEditingTrip(null)}
                                className="text-slate-400 hover:text-white"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>
                        <form onSubmit={handleEditSubmit} className="space-y-4">
                            <div>
                                <label className="block text-xs font-bold text-slate-400 mb-1">旅程名稱</label>
                                <input
                                    type="text"
                                    required
                                    value={editTitle}
                                    onChange={(e) => setEditTitle(e.target.value)}
                                    className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
                                />
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs font-bold text-slate-400 mb-1">出發日期</label>
                                    <input
                                        type="date"
                                        required
                                        value={editStartDate}
                                        onChange={(e) => setEditStartDate(e.target.value)}
                                        className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-slate-400 mb-1">回程日期</label>
                                    <input
                                        type="date"
                                        required
                                        value={editEndDate}
                                        onChange={(e) => setEditEndDate(e.target.value)}
                                        className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
                                    />
                                </div>
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-slate-400 mb-1">結算基準幣別</label>
                                <select
                                    value={editCurrency}
                                    onChange={(e) => setEditCurrency(e.target.value)}
                                    className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
                                >
                                    <option value="TWD">TWD - 新台幣</option>
                                    <option value="JPY">JPY - 日圓</option>
                                    <option value="USD">USD - 美元</option>
                                    <option value="EUR">EUR - 歐元</option>
                                    <option value="KRW">KRW - 韓元</option>
                                    <option value="THB">THB - 泰銖</option>
                                </select>
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-slate-400 mb-1">旅程狀態</label>
                                <select
                                    value={editStatus}
                                    onChange={(e) => setEditStatus(e.target.value)}
                                    className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
                                >
                                    <option value="planning">規劃中 (依行程日期自動運作)</option>
                                    <option value="ongoing">進行中 (手動指定)</option>
                                    <option value="completed">已結束 (行程結束)</option>
                                    <option value="archived">已封存 (封存收納)</option>
                                </select>
                            </div>
                            <div className="flex justify-end gap-3 pt-3 border-t border-slate-700/60">
                                <button
                                    type="button"
                                    onClick={() => setEditingTrip(null)}
                                    className="px-4 py-2 rounded-lg text-sm text-slate-400 hover:text-white"
                                >
                                    取消
                                </button>
                                <button
                                    type="submit"
                                    className="px-5 py-2 bg-indigo-600 hover:bg-indigo-500 rounded-lg text-sm font-bold text-white shadow-lg shadow-indigo-600/30 transition"
                                >
                                    儲存修改
                                </button>
                            </div>
                        </form>
                    </div>
                </div>,
                document.body
            )}

            {/* 匯入匯出與手冊 Modal */}
            <ExportImportModal
                isOpen={isExportModalOpen}
                onClose={() => setIsExportModalOpen(false)}
            />
            <ConflictResolutionModal
                conflict={activeConflict}
                isResolving={isResolvingConflict}
                onResolve={handleResolveConflict}
                onClose={() => setActiveConflict(null)}
            />
            <AppearanceSettingsModal isOpen={isAppearanceOpen} onClose={() => setIsAppearanceOpen(false)} />
            <QuickHelpModal isOpen={isHelpOpen} onClose={() => setIsHelpOpen(false)} />
            {isCollectionsOpen && (
                <Suspense fallback={null}>
                    <CollectionsDrawer isOpen={isCollectionsOpen} onClose={() => setIsCollectionsOpen(false)} />
                </Suspense>
            )}
            {isVacayOpen && (
                <Suspense fallback={null}>
                    <VacayModal isOpen={isVacayOpen} onClose={() => setIsVacayOpen(false)} />
                </Suspense>
            )}
            {isAtlasOpen && (
                <Suspense fallback={null}>
                    <AtlasModal isOpen={isAtlasOpen} onClose={() => setIsAtlasOpen(false)} />
                </Suspense>
            )}
        </header>
    );
}
