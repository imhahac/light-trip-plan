import React, { useState, useEffect, useRef, Suspense } from 'react';
import { lazyWithRetry } from './utils/lazyWithRetry';
import {
    MapPin, Globe, Columns, LayoutList, Maximize2,
} from 'lucide-react';
import { toast } from 'sonner';
import { AppProvider } from './contexts/AppContext';
import { useFilterContext } from './contexts/FilterContext';
import { useUIContext } from './contexts/UIContext';
import {
    useTicketDataContext,
    useHotelDataContext,
    useActivityDataContext,
    useOverrideDataContext,
} from './contexts/DataContext';
import { downloadDiagnosticDump } from './utils/diagnosticDump';
import { logger } from './utils/logger';
import {
    getStoredApiSyncConfig,
    getLastSyncedRevision,
    setLastSyncedRevision,
    pullFromIngestApi,
    listRemoteChannels,
    fetchLiveTripOps,
    connectLiveViewerRealtime,
} from './services/api/ingestApiService';
import {
    parseUnifiedJsonInput,
    executeUnifiedJsonImport,
} from './services/import/jsonTripImportService';
import {
    verifyEmailMagicLink,
    resolveTeamApiBaseUrl,
    resolveSyncAuthContext,
    getStoredTeamJwt,
    getStoredTeamUser,
    acceptTripInvite,
} from './services/auth/teamAuthService';
import { purgeRevokedLocalChannels } from './services/sync/revokedChannelPurge';
import { isEffectivelyOffline } from './services/sync/offlineModeService';
import { STORES, getDB, withRemoteSyncGuard } from './services/db';

const TicketForm = lazyWithRetry(() => import('./components/TicketForm'));
const HotelForm = lazyWithRetry(() => import('./features/hotels/components/HotelForm'));
const ActivityForm = lazyWithRetry(() => import('./components/ActivityForm'));
import MobileBottomNav from './components/trek/MobileBottomNav';
import BuildFooter from './components/layout/BuildFooter';
const AiAssistantDrawer = lazyWithRetry(() => import('./components/trek/AiAssistantDrawer'));
const CommandPaletteModal = lazyWithRetry(() => import('./components/trek/CommandPaletteModal'));
const JourneyView = lazyWithRetry(() => import('./components/trek/JourneyView'));
const VacayView = lazyWithRetry(() => import('./components/trek/VacayView'));
const AtlasView = lazyWithRetry(() => import('./components/trek/AtlasView'));
const CollectionsView = lazyWithRetry(() => import('./components/trek/CollectionsView'));
const SearchFilterBar = lazyWithRetry(() => import('./components/SearchFilterBar'));
const TabContent = lazyWithRetry(() => import('./components/TabContent'));
const CostDashboard = lazyWithRetry(() => import('./components/CostDashboard'));
import TrekHeader from './components/trek/TrekHeader';
import TripSwitcher from './components/trek/TripSwitcher';
const SplitPlannerView = lazyWithRetry(() => import('./components/trek/SplitPlannerView'));
const CostManager = lazyWithRetry(() => import('./components/trek/CostManager'));
const PackingAndTodoManager = lazyWithRetry(() => import('./components/trek/PackingAndTodoManager'));
const TripRecapView = lazyWithRetry(() => import('./components/trek/recap/TripRecapView'));
import { useTrek, TrekProvider } from './contexts/TrekContext';
import { useI18n } from './i18n';
import { todoRepo } from './services/db';

// ── Workspaces Definition (商業分組導航) ──────────────────────────────────
const WORKSPACES = [
    {
        id: 'planning',
        label: '🗺️ 行程工作台',
        defaultTab: 'planner',
        tabs: [
            { key: 'planner',      label: '⚡ 每日排程時間表' },
            { key: 'timeline',     label: '📆 旅程全景時間軸' },
            { key: 'reservations', label: '🎟️ 預訂總覽' },
            { key: 'calendar',     label: '📅 月曆視圖' },
            { key: 'map',          label: '🌐 航線地圖' },
        ]
    },
    {
        id: 'finance',
        label: '💰 財務中心',
        defaultTab: 'costs',
        tabs: [
            { key: 'costs',      label: '💰 財務總覽與記帳' },
        ]
    },
    {
        id: 'prep',
        label: '🎒 整備中心',
        defaultTab: 'packing',
        tabs: [
            { key: 'packing',    label: '🧳 行李、待辦與大檔' },
        ]
    },
    {
        id: 'tickets',
        label: '🎟️ 票券憑證',
        defaultTab: 'list',
        tabs: [
            { key: 'list',       label: '✈️ 機票管理' },
            { key: 'hotels',     label: '🏨 飯店管理' },
            { key: 'activities', label: '🎫 票券與活動' },
        ]
    }
];

// Flat tabs kept for backward compatibility
const TABS = [
    { key: 'planner',      label: '🧭 規劃工作台' },
    { key: 'costs',        label: '💰 多幣別費用' },
    { key: 'packing',      label: '🎒 行李待辦檔案' },
    { key: 'timeline',     label: '📆 行程時間軸' },
    { key: 'reservations', label: '🎟️ 預訂總覽' },
    { key: 'list',         label: '🎟️ 機票管理' },
    { key: 'hotels',       label: '🏨 飯店管理' },
    { key: 'activities',   label: '🎫 票券與活動' },
    { key: 'calendar',     label: '📅 月曆' },
    { key: 'map',          label: '🗺️ 航線地圖' },
    { key: 'analytics',    label: '📊 成本分析' },
];

