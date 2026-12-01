import React, { useEffect, useRef, lazy, Suspense } from 'react';
import {
    MapPin, Globe, Columns, LayoutList, Maximize2,
    Briefcase, CalendarDays, Bookmark, Compass,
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
} from './services/api/ingestApiService';
import {
    parseUnifiedJsonInput,
    executeUnifiedJsonImport,
} from './services/import/jsonTripImportService';

import TicketForm from './components/TicketForm';
import HotelForm from './features/hotels/components/HotelForm';
import ActivityForm from './components/ActivityForm';
import MobileBottomNav from './components/trek/MobileBottomNav';
const AiAssistantDrawer = lazy(() => import('./components/trek/AiAssistantDrawer'));
const JourneyView = lazy(() => import('./components/trek/JourneyView'));
const VacayView = lazy(() => import('./components/trek/VacayView'));
const AtlasView = lazy(() => import('./components/trek/AtlasView'));
const CollectionsView = lazy(() => import('./components/trek/CollectionsView'));
import SearchFilterBar from './components/SearchFilterBar';
import TabContent from './components/TabContent';
import CostDashboard from './components/CostDashboard';
import TrekHeader from './components/trek/TrekHeader';
import SplitPlannerView from './components/trek/SplitPlannerView';
import CostManager from './components/trek/CostManager';
import PackingAndTodoManager from './components/trek/PackingAndTodoManager';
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
            { key: 'journal',      label: '📔 旅途日誌' },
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

const TREK_TOP_NAV = [
    { id: 'trips', label: 'My Trips', sub: '行程', icon: Briefcase, isHub: false },
    { id: 'vacay', label: 'Vacay', sub: '特休', icon: CalendarDays, isHub: true },
    { id: 'atlas', label: 'Atlas', sub: '足跡', icon: Globe, isHub: true },
    { id: 'collections', label: 'Collections', sub: '口袋庫', icon: Bookmark, isHub: true },
    { id: 'journal', label: 'Journey', sub: '日誌', icon: Compass, isHub: true },
];

