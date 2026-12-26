/**
 * TrekHeader.jsx
 * 現代化頂部導航列：包含旅程切換器 (Trip Switcher)、新旅程建立、
 * 雙欄佈局視角切換器、以及 Google Drive 雲端同步狀態
 */

import React, { useState, useEffect, useRef, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { 
    Compass, 
    Calendar, 
    ChevronDown, 
    Cloud, 
    Check, 
    RefreshCw,
    Share2,
    LogIn,
    LogOut,
    CloudUpload,
    CloudDownload,
    ShieldCheck,
    ShieldAlert,
    Info,
    X,
    Wifi,
    WifiOff,
    Palette,
    HelpCircle,
    Briefcase,
    CalendarDays,
    Globe,
    Bookmark,
    Users,
    CheckSquare,
    History,
    Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';
import { useTrek } from '../../contexts/TrekContext';
import { useUIContext } from '../../contexts/UIContext';
import { useSyncContext } from '../../contexts/SyncContext';
import { isManualOfflineMode, setManualOfflineMode, subscribeOfflineMode, isEffectivelyOffline } from '../../services/sync/offlineModeService';
import { flushOfflineOutbox, resolveOutboxConflict } from '../../services/sync/offlineOutboxService';
import {
    getStoredApiSyncConfig,
    getLastSyncedRevision,
    setLastSyncedRevision,
    pullFromIngestApi,
    pushToIngestApi,
    connectTripRealtime,
    listRemoteChannels,
} from '../../services/api/ingestApiService';
import {
    parseUnifiedJsonInput,
    executeUnifiedJsonImport,
    buildFullJsonExport,
} from '../../services/import/jsonTripImportService';
import { placeItemRepo, packingRepo, expenseRepo, todoRepo, journalRepo, collabItemRepo, settlementLogRepo, syncOutboxRepo, withRemoteSyncGuard } from '../../services/db';
import { isValidSyncChannel, suggestSyncChannel, deriveOwnerSlug } from '../../utils/channelSlug';
import {
    useTicketDataContext,
    useHotelDataContext,
    useActivityDataContext,
    useOverrideDataContext,
} from '../../contexts/DataContext';
import { CONFIG } from '../../constants/config';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
const ExportImportModal = lazyWithRetry(() => import('./ExportImportModal'));
import ConflictResolutionModal from './ConflictResolutionModal';
import AppearanceSettingsModal from './AppearanceSettingsModal';
import QuickHelpModal from './QuickHelpModal';
const TeamAuthModal = lazyWithRetry(() => import('./TeamAuthModal'));
const OfflineEmergencyCardModal = lazyWithRetry(() => import('./companion/OfflineEmergencyCardModal'));
import { useAccessibleDialog } from '../common/AccessibleModal';
import { useI18n } from '../../i18n';
import { createAutoPushController } from '../../services/sync/autoPushSyncService';
import { fetchTeamAuthMe, getStoredTeamJwt, getStoredTeamUser, logoutTeamSession, resolveSyncAuthContext, resolveTeamApiBaseUrl } from '../../services/auth/teamAuthService';
import { fetchGoogleMapsQuota } from '../../services/map/googleMapsProxyService';

const TREK_HUB_TABS = new Set(['vacay', 'atlas', 'collections', 'journal']);
const TREK_TOP_NAV = [
    { id: 'trips', labelKey: 'nav.myTrips', subKey: 'nav.myTripsSub', icon: Briefcase, isHub: false },
    { id: 'vacay', labelKey: 'nav.vacay', subKey: 'nav.vacaySub', icon: CalendarDays, isHub: true },
    { id: 'atlas', labelKey: 'nav.atlas', subKey: 'nav.atlasSub', icon: Globe, isHub: true },
    { id: 'collections', labelKey: 'nav.collections', subKey: 'nav.collectionsSub', icon: Bookmark, isHub: true },
    { id: 'journal', labelKey: 'nav.journey', subKey: 'nav.journeySub', icon: Compass, isHub: true },
];

export default function TrekHeader() {
    const { t } = useI18n();
    const { 
        trips = [],
        activeTrip, 
        dayPlans = [],
        reservations = [],
        refreshTrips,
        updateTrip,
        isSharedView,
    } = useTrek();

    // 目前旅程綁定之專屬雲端頻道（空字串代表純本地未綁定草稿）
    const boundChannel = isValidSyncChannel(activeTrip?.syncChannel) ? activeTrip.syncChannel.trim() : '';
    const activeTripIdRef = useRef(activeTrip?.id || null);
    activeTripIdRef.current = activeTrip?.id || null;

    const { activeTab, setActiveTab, workspaceTabs = {}, configWarnings } = useUIContext();
    const { 
        accessToken, 
        login, 
        logout, 
        isSyncing, 
        syncHistory = [],
        handleSyncToDrive, 
        handleLoadFromDrive, 
        handleSyncToCalendar,
        handleSyncToTasks,
    } = useSyncContext();

    const [showGoogleSyncHistory, setShowGoogleSyncHistory] = useState(false);

    const [isExportModalOpen, setIsExportModalOpen] = useState(false);
    const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
    const [isStatusModalOpen, setIsStatusModalOpen] = useState(false);
    const [isSosModalOpen, setIsSosModalOpen] = useState(false);
    const { dialogProps: statusDialogProps } = useAccessibleDialog({
        isOpen: isStatusModalOpen,
        onClose: () => setIsStatusModalOpen(false),
    });
    const [manualOffline, setManualOffline] = useState(() => isManualOfflineMode());
    const [activeConflict, setActiveConflict] = useState(null);
    const [isResolvingConflict, setIsResolvingConflict] = useState(false);
    const [isAppearanceOpen, setIsAppearanceOpen] = useState(false);
    const [isHelpOpen, setIsHelpOpen] = useState(false);
    const [isTeamAuthOpen, setIsTeamAuthOpen] = useState(false);
    const [pendingInvite, setPendingInvite] = useState({ inviteCode: '', channel: '' });
    const [teamUser, setTeamUser] = useState(() => getStoredTeamUser());
    const [isKvMenuOpen, setIsKvMenuOpen] = useState(false);
    const [isKvSyncing, setIsKvSyncing] = useState(false);
    const [kvSyncMeta, setKvSyncMeta] = useState(() => {
        const cfg = getStoredApiSyncConfig();
        const endpoint = resolveTeamApiBaseUrl(cfg.endpointUrl || '');
        const hasAuth = Boolean(cfg.apiToken || getStoredTeamUser() || getStoredTeamJwt());
        return {
            configured: Boolean(endpoint && hasAuth),
            endpointUrl: endpoint,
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
    const [onlineMembers, setOnlineMembers] = useState([]);
    const [isSendingNotifyTest, setIsSendingNotifyTest] = useState(false);
    const [mapsQuota, setMapsQuota] = useState(null);
    const [isLoadingMapsQuota, setIsLoadingMapsQuota] = useState(false);
    const [outboxItems, setOutboxItems] = useState([]);
    const [isFlushingOutbox, setIsFlushingOutbox] = useState(false);

    const refreshOutboxCount = async () => {
        try {
            const pending = await syncOutboxRepo.getPending();
            setOutboxItems(Array.isArray(pending) ? pending : []);
        } catch {
            // ignore
        }
    };

    const ticketContext = useTicketDataContext();
    const hotelContext = useHotelDataContext();
    const activityContext = useActivityDataContext();
    const overrideContext = useOverrideDataContext();

    const refreshKvMeta = (overrideChannel = null) => {
        const cfg = getStoredApiSyncConfig();
        const endpoint = resolveTeamApiBaseUrl(cfg.endpointUrl || '');
        const hasAuth = Boolean(cfg.apiToken || teamUser || getStoredTeamUser() || getStoredTeamJwt());
        const effectiveCh = overrideChannel !== null
            ? overrideChannel
            : (isValidSyncChannel(activeTrip?.syncChannel) ? activeTrip.syncChannel.trim() : '');
        setKvSyncMeta((prev) => ({
            ...prev,
            configured: Boolean(endpoint && hasAuth),
            endpointUrl: endpoint,
            channel: effectiveCh,
            importMode: cfg.importMode || 'merge',
            revision: effectiveCh ? getLastSyncedRevision(effectiveCh) : 0,
        }));
    };

    useEffect(() => {
        if (!isExportModalOpen) refreshKvMeta(boundChannel);
    }, [isExportModalOpen, boundChannel, activeTrip?.id, teamUser]);

    const refreshKvMetaRef = useRef(refreshKvMeta);
    refreshKvMetaRef.current = refreshKvMeta;

    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        const onOpenTeamAuth = (e) => {
            const detail = e?.detail || {};
            if (detail.inviteCode) {
                setPendingInvite({
                    inviteCode: String(detail.inviteCode || '').trim(),
                    channel: String(detail.channel || '').trim(),
                });
            }
            setIsTeamAuthOpen(true);
        };
        window.addEventListener('treklite:open-team-auth', onOpenTeamAuth);
        return () => window.removeEventListener('treklite:open-team-auth', onOpenTeamAuth);
    }, []);

    const kvMenuRef = useRef(null);
    const userMenuRef = useRef(null);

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

    useEffect(() => {
        refreshOutboxCount();
        if (typeof window === 'undefined') return undefined;
        const onRefresh = () => { refreshOutboxCount(); };
        window.addEventListener('treklite:sync-revision-updated', onRefresh);
        window.addEventListener('online', onRefresh);
        return () => {
            window.removeEventListener('treklite:sync-revision-updated', onRefresh);
            window.removeEventListener('online', onRefresh);
        };
    }, [isKvMenuOpen, manualOffline]);

    const handleRetryOutbox = async () => {
        if (isFlushingOutbox || isEffectivelyOffline()) return;
        const { endpointUrl, apiToken, hasAuth } = resolveSyncAuthContext({ overrideTeamUser: teamUser || getStoredTeamUser() });
        if (!endpointUrl || !hasAuth) {
            toast.error(t('header.outboxNeedAuth'));
            return;
        }
        setIsFlushingOutbox(true);
        try {
            const res = await flushOfflineOutbox({ endpointUrl, apiToken });
            await refreshOutboxCount();
            refreshKvMeta();
            if (res.conflicts?.length > 0) {
                setActiveConflict(res.conflicts[0]);
                toast.warning(t('header.outboxConflictFound', { count: res.conflicts.length }));
            } else if (res.flushed > 0) {
                toast.success(t('header.outboxFlushedSuccess', { count: res.flushed }));
            } else {
                toast.info(t('header.outboxEmpty'));
            }
        } catch (err) {
            toast.error(err?.message || t('header.outboxRetryFailed'));
        } finally {
            setIsFlushingOutbox(false);
        }
    };

    const handleDiscardOutbox = async () => {
        try {
            await syncOutboxRepo.clearAll();
            setOutboxItems([]);
            toast.success(t('header.outboxCleared'));
        } catch (err) {
            toast.error(err?.message || '清除待同步項目失敗');
        }
    };

    // 展開雲端選單且 Worker 已啟用 Google Maps 代理時，讀取本月免費配額用量
    useEffect(() => {
        if (!isKvMenuOpen || !kvSyncMeta.cfHealth?.googleMapsProxyConfigured || isEffectivelyOffline()) {
            return undefined;
        }
        let cancelled = false;
        setIsLoadingMapsQuota(true);
        fetchGoogleMapsQuota()
            .then((data) => {
                if (!cancelled && data?.buckets) {
                    setMapsQuota(data);
                }
            })
            .catch(() => {})
            .finally(() => {
                if (!cancelled) setIsLoadingMapsQuota(false);
            });
        return () => {
            cancelled = true;
        };
    }, [isKvMenuOpen, kvSyncMeta.cfHealth?.googleMapsProxyConfigured, manualOffline]);

    // 即時監聽全站同步版本更新事件（App 自動拉取、切換旅程或 ExportImportModal 推拉後立即同步頂部 vN 徽章）
    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        const onSyncUpdated = () => refreshKvMetaRef.current?.();
        const onActiveChannelChanged = (ev) => refreshKvMetaRef.current?.(ev?.detail?.channel ?? '');
        const onTeamAuthChanged = (ev) => setTeamUser(ev?.detail?.user ?? getStoredTeamUser());
        window.addEventListener('treklite:sync-revision-updated', onSyncUpdated);
        window.addEventListener('treklite:active-channel-changed', onActiveChannelChanged);
        window.addEventListener('treklite:team-auth-changed', onTeamAuthChanged);
        if (!isEffectivelyOffline() && resolveTeamApiBaseUrl()) {
            fetchTeamAuthMe().then((res) => {
                if (res?.authenticated && res.user) setTeamUser(res.user);
            }).catch(() => {});
        }
        return () => {
            window.removeEventListener('treklite:sync-revision-updated', onSyncUpdated);
            window.removeEventListener('treklite:active-channel-changed', onActiveChannelChanged);
            window.removeEventListener('treklite:team-auth-changed', onTeamAuthChanged);
        };
    }, []);

    const realtimePullRef = useRef(null);
    realtimePullRef.current = async (targetRev) => {
        const { cfg, endpointUrl, storedApiToken, apiToken: effectiveToken, hasTeamSession, hasAuth } = resolveSyncAuthContext({ overrideTeamUser: teamUser || getStoredTeamUser() });
        const targetChannel = boundChannel;
        const targetTripId = activeTrip?.id || null;
        if (!endpointUrl || !hasAuth || !targetChannel || !targetTripId) return;
        const localRev = getLastSyncedRevision(targetChannel);
        if (targetRev && targetRev <= localRev) return;
        // P1-12：若本頻道尚有未送出的離線 Outbox 待同步項目，略過自動拉取以免無條件覆寫本機尚未送出的修改
        try {
            const pendingOutbox = await syncOutboxRepo.getPending();
            if (Array.isArray(pendingOutbox) && pendingOutbox.some((it) => (it?.channel || '') === targetChannel)) {
                return;
            }
        } catch { /* ignore */ }
        try {
            const res = await pullFromIngestApi({
                endpointUrl,
                apiToken: effectiveToken,
                channel: targetChannel,
                sinceRevision: localRev,
            });
            // R-03 競態防護：若非同步拉取期間使用者已切換至別趟旅程，直接捨棄不覆蓋
            if (activeTripIdRef.current !== targetTripId) return;
            if (!res?.data || res.unchanged) return;
            const parsed = parseUnifiedJsonInput(JSON.stringify(res.data), { activeTrip });
            const importRes = await withRemoteSyncGuard(() => executeUnifiedJsonImport({
                parsed,
                activeTrip,
                mode: cfg.importMode || 'merge',
                tripTarget: activeTrip ? 'current' : 'new',
                dataSetters: {
                    setTickets: ticketContext.setTickets,
                    setTripLabels: ticketContext.setTripLabels,
                    setTripBudgets: ticketContext.setTripBudgets,
                    setHotels: hotelContext.setHotels,
                    setActivities: activityContext.setActivities,
                    setOverrides: overrideContext.setOverrides,
                },
            }));
            const rev = res.revision || targetRev || 1;
            setLastSyncedRevision(targetChannel, rev);
            await refreshTrips?.(importRes.targetTripId || targetTripId);
            setKvSyncMeta((prev) => ({
                ...prev,
                revision: rev,
                lastSyncTime: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            }));
            toast.info(`已即時同步雲端最新行程 (v${rev})`);
        } catch (err) {
            if (err?.status === 403 && !storedApiToken && hasTeamSession && teamUser?.role === 'user' && !isEffectivelyOffline()) {
                window.dispatchEvent(new CustomEvent('treklite:channel-access-revoked', {
                    detail: { channel: targetChannel, reason: 'http_403' },
                }));
            }
            // 其他背景自動拉取失敗不打斷使用者
        }
    };

    // Phase CF-4 + v0.4.2：建立 Hibernatable WebSocket 即時廣播室連線 + 800ms Auto-Push 細粒度同步
    // D3 + R-02 防護：若目前旅程未綁定 syncChannel（純本地草稿），完全停用 Auto-Push 與 WS 連線
    useEffect(() => {
        const cfg = getStoredApiSyncConfig();
        const endpointUrl = resolveTeamApiBaseUrl(cfg?.endpointUrl || '');
        const effectiveToken = (cfg?.apiToken || getStoredTeamJwt() || '').trim();
        const hasAuth = Boolean(effectiveToken || teamUser);
        if (!boundChannel || !endpointUrl || !hasAuth || isSharedView || manualOffline || isEffectivelyOffline()) {
            setOnlineCount(0);
            setOnlineMembers([]);
            return undefined;
        }
        const activeChannel = boundChannel;

        const applyListOps = (setter, listOps) => {
            if (typeof setter !== 'function' || !listOps.length) return;
            setter((prev) => {
                const base = Array.isArray(prev) ? [...prev] : [];
                for (const op of listOps) {
                    if (op.op === 'delete') {
                        const idx = base.findIndex((x) => String(x?.id) === String(op.id));
                        if (idx >= 0) base.splice(idx, 1);
                    } else if (op.data && typeof op.data === 'object') {
                        const idx = base.findIndex((x) => String(x?.id) === String(op.id));
                        if (idx >= 0) {
                            base[idx] = { ...base[idx], ...op.data, id: op.id };
                        } else {
                            base.push({ ...op.data, id: op.id });
                        }
                    }
                }
                return base;
            });
        };

        const autoPush = createAutoPushController({
            tripId: activeTrip?.id || null,
            channel: activeChannel,
            onRevisionSynced: (rev) => {
                setKvSyncMeta((prev) => ({
                    ...prev,
                    revision: Math.max(prev.revision || 0, rev),
                    lastSyncTime: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
                }));
            },
            onGlobalDataOps: (globalOps) => {
                applyListOps(activityContext.setActivities, globalOps.filter((o) => o.type === 'activities'));
                applyListOps(hotelContext.setHotels, globalOps.filter((o) => o.type === 'hotels'));
                applyListOps(ticketContext.setTickets, globalOps.filter((o) => o.type === 'tickets'));
            },
            onRemoteApplied: (msg) => {
                refreshTrips?.(activeTrip?.id || null);
                if (msg?.actor) {
                    toast.info(`⚡ ${msg.actor} 剛剛同步了 ${msg.ops?.length || 1} 筆行程變更`);
                }
            },
            onConflict: (conflictPayload) => {
                setActiveConflict(conflictPayload);
                toast.warning('⚠️ 偵測到單筆版本衝突 (409)，請於衝突解決視窗選擇要保留的版本');
            },
            onOutboxQueued: (count) => {
                refreshOutboxCount?.();
                toast.info(`📦 已將 ${count} 筆變更暫存至離線佇列，將於恢復連線後自動補送`);
            },
        });

        const disconnect = (kvSyncMeta.doBound || Boolean(teamUser))
            ? connectTripRealtime({
                endpointUrl,
                apiToken: effectiveToken,
                channel: activeChannel,
                onPresence: (count, members = []) => {
                    setOnlineCount(Number(count) || 0);
                    setOnlineMembers(Array.isArray(members) ? members : []);
                },
                onOpApplied: (msg) => {
                    autoPush.applyRemoteOps(msg);
                },
                onRevisionBumped: (msg) => {
                    realtimePullRef.current?.(Number(msg?.revision) || 0);
                },
                onMemberRevoked: (msg) => {
                    const revokedCh = String(msg?.channel || activeChannel || '').trim();
                    if (revokedCh && typeof window !== 'undefined') {
                        window.dispatchEvent(new CustomEvent('treklite:channel-access-revoked', {
                            detail: { channel: revokedCh, reason: 'member_revoked' },
                        }));
                    }
                },
            })
            : () => {};

        // 瀏覽器分頁從休眠回到前景時，自動比對雲端版本補齊休眠期間漏收的 WebSocket 廣播
        const onVisibilityChange = () => {
            if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
                realtimePullRef.current?.(0);
            }
        };
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', onVisibilityChange);
        }

        return () => {
            autoPush.stop();
            disconnect();
            if (typeof document !== 'undefined') {
                document.removeEventListener('visibilitychange', onVisibilityChange);
            }
            setOnlineCount(0);
            setOnlineMembers([]);
        };
    }, [kvSyncMeta.configured, kvSyncMeta.doBound, boundChannel, teamUser, isSharedView, manualOffline, activeTrip?.id, refreshTrips, activityContext.setActivities, hotelContext.setHotels, ticketContext.setTickets]);

    // 點擊氣泡選單外部或按 Esc 自動收合雲端同步與 Google 帳號選單
    useEffect(() => {
        if (!isKvMenuOpen && !isUserMenuOpen) return undefined;
        const onPointerDown = (e) => {
            if (isKvMenuOpen && kvMenuRef.current && !kvMenuRef.current.contains(e.target)) {
                setIsKvMenuOpen(false);
            }
            if (isUserMenuOpen && userMenuRef.current && !userMenuRef.current.contains(e.target)) {
                setIsUserMenuOpen(false);
            }
        };
        const onKeyDown = (e) => {
            if (e.key === 'Escape') {
                setIsKvMenuOpen(false);
                setIsUserMenuOpen(false);
            }
        };
        document.addEventListener('mousedown', onPointerDown);
        window.addEventListener('keydown', onKeyDown);
        return () => {
            document.removeEventListener('mousedown', onPointerDown);
            window.removeEventListener('keydown', onKeyDown);
        };
    }, [isKvMenuOpen, isUserMenuOpen]);

    const [channelOwnerMeta, setChannelOwnerMeta] = useState(null);
    const channelOwnerCacheRef = useRef({ key: '', ts: 0, meta: null });

    useEffect(() => {
        if (isSharedView || !boundChannel) {
            setChannelOwnerMeta(null);
            return;
        }
        const { endpointUrl, apiToken: effectiveToken, storedApiToken, hasTeamSession, hasAuth, authCacheKey } = resolveSyncAuthContext({ overrideTeamUser: teamUser || getStoredTeamUser() });
        if (!endpointUrl || !hasAuth) {
            channelOwnerCacheRef.current = { key: '', ts: 0, meta: null };
            setChannelOwnerMeta(null);
            return;
        }
        if (!isKvMenuOpen || isEffectivelyOffline()) return;
        const cacheKey = `${authCacheKey}::${boundChannel}`;
        const now = Date.now();
        if (channelOwnerCacheRef.current.key === cacheKey && now - channelOwnerCacheRef.current.ts < 60000) {
            setChannelOwnerMeta(channelOwnerCacheRef.current.meta);
            return;
        }
        let cancelled = false;
        listRemoteChannels({
            endpointUrl,
            apiToken: effectiveToken,
            fallbackCookieOn401: Boolean(storedApiToken && hasTeamSession),
        }).then((res) => {
            if (cancelled) return;
            const found = (res?.items || []).find((it) => it?.channel === boundChannel);
            const nextMeta = found
                ? {
                    channel: boundChannel,
                    ownerName: found.ownerName || '',
                    myRole: found.myRole || '',
                }
                : null;
            channelOwnerCacheRef.current = { key: cacheKey, ts: Date.now(), meta: nextMeta };
            setChannelOwnerMeta(nextMeta);
        }).catch(() => {
            // 離線或權限不足時靜默略過
        });
        return () => { cancelled = true; };
    }, [isKvMenuOpen, boundChannel, isSharedView, teamUser]);

    const handleQuickBindCurrentTrip = async () => {
        if (!activeTrip) return;
        const activeTeamUser = teamUser || getStoredTeamUser();
        const ownerSlug = deriveOwnerSlug(activeTeamUser);
        const suggested = suggestSyncChannel({
            title: activeTrip.title,
            startDate: activeTrip.startDate,
            existingChannels: (trips || []).map((tr) => tr.syncChannel).filter(Boolean),
            ownerSlug,
        });
        await updateTrip({
            ...activeTrip,
            syncChannel: suggested,
            ...(activeTeamUser?.displayName ? { cloudOwnerName: activeTeamUser.displayName, cloudMyRole: 'owner' } : {}),
        });
        setIsKvMenuOpen(false);
        toast.success(t('header.boundTripChannelSuccess', { channel: suggested }));
    };

    const handleQuickKvPull = async () => {
        const { cfg, endpointUrl, storedApiToken, apiToken: effectiveToken, hasTeamSession, hasAuth } = resolveSyncAuthContext({ overrideTeamUser: teamUser || getStoredTeamUser() });
        const targetChannel = boundChannel;
        if (!endpointUrl || !hasAuth || !targetChannel) {
            setIsKvMenuOpen(false);
            setIsExportModalOpen(true);
            return;
        }
        setIsKvSyncing(true);
        try {
            const res = await pullFromIngestApi({
                endpointUrl,
                apiToken: effectiveToken,
                channel: targetChannel,
                sinceRevision: -1,
            });
            if (!res?.data) {
                toast.info(`雲端頻道 (${targetChannel}) 目前尚無資料`);
                return;
            }
            const parsed = parseUnifiedJsonInput(JSON.stringify(res.data), { activeTrip });
            const importRes = await withRemoteSyncGuard(() => executeUnifiedJsonImport({
                parsed,
                activeTrip,
                mode: cfg.importMode || 'merge',
                tripTarget: activeTrip ? 'current' : 'new',
                dataSetters: {
                    setTickets: ticketContext.setTickets,
                    setTripLabels: ticketContext.setTripLabels,
                    setTripBudgets: ticketContext.setTripBudgets,
                    setHotels: hotelContext.setHotels,
                    setActivities: activityContext.setActivities,
                    setOverrides: overrideContext.setOverrides,
                },
            }));
            const rev = res.revision || 1;
            setLastSyncedRevision(targetChannel, rev);
            await refreshTrips?.(importRes.targetTripId || activeTrip?.id || null);
            setKvSyncMeta((prev) => ({ ...prev, revision: rev, lastSyncTime: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }));
            toast.success(`已從雲端 (${targetChannel}) 拉取同步完成 (v${rev})`);
            setIsKvMenuOpen(false);
        } catch (err) {
            if (err?.status === 403 && !storedApiToken && hasTeamSession && teamUser?.role === 'user' && !isEffectivelyOffline()) {
                window.dispatchEvent(new CustomEvent('treklite:channel-access-revoked', {
                    detail: { channel: targetChannel, reason: 'http_403' },
                }));
                setIsKvMenuOpen(false);
                return;
            }
            toast.error(`雲端拉取失敗：${err.message}`);
        } finally {
            setIsKvSyncing(false);
        }
    };

    const handleQuickKvPush = async () => {
        const { endpointUrl, apiToken: effectiveToken, hasAuth } = resolveSyncAuthContext({ overrideTeamUser: teamUser || getStoredTeamUser() });
        const targetChannel = boundChannel;
        if (!endpointUrl || !hasAuth || !targetChannel) {
            setIsKvMenuOpen(false);
            setIsExportModalOpen(true);
            return;
        }
        setIsKvSyncing(true);
        try {
            const [places, pItems, expItems, todos, journalEntries, collabItems, settlementLogs] = activeTrip
                ? await Promise.all([
                    placeItemRepo.getByTrip(activeTrip.id).catch(() => []),
                    packingRepo.getByTrip(activeTrip.id).catch(() => []),
                    expenseRepo.getByTrip(activeTrip.id).catch(() => []),
                    todoRepo.getByTrip(activeTrip.id).catch(() => []),
                    journalRepo.getByTrip(activeTrip.id).catch(() => []),
                    collabItemRepo.getByTrip(activeTrip.id).catch(() => []),
                    settlementLogRepo.getByTrip(activeTrip.id).catch(() => []),
                ])
                : [[], [], [], [], [], [], []];

            const payload = buildFullJsonExport({
                trip: activeTrip,
                dayPlans,
                places,
                reservations,
                expenses: expItems,
                packingItems: pItems,
                todos,
                journalEntries,
                collabItems,
                settlementLogs,
                tickets: ticketContext.tickets,
                hotels: hotelContext.rawHotels,
                activities: activityContext.activities,
                tripLabels: ticketContext.tripLabels,
                tripBudgets: ticketContext.tripBudgets,
                tripOverrides: overrideContext.tripOverrides,
            });
            const res = await pushToIngestApi({
                endpointUrl,
                apiToken: effectiveToken,
                channel: targetChannel,
                payload,
                mode: 'replace',
            });
            const rev = res.revision || 1;
            setLastSyncedRevision(targetChannel, rev);
            setKvSyncMeta((prev) => ({ ...prev, revision: rev, lastSyncTime: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }));
            toast.success(`☁️ 已推送至雲端 (${targetChannel})！版本 v${rev}`);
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
                const { endpointUrl, apiToken: effectiveToken, hasAuth } = resolveSyncAuthContext();
                if (endpointUrl && hasAuth) {
                    flushOfflineOutbox({ endpointUrl, apiToken: effectiveToken })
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
            // FE-P0-6 + P1-11：統一使用 resolveSyncAuthContext() 支援團隊登入與 API 金鑰，並在 keep-theirs 時確實匯入遠端版本與刷新
            const { endpointUrl, apiToken } = resolveSyncAuthContext({ overrideTeamUser: teamUser || getStoredTeamUser() });
            const resolved = await resolveOutboxConflict({
                choice,
                conflict: activeConflict,
                endpointUrl,
                apiToken,
            });
            if (choice === 'keep-theirs' && resolved?.remoteData && Object.keys(resolved.remoteData).length > 0) {
                const parsed = parseUnifiedJsonInput(JSON.stringify(resolved.remoteData), { activeTrip });
                const importRes = await withRemoteSyncGuard(() => executeUnifiedJsonImport({
                    parsed,
                    activeTrip,
                    mode: 'merge',
                    tripTarget: activeTrip ? 'current' : 'new',
                    dataSetters: {
                        setTickets: ticketContext.setTickets,
                        setTripLabels: ticketContext.setTripLabels,
                        setTripBudgets: ticketContext.setTripBudgets,
                        setHotels: hotelContext.setHotels,
                        setActivities: activityContext.setActivities,
                        setOverrides: overrideContext.setOverrides,
                    },
                }));
                await refreshTrips?.(importRes.targetTripId || activeTrip?.id);
            }
            await refreshOutboxCount();
            refreshKvMeta();
            toast.success(choice === 'keep-mine' ? '已強制推送您的離線版本' : '已採用並同步雲端最新版本');
            setActiveConflict(null);
        } catch (err) {
            toast.error(`衝突解決失敗：${err.message}`);
        } finally {
            setIsResolvingConflict(false);
        }
    };

    const isTrekHub = TREK_HUB_TABS.has(activeTab);

    useEffect(() => {
        const onOpenHelp = () => setIsHelpOpen(true);
        const onOpenExport = () => setIsExportModalOpen(true);
        window.addEventListener('treklite:open-quick-help', onOpenHelp);
        window.addEventListener('treklite:open-export-import', onOpenExport);
        return () => {
            window.removeEventListener('treklite:open-quick-help', onOpenHelp);
            window.removeEventListener('treklite:open-export-import', onOpenExport);
        };
    }, []);

    return (
        <header className="bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200/80 dark:border-slate-800 text-slate-900 dark:text-slate-100 sticky top-0 z-40 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <div className="max-w-[1600px] mx-auto px-3 md:px-6 py-1.5 md:py-2.5 flex items-center justify-between gap-2 md:gap-3">
                {/* 1. Brand Logo & Title & System Status */}
                <div className="flex items-center gap-2.5 shrink-0">
                    <button
                        type="button"
                        onClick={() => setActiveTab(workspaceTabs?.planning || 'planner')}
                        className="w-9 h-9 rounded-xl bg-gradient-to-tr from-indigo-600 via-indigo-500 to-emerald-400 flex items-center justify-center shadow-md shadow-indigo-500/20 shrink-0 hover:opacity-95 transition"
                        title={t('header.backToTrips')}
                    >
                        <Compass className="w-5 h-5 text-white" />
                    </button>
                    <div className="hidden sm:block">
                        <div className="flex items-center gap-1.5">
                            <span className="font-black text-base tracking-tight text-slate-900">
                                Light Trip
                            </span>
                            <button
                                type="button"
                                onClick={() => setIsStatusModalOpen(true)}
                                className="hidden 2xl:flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 hover:bg-slate-200/70 border border-slate-200/80 text-[10px] text-slate-600 font-bold transition"
                                title={t('header.systemStatus')}
                            >
                                <span className={`w-1.5 h-1.5 rounded-full ${accessToken ? 'bg-emerald-500 animate-pulse' : 'bg-indigo-500'}`} />
                                <span>{accessToken ? t('header.cloudReady') : t('header.offlineReady')}</span>
                                {configWarnings && configWarnings.length > 0 && (
                                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400" title={t('header.configWarnings')} />
                                )}
                            </button>
                        </div>
                    </div>
                </div>

                {/* 2. Center TREK Global 5-Pill Navigation (App 最高層級) */}
                {!isSharedView && (
                    <nav
                        aria-label="主導覽列"
                        className="hidden md:inline-flex items-center gap-1 bg-slate-100/90 p-1 rounded-2xl border border-slate-200/70 shadow-2xs overflow-x-auto"
                    >
                        {TREK_TOP_NAV.map((nav) => {
                            const Icon = nav.icon;
                            const isActive = nav.isHub ? activeTab === nav.id : !isTrekHub;
                            return (
                                <button
                                    key={nav.id}
                                    type="button"
                                    onClick={() => {
                                        if (nav.isHub) {
                                            setActiveTab(nav.id);
                                        } else if (isTrekHub) {
                                            setActiveTab(workspaceTabs?.planning || 'planner');
                                        }
                                    }}
                                    className={`px-3 lg:px-3.5 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all whitespace-nowrap ${
                                        isActive
                                            ? 'bg-white text-slate-900 shadow-sm ring-1 ring-slate-200/70'
                                            : 'text-slate-500 hover:text-slate-900 hover:bg-white/60'
                                    }`}
                                >
                                    <Icon className={`w-3.5 h-3.5 ${isActive ? 'text-slate-900' : 'text-slate-400'}`} />
                                    <span>{t(nav.labelKey)}</span>
                                    {t(nav.subKey) && (
                                        <span className="hidden xl:inline text-[10px] font-semibold text-slate-400">{t(nav.subKey)}</span>
                                    )}
                                </button>
                            );
                        })}
                    </nav>
                )}

                {/* 3. Right Toolbar: Compact Adaptive Utilities */}
                <div className="flex items-center gap-1.5 shrink-0">
                    {/* Quick Command Palette Trigger (⌘K) */}
                    <button
                        type="button"
                        onClick={() => window.dispatchEvent(new CustomEvent('treklite:open-command-palette'))}
                        title={t('command.title')}
                        className="hidden xl:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-100/90 dark:bg-slate-800 hover:bg-slate-200/80 dark:hover:bg-slate-700 border border-slate-200/80 dark:border-slate-700 text-[11px] font-bold text-slate-500 dark:text-slate-300 transition"
                    >
                        <span>{t('command.trigger')}</span>
                        <kbd className="px-1 py-0.2 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-600 font-mono text-[10px] text-slate-400">⌘K</kbd>
                    </button>
                    {/* 手機版：AI 規劃助手移至頂欄（釋放右下角黃金拇指區給情境主動作 FAB；唯讀分享模式隱藏避免無效按鈕） */}
                    {!isSharedView && (
                        <button
                            type="button"
                            onClick={() => window.dispatchEvent(new CustomEvent('treklite:open-ai-assistant'))}
                            title={t('ai.openTitle')}
                            aria-label={t('ai.fabLabel')}
                            className="md:hidden inline-flex items-center justify-center min-h-[40px] min-w-[40px] rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 text-white shadow-sm active:scale-95 transition"
                        >
                            <Sparkles className="w-4 h-4 shrink-0" />
                        </button>
                    )}

                    {/* 手動離線模式開關（手機版收進右上帳號選單以釋放頂欄空間） */}
                    <button
                        type="button"
                        onClick={handleToggleOfflineMode}
                        title={manualOffline ? '目前為手動離線模式，點擊恢復連線' : '點擊切換為全 App 離線模式'}
                        className={`hidden md:flex items-center gap-1 px-2 py-1.5 rounded-xl text-xs font-bold border transition ${
                            manualOffline
                                ? 'bg-amber-50 text-amber-700 border-amber-300 hover:bg-amber-100'
                                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                        }`}
                    >
                        {manualOffline ? <WifiOff className="w-3.5 h-3.5" /> : <Wifi className="w-3.5 h-3.5 text-emerald-500" />}
                        <span className="hidden 2xl:inline">{manualOffline ? t('header.offline', '離線') : t('header.online', '線上')}</span>
                    </button>

                    {/* 外觀主題與語系設定（手機版收進右上帳號選單） */}
                    <button
                        type="button"
                        onClick={() => setIsAppearanceOpen(true)}
                        title={t('appearance.title', '外觀主題與語系設定')}
                        className="hidden md:inline-flex p-1.5 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl text-slate-500 hover:text-slate-900 transition"
                    >
                        <Palette className="w-3.5 h-3.5" />
                    </button>

                    {/* 頂部 ? 快速上手指南（手機版隱藏以釋放頂部空間） */}
                    <button
                        type="button"
                        onClick={() => setIsHelpOpen(true)}
                        title={t('help.title', '快速上手指南')}
                        className="hidden sm:inline-flex p-1.5 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl text-slate-500 hover:text-slate-900 transition"
                    >
                        <HelpCircle className="w-3.5 h-3.5" />
                    </button>

                    {/* Cloudflare 雲端同步安心狀態膠囊 (已綁定頻道 vs 純本地未綁定草稿) */}
                    {kvSyncMeta.configured && !isSharedView && (
                        <div className="relative" ref={kvMenuRef}>
                            <button
                                type="button"
                                onClick={() => setIsKvMenuOpen((v) => !v)}
                                disabled={isKvSyncing}
                                title={
                                    boundChannel
                                        ? `雲端同步頻道：${boundChannel}（${kvSyncMeta.storageEngine === 'd1-hybrid' ? 'D1 強一致' : 'KV'} · 點擊展開拉取 / 推送選單）`
                                        : t('header.localOnlyTitle')
                                }
                                className={`flex items-center justify-center gap-1 min-h-[40px] min-w-[40px] md:min-h-0 md:min-w-0 px-2 md:px-2.5 py-1.5 border rounded-xl text-xs font-bold transition disabled:opacity-60 ${
                                    boundChannel
                                        ? 'bg-emerald-50/80 hover:bg-emerald-100/80 border-emerald-200 text-emerald-800'
                                        : 'bg-slate-100/90 hover:bg-slate-200/80 border-slate-200 text-slate-600'
                                }`}
                            >
                                {isKvSyncing ? (
                                    <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-600" />
                                ) : (
                                    <span className={`w-2 h-2 rounded-full shrink-0 ${boundChannel ? 'bg-emerald-500' : 'bg-slate-400'}`} />
                                )}
                                <Cloud className={`w-3.5 h-3.5 shrink-0 ${boundChannel ? 'text-emerald-600' : 'text-slate-500'}`} />
                                <span className="hidden lg:inline max-w-[88px] truncate">
                                    {boundChannel || t('header.localOnlyMode')}
                                </span>
                                {boundChannel && kvSyncMeta.revision > 0 && (
                                    <span className="hidden 2xl:inline font-mono text-[10px] text-emerald-700/80">v{kvSyncMeta.revision}</span>
                                )}
                                {boundChannel && onlineCount > 0 && (
                                    <span
                                        title={onlineMembers.map((m) => `${m.label}${m.role === 'viewer' ? ' (觀看中)' : ''}`).join('、') || undefined}
                                        className="hidden xl:inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-200/70 text-[10px] font-bold text-emerald-900"
                                    >
                                        {t('header.onlineCount', { count: onlineCount })}
                                    </span>
                                )}
                                {outboxItems.length > 0 && (
                                    <span
                                        title={t('header.outboxPendingTitle', { count: outboxItems.length })}
                                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300 text-[10px] font-extrabold shrink-0"
                                    >
                                        ⏳ {outboxItems.length}
                                    </span>
                                )}
                                <ChevronDown className={`w-3 h-3 ${boundChannel ? 'text-emerald-600/70' : 'text-slate-400'}`} />
                            </button>

                            {isKvMenuOpen && !boundChannel && (
                                <div className="absolute right-0 mt-2 w-72 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl p-3.5 z-50 animate-in fade-in zoom-in-95 duration-100 space-y-2.5 text-slate-800 dark:text-slate-100">
                                    <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
                                        <span className="w-2 h-2 rounded-full bg-slate-400 shrink-0" />
                                        <span>{t('header.localOnlyTitle')}</span>
                                    </div>
                                    <p className="text-[11px] text-slate-500 dark:text-slate-300 leading-relaxed">
                                        {t('header.localOnlyDesc')}
                                    </p>
                                    {activeTrip && (
                                        <button
                                            type="button"
                                            onClick={handleQuickBindCurrentTrip}
                                            className="w-full py-2 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition"
                                        >
                                            <CloudUpload className="w-3.5 h-3.5" />
                                            <span>{t('header.enableSyncForTrip')}</span>
                                        </button>
                                    )}
                                </div>
                            )}

                            {isKvMenuOpen && boundChannel && (
                                <div className="absolute right-0 mt-2 w-72 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl py-2 z-50 animate-in fade-in zoom-in-95 duration-100 text-slate-800 dark:text-slate-100">
                                    <div className="px-3.5 py-2 border-b border-slate-100 dark:border-slate-800">
                                        <div className="flex items-center justify-between gap-2 text-xs font-bold text-slate-900 dark:text-white">
                                            <span className="flex items-center gap-1.5 truncate">
                                                <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                                                <span className="truncate">{t('header.cloudChannel', { channel: kvSyncMeta.channel })}</span>
                                            </span>
                                            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-slate-800 text-emerald-700 dark:text-emerald-300 shrink-0">
                                                v{kvSyncMeta.revision || 0}
                                            </span>
                                        </div>
                                        <div className="flex items-center justify-between gap-2 mt-1.5">
                                            <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                                {t('header.pullMode')}{kvSyncMeta.importMode === 'replace' ? t('header.modeReplace') : t('header.modeMerge')}
                                                {kvSyncMeta.lastSyncTime ? ` · ${kvSyncMeta.lastSyncTime}` : ''}
                                            </span>
                                            {onlineCount > 0 && (
                                                <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-300 shrink-0">
                                                    🟢 {onlineCount}
                                                </span>
                                            )}
                                        </div>
                                        {(() => {
                                            const activeMeta = (channelOwnerMeta?.channel === boundChannel ? channelOwnerMeta : null)
                                                || (activeTrip?.cloudMyRole || activeTrip?.cloudOwnerName
                                                    ? { ownerName: activeTrip.cloudOwnerName || '', myRole: activeTrip.cloudMyRole || '' }
                                                    : null);
                                            if (!activeMeta?.myRole && !activeMeta?.ownerName) return null;
                                            const roleLabel = activeMeta.myRole === 'owner'
                                                ? t('header.roleOwner')
                                                : activeMeta.myRole === 'editor'
                                                    ? t('header.roleEditor')
                                                    : activeMeta.myRole === 'viewer'
                                                        ? t('header.roleViewer')
                                                        : '';
                                            return (
                                                <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] text-slate-600 dark:text-slate-300">
                                                    {activeMeta.ownerName && (
                                                        <span className="truncate">
                                                            {t('header.channelOwner', { owner: activeMeta.ownerName })}
                                                        </span>
                                                    )}
                                                    {roleLabel && (
                                                        <span className={`px-1.5 py-0.5 rounded font-semibold shrink-0 ${
                                                            activeMeta.myRole === 'owner'
                                                                ? 'bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-400/30'
                                                                : activeMeta.myRole === 'editor'
                                                                    ? 'bg-violet-50 dark:bg-violet-500/20 text-violet-700 dark:text-violet-200 border border-violet-200 dark:border-violet-400/30'
                                                                    : 'bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-600'
                                                        }`}>
                                                            {roleLabel}
                                                        </span>
                                                    )}
                                                </div>
                                            );
                                        })()}
                                        {kvSyncMeta.cfHealth && (
                                            <details className="mt-2 pt-2 border-t border-slate-100 dark:border-slate-800 group">
                                                <summary className="text-[10px] font-bold text-slate-500 dark:text-slate-400 cursor-pointer list-none flex items-center justify-between select-none hover:text-slate-800 dark:hover:text-slate-200">
                                                    <span>{t('header.techDetails')}</span>
                                                    <ChevronDown className="w-3 h-3 transition group-open:rotate-180" />
                                                </summary>
                                                <div className="flex flex-wrap gap-1 mt-1.5">
                                                    {[
                                                        { on: kvSyncMeta.cfHealth.d1Bound, label: 'D1' },
                                                        { on: kvSyncMeta.cfHealth.r2Bound, label: 'R2' },
                                                        { on: kvSyncMeta.cfHealth.aiBound, label: 'AI' },
                                                        { on: kvSyncMeta.cfHealth.doBound, label: 'Realtime' },
                                                        { on: kvSyncMeta.cfHealth.rateLimiterBound, label: 'Rate Limit' },
                                                        { on: kvSyncMeta.cfHealth.workflowBound, label: 'Workflows' },
                                                        { on: kvSyncMeta.cfHealth.aiSearchBound, label: 'AI Search' },
                                                        { on: kvSyncMeta.cfHealth.lineConfigured, label: 'LINE' },
                                                        { on: kvSyncMeta.cfHealth.resendConfigured, label: 'Email' },
                                                    ].map((item) => (
                                                        <span
                                                            key={item.label}
                                                            className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${
                                                                item.on
                                                                    ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-200/80 dark:border-emerald-500/30'
                                                                    : 'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 border-slate-200 dark:border-slate-700 line-through'
                                                            }`}
                                                        >
                                                            {item.on ? '✓ ' : ''}{item.label}
                                                        </span>
                                                    ))}
                                                </div>
                                                {kvSyncMeta.cfHealth.workerDeployment?.id && (
                                                    <div className="mt-1.5 text-[10px] font-mono text-slate-400 truncate" title={kvSyncMeta.cfHealth.workerDeployment.timestamp || ''}>
                                                        {t('header.workerDeployment', {
                                                            version: kvSyncMeta.cfHealth.version || '0.4.2',
                                                            id: String(kvSyncMeta.cfHealth.workerDeployment.id).slice(0, 8),
                                                        })}
                                                    </div>
                                                )}
                                                {/* 🗺️ Google Maps 本月免費額度儀表板 */}
                                                {kvSyncMeta.cfHealth.googleMapsProxyConfigured && (
                                                    <div className="mt-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                                                        <div className="flex items-center justify-between text-[10px] font-bold text-slate-600 dark:text-slate-300 mb-1.5">
                                                            <span>🗺️ {t('header.mapsQuotaTitle')}</span>
                                                            {isLoadingMapsQuota && (
                                                                <RefreshCw className="w-2.5 h-2.5 animate-spin text-slate-400" />
                                                            )}
                                                        </div>
                                                        {mapsQuota?.buckets ? (
                                                            <div className="space-y-1.5">
                                                                {[
                                                                    { key: 'places_pro', label: 'Pro' },
                                                                    { key: 'places_enterprise', label: 'Enterprise' },
                                                                    { key: 'routes_transit', label: 'Transit' },
                                                                ].map(({ key, label }) => {
                                                                    const b = mapsQuota.buckets[key];
                                                                    if (!b) return null;
                                                                    const pct = b.monthLimit > 0 ? Math.min(100, Math.round((b.monthUsed / b.monthLimit) * 100)) : 0;
                                                                    const barColor = pct >= 90 ? 'bg-rose-500' : pct >= 75 ? 'bg-amber-400' : 'bg-emerald-500';
                                                                    return (
                                                                        <div key={key} className="space-y-0.5" title={`今日 ${b.dayUsed}/${b.dayLimit}`}>
                                                                            <div className="flex items-center justify-between text-[10px] tabular-nums">
                                                                                <span className="text-slate-500 dark:text-slate-400">{label}</span>
                                                                                <span className="text-slate-700 dark:text-slate-200 font-semibold">{b.monthUsed} / {b.monthLimit}</span>
                                                                            </div>
                                                                            <div className="w-full h-1 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                                                                                <div className={`h-full ${barColor} rounded-full transition-all`} style={{ width: `${pct}%` }} />
                                                                            </div>
                                                                        </div>
                                                                    );
                                                                })}
                                                            </div>
                                                        ) : (
                                                            <div className="text-[10px] text-slate-400">
                                                                {isLoadingMapsQuota ? t('header.mapsQuotaLoading') : t('header.mapsQuotaReady')}
                                                            </div>
                                                        )}
                                                    </div>
                                                )}
                                            </details>
                                        )}
                                    </div>
                                    <div className="py-1 px-1.5 space-y-1">
                                        {outboxItems.length > 0 && (
                                            <div className="mb-1.5 p-2 rounded-lg bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-400/30 space-y-1.5">
                                                <div className="flex items-center justify-between text-[11px] font-bold text-amber-900 dark:text-amber-200">
                                                    <span>⏳ {t('header.outboxPendingTitle', { count: outboxItems.length })}</span>
                                                </div>
                                                <div className="text-[10px] text-amber-700 dark:text-amber-100/80 truncate">
                                                    {outboxItems[0]?.label || t('header.outboxDefaultLabel')}
                                                </div>
                                                <div className="flex items-center gap-1.5 pt-0.5">
                                                    <button
                                                        type="button"
                                                        disabled={isFlushingOutbox || manualOffline}
                                                        onClick={handleRetryOutbox}
                                                        className="flex-1 px-2 py-1 rounded bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 disabled:opacity-50 text-white dark:text-slate-950 text-[10px] font-extrabold transition"
                                                    >
                                                        {isFlushingOutbox ? t('header.outboxRetrying') : t('header.outboxRetryBtn')}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        disabled={isFlushingOutbox}
                                                        onClick={handleDiscardOutbox}
                                                        className="px-2 py-1 rounded bg-white dark:bg-slate-700 border border-slate-200 dark:border-slate-600 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 dark:hover:bg-rose-600/80 text-slate-600 dark:text-slate-200 text-[10px] font-bold transition"
                                                    >
                                                        {t('header.outboxDiscardBtn')}
                                                    </button>
                                                </div>
                                            </div>
                                        )}
                                        <button
                                            type="button"
                                            onClick={handleQuickKvPull}
                                            disabled={isKvSyncing}
                                            className="w-full px-2.5 py-2 rounded-lg text-left text-xs font-bold text-indigo-700 dark:text-indigo-200 hover:bg-indigo-50 dark:hover:bg-indigo-600/30 flex items-center gap-2 transition disabled:opacity-50"
                                        >
                                            <CloudDownload className="w-4 h-4 text-indigo-500 dark:text-indigo-400 shrink-0" />
                                            <span>{t('header.pullNow')}</span>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={handleQuickKvPush}
                                            disabled={isKvSyncing}
                                            className="w-full px-2.5 py-2 rounded-lg text-left text-xs font-bold text-emerald-700 dark:text-emerald-200 hover:bg-emerald-50 dark:hover:bg-emerald-600/30 flex items-center gap-2 transition disabled:opacity-50"
                                        >
                                            <CloudUpload className="w-4 h-4 text-emerald-500 dark:text-emerald-400 shrink-0" />
                                            <span>{t('header.pushNow')}</span>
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
                                                className="w-full px-2.5 py-2 rounded-lg text-left text-xs font-bold text-amber-700 dark:text-amber-200 hover:bg-amber-50 dark:hover:bg-amber-500/15 flex items-center gap-2 transition disabled:opacity-50"
                                            >
                                                <ShieldCheck className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                                                <span>{isSendingNotifyTest ? t('header.checkingNotify') : t('header.testNotify')}</span>
                                            </button>
                                        )}
                                    </div>
                                    <div className="pt-1 mt-1 border-t border-slate-100 dark:border-slate-800 px-1.5">
                                        <button
                                            type="button"
                                            onClick={() => { setIsKvMenuOpen(false); setIsExportModalOpen(true); }}
                                            className="w-full px-2.5 py-1.5 rounded-lg text-left text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                                        >
                                            {t('header.openApiSettings')}
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {/* 全域一鍵 SOS 緊急救援卡 */}
                    <button
                        type="button"
                        onClick={() => setIsSosModalOpen(true)}
                        title={t('sos.quickBtn')}
                        aria-label="SOS"
                        className="flex items-center justify-center gap-1 min-h-[40px] min-w-[40px] md:min-h-0 md:min-w-0 px-2 py-1.5 bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/60 dark:hover:bg-rose-900/70 border border-rose-200 dark:border-rose-800 rounded-xl text-[11px] font-extrabold text-rose-700 dark:text-rose-200 transition shadow-xs"
                    >
                        <ShieldAlert className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" />
                        <span className="hidden lg:inline">SOS</span>
                    </button>

                    {/* 匯入匯出與手冊按鈕（手機版收進右上帳號選單） */}
                    <button
                        type="button"
                        onClick={() => setIsExportModalOpen(true)}
                        title={t('header.exportImportTitle')}
                        className="hidden md:flex items-center gap-1.5 px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 rounded-xl text-xs font-bold text-white transition shadow-xs"
                    >
                        <Share2 className="w-3.5 h-3.5" />
                        <span className="hidden xl:inline">{t('header.exportImport')}</span>
                    </button>

                    {/* 整合式「帳號與雲端」統一入口（涵蓋團隊多租戶認證 + Google Drive & 日曆漸進授權） */}
                    {!isSharedView && (() => {
                        const hasGoogleClient = Boolean(CONFIG.googleClientId) || Boolean(accessToken);
                        const isAnyConnected = Boolean(teamUser || accessToken);
                        const googleHintEmail = (teamUser?.email && (teamUser.provider === 'google' || /@(?:gmail|googlemail)\.com$/i.test(teamUser.email)))
                            ? teamUser.email
                            : '';
                        const triggerGoogleCloudConnect = () => {
                            setIsUserMenuOpen(false);
                            // 必須在 click handler 同步觸發，避免瀏覽器 Popup Blocker 攔截
                            login(googleHintEmail ? { hint: googleHintEmail } : undefined);
                        };
                        const handleLogoutTeamOnly = async () => {
                            setIsUserMenuOpen(false);
                            await logoutTeamSession();
                            setTeamUser(null);
                            toast.success(t('header.teamLoggedOut'));
                        };
                        const handleLogoutAll = async () => {
                            setIsUserMenuOpen(false);
                            await logoutTeamSession();
                            setTeamUser(null);
                            logout();
                            toast.success(t('header.allLoggedOut'));
                        };

                        return (
                            <div className="relative pl-1 border-l border-slate-200" ref={userMenuRef}>
                                <button
                                    type="button"
                                    onClick={() => setIsUserMenuOpen((v) => !v)}
                                    title={
                                        teamUser
                                            ? t('header.teamSignedInTitle', { user: teamUser.email || teamUser.displayName })
                                            : accessToken
                                                ? t('header.googleConnectedTitle')
                                                : t('header.accountMenuTitle')
                                    }
                                    className={`flex items-center justify-center gap-1.5 min-h-[40px] min-w-[40px] md:min-h-0 md:min-w-0 px-2 md:px-2.5 py-1.5 rounded-xl text-xs font-bold transition shadow-2xs border ${
                                        isAnyConnected
                                            ? 'bg-emerald-50/80 hover:bg-emerald-100/80 border-emerald-200 text-emerald-900'
                                            : 'bg-white hover:bg-slate-50 border-slate-200 text-slate-700'
                                    }`}
                                >
                                    {isAnyConnected ? (
                                        <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                                    ) : (
                                        <LogIn className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                                    )}
                                    {isAnyConnected && (
                                        <Users className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                    )}
                                    <span className="hidden lg:inline max-w-[104px] truncate">
                                        {teamUser
                                            ? (teamUser.displayName || teamUser.email)
                                            : accessToken
                                                ? 'Google'
                                                : t('header.accountLogin')}
                                    </span>
                                    <ChevronDown className="w-3 h-3 text-slate-400 shrink-0" />
                                </button>

                                {isUserMenuOpen && (
                                    <div className="absolute right-0 mt-2 w-72 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl py-2 z-50 animate-in fade-in zoom-in-95 duration-100 text-slate-800 dark:text-slate-100">
                                        {/* 手機快捷設定區（離線開關 / 主題語系 / 匯入匯出 / 說明，收斂頂欄 3 顆小圓鈕） */}
                                        <div className="md:hidden px-2 pb-2 mb-1 border-b border-slate-100 dark:border-slate-800 grid grid-cols-2 gap-1.5">
                                            <button
                                                type="button"
                                                onClick={() => { handleToggleOfflineMode(); setIsUserMenuOpen(false); }}
                                                className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-[11px] font-bold flex items-center gap-1.5 transition ${
                                                    manualOffline
                                                        ? 'bg-amber-50 dark:bg-amber-500/20 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-400/40'
                                                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                                                }`}
                                            >
                                                {manualOffline ? <WifiOff className="w-3.5 h-3.5 shrink-0" /> : <Wifi className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400 shrink-0" />}
                                                <span className="truncate">{manualOffline ? t('header.offline', 'Offline') : t('header.online', 'Online')}</span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => { setIsUserMenuOpen(false); setIsAppearanceOpen(true); }}
                                                className="min-h-[40px] px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-bold flex items-center gap-1.5 transition"
                                            >
                                                <Palette className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-300 shrink-0" />
                                                <span className="truncate">{t('appearance.title', 'Theme')}</span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => { setIsUserMenuOpen(false); setIsExportModalOpen(true); }}
                                                className="min-h-[40px] px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-bold flex items-center gap-1.5 transition"
                                            >
                                                <Share2 className="w-3.5 h-3.5 shrink-0" />
                                                <span className="truncate">{t('header.exportImport')}</span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => { setIsUserMenuOpen(false); setIsHelpOpen(true); }}
                                                className="min-h-[40px] px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-bold flex items-center gap-1.5 transition"
                                            >
                                                <HelpCircle className="w-3.5 h-3.5 text-sky-600 dark:text-sky-300 shrink-0" />
                                                <span className="truncate">{t('help.title', 'Help')}</span>
                                            </button>
                                        </div>

                                        {/* 區塊 1：團隊帳號與權限 (Worker Multi-Tenant Auth) */}
                                        <div className="px-3.5 py-2 border-b border-slate-100 dark:border-slate-800">
                                            <div className="flex items-center justify-between gap-2">
                                                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                                    {t('header.teamAccountSection')}
                                                </span>
                                                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${teamUser ? 'bg-emerald-50 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300' : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'}`}>
                                                    {teamUser ? (teamUser.role === 'admin' ? 'Admin' : t('header.signedInBadge')) : t('header.notSignedInBadge')}
                                                </span>
                                            </div>
                                            {teamUser ? (
                                                <div className="mt-1.5">
                                                    <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                                                        {teamUser.displayName || teamUser.email}
                                                    </div>
                                                    {teamUser.email && (
                                                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{teamUser.email}</div>
                                                    )}
                                                    <button
                                                        type="button"
                                                        onClick={() => { setIsUserMenuOpen(false); setIsTeamAuthOpen(true); }}
                                                        className="mt-2 w-full px-2.5 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-left text-xs font-semibold text-indigo-700 dark:text-indigo-200 flex items-center gap-2 transition"
                                                    >
                                                        <Users className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                                                        <span>{t('header.manageTeamAuth')}</span>
                                                    </button>
                                                </div>
                                            ) : (
                                                <button
                                                    type="button"
                                                    onClick={() => { setIsUserMenuOpen(false); setIsTeamAuthOpen(true); }}
                                                    className="mt-2 w-full px-2.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center justify-center gap-2 transition"
                                                >
                                                    <Users className="w-3.5 h-3.5" />
                                                    <span>{t('header.signInTeamAccount')}</span>
                                                </button>
                                            )}
                                        </div>

                                        {/* 區塊 2：Google Drive & 日曆 (漸進授權) */}
                                        {hasGoogleClient && (
                                            <div className="px-3.5 py-2 border-b border-slate-100 dark:border-slate-800">
                                                <div className="flex items-center justify-between gap-2 mb-1.5">
                                                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                                        Google Drive &amp; Calendar
                                                    </span>
                                                    <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${accessToken ? 'bg-emerald-50 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300' : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'}`}>
                                                        {accessToken ? t('header.connectedBadge') : t('header.optionalBadge')}
                                                    </span>
                                                </div>

                                                {!accessToken ? (
                                                    <div>
                                                        <button
                                                            type="button"
                                                            onClick={triggerGoogleCloudConnect}
                                                            className="w-full px-2.5 py-2 rounded-lg bg-slate-100 hover:bg-slate-200/80 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-xs font-bold flex items-center justify-center gap-2 transition border border-slate-200 dark:border-slate-700"
                                                        >
                                                            <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24">
                                                                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
                                                                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
                                                                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"/>
                                                                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"/>
                                                            </svg>
                                                            <span>{t('header.connectGoogleCloud')}</span>
                                                        </button>
                                                        {googleHintEmail && (
                                                            <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-1 truncate">
                                                                {t('header.autoHintEmail', { email: googleHintEmail })}
                                                            </p>
                                                        )}
                                                    </div>
                                                ) : (
                                                    <div className="space-y-0.5 -mx-1">
                                                        <button
                                                            type="button"
                                                            onClick={() => { handleSyncToDrive(); setIsUserMenuOpen(false); }}
                                                            disabled={isSyncing}
                                                            className="w-full text-left px-2.5 py-2 text-xs font-medium rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-between transition disabled:opacity-50"
                                                        >
                                                            <span className="flex items-center gap-2">
                                                                <CloudUpload className="w-4 h-4 text-indigo-600 dark:text-indigo-400" /> {t('header.backupToDrive')}
                                                            </span>
                                                            {isSyncing && <RefreshCw className="w-3 h-3 animate-spin text-amber-500 dark:text-amber-400" />}
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => { handleLoadFromDrive(); setIsUserMenuOpen(false); }}
                                                            disabled={isSyncing}
                                                            className="w-full text-left px-2.5 py-2 text-xs font-medium rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center gap-2 transition disabled:opacity-50"
                                                        >
                                                            <CloudDownload className="w-4 h-4 text-emerald-600 dark:text-emerald-400" /> {t('header.restoreFromDrive')}
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => { handleSyncToCalendar(); setIsUserMenuOpen(false); }}
                                                            disabled={isSyncing}
                                                            className="w-full text-left px-2.5 py-2 text-xs font-medium rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-between transition disabled:opacity-50"
                                                        >
                                                            <span className="flex items-center gap-2">
                                                                <Calendar className="w-4 h-4 text-blue-600 dark:text-blue-400" /> {t('header.syncToCalendar')}
                                                            </span>
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => { handleSyncToTasks?.(); setIsUserMenuOpen(false); }}
                                                            disabled={isSyncing}
                                                            className="w-full text-left px-2.5 py-2 text-xs font-medium rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-between transition disabled:opacity-50"
                                                        >
                                                            <span className="flex items-center gap-2">
                                                                <CheckSquare className="w-4 h-4 text-cyan-600 dark:text-cyan-400" /> {t('header.syncToTasks')}
                                                            </span>
                                                        </button>
                                                        {syncHistory.length > 0 && (
                                                            <div className="mt-1 pt-1 border-t border-slate-100 dark:border-slate-800 px-2">
                                                                <button
                                                                    type="button"
                                                                    onClick={() => setShowGoogleSyncHistory((v) => !v)}
                                                                    className="w-full text-left py-1 text-[11px] text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 flex items-center justify-between transition"
                                                                >
                                                                    <span className="flex items-center gap-1.5">
                                                                        <History className="w-3 h-3" />
                                                                        {t('header.syncHistory')} ({new Date(syncHistory[0].timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})
                                                                    </span>
                                                                    <span>{showGoogleSyncHistory ? '▲' : '▼'}</span>
                                                                </button>
                                                                {showGoogleSyncHistory && (
                                                                    <div className="mt-1 mb-1 space-y-1 max-h-36 overflow-y-auto pr-0.5">
                                                                        {syncHistory.slice(0, 5).map((rec) => (
                                                                            <div key={rec.id} className="text-[10px] rounded bg-slate-50 dark:bg-slate-800/80 px-2 py-1 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700/60">
                                                                                <div className="flex items-center justify-between font-semibold">
                                                                                    <span className={rec.success ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                                                                                        {rec.target === 'tasks' ? '☑️ Tasks' : '📅 Calendar'} · {rec.success ? 'OK' : 'ERR'}
                                                                                    </span>
                                                                                    <span className="text-slate-500 dark:text-slate-400">
                                                                                        {new Date(rec.timestamp).toLocaleDateString([], { month: 'numeric', day: 'numeric' })} {new Date(rec.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                                                                    </span>
                                                                                </div>
                                                                                <div className="text-slate-500 dark:text-slate-400 mt-0.5">
                                                                                    +{rec.created} / ↻{rec.updated + rec.recreated} / -{rec.deleted}{rec.pulledCompleted > 0 ? ` / ✓${rec.pulledCompleted}` : ''}
                                                                                </div>
                                                                            </div>
                                                                        ))}
                                                                    </div>
                                                                )}
                                                            </div>
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                        )}

                                        {/* 區塊 3：登出操作（依登入狀態顯示精準選項，不誤傷另一邊） */}
                                        {isAnyConnected && (
                                            <div className="pt-1 px-2 space-y-0.5">
                                                {accessToken && (
                                                    <button
                                                        type="button"
                                                        onClick={() => { logout(); setIsUserMenuOpen(false); }}
                                                        className="w-full text-left px-2.5 py-1.5 text-xs font-semibold rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center gap-2 transition"
                                                    >
                                                        <LogOut className="w-3.5 h-3.5 text-slate-400" /> {t('header.disconnectGoogleCloud')}
                                                    </button>
                                                )}
                                                {teamUser && accessToken ? (
                                                    <button
                                                        type="button"
                                                        onClick={handleLogoutAll}
                                                        className="w-full text-left px-2.5 py-1.5 text-xs font-semibold rounded-lg hover:bg-rose-50 dark:hover:bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center gap-2 transition"
                                                    >
                                                        <LogOut className="w-3.5 h-3.5" /> {t('header.logoutAll')}
                                                    </button>
                                                ) : teamUser ? (
                                                    <button
                                                        type="button"
                                                        onClick={handleLogoutTeamOnly}
                                                        className="w-full text-left px-2.5 py-1.5 text-xs font-semibold rounded-lg hover:bg-rose-50 dark:hover:bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center gap-2 transition"
                                                    >
                                                        <LogOut className="w-3.5 h-3.5" /> {t('header.logoutTeam')}
                                                    </button>
                                                ) : null}
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        );
                    })()}
                </div>
            </div>

            {/* 系統運行環境與狀態 Modal */}
            {isStatusModalOpen && typeof document !== 'undefined' && document.body && createPortal(
                <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-[80] flex items-center justify-center p-4">
                    <div {...statusDialogProps} aria-label={t('statusModal.title', 'System Status')} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl max-w-md w-full p-6 shadow-2xl text-slate-800 dark:text-slate-100 animate-in fade-in zoom-in-95 duration-150">
                        <div className="flex items-center justify-between mb-4 pb-2 border-b border-slate-100 dark:border-slate-800">
                            <h3 className="text-base font-bold flex items-center gap-2 text-slate-900 dark:text-white">
                                <ShieldCheck className="w-5 h-5 text-indigo-600 dark:text-indigo-400" /> {t('statusModal.title')}
                            </h3>
                            <button onClick={() => setIsStatusModalOpen(false)} className="text-slate-400 hover:text-slate-700 dark:hover:text-white transition">
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        <div className="space-y-3 text-xs">
                            <div className="bg-slate-50 dark:bg-slate-800/70 p-3 rounded-xl border border-slate-200/80 dark:border-slate-700/60">
                                <div className="font-semibold text-slate-700 dark:text-slate-300 mb-1 flex items-center justify-between">
                                    <span>{t('statusModal.offlineStorage')}</span>
                                    <span className="text-emerald-600 dark:text-emerald-400 font-bold">{t('statusModal.offlineReady')}</span>
                                </div>
                                <p className="text-slate-600 dark:text-slate-400 text-[11px] leading-relaxed">
                                    {t('statusModal.offlineDesc')}
                                </p>
                            </div>
                            <div className="bg-slate-50 dark:bg-slate-800/70 p-3 rounded-xl border border-slate-200/80 dark:border-slate-700/60">
                                <div className="font-semibold text-slate-700 dark:text-slate-300 mb-1 flex items-center justify-between">
                                    <span>{t('statusModal.mapEngine')}</span>
                                    <span className="text-emerald-600 dark:text-emerald-400 font-bold">{t('statusModal.mapReady')}</span>
                                </div>
                                <p className="text-slate-600 dark:text-slate-400 text-[11px] leading-relaxed">
                                    {t('statusModal.mapDesc')}
                                </p>
                            </div>
                            <div className="bg-slate-50 dark:bg-slate-800/70 p-3 rounded-xl border border-slate-200/80 dark:border-slate-700/60">
                                <div className="font-semibold text-slate-700 dark:text-slate-300 mb-1 flex items-center justify-between">
                                    <span>{t('statusModal.googleSync')}</span>
                                    <span className={accessToken ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-slate-500 dark:text-slate-400'}>
                                        {accessToken ? t('statusModal.connected') : t('statusModal.notSignedIn')}
                                    </span>
                                </div>
                                <p className="text-slate-600 dark:text-slate-400 text-[11px] leading-relaxed">
                                    {t('statusModal.googleDesc')}
                                </p>
                            </div>
                            {configWarnings && configWarnings.length > 0 && (
                                <div className="bg-amber-50 dark:bg-amber-950/30 p-3 rounded-xl border border-amber-200 dark:border-amber-500/30 text-amber-800 dark:text-amber-200">
                                    <div className="font-bold flex items-center gap-1.5 mb-1 text-amber-900 dark:text-amber-300">
                                        <Info className="w-3.5 h-3.5" /> {t('statusModal.configNotices')}
                                    </div>
                                    <ul className="list-disc pl-4 space-y-1 text-[11px]">
                                        {configWarnings.map((warn, i) => (
                                            <li key={i}>{warn}</li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                        </div>
                        <div className="mt-5 pt-3 border-t border-slate-100 dark:border-slate-800 flex justify-end">
                            <button
                                onClick={() => setIsStatusModalOpen(false)}
                                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white font-bold rounded-lg text-xs transition"
                            >
                                {t('common.close')}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* 匯入匯出與手冊 Modal（TD-09 懶載入瘦身首屏） */}
            {isExportModalOpen && (
                <Suspense fallback={null}>
                    <ExportImportModal
                        isOpen={isExportModalOpen}
                        onClose={() => setIsExportModalOpen(false)}
                    />
                </Suspense>
            )}
            <ConflictResolutionModal
                conflict={activeConflict}
                isResolving={isResolvingConflict}
                onResolve={handleResolveConflict}
                onClose={() => setActiveConflict(null)}
            />
            <AppearanceSettingsModal isOpen={isAppearanceOpen} onClose={() => setIsAppearanceOpen(false)} />
            <QuickHelpModal isOpen={isHelpOpen} onClose={() => setIsHelpOpen(false)} />
            {isSosModalOpen && (
                <Suspense fallback={null}>
                    <OfflineEmergencyCardModal
                        isOpen={isSosModalOpen}
                        onClose={() => setIsSosModalOpen(false)}
                        activeTrip={activeTrip}
                    />
                </Suspense>
            )}
            {isTeamAuthOpen && (
                <Suspense fallback={null}>
                    <TeamAuthModal
                        isOpen={isTeamAuthOpen}
                        onClose={() => {
                            setIsTeamAuthOpen(false);
                            setPendingInvite({ inviteCode: '', channel: '' });
                        }}
                        teamUser={teamUser}
                        onTeamUserChange={setTeamUser}
                        initialInviteCode={pendingInvite.inviteCode}
                        initialInviteChannel={pendingInvite.channel}
                    />
                </Suspense>
            )}
        </header>
    );
}