const FORM_COMPONENT_BY_TAB = {
    timeline: TicketForm,
    list: TicketForm,
    hotels: HotelForm,
    activities: ActivityForm,
};

const CONTENT_COMPONENT_BY_TAB = {
    planner: SplitPlannerView,
    timeline: SplitPlannerView,
    reservations: SplitPlannerView,
    costs: CostManager,
    packing: PackingAndTodoManager,
    analytics: CostManager,
    journal: JourneyView,
    vacay: VacayView,
    atlas: AtlasView,
    collections: CollectionsView,
};

const TREK_HUB_TABS = new Set(['vacay', 'atlas', 'collections', 'journal']);

function AppContent() {
    const { t } = useI18n();
    const { activeTab, setActiveTab, workspaceTabs = {}, ticketScope = 'trip', setTicketScope, mobilePlannerPane = 'planner' } = useUIContext();
    const { activeTrip, viewMode = 'split', setViewMode, isLoading, isSharedView, sharedScopes, refreshTrips } = useTrek();
    const { renderError } = useFilterContext();
    const ticketContext = useTicketDataContext?.() || {};
    const hotelContext = useHotelDataContext?.() || {};
    const activityContext = useActivityDataContext?.() || {};
    const overrideContext = useOverrideDataContext?.() || {};

    const hasAutoPulledRef = useRef(false);
    const hasVerifiedMagicRef = useRef(false);
    const hasHandledInviteRef = useRef(false);
    const joiningChannelsRef = useRef(new Set());
    const [teamAuthTick, setTeamAuthTick] = useState(0);
    const [liveViewerState, setLiveViewerState] = useState(null); // { channel, revision, onlineCount, includeCosts, status }

    // v4.0 Phase 3：唯讀即時觀看模式 (?live=<liveToken>&ch=<channel>)
    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        const params = new URLSearchParams(window.location.search);
        const liveToken = params.get('live');
        if (!liveToken) return undefined;
        const liveChannel = params.get('ch') || 'default';
        const endpointUrl = resolveTeamApiBaseUrl();
        if (!endpointUrl) return undefined;

        const liveTripId = `live_${liveChannel}`;
        const TYPE_TO_STORE = {
            places: STORES.PLACE_ITEMS,
            dayPlans: STORES.DAY_PLANS,
            expenses: STORES.EXPENSES,
            todos: STORES.TODOS,
            packing: STORES.PACKING_ITEMS,
            reservations: STORES.RESERVATIONS,
            journals: STORES.JOURNAL_ENTRIES,
            collabItems: STORES.COLLAB_ITEMS,
            settlementLogs: STORES.SETTLEMENT_LOGS,
        };

        let lastRev = 0;
        const syncLiveOps = async () => {
            try {
                const res = await fetchLiveTripOps({
                    endpointUrl,
                    channel: liveChannel,
                    token: liveToken,
                    sinceRevision: lastRev,
                });
                if (!res?.success) return;
                lastRev = Number(res.revision || lastRev);
                const hasItems = Array.isArray(res.items) && res.items.length > 0;
                const hasDeletes = Array.isArray(res.deletedItems) && res.deletedItems.length > 0;
                if (hasItems || hasDeletes) {
                    await withRemoteSyncGuard(async () => {
                        const db = await getDB();
                        // 確保專屬 Live 檢視旅程存在於 STORES.TRIPS，避免陌生親友看到空白旅程
                        const tripItem = (res.items || []).find((it) => it.type === 'trips' && it.data);
                        const existingTrip = await db.get(STORES.TRIPS, liveTripId);
                        const today = new Date().toISOString().slice(0, 10);
                        const mergedTrip = {
                            ...(existingTrip || {}),
                            ...(tripItem?.data || {}),
                            id: liveTripId,
                            title: tripItem?.data?.title || existingTrip?.title || liveChannel,
                            startDate: tripItem?.data?.startDate || existingTrip?.startDate || today,
                            endDate: tripItem?.data?.endDate || existingTrip?.endDate || tripItem?.data?.startDate || today,
                            isLiveView: true,
                            updatedAt: Date.now(),
                        };
                        await db.put(STORES.TRIPS, mergedTrip);

                        for (const item of res.items || []) {
                            if (item.type === 'trips') continue;
                            const storeName = TYPE_TO_STORE[item.type];
                            if (!storeName || !item.data) continue;
                            await db.put(storeName, {
                                ...item.data,
                                id: item.id,
                                tripId: liveTripId,
                            });
                        }
                        for (const del of res.deletedItems || []) {
                            const storeName = TYPE_TO_STORE[del.type];
                            if (!storeName || !del.id) continue;
                            await db.delete(storeName, del.id).catch(() => {});
                        }
                    });
                    await refreshTrips?.(liveTripId);
                }
                setLiveViewerState((prev) => ({
                    channel: liveChannel,
                    revision: lastRev,
                    includeCosts: Boolean(res.includeCosts),
                    onlineCount: prev?.onlineCount || 1,
                    status: prev?.status || 'connected',
                }));
            } catch (err) {
                toast.error(`即時觀看連線失敗：${err.message}`);
            }
        };

        syncLiveOps();
        const disconnect = connectLiveViewerRealtime({
            endpointUrl,
            channel: liveChannel,
            token: liveToken,
            onUpdate: () => {
                syncLiveOps();
            },
            onPresence: (count) => {
                setLiveViewerState((prev) => (prev ? { ...prev, onlineCount: count } : prev));
            },
            onStatusChange: (status) => {
                setLiveViewerState((prev) => (prev ? { ...prev, status } : prev));
            },
        });
        return () => disconnect();
    }, [refreshTrips]);

    // v4.0 Email Magic Link 自動核銷（點擊信箱 ?magicToken=mlk_... 連結開啟時自動登入）
    useEffect(() => {
        if (hasVerifiedMagicRef.current || typeof window === 'undefined') return;
        const params = new URLSearchParams(window.location.search);
        const magicToken = params.get('magicToken');
        if (!magicToken) return;
        hasVerifiedMagicRef.current = true;

        // 立刻移除網址列單次 Token，避免重新整理重複核銷
        params.delete('magicToken');
        const nextSearch = params.toString();
        const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash || ''}`;
        window.history.replaceState({}, '', nextUrl);

        verifyEmailMagicLink({ token: magicToken })
            .then((res) => {
                if (res.joinedTrip?.channel) {
                    window.dispatchEvent(new CustomEvent('treklite:joined-trip-channel', { detail: res.joinedTrip }));
                    toast.success(`🎉 登入成功並已自動加入行程「${res.joinedTrip.channel}」（${res.joinedTrip.role}）`);
                } else {
                    toast.success(`🔐 團隊帳號登入成功：${res.user?.displayName || res.user?.email || '歡迎回來'}`);
                }
            })
            .catch((err) => {
                toast.error(`登入連結驗證失敗：${err.message}`);
            });
    }, []);

    // v4.2 一鍵協作邀請連結 (?invite=CODE&ch=CHANNEL)：已登入直接自動入團，未登入自動彈出登入視窗預填邀請碼
    useEffect(() => {
        if (hasHandledInviteRef.current || typeof window === 'undefined') return;
        const params = new URLSearchParams(window.location.search);
        const inviteCode = (params.get('invite') || '').trim();
        if (!inviteCode) return;
        const channel = (params.get('ch') || '').trim();
        hasHandledInviteRef.current = true;

        params.delete('invite');
        params.delete('ch');
        const nextSearch = params.toString();
        const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash || ''}`;
        window.history.replaceState({}, '', nextUrl);

        const openModalWithInvite = () => {
            setTimeout(() => {
                window.dispatchEvent(new CustomEvent('treklite:open-team-auth', { detail: { inviteCode, channel } }));
            }, 120);
        };

        // 直接嘗試以 Cookie / Session JWT 兌換（支援同網域新分頁 HttpOnly Cookie 自動入團）；僅 401 未登入才開啟登入視窗
        acceptTripInvite({ inviteCode })
            .then((res) => {
                toast.success(`🎉 已自動加入協作行程「${res.channel}」（${res.role}）`);
                window.dispatchEvent(new CustomEvent('treklite:joined-trip-channel', { detail: res }));
            })
            .catch((err) => {
                if (err?.status === 401 || !resolveTeamApiBaseUrl()) {
                    openModalWithInvite();
                } else {
                    toast.error(err?.message || '邀請碼兌換失敗');
                }
            });
    }, []);

    // 監聽「已加入協作行程頻道」事件，自動從雲端拉取並切換至該行程（避免重複建立同頻道行程）
    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        const onJoinedTrip = async (e) => {
            const channel = String(e?.detail?.channel || '').trim();
            if (!channel) return;
            const normCh = channel.toLowerCase();
            // 防止邀請登入同時觸發 team-auth-changed 與 joined-trip-channel 造成併發重複建檔
            if (joiningChannelsRef.current.has(normCh)) return;
            joiningChannelsRef.current.add(normCh);
            const { endpointUrl, apiToken } = resolveSyncAuthContext();
            if (!endpointUrl) {
                joiningChannelsRef.current.delete(normCh);
                return;
            }

            try {
                const res = await pullFromIngestApi({
                    endpointUrl,
                    apiToken,
                    channel,
                    sinceRevision: -1,
                });
                if (!res?.data) {
                    toast.info(`已加入行程頻道「${channel}」，該頻道目前尚無雲端同步資料`);
                    return;
                }
                const db = await getDB();
                const allTrips = await db.getAll(STORES.TRIPS);
                const existingTrip = allTrips.find((t) => String(t.syncChannel || '').trim().toLowerCase() === normCh) || null;

                const parsed = parseUnifiedJsonInput(JSON.stringify(res.data), { activeTrip: existingTrip });
                const importRes = await withRemoteSyncGuard(() => executeUnifiedJsonImport({
                    parsed,
                    activeTrip: existingTrip,
                    mode: 'merge',
                    tripTarget: existingTrip ? 'current' : 'new',
                    dataSetters: {
                        setTickets: ticketContext.setTickets,
                        setTripLabels: ticketContext.setTripLabels,
                        setTripBudgets: ticketContext.setTripBudgets,
                        setHotels: hotelContext.setHotels,
                        setActivities: activityContext.setActivities,
                        setOverrides: overrideContext.setOverrides,
                    },
                }));
                const targetId = importRes?.targetTripId || existingTrip?.id || null;
                if (targetId) {
                    const tripRow = await db.get(STORES.TRIPS, targetId);
                    if (tripRow && tripRow.syncChannel !== channel) {
                        await withRemoteSyncGuard(() => db.put(STORES.TRIPS, { ...tripRow, syncChannel: channel }));
                    }
                }
                setLastSyncedRevision(channel, res.revision || 0);
                await refreshTrips(targetId);
                toast.success(`🔄 已同步並切換至協作行程「${channel}」`);
            } catch (err) {
                logger.warn('[JoinedTripSync] Failed to pull joined channel:', err?.message || err);
                toast.warning(`已加入行程「${channel}」，但拉取行程失敗：${err?.message || '請稍後手動同步'}`);
            } finally {
                joiningChannelsRef.current.delete(normCh);
            }
        };
        window.addEventListener('treklite:joined-trip-channel', onJoinedTrip);
        return () => window.removeEventListener('treklite:joined-trip-channel', onJoinedTrip);
    }, [
        refreshTrips,
        ticketContext.setTickets,
        ticketContext.setTripLabels,
        ticketContext.setTripBudgets,
        hotelContext.setHotels,
        activityContext.setActivities,
        overrideContext.setOverrides,
    ]);

    // 監聽「行程權限被撤銷 / 公用裝置登出清理」事件，自動清除本機同步快取（絕不刪除純本地草稿）
    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        const onChannelRevoked = async (e) => {
            const detail = e?.detail || {};
            const channels = Array.isArray(detail.channels)
                ? detail.channels
                : (detail.channel ? [detail.channel] : []);
            if (channels.length === 0) return;
            const res = await purgeRevokedLocalChannels({
                channels,
                dataSetters: {
                    setTickets: ticketContext.setTickets,
                    setTripLabels: ticketContext.setTripLabels,
                    setTripBudgets: ticketContext.setTripBudgets,
                    setHotels: hotelContext.setHotels,
                    setActivities: activityContext.setActivities,
                    setOverrides: overrideContext.setOverrides,
                },
                refreshTrips,
            });
            if (res.purgedChannels.length > 0) {
                const label = res.purgedChannels.join('、');
                if (detail.reason === 'logout_cleanup') {
                    toast.info(`已清除本機雲端同步副本（${label}），純本地草稿已保留`);
                } else {
                    toast.warning(`您已被移出行程「${label}」，本機同步快取已自動清除`);
                }
            }
        };
        window.addEventListener('treklite:channel-access-revoked', onChannelRevoked);
        return () => window.removeEventListener('treklite:channel-access-revoked', onChannelRevoked);
    }, [
        refreshTrips,
        ticketContext.setTickets,
        ticketContext.setTripLabels,
        ticketContext.setTripBudgets,
        hotelContext.setHotels,
        activityContext.setActivities,
        overrideContext.setOverrides,
    ]);

    // 團隊帳號登入或開頁驗證成功時，自動探索並拉取該帳號在 D1 trip_members 被授權但本機尚未匯入的雲端行程，
    // 同時對帳已同步過的頻道：若一般成員 (role === 'user') 已失去授權，自動淨化本機快取（未推送的新建行程 rev=0 與純本地草稿絕不誤刪）
    useEffect(() => {
        if (isSharedView || typeof window === 'undefined') return undefined;
        let syncing = false;
        const syncAuthorizedTeamTrips = async () => {
            if (syncing) return;
            const { endpointUrl, apiToken: effectiveToken, storedApiToken, teamJwt, teamUser, hasTeamSession, hasAuth } = resolveSyncAuthContext();
            if (!endpointUrl || !hasAuth || isEffectivelyOffline()) return;
            syncing = true;
            try {
                const listRes = await listRemoteChannels({
                    endpointUrl,
                    apiToken: effectiveToken,
                    withMeta: true,
                    fallbackToCookieOn401: Boolean(storedApiToken && hasTeamSession),
                    fallbackToken: teamJwt,
                });
                if (listRes?.offline) return;
                const remoteItems = Array.isArray(listRes?.items) ? listRes.items : [];
                const allowedSet = new Set(
                    remoteItems.map((it) => String(it?.channel || '').trim().toLowerCase()).filter(Boolean)
                );

                const db = await getDB();
                const localTrips = await db.getAll(STORES.TRIPS);

                // 第 2 層對帳：以伺服器驗證回報的 authRole === 'user' 為唯一依據（Master Token 回 'admin'、Sub-Key 回 'subkey' 皆絕不誤刪）
                if (listRes?.authRole === 'user' && teamUser?.role === 'user') {
                    const revokedChannels = localTrips
                        .map((tr) => String(tr?.syncChannel || '').trim())
                        .filter((ch) => ch && getLastSyncedRevision(ch) > 0 && !allowedSet.has(ch.toLowerCase()));
                    if (revokedChannels.length > 0) {
                        window.dispatchEvent(new CustomEvent('treklite:channel-access-revoked', {
                            detail: { channels: revokedChannels, reason: 'reconcile_missing' },
                        }));
                    }
                }

                if (remoteItems.length === 0) return;

                // 若為擁有者裝置（admin）且本機已有旅程，不自動強拉並切換歷史行程，交由「☁️ 雲端其他旅程」按需選取
                if (listRes?.authRole === 'admin' && localTrips.length > 0) {
                    return;
                }

                const localChannelSet = new Set(
                    localTrips.map((tr) => String(tr.syncChannel || '').trim().toLowerCase()).filter(Boolean)
                );
                const missingChannels = remoteItems
                    .map((it) => String(it?.channel || '').trim())
                    .filter((ch) => ch && !localChannelSet.has(ch.toLowerCase()))
                    .slice(0, 3);

                for (const ch of missingChannels) {
                    window.dispatchEvent(new CustomEvent('treklite:joined-trip-channel', { detail: { channel: ch } }));
                }
            } catch {
                // 離線或未授權時靜默忽略
            } finally {
                syncing = false;
            }
        };

        const onTeamAuthChanged = (e) => {
            if (e?.detail?.user) {
                setTeamAuthTick((v) => v + 1);
                syncAuthorizedTeamTrips();
            }
        };
        window.addEventListener('treklite:team-auth-changed', onTeamAuthChanged);
        if (!isLoading && (getStoredTeamUser() || getStoredTeamJwt())) {
            syncAuthorizedTeamTrips();
        }
        return () => window.removeEventListener('treklite:team-auth-changed', onTeamAuthChanged);
    }, [isLoading, isSharedView]);

    // 監聽全站 TREK Hub 導航事件（從頂部下拉、手機底部列或地圖探索直接切至全頁視圖）
    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        const onVacay = () => setActiveTab('vacay');
        const onAtlas = () => setActiveTab('atlas');
        const onCollections = () => setActiveTab('collections');
        const onJournal = () => setActiveTab('journal');
        window.addEventListener('treklite:open-vacay', onVacay);
        window.addEventListener('treklite:open-atlas', onAtlas);
        window.addEventListener('treklite:open-collections', onCollections);
        window.addEventListener('treklite:open-journal', onJournal);
        return () => {
            window.removeEventListener('treklite:open-vacay', onVacay);
            window.removeEventListener('treklite:open-atlas', onAtlas);
            window.removeEventListener('treklite:open-collections', onCollections);
            window.removeEventListener('treklite:open-journal', onJournal);
        };
    }, [setActiveTab]);

    // Phase 5C.3: 每個 session 僅檢查一次 3 天內到期或已逾期的行前待辦
    useEffect(() => {
        if (isLoading || isSharedView) return;
        try {
            if (window.sessionStorage?.getItem('ltp_todo_reminded') === '1') return;
        } catch {
            // ignore
        }
        (async () => {
            try {
                const todos = await todoRepo.getAll().catch(() => []);
                const today = new Date();
                const in3Days = new Date(today.getTime() + 3 * 86400000).toISOString().slice(0, 10);
                const urgent = todos.filter((td) => !(td.completed ?? td.isDone) && td.dueDate && td.dueDate <= in3Days);
                if (urgent.length > 0) {
                    toast.warning(`⏰ 您有 ${urgent.length} 項行前待辦已逾期或將於 3 天內到期`, {
                        description: urgent.slice(0, 2).map((u) => `${u.title} (${u.dueDate})`).join('、'),
                    });
                }
                window.sessionStorage?.setItem('ltp_todo_reminded', '1');
            } catch {
                // ignore
            }
        })();
    }, [isLoading, isSharedView]);

    // 開頁／重新整理自動檢查雲端 API 通道是否有外部新寫入資料（同時支援 API Token 與團隊帳號 Cookie/JWT）
    // R-01 防護：若目前 activeTrip 為「純本地未綁定草稿」，直接略過自動拉取，絕不把舊頻道覆蓋進草稿
    useEffect(() => {
        if (isLoading || isSharedView || hasAutoPulledRef.current) return;
        const { cfg, endpointUrl, storedApiToken, apiToken: effectiveToken, hasAuth } = resolveSyncAuthContext();
        if (!endpointUrl || !hasAuth || cfg.autoPullOnLoad === false) return;
        const targetChannel = activeTrip
            ? String(activeTrip.syncChannel || '').trim()
            : String(cfg.channel || '').trim();
        if (!targetChannel) return;

        hasAutoPulledRef.current = true;
        // 若目前旅程日期異常（退化成 1 天 0 夜或異常超過 60 天），強制全量重拉以觸發日期與景點自癒
        const activeSpanDays = (activeTrip?.startDate && activeTrip?.endDate)
            ? Math.round((new Date(`${activeTrip.endDate}T00:00:00Z`) - new Date(`${activeTrip.startDate}T00:00:00Z`)) / 86400000)
            : 0;
        const isAbnormalSpan = Boolean(
            activeTrip && (!activeTrip.startDate || !activeTrip.endDate || activeTrip.startDate === activeTrip.endDate || activeSpanDays > 60)
        );
        const sinceRev = isAbnormalSpan ? -1 : getLastSyncedRevision(targetChannel);

        (async () => {
            try {
                const res = await pullFromIngestApi({
                    endpointUrl,
                    apiToken: effectiveToken,
                    channel: targetChannel,
                    sinceRevision: sinceRev,
                });
                if (!res?.hasUpdate || !res?.data) return;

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
                setLastSyncedRevision(targetChannel, res.revision);
                await refreshTrips(importRes.targetTripId || activeTrip?.id || null);
                toast.success(`🔄 已自動從 API 通道 (${targetChannel}) 同步最新寫入資料 (版本 #${res.revision})`);
            } catch (err) {
                logger.warn('[AutoPull] Failed to sync from ingest API:', err?.message || err);
                const currentUser = getStoredTeamUser();
                if (err?.status === 403 && !storedApiToken && currentUser?.role === 'user' && !isEffectivelyOffline()) {
                    window.dispatchEvent(new CustomEvent('treklite:channel-access-revoked', {
                        detail: { channel: targetChannel, reason: 'http_403' },
                    }));
                    return;
                }
                if (err?.message && (err.message.includes('401') || err.message.includes('403') || err.message.includes('過期') || err.message.includes('撤銷'))) {
                    toast.warning('API 自動同步認證失敗', {
                        description: '您的同步金鑰可能已過期或被撤銷，請至「匯入匯出 ➔ API 寫入接口」檢查設定。',
                    });
                }
            }
        })();
    }, [
        isLoading,
        isSharedView,
        activeTrip,
        teamAuthTick,
        refreshTrips,
        ticketContext.setTickets,
        ticketContext.setTripLabels,
        ticketContext.setTripBudgets,
        hotelContext.setHotels,
        activityContext.setActivities,
        overrideContext.setOverrides,
    ]);

    // 動態更新頁面標題與全域快捷鍵 (⌘K / ⌘J / ?)
    useEffect(() => {
        if (typeof document === 'undefined') return;
        const tabLabel = t(`tab.${activeTab}`, '') || '';
        const cleanTab = tabLabel.replace(/^[^\p{L}\p{N}]+/u, '').trim();
        if (activeTrip?.title) {
            document.title = cleanTab
                ? `${activeTrip.title} · ${cleanTab} | Light Trip Plan`
                : `${activeTrip.title} | Light Trip Plan`;
        } else {
            document.title = cleanTab
                ? `${cleanTab} | Light Trip Plan`
                : `Light Trip Plan - ${t('app.tagline', '智能離線旅遊規劃中心')}`;
        }
    }, [activeTrip?.title, activeTab, t]);

    useEffect(() => {
        const handleGlobalKeyDown = (e) => {
            const key = String(e.key || '').toLowerCase();
            if ((e.metaKey || e.ctrlKey) && key === 'k') {
                e.preventDefault();
                window.dispatchEvent(new CustomEvent('treklite:open-command-palette'));
                return;
            }
            if ((e.metaKey || e.ctrlKey) && key === 'j') {
                e.preventDefault();
                window.dispatchEvent(new CustomEvent('treklite:open-ai-assistant'));
                return;
            }
            if (e.key === '?' && !e.metaKey && !e.ctrlKey && !e.altKey) {
                const tag = (e.target?.tagName || '').toLowerCase();
                if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return;
                e.preventDefault();
                window.dispatchEvent(new CustomEvent('treklite:open-quick-help'));
            }
        };
        window.addEventListener('keydown', handleGlobalKeyDown);
        return () => window.removeEventListener('keydown', handleGlobalKeyDown);
    }, []);

    if (renderError) {
        return (
            <div className="min-h-screen p-8 flex items-center justify-center bg-slate-50">
                <div className="max-w-md w-full bg-white p-6 rounded-2xl shadow-xl border border-red-100 text-center">
                    <div className="text-5xl mb-4">😵</div>
                    <h1 className="text-xl font-bold text-slate-800 mb-2">程式發生非預期錯誤</h1>
                    <p className="text-sm text-slate-500 mb-6">這通常是因為瀏覽器儲存的資料格式損毀所致。我們建議您重設資料後重新載入。</p>
                    <div className="bg-red-50 p-3 rounded-lg mb-6 text-left">
                        <p className="text-[10px] font-mono text-red-600 break-all leading-tight">Error: {renderError}</p>
                    </div>
                    <div className="flex flex-col gap-3">
                        <button onClick={() => window.location.reload()} className="w-full py-3 bg-indigo-600 text-white font-bold rounded-lg hover:bg-indigo-700 transition">重新整理網頁</button>
                        <button onClick={() => { localStorage.clear(); window.location.reload(); }} className="w-full py-3 bg-white border border-red-200 text-red-600 font-bold rounded-lg hover:bg-red-50 transition">⚠️ 強制清除資料並重設</button>
                        <button onClick={downloadDiagnosticDump} className="w-full py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-lg text-xs transition">📥 下載系統除錯診斷包 (Diagnostic Dump)</button>
                    </div>
                </div>
            </div>
        );
    }

    // Phase 5D.1 & 5D.2: 依語系即時翻譯工作區分頁，並在唯讀分享模式下依 shareScopes 隱藏未公開區塊
    const visibleWorkspaces = WORKSPACES
        .filter((ws) => {
            if (!isSharedView || !sharedScopes) return true;
            if (ws.id === 'finance' && sharedScopes.includeCosts === false) return false;
            if (ws.id === 'prep' && sharedScopes.includePacking === false) return false;
            if (ws.id === 'tickets' && sharedScopes.includeBookings === false) return false;
            return true;
        })
        .map((ws) => ({
            ...ws,
            label: t(`ws.${ws.id}`, ws.label),
            tabs: ws.tabs
                .filter((sub) => {
                    if (!isSharedView || !sharedScopes) return true;
                    if (sub.key === 'reservations' && sharedScopes.includeBookings === false) return false;
                    return true;
                })
                .map((sub) => ({ ...sub, label: t(`tab.${sub.key}`, sub.label) })),
        }));

    const currentWorkspace = visibleWorkspaces.find(ws => 
        ws.tabs.some(tb => tb.key === activeTab) || 
        (ws.id === 'finance' && activeTab === 'analytics')
    ) || visibleWorkspaces[0] || WORKSPACES[0];
    // 唯讀分享模式下強制離開個人全域 Hub (Vacay/Atlas/Collections/Journey)，避免訪客看到本機個人資料
    const effectiveTab = isSharedView && TREK_HUB_TABS.has(activeTab) ? 'planner' : activeTab;
    const isTrekHub = !isSharedView && TREK_HUB_TABS.has(effectiveTab);
    const isModernTab = ['planner', 'timeline', 'reservations', 'costs', 'packing', 'journal', 'vacay', 'atlas', 'collections'].includes(effectiveTab);
    const isMobileMapMode = !isTrekHub && ['planner', 'timeline', 'reservations'].includes(effectiveTab) && mobilePlannerPane === 'map';
    const ActiveForm = FORM_COMPONENT_BY_TAB[effectiveTab] || null;
    const ActiveContent = CONTENT_COMPONENT_BY_TAB[effectiveTab] || TabContent;

    return (
        <div className="min-h-screen bg-slate-50 dark:bg-slate-950 font-sans text-slate-900 dark:text-slate-100 pb-20 md:pb-10">
            <a
                href="#main-content"
                className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[120] focus:px-4 focus:py-2 focus:rounded-xl focus:bg-indigo-600 focus:text-white focus:text-xs focus:font-bold focus:shadow-lg"
            >
                {t('a11y.skipToContent', '跳至主要內容')}
            </a>
            <TrekHeader />

            <main id="main-content" className={`mx-auto max-w-[1600px] w-full ${isMobileMapMode ? 'p-0 md:p-6' : 'p-2 sm:p-4 md:p-6'}`}>
                {liveViewerState && (
                    <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50/90 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-900 shadow-2xs">
                        <div className="flex items-center gap-2 font-bold">
                            <span className={`w-2 h-2 rounded-full ${liveViewerState.status === 'connected' ? 'bg-emerald-500 animate-pulse' : 'bg-amber-400'}`} />
                            <span>{t('liveViewer.banner', { channel: liveViewerState.channel, revision: liveViewerState.revision })}</span>
                            {!liveViewerState.includeCosts && (
                                <span className="px-2 py-0.5 rounded-full bg-white/80 border border-emerald-200 text-[10px] font-semibold text-emerald-700">
                                    {t('liveViewer.costsHidden')}
                                </span>
                            )}
                        </div>
                        <span className="text-[11px] font-semibold text-emerald-700">
                            {t('liveViewer.onlineHint', { count: liveViewerState.onlineCount })}
                        </span>
                    </div>
                )}
                {isTrekHub ? (
                    <Suspense
                        fallback={
                            <div className="space-y-3 py-4" aria-label={t('app.loadingView')}>
                                <div className="h-24 rounded-2xl bg-slate-100 dark:bg-slate-800/70 animate-pulse" />
                                <div className="h-44 rounded-2xl bg-slate-100 dark:bg-slate-800/70 animate-pulse" />
                            </div>
                        }
                    >
                        <ActiveContent />
                    </Suspense>
                ) : (
                <div className={`bg-white dark:bg-slate-900 shadow-sm overflow-x-clip ${isMobileMapMode ? 'rounded-none md:rounded-2xl border-0 md:border md:border-slate-200/80' : 'rounded-xl sm:rounded-2xl border border-slate-200/80 dark:border-slate-800'}`}>
                    {/* My Trips 單一情境列：左側旅程切換器 ＋ 右側 4 大工作台分組（手機地圖滿版時隱藏） */}
                    <div className={`${isMobileMapMode ? 'hidden md:flex' : 'flex'} flex-wrap items-center justify-between gap-2 sm:gap-3 border-b border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-1.5 sm:px-4 sm:py-2.5`}>
                        <TripSwitcher />

                        <div className="hidden md:flex items-center gap-1 bg-slate-100/90 dark:bg-slate-800/80 p-1 rounded-xl border border-slate-200/60 dark:border-slate-700/70">
                            {visibleWorkspaces.map(ws => {
                                const isActiveWs = currentWorkspace.id === ws.id;
                                return (
                                    <button
                                        key={ws.id}
                                        type="button"
                                        aria-current={isActiveWs ? 'page' : undefined}
                                        onClick={() => {
                                            if (!isActiveWs) setActiveTab(workspaceTabs?.[ws.id] || ws.defaultTab);
                                        }}
                                        className={`px-3.5 py-1.5 text-xs font-bold rounded-lg transition-all flex items-center gap-1.5 ${
                                            isActiveWs
                                                ? 'bg-slate-900 dark:bg-indigo-600 text-white shadow-xs'
                                                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-white/70 dark:hover:bg-slate-700/70'
                                        }`}
                                    >
                                        <span>{ws.label}</span>
                                        <span className={`text-[10px] px-1.5 py-0.5 rounded-full tabular-nums font-semibold ${
                                            isActiveWs ? 'bg-white/20 text-white' : 'bg-slate-200/80 dark:bg-slate-700 text-slate-500 dark:text-slate-300'
                                        }`}>
                                            {ws.tabs.length}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {/* Secondary Sub-tab Navigation Bar（手機 planning 工作區由底部導覽列單一控制，消除雙重導覽列） */}
                    {currentWorkspace.tabs.length > 1 && (
                        <div className={`${currentWorkspace.id === 'planning' ? 'hidden md:flex' : 'flex'} flex-wrap lg:flex-nowrap items-center justify-between gap-2 px-3 sm:px-4 py-2 border-b border-slate-200/90 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/80`}>
                            <div className="flex items-center gap-1.5 overflow-x-auto max-w-full pb-0.5 sm:pb-0">
                                <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mr-2 hidden sm:inline shrink-0">
                                    {t('app.viewSwitch')}
                                </span>
                                {currentWorkspace.tabs.map(subTab => (
                                    <button
                                        key={subTab.key}
                                        aria-current={activeTab === subTab.key ? 'page' : undefined}
                                        onClick={() => setActiveTab(subTab.key)}
                                        className={`px-2.5 sm:px-3 py-1.5 text-xs font-bold rounded-lg transition-all whitespace-nowrap shrink-0 ${
                                            activeTab === subTab.key
                                                ? 'bg-slate-900 dark:bg-indigo-600 text-white shadow-xs'
                                                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-800'
                                        }`}
                                    >
                                        {subTab.label}
                                    </button>
                                ))}
                            </div>

                            {/* 票券憑證專用 Scope Switcher */}
                            {currentWorkspace.id === 'tickets' && setTicketScope && (
                                <div className="flex items-center p-1 bg-slate-200/70 rounded-xl border border-slate-300/50 shrink-0">
                                    <button
                                        onClick={() => setTicketScope('trip')}
                                        className={`px-2.5 py-1 text-xs font-bold rounded-lg transition-all flex items-center gap-1 ${
                                            ticketScope === 'trip' 
                                                ? 'bg-white text-indigo-700 shadow-sm' 
                                                : 'text-slate-600 hover:text-slate-900'
                                        }`}
                                        title={`僅顯示當前行程：${activeTrip?.title || '未選定'}`}
                                    >
                                        <MapPin className="w-3.5 h-3.5 text-indigo-500" />
                                        <span className="max-w-[130px] truncate">{activeTrip?.title || (isLoading ? t('app.loading') : t('app.activeTrip'))}</span>
                                    </button>
                                    <button
                                        onClick={() => setTicketScope('all')}
                                        className={`px-2.5 py-1 text-xs font-bold rounded-lg transition-all flex items-center gap-1 ${
                                            ticketScope === 'all' 
                                                ? 'bg-white text-indigo-700 shadow-sm' 
                                                : 'text-slate-600 hover:text-slate-900'
                                        }`}
                                        title={t('app.allTripsTitle')}
                                    >
                                        <Globe className="w-3.5 h-3.5 text-emerald-500" />
                                        <span>{t('app.allTrips')}</span>
                                    </button>
                                </div>
                            )}

                            {/* 行程工作台專用佈局切換器 (雙欄 / 日程 / 地圖) - 僅桌面 ≥ lg 顯示，避免擠壓手機分頁列 */}
                            {currentWorkspace.id === 'planning' && ['planner', 'timeline', 'reservations'].includes(activeTab) && setViewMode && (
                                <div className="hidden lg:flex items-center p-1 bg-slate-200/70 rounded-xl border border-slate-300/50 shrink-0">
                                    <button
                                        onClick={() => setViewMode('split')}
                                        title={t('app.layoutSplitTitle')}
                                        className={`px-2.5 py-1 text-xs font-bold rounded-lg transition-all flex items-center gap-1 ${
                                            viewMode === 'split'
                                                ? 'bg-white text-indigo-700 shadow-sm'
                                                : 'text-slate-600 hover:text-slate-900'
                                        }`}
                                    >
                                        <Columns className="w-3.5 h-3.5 text-indigo-500" />
                                        <span>{t('app.layoutSplit')}</span>
                                    </button>
                                    <button
                                        onClick={() => setViewMode('planner-only')}
                                        title={t('app.layoutListTitle')}
                                        className={`px-2.5 py-1 text-xs font-bold rounded-lg transition-all flex items-center gap-1 ${
                                            viewMode === 'planner-only'
                                                ? 'bg-white text-indigo-700 shadow-sm'
                                                : 'text-slate-600 hover:text-slate-900'
                                        }`}
                                    >
                                        <LayoutList className="w-3.5 h-3.5 text-indigo-500" />
                                        <span>{t('app.layoutList')}</span>
                                    </button>
                                    <button
                                        onClick={() => setViewMode('map-only')}
                                        title={t('app.layoutMapTitle')}
                                        className={`px-2.5 py-1 text-xs font-bold rounded-lg transition-all flex items-center gap-1 ${
                                            viewMode === 'map-only'
                                                ? 'bg-white text-indigo-700 shadow-sm'
                                                : 'text-slate-600 hover:text-slate-900'
                                        }`}
                                    >
                                        <Maximize2 className="w-3.5 h-3.5 text-indigo-500" />
                                        <span>{t('app.layoutMap')}</span>
                                    </button>
                                </div>
                            )}
                        </div>
                    )}

                    <div className={`${isMobileMapMode ? 'p-0 md:p-6' : 'p-2 sm:p-4 md:p-6'} bg-white dark:bg-slate-900 min-h-[400px]`}>
                        {!isModernTab && (
                            <Suspense fallback={<div className="mb-6 h-16 rounded-xl bg-slate-100 animate-pulse" />}>
                                <div className="mb-6 space-y-4">
                                    <SearchFilterBar />
                                    {ActiveForm ? <ActiveForm /> : null}
                                </div>
                            </Suspense>
                        )}
                        <Suspense
                            fallback={
                                <div className="space-y-3 py-4" aria-label={t('app.loadingView')}>
                                    <div className="h-24 rounded-2xl bg-slate-100 animate-pulse" />
                                    <div className="h-36 rounded-2xl bg-slate-100 animate-pulse" />
                                    <div className="h-28 rounded-2xl bg-slate-100 animate-pulse" />
                                </div>
                            }
                        >
                            <ActiveContent />
                        </Suspense>
                    </div>
                </div>
                )}

                <BuildFooter />
            </main>
            <MobileBottomNav />
            <Suspense fallback={null}>
                <AiAssistantDrawer />
                <CommandPaletteModal />
            </Suspense>
        </div>
    );
}

export default function App() {
    const [recapToken, setRecapToken] = useState(() => {
        if (typeof window === 'undefined') return '';
        const params = new URLSearchParams(window.location.search);
        return String(params.get('recap') || '').trim();
    });

    if (recapToken) {
        return (
            <Suspense fallback={<div className="min-h-screen bg-slate-950" />}>
                <TripRecapView
                    token={recapToken}
                    onExit={() => {
                        setRecapToken('');
                        if (typeof window !== 'undefined') {
                            const url = new URL(window.location.href);
                            url.searchParams.delete('recap');
                            window.history.replaceState({}, '', url.toString());
                        }
                    }}
                />
            </Suspense>
        );
    }

    return (
        <TrekProvider>
            <AppProvider>
                <AppContent />
            </AppProvider>
        </TrekProvider>
    );
}