function AppContent() {
    const { t } = useI18n();
    const { activeTab, setActiveTab, workspaceTabs = {}, ticketScope = 'trip', setTicketScope } = useUIContext();
    const { activeTrip, viewMode = 'split', setViewMode, isLoading, isSharedView, sharedScopes, refreshTrips } = useTrek();
    const { renderError } = useFilterContext();
    const ticketContext = useTicketDataContext?.() || {};
    const hotelContext = useHotelDataContext?.() || {};
    const activityContext = useActivityDataContext?.() || {};
    const overrideContext = useOverrideDataContext?.() || {};

    const hasAutoPulledRef = useRef(false);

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
                const urgent = todos.filter((td) => !td.isDone && td.dueDate && td.dueDate <= in3Days);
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

    // 開頁／重新整理自動檢查 Cloudflare KV 雲端 API 通道是否有外部新寫入資料
    useEffect(() => {
        if (isLoading || isSharedView || hasAutoPulledRef.current) return;
        const cfg = getStoredApiSyncConfig();
        if (!cfg.apiToken || cfg.autoPullOnLoad === false) return;

        hasAutoPulledRef.current = true;
        const sinceRev = getLastSyncedRevision(cfg.channel);

        (async () => {
            try {
                const res = await pullFromIngestApi({
                    endpointUrl: cfg.endpointUrl,
                    apiToken: cfg.apiToken,
                    channel: cfg.channel,
                    sinceRevision: sinceRev,
                });
                if (!res?.hasUpdate || !res?.data) return;

                const parsed = parseUnifiedJsonInput(JSON.stringify(res.data), { activeTrip });
                const importRes = await executeUnifiedJsonImport({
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
                });
                setLastSyncedRevision(cfg.channel, res.revision);
                await refreshTrips(importRes.targetTripId || activeTrip?.id || null);
                toast.success(`🔄 已自動從 API 通道 (${cfg.channel}) 同步最新寫入資料 (版本 #${res.revision})`);
            } catch (err) {
                logger.warn('[AutoPull] Failed to sync from ingest API:', err?.message || err);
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
        refreshTrips,
        ticketContext.setTickets,
        ticketContext.setTripLabels,
        ticketContext.setTripBudgets,
        hotelContext.setHotels,
        activityContext.setActivities,
        overrideContext.setOverrides,
    ]);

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
                        <button onClick={() => { if (confirm('確定要清除所有本地資料嗎？')) { localStorage.clear(); window.location.reload(); } }} className="w-full py-3 bg-white border border-red-200 text-red-600 font-bold rounded-lg hover:bg-red-50 transition">⚠️ 強制清除資料並重設</button>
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
    const isTrekHub = TREK_HUB_TABS.has(activeTab);
    const isModernTab = ['planner', 'timeline', 'reservations', 'costs', 'packing', 'journal', 'vacay', 'atlas', 'collections'].includes(activeTab);
    const ActiveForm = FORM_COMPONENT_BY_TAB[activeTab] || null;
    const ActiveContent = CONTENT_COMPONENT_BY_TAB[activeTab] || TabContent;

    return (
        <div className="min-h-screen bg-[#f8f9fb] font-sans text-slate-900 pb-20">
            <TrekHeader />

            {/* TREK-style Centered Pill Top Navigation Bar */}
            {!isSharedView && (
                <div className="bg-white/90 backdrop-blur-md border-b border-slate-200/75 px-4 py-2.5 flex items-center justify-center overflow-x-auto">
                    <nav aria-label="主導覽列" className="inline-flex items-center gap-1 bg-slate-100/90 p-1 rounded-2xl border border-slate-200/70 shadow-xs">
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
                                    className={`px-3.5 sm:px-4 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all whitespace-nowrap ${
                                        isActive
                                            ? 'bg-white text-slate-900 shadow-sm ring-1 ring-slate-200/60'
                                            : 'text-slate-500 hover:text-slate-900 hover:bg-white/50'
                                    }`}
                                >
                                    <Icon className={`w-3.5 h-3.5 ${isActive ? 'text-slate-900' : 'text-slate-400'}`} />
                                    <span>{nav.label}</span>
                                    <span className="hidden lg:inline text-[10px] font-semibold text-slate-400">{nav.sub}</span>
                                </button>
                            );
                        })}
                    </nav>
                </div>
            )}

            <div className="mx-auto p-4 md:p-6 max-w-[1600px] w-full">
                {isTrekHub ? (
                    <Suspense fallback={<div className="py-16 text-center text-xs font-bold text-slate-400">載入視圖中...</div>}>
                        <ActiveContent />
                    </Suspense>
                ) : (
                <div className="bg-white rounded-2xl shadow-sm border border-slate-200/80 overflow-hidden">
                    {/* Primary Workspace Navigation (商業高密度分組頁籤) */}
                    <div className="hidden md:flex items-center border-b border-slate-700 bg-slate-900 text-white px-2 pt-2 gap-1">
                        {visibleWorkspaces.map(ws => {
                            const isActiveWs = currentWorkspace.id === ws.id;
                            return (
                                <button
                                    key={ws.id}
                                    onClick={() => {
                                        if (!isActiveWs) setActiveTab(workspaceTabs?.[ws.id] || ws.defaultTab);
                                    }}
                                    className={`px-5 py-3 text-xs font-bold rounded-t-xl transition-all border-b-2 flex items-center gap-2 ${
                                        isActiveWs
                                            ? 'bg-white text-slate-900 border-indigo-600 shadow-sm'
                                            : 'border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
                                    }`}
                                >
                                    <span>{ws.label}</span>
                                    <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-mono font-semibold ${
                                        isActiveWs ? 'bg-indigo-50 text-indigo-700' : 'bg-slate-800 text-slate-400'
                                    }`}>
                                        {ws.tabs.length}
                                    </span>
                                </button>
                            );
                        })}
                    </div>

                    {/* Secondary Sub-tab Navigation Bar (若當前工作區包含多個視圖) */}
                    {currentWorkspace.tabs.length > 1 && (
                        <div className="flex items-center justify-between px-4 py-2 border-b border-slate-200/90 bg-slate-50/80 overflow-x-auto">
                            <div className="flex items-center gap-1.5">
                                <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mr-2 hidden sm:inline">
                                    視圖切換：
                                </span>
                                {currentWorkspace.tabs.map(subTab => (
                                    <button
                                        key={subTab.key}
                                        onClick={() => setActiveTab(subTab.key)}
                                        className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-all ${
                                            activeTab === subTab.key
                                                ? 'bg-slate-900 text-white shadow-xs'
                                                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
                                        }`}
                                    >
                                        {subTab.label}
                                    </button>
                                ))}
                            </div>

                            {/* 票券憑證專用 Scope Switcher */}
                            {currentWorkspace.id === 'tickets' && setTicketScope && (
                                <div className="flex items-center p-1 bg-slate-200/70 rounded-xl border border-slate-300/50">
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
                                        <span className="max-w-[130px] truncate">{activeTrip?.title || (isLoading ? '載入中...' : '當前行程')}</span>
                                    </button>
                                    <button
                                        onClick={() => setTicketScope('all')}
                                        className={`px-2.5 py-1 text-xs font-bold rounded-lg transition-all flex items-center gap-1 ${
                                            ticketScope === 'all' 
                                                ? 'bg-white text-indigo-700 shadow-sm' 
                                                : 'text-slate-600 hover:text-slate-900'
                                        }`}
                                        title="顯示全站所有票券憑證"
                                    >
                                        <Globe className="w-3.5 h-3.5 text-emerald-500" />
                                        <span>全域總匯</span>
                                    </button>
                                </div>
                            )}

                            {/* 行程工作台專用佈局切換器 (雙欄 / 日程 / 地圖) - 僅在行程工作平台且支援雙欄之視圖顯示 */}
                            {currentWorkspace.id === 'planning' && ['planner', 'timeline', 'reservations'].includes(activeTab) && setViewMode && (
                                <div className="flex items-center p-1 bg-slate-200/70 rounded-xl border border-slate-300/50 shrink-0">
                                    <button
                                        onClick={() => setViewMode('split')}
                                        title="雙欄佈局 (左排程 + 右地圖)"
                                        className={`px-2.5 py-1 text-xs font-bold rounded-lg transition-all flex items-center gap-1 ${
                                            viewMode === 'split'
                                                ? 'bg-white text-indigo-700 shadow-sm'
                                                : 'text-slate-600 hover:text-slate-900'
                                        }`}
                                    >
                                        <Columns className="w-3.5 h-3.5 text-indigo-500" />
                                        <span>雙欄</span>
                                    </button>
                                    <button
                                        onClick={() => setViewMode('planner-only')}
                                        title="純排程檢視 (隱藏地圖)"
                                        className={`px-2.5 py-1 text-xs font-bold rounded-lg transition-all flex items-center gap-1 ${
                                            viewMode === 'planner-only'
                                                ? 'bg-white text-indigo-700 shadow-sm'
                                                : 'text-slate-600 hover:text-slate-900'
                                        }`}
                                    >
                                        <LayoutList className="w-3.5 h-3.5 text-indigo-500" />
                                        <span>日程</span>
                                    </button>
                                    <button
                                        onClick={() => setViewMode('map-only')}
                                        title="全螢幕地圖 (隱藏排程)"
                                        className={`px-2.5 py-1 text-xs font-bold rounded-lg transition-all flex items-center gap-1 ${
                                            viewMode === 'map-only'
                                                ? 'bg-white text-indigo-700 shadow-sm'
                                                : 'text-slate-600 hover:text-slate-900'
                                        }`}
                                    >
                                        <Maximize2 className="w-3.5 h-3.5 text-indigo-500" />
                                        <span>地圖</span>
                                    </button>
                                </div>
                            )}
                        </div>
                    )}

                    <div className="p-4 md:p-6 bg-white min-h-[400px]">
                        {!isModernTab && (
                            <div className="mb-6 space-y-4">
                                <SearchFilterBar />
                                {ActiveForm ? <ActiveForm /> : null}
                            </div>
                        )}
                        <Suspense fallback={<div className="py-12 text-center text-xs text-slate-400">載入視圖中...</div>}>
                            <ActiveContent />
                        </Suspense>
                    </div>
                </div>
                )}

                <footer className="mt-12 text-center text-xs text-slate-400 pb-4 md:pb-8 hidden md:block font-medium">
                    &copy; {new Date().getFullYear()} Light Trip Plan. 智能離線旅遊規劃系統.
                </footer>
            </div>
            <MobileBottomNav />
            <Suspense fallback={null}>
                <AiAssistantDrawer />
            </Suspense>
        </div>
    );
}

export default function App() {
    return (
        <TrekProvider>
            <AppProvider>
                <AppContent />
            </AppProvider>
        </TrekProvider>
    );
}
