/**
 * CostManager.jsx
 * 整合型財務中心：
 * 1. 💳 多幣別拆帳與結算：支援即時/凍結匯率、多人等額/自訂分攤、Settle-up 清帳撮合、CSV 匯出
 * 2. 📊 成本與 CP 值分析：機票/住宿/活動/雜支支出佔比圓餅圖、各趟行程日均花費柱狀圖、預算進度條
 * 3. 雙向資料打通：自動聚合全域票券憑證 (機票、飯店、活動) 與手動多幣別日常支出，拒絕空內容
 */

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { 
    DollarSign, 
    Plus, 
    Download, 
    ArrowRight, 
    CheckCircle2, 
    Circle, 
    Trash2, 
    Users, 
    Lock, 
    RefreshCw, 
    Split, 
    PieChart as PieIcon,
    Wallet,
    CreditCard,
    Edit2,
    X,
    Calendar,
    Plane,
    Hotel,
    Ticket,
    MapPin,
    Globe,
    Scale,
    Minus,
    Check,
    Info,
    ArrowUpDown,
    Camera,
    History,
    Loader2
} from 'lucide-react';
import { 
    PieChart, Pie, Cell, Tooltip, ResponsiveContainer,
    BarChart, Bar, XAxis, YAxis, CartesianGrid
} from 'recharts';
import { useConfirmDialog } from '../common/ConfirmDialog';
import { toast } from 'sonner';
import { useTrek } from '../../contexts/TrekContext';
import { useTheme } from '../../contexts/ThemeContext';
import { formatDateRangeWithWeekday } from '../../utils/dateHelpers';
import { useI18n } from '../../i18n';
import TransitPassCalculator from './TransitPassCalculator';
import CostMemberFilterBar from './CostMemberFilterBar';
import { useFilterContext } from '../../contexts/FilterContext';
import { useUIContext } from '../../contexts/UIContext';
import { useTicketDataContext } from '../../contexts/DataContext';
import { expenseRepo, settlementLogRepo } from '../../services/db';
import { getByokAiConfig, saveByokAiConfig, scanReceiptWithByokAI } from '../../services/ai/byokVisionService';
import { isDateOverlap } from '../../services/reservations/unifiedReservationService';
import { SUPPORTED_CURRENCIES, getExchangeRateWithMeta, freezeExchangeRate } from '../../services/costs/currencyService';
import { useAccessibleDialog } from '../common/AccessibleModal';
import { appendSystemLinkedExpenses } from '../../services/costs/unifiedExpenseAggregator';
import { splitEqual, splitByWeights, calculateNetBalances, calculatePerPersonSummary } from '../../services/costs/splitCalculator';
import { calculateSettleUpReport } from '../../services/costs/settleUpService';
import { exportExpensesToCSV } from '../../services/costs/csvExportService';
import { STORAGE_KEYS } from '../../constants/storageKeys';
import { useLocalStorage } from '../../hooks/useLocalStorage';
import { ALL_MEMBERS_VALUE, normalizeMembers } from '../../utils/memberFilter';
import { addMemberToTrip } from '../../services/trips/tripMemberService';
import { calculateJapanTaxFreeProgress } from '../../services/finance/taxFreeCalculator';

export const EXPENSE_CATEGORIES = [
    { key: 'food', label: '餐飲美食', emoji: '🍽️' },
    { key: 'transport', label: '交通移動', emoji: '🚗' },
    { key: 'lodging', label: '住宿費用', emoji: '🏨' },
    { key: 'ticket', label: '門票體驗', emoji: '🎫' },
    { key: 'shopping', label: '購物紀念', emoji: '🛍️' },
    { key: 'other', label: '雜支其他', emoji: '📄' }
];

const COLORS = {
    flights: '#6366f1',
    hotels: '#14b8a6',
    activities: '#f97316',
    custom: '#8b5cf6',
};

const NT = (n) => `NT$${Math.round(n ?? 0).toLocaleString()}`;

const CustomTooltip = ({ active, payload }) => {
    if (!active || !payload?.length) return null;
    return (
        <div className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs shadow-lg">
            <p className="font-bold text-slate-700 dark:text-slate-100">{payload[0].name}</p>
            <p className="text-indigo-600 dark:text-indigo-300 tabular-nums font-semibold">{NT(payload[0].value)}</p>
        </div>
    );
};

export default function CostManager() {
    const { lang } = useI18n();
    const { resolvedTheme } = useTheme();
    const isDark = resolvedTheme === 'dark';
    const { confirm: requestConfirm, ConfirmDialogElement } = useConfirmDialog();
    const { activeTrip, trips = [], reservations = [], dataVersion = 0, updateTrip } = useTrek();
    const { activeTab, activeMemberFilter } = useUIContext();
    const [expenseMemberFilter, setExpenseMemberFilter] = useState(ALL_MEMBERS_VALUE);

    // 切換行程或全域成員視角時同步財務視角篩選
    useEffect(() => {
        setExpenseMemberFilter(activeMemberFilter || ALL_MEMBERS_VALUE);
    }, [activeMemberFilter, activeTrip?.id]);
    const {
        safeTickets = [],
        safeHotels = [],
        safeActivities = [],
        filteredItinerary = []
    } = useFilterContext();
    const { tripBudgets = {} } = useTicketDataContext();

    // 範圍模式：'trip' (預設：僅當前選定行程) | 'all' (全域：所有行程整合總匯)
    const [scope, setScope] = useLocalStorage(STORAGE_KEYS.COST_SCOPE, 'trip');

    // 視圖模式：'split' (多幣別拆帳與結算) | 'analytics' (成本與CP值分析)
    const [subView, setSubView] = useLocalStorage(
        STORAGE_KEYS.COST_SUB_VIEW,
        activeTab === 'analytics' ? 'analytics' : 'split'
    );

    // 兼容舊版儲存的 'all' 狀態：自動收斂回 'split'，避免與 analytics 畫面重複
    useEffect(() => {
        if (subView === 'all') {
            setSubView('split');
        }
    }, [subView, setSubView]);

    // 當外部切換至舊版 analytics 頁籤時同步內部視圖（一般 costs 頁籤保留使用者上次選定的 subView）
    useEffect(() => {
        if (activeTab === 'analytics') {
            setSubView('analytics');
        }
    }, [activeTab, setSubView]);

    // 當前旅程總預算行內編輯狀態
    const [isEditingBudget, setIsEditingBudget] = useState(false);
    const [budgetDraft, setBudgetDraft] = useState('');
    const [isSavingBudget, setIsSavingBudget] = useState(false);

    // 切換旅程或檢視範圍時自動關閉行內預算編輯，避免誤存至另一趟旅程
    useEffect(() => {
        setIsEditingBudget(false);
    }, [activeTrip?.id, scope]);

    const handleStartEditBudget = () => {
        if (!activeTrip) return;
        setBudgetDraft(activeTrip.budget ? String(activeTrip.budget) : '');
        setIsEditingBudget(true);
    };

    const handleSaveInlineBudget = async () => {
        if (!activeTrip || !updateTrip) return;
        const parsed = Number(budgetDraft);
        if (budgetDraft !== '' && (!Number.isFinite(parsed) || parsed < 0)) {
            toast.error('請輸入有效的非負預算金額');
            return;
        }
        const nextBudget = budgetDraft === '' ? 0 : Math.round(parsed);
        setIsSavingBudget(true);
        try {
            await updateTrip({ ...activeTrip, budget: nextBudget }, { silent: true });
            toast.success(nextBudget > 0 ? `已更新旅程總預算為 ${nextBudget.toLocaleString()} ${activeTrip.baseCurrency || 'TWD'}` : '已清除旅程總預算');
            setIsEditingBudget(false);
        } catch (err) {
            toast.error(`更新預算失敗：${err?.message || '請稍後再試'}`);
        } finally {
            setIsSavingBudget(false);
        }
    };

    const [customExpenses, setCustomExpenses] = useState([]);
    const [isAddModalOpen, setIsAddModalOpen] = useState(false);
    const [isSettleModalOpen, setIsSettleModalOpen] = useState(false);
    const [editingExpense, setEditingExpense] = useState(null);
    const [sortBy, setSortBy] = useLocalStorage(STORAGE_KEYS.COST_SORT_BY, 'date-asc'); // 'date-asc' | 'date-desc' | 'amount-desc' | 'amount-asc' | 'category'

    // 新增支出表單狀態
    const [formTitle, setFormTitle] = useState('');
    const [formCategory, setFormCategory] = useState('food');
    const [formAmount, setFormAmount] = useState('');
    const [formCurrency, setFormCurrency] = useState('JPY');
    const [formDate, setFormDate] = useState(() => new Date().toISOString().slice(0, 10));
    const [liveRate, setLiveRate] = useState(1);
    const [liveRateSource, setLiveRateSource] = useState('live');
    const [formCustomRate, setFormCustomRate] = useState('');
    const [formPaymentMethod, setFormPaymentMethod] = useState('cash'); // 'cash' | 'card' | 'ic'
    const [formPaidBy, setFormPaidBy] = useState('我');
    const [splitMode, setSplitMode] = useState('equal'); // 'equal' | 'ratio' | 'exact' | 'personal'
    const [allMembers, setAllMembers] = useState(['我', '旅伴A', '旅伴B']);
    const [selectedMembers, setSelectedMembers] = useState(['我', '旅伴A', '旅伴B']);
    const [memberWeights, setMemberWeights] = useState({ '我': 1, '旅伴A': 1, '旅伴B': 1 });
    const [memberExactAmounts, setMemberExactAmounts] = useState({});
    const [newMemberName, setNewMemberName] = useState('');

    // Phase 2: 多付款人、結算日誌與 BYOK AI 收據掃描
    const [useMultiPayer, setUseMultiPayer] = useState(false);
    const [multiPayerAmounts, setMultiPayerAmounts] = useState({});
    const [settlementLogs, setSettlementLogs] = useState([]);
    const [showByokPanel, setShowByokPanel] = useState(false);
    const [byokConfig, setByokConfig] = useState(() => getByokAiConfig());
    const [isScanningReceipt, setIsScanningReceipt] = useState(false);

    const loadSettlementLogs = useCallback(async () => {
        if (!activeTrip?.id) {
            setSettlementLogs([]);
            return;
        }
        const logs = await settlementLogRepo.getByTrip(activeTrip.id);
        logs.sort((a, b) => (b.settledAt || 0) - (a.settledAt || 0));
        setSettlementLogs(logs);
    }, [activeTrip?.id]);

    useEffect(() => {
        loadSettlementLogs();
    }, [loadSettlementLogs, dataVersion]);

    const handleScanReceipt = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setIsScanningReceipt(true);
        try {
            saveByokAiConfig(byokConfig);
            const result = await scanReceiptWithByokAI(file, byokConfig);
            if (result.title) setFormTitle(result.title);
            if (result.amount > 0) setFormAmount(String(result.amount));
            if (result.currency) setFormCurrency(result.currency);
            if (result.date) setFormDate(result.date);
            if (result.category) setFormCategory(result.category);
            toast.success(`✨ AI 已辨識收據：${result.title} (${result.currency} ${result.amount})`);
        } catch (err) {
            toast.error(`收據辨識失敗：${err.message}`);
        } finally {
            setIsScanningReceipt(false);
            e.target.value = '';
        }
    };

    // 1. 載入手動記帳支出 (依 Scope 切換當前行程或全域)，附序號守衛防競態覆蓋
    const loadExpSeqRef = React.useRef(0);
    const loadCustomExpenses = useCallback(async () => {
        const seq = ++loadExpSeqRef.current;
        if (scope === 'trip') {
            if (!activeTrip?.id) {
                if (seq === loadExpSeqRef.current) setCustomExpenses([]);
                return;
            }
            const all = await expenseRepo.getByTrip(activeTrip.id);
            if (seq !== loadExpSeqRef.current) return;
            all.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
            setCustomExpenses(all);
        } else {
            const all = await expenseRepo.getAll();
            if (seq !== loadExpSeqRef.current) return;
            all.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
            setCustomExpenses(all);
        }
    }, [scope, activeTrip]);

    useEffect(() => {
        loadCustomExpenses();
    }, [loadCustomExpenses, dataVersion]);

    const handleOpenCreateModalRef = useRef(null);
    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        const onExpenseUpdated = () => { loadCustomExpenses(); };
        const onFabAdd = (e) => {
            if (e?.detail?.tab === 'costs') {
                handleOpenCreateModalRef.current?.();
            }
        };
        window.addEventListener('treklite:expense-updated', onExpenseUpdated);
        window.addEventListener('treklite:mobile-fab-add', onFabAdd);
        return () => {
            window.removeEventListener('treklite:expense-updated', onExpenseUpdated);
            window.removeEventListener('treklite:mobile-fab-add', onFabAdd);
        };
    }, [loadCustomExpenses]);

    const { dialogProps: addExpenseDialogProps } = useAccessibleDialog({
        isOpen: isAddModalOpen,
        onClose: () => { setIsAddModalOpen(false); setEditingExpense(null); },
    });
    const { dialogProps: settleDialogProps } = useAccessibleDialog({
        isOpen: isSettleModalOpen,
        onClose: () => setIsSettleModalOpen(false),
    });

    // 2. 當幣別變動時，即時獲取預估匯率與離線快取狀態
    useEffect(() => {
        const base = activeTrip?.baseCurrency || 'TWD';
        let cancelled = false;
        getExchangeRateWithMeta(formCurrency, base).then((meta) => {
            if (cancelled) return;
            setLiveRate(meta.rate);
            setLiveRateSource(meta.source || 'live');
        });
        return () => { cancelled = true; };
    }, [formCurrency, activeTrip?.baseCurrency]);

    // 3. 依 Scope 篩選歸屬的機票、飯店、活動
    const scopedTickets = useMemo(() => {
        if (scope === 'all' || !activeTrip) return safeTickets || [];
        return (safeTickets || []).filter(ticket => {
            if (ticket.tripId && ticket.tripId === activeTrip.id) return true;
            return isDateOverlap(ticket.outboundDate, ticket.returnDate, activeTrip.startDate, activeTrip.endDate);
        });
    }, [scope, safeTickets, activeTrip]);

    const scopedHotels = useMemo(() => {
        if (scope === 'all' || !activeTrip) return safeHotels || [];
        return (safeHotels || []).filter(hotel => {
            if (hotel.tripId && hotel.tripId === activeTrip.id) return true;
            return isDateOverlap(hotel.checkIn, hotel.checkOut, activeTrip.startDate, activeTrip.endDate);
        });
    }, [scope, safeHotels, activeTrip]);

    const scopedActivities = useMemo(() => {
        if (scope === 'all' || !activeTrip) return safeActivities || [];
        return (safeActivities || []).filter(act => {
            if (act.tripId && act.tripId === activeTrip.id) return true;
            return isDateOverlap(act.startDate, act.endDate, activeTrip.startDate, activeTrip.endDate);
        });
    }, [scope, safeActivities, activeTrip]);

    // 4. 核心：將機票、飯店、活動無縫聚合進支出與拆帳項目
    const unifiedExpenses = useMemo(() => {
        const list = customExpenses.map(exp => {
            let title = exp.title || '';
            let dateRange = exp.dateRange || exp.date || (exp.createdAt ? new Date(exp.createdAt).toISOString().slice(0, 10) : '');

            // 若為住宿且標題殘留舊的 (1晚) 但實際日期多於 1 晚，動態校正為實際晚數
            if (exp.category === 'lodging' && dateRange.includes('~')) {
                const [start, end] = dateRange.split('~').map(s => s.trim());
                if (start && end) {
                    const diff = new Date(end) - new Date(start);
                    const calcNights = Math.max(1, Math.round(diff / (1000 * 60 * 60 * 24)));
                    if (calcNights > 1 && title.includes('(1晚)')) {
                        title = title.replace('(1晚)', `(${calcNights}晚)`);
                    }
                }
            }

            return {
                ...exp,
                title,
                date: exp.date || (exp.createdAt ? new Date(exp.createdAt).toISOString().slice(0, 10) : ''),
                dateRange
            };
        });

        return appendSystemLinkedExpenses({
            baseList: list,
            scopedTickets,
            scopedHotels,
            scopedActivities,
            reservations,
            activeTripId: activeTrip?.id,
            scope,
            tripBaseCurrency: activeTrip?.baseCurrency || 'TWD',
        });
    }, [customExpenses, scopedTickets, scopedHotels, scopedActivities, reservations, activeTrip?.id, activeTrip?.baseCurrency, scope]);

    // 4.1 依使用者設定之排序規則（日期升冪/降冪、金額大到小/小到大、類別）產出明細
    const sortedUnifiedExpenses = useMemo(() => {
        const list = [...unifiedExpenses];
        list.sort((a, b) => {
            const dateA = a.date || (a.createdAt ? new Date(a.createdAt).toISOString().slice(0, 10) : '9999-12-31');
            const dateB = b.date || (b.createdAt ? new Date(b.createdAt).toISOString().slice(0, 10) : '9999-12-31');

            if (sortBy === 'date-asc') {
                const cmp = dateA.localeCompare(dateB);
                if (cmp !== 0) return cmp;
                return (a.createdAt || 0) - (b.createdAt || 0);
            }
            if (sortBy === 'date-desc') {
                const cmp = dateB.localeCompare(dateA);
                if (cmp !== 0) return cmp;
                return (b.createdAt || 0) - (a.createdAt || 0);
            }
            if (sortBy === 'amount-desc') {
                return (b.baseAmount || 0) - (a.baseAmount || 0);
            }
            if (sortBy === 'amount-asc') {
                return (a.baseAmount || 0) - (b.baseAmount || 0);
            }
            if (sortBy === 'category') {
                const catA = a.category || 'other';
                const catB = b.category || 'other';
                const cmp = catA.localeCompare(catB);
                if (cmp !== 0) return cmp;
                return dateA.localeCompare(dateB);
            }
            return 0;
        });
        return list;
    }, [unifiedExpenses, sortBy]);

    // 5. 費用總計與預算計算 (以唯一真實來源 unifiedExpenses 加總，徹底杜絕自訂分帳時之雙重加總錯帳)
    const baseCurrency = activeTrip?.baseCurrency || 'TWD';

    const totalSpentTWD = useMemo(() => 
        unifiedExpenses.reduce((sum, e) => sum + (e.baseAmount || 0), 0)
    , [unifiedExpenses]);

    const totalPaidTWD = useMemo(() => 
        unifiedExpenses.filter(e => e.settled).reduce((sum, e) => sum + (e.baseAmount || 0), 0)
    , [unifiedExpenses]);

    const totalPendingTWD = useMemo(() => 
        unifiedExpenses.filter(e => !e.settled).reduce((sum, e) => sum + (e.baseAmount || 0), 0)
    , [unifiedExpenses]);

    const breakdownCategoryTWD = useMemo(() => {
        let flights = 0;
        let lodging = 0;
        let other = 0;
        unifiedExpenses.forEach(exp => {
            const cat = exp.category || 'other';
            const amt = exp.baseAmount || 0;
            if (cat === 'ticket' || cat === 'flight') {
                flights += amt;
            } else if (cat === 'lodging' || cat === 'hotel') {
                lodging += amt;
            } else {
                other += amt;
            }
        });
        return { flights, lodging, other };
    }, [unifiedExpenses]);

    const totalBudget = useMemo(() => {
        if (scope === 'trip') return activeTrip?.budget || 0;
        return (trips || []).reduce((acc, t) => acc + (t.budget || 0), 0);
    }, [scope, activeTrip, trips]);

    const budgetRemaining = totalBudget > 0 ? totalBudget - totalSpentTWD : null;

    // 6. 智慧清帳撮合與每人花費明細總覽 (Per-Person Summary)
    const settleDecimals = ['TWD', 'JPY', 'KRW', 'VND'].includes(String(baseCurrency || 'TWD').toUpperCase()) ? 0 : 2;
    const netBalances = useMemo(() => calculateNetBalances(unifiedExpenses), [unifiedExpenses]);
    const settleReport = useMemo(
        () => calculateSettleUpReport(netBalances, null, { decimals: settleDecimals }),
        [netBalances, settleDecimals]
    );
    const settleTransactions = settleReport.transactions;
    const perPersonSummary = useMemo(() => calculatePerPersonSummary(unifiedExpenses), [unifiedExpenses]);

    // 7. 圖表分析資料 (直接由已正規化之 unifiedExpenses 依分類統計，精確無重疊)
    const pieData = useMemo(() => {
        const catMap = {
            ticket: { name: '✈️ 機票/活動', value: 0, key: 'flights' },
            flight: { name: '✈️ 機票', value: 0, key: 'flights' },
            lodging: { name: '🏨 住宿', value: 0, key: 'hotels' },
            hotel: { name: '🏨 住宿', value: 0, key: 'hotels' },
            food: { name: '🍱 餐飲美食', value: 0, key: 'food' },
            transport: { name: '🚗 交通接駁', value: 0, key: 'transport' },
            shopping: { name: '🛍️ 購物', value: 0, key: 'shopping' },
            entertainment: { name: '🎟️ 娛樂門票', value: 0, key: 'entertainment' },
            other: { name: '📑 其他支出', value: 0, key: 'other' }
        };

        const resultCategories = {};
        unifiedExpenses.forEach(exp => {
            const cat = exp.category || 'other';
            const target = catMap[cat] || catMap.other;
            if (!resultCategories[target.key]) {
                resultCategories[target.key] = { name: target.name, value: 0, key: target.key };
            }
            resultCategories[target.key].value += (exp.baseAmount || 0);
        });

        return Object.values(resultCategories).filter(d => d.value > 0);
    }, [unifiedExpenses]);

    const barData = useMemo(() => {
        return (filteredItinerary || [])
            .filter(t => t.tripDays > 0)
            .map((t, i) => ({
                name: t.tripDays ? `Trip ${i + 1}` : '',
                label: t.customLabel || `Trip ${i + 1}`,
                機票日均: t.costPerDay ?? 0,
                trip: t,
            }))
            .slice(0, 12);
    }, [filteredItinerary]);

    // ── 旅伴管理與即時分攤試算（連動 activeTrip.members） ──────────────────
    const tripMembers = useMemo(() => normalizeMembers(activeTrip?.members), [activeTrip?.members]);

    useEffect(() => {
        setAllMembers(prev => {
            const set = new Set(prev);
            tripMembers.forEach((m) => set.add(m));
            customExpenses.forEach(exp => {
                if (exp.paidBy) set.add(exp.paidBy);
                if (Array.isArray(exp.participants)) {
                    exp.participants.forEach(p => set.add(p));
                }
            });
            return Array.from(set);
        });
    }, [customExpenses, tripMembers]);

    // 依成員視角過濾顯示明細清單（保留原 sortedUnifiedExpenses 供總計與結算）
    const displayedExpenses = useMemo(() => {
        if (!expenseMemberFilter || expenseMemberFilter === ALL_MEMBERS_VALUE) {
            return sortedUnifiedExpenses;
        }
        return sortedUnifiedExpenses.filter((exp) => {
            if (exp.paidBy === expenseMemberFilter) return true;
            if (Array.isArray(exp.payers) && exp.payers.some((p) => p?.userId === expenseMemberFilter)) return true;
            if (Array.isArray(exp.participants) && exp.participants.length > 0) {
                return exp.participants.includes(expenseMemberFilter);
            }
            return true;
        });
    }, [sortedUnifiedExpenses, expenseMemberFilter]);

    const handleAddMember = (e) => {
        e?.preventDefault?.();
        const trimmed = newMemberName.trim();
        if (!trimmed) return;
        if (!allMembers.includes(trimmed)) {
            setAllMembers(prev => [...prev, trimmed]);
        }
        if (!selectedMembers.includes(trimmed)) {
            setSelectedMembers(prev => [...prev, trimmed]);
            setMemberWeights(prev => ({ ...prev, [trimmed]: 1 }));
        }
        // 同步回寫至統一旅程成員清單 (activeTrip.members + memberProfiles)
        if (activeTrip?.id && typeof updateTrip === 'function') {
            const existingNames = normalizeMembers(activeTrip.members);
            if (!existingNames.some((m) => m.toLowerCase() === trimmed.toLowerCase())) {
                const next = addMemberToTrip(activeTrip, trimmed);
                updateTrip({ ...activeTrip, ...next }, { silent: true });
            }
        }
        setNewMemberName('');
    };

    const handleToggleMember = (name) => {
        setSelectedMembers(prev => {
            if (prev.includes(name)) {
                return prev.filter(m => m !== name);
            } else {
                return [...prev, name];
            }
        });
    };

    const DECIMAL_CURRENCIES = new Set(['USD', 'EUR', 'GBP', 'SGD', 'AUD', 'CAD', 'HKD', 'CNY', 'THB']);
    const isDecimalBase = DECIMAL_CURRENCIES.has(String(baseCurrency || 'TWD').toUpperCase());
    const effectiveRate = (formCurrency !== baseCurrency && Number(formCustomRate) > 0 ? Number(formCustomRate) : liveRate);
    const rawEstimatedBase = (parseFloat(formAmount) || 0) * (formCurrency === baseCurrency ? 1 : effectiveRate);
    const liveEstimatedBase = isDecimalBase ? Math.round(rawEstimatedBase * 100) / 100 : Math.round(rawEstimatedBase);

    const previewShares = useMemo(() => {
        if (liveEstimatedBase <= 0) return {};
        if (splitMode === 'personal') {
            return { [formPaidBy.trim() || '我']: liveEstimatedBase };
        }
        if (splitMode === 'equal') {
            return splitEqual(liveEstimatedBase, selectedMembers);
        }
        if (splitMode === 'ratio') {
            const weights = {};
            selectedMembers.forEach(m => { weights[m] = Number(memberWeights[m]) || 1; });
            return splitByWeights(liveEstimatedBase, weights);
        }
        if (splitMode === 'exact') {
            const res = {};
            selectedMembers.forEach(m => { res[m] = parseFloat(memberExactAmounts[m]) || 0; });
            return res;
        }
        return {};
    }, [liveEstimatedBase, splitMode, formPaidBy, selectedMembers, memberWeights, memberExactAmounts]);

    const exactAllocated = useMemo(() => {
        if (splitMode !== 'exact') return 0;
        return selectedMembers.reduce((sum, m) => sum + (parseFloat(memberExactAmounts[m]) || 0), 0);
    }, [splitMode, selectedMembers, memberExactAmounts]);

    const exactDiff = isDecimalBase
        ? Math.round((liveEstimatedBase - exactAllocated) * 100) / 100
        : Math.round(liveEstimatedBase - exactAllocated);

    // ── 提交新增手動支出 ──────────────────────────────────────────────────
    const handleAddExpenseSubmit = async (e) => {
        e.preventDefault();
        const amt = parseFloat(formAmount);
        if (isNaN(amt) || amt <= 0) {
            toast.error('請輸入有效金額');
            return;
        }

        let participants = [];
        let calculatedShares = {};

        if (splitMode === 'personal') {
            const payer = formPaidBy.trim() || '我';
            participants = [payer];
        } else {
            participants = selectedMembers.filter(Boolean);
            if (participants.length === 0) {
                toast.error('請至少選擇一位分攤人員');
                return;
            }
        }

        const frozen = await freezeExchangeRate(amt, formCurrency, baseCurrency, formCustomRate || null);
        // 支援二位小數幣別 (USD/EUR/GBP/SGD/AUD/CAD) 以整數分 (cents) 精準分攤，避免四捨五入誤差
        const DECIMAL_CURRENCIES = new Set(['USD', 'EUR', 'GBP', 'SGD', 'AUD', 'CAD', 'HKD', 'CNY', 'THB']);
        const scale = DECIMAL_CURRENCIES.has(baseCurrency) ? 100 : 1;
        const scaledTotal = Math.round(frozen.baseAmount * scale);

        if (splitMode === 'equal') {
            const rawShares = splitEqual(scaledTotal, participants);
            Object.entries(rawShares).forEach(([p, val]) => {
                calculatedShares[p] = scale === 1 ? val : val / scale;
            });
        } else if (splitMode === 'ratio') {
            const weights = {};
            for (const p of participants) {
                const rawW = memberWeights[p];
                const parsedW = rawW === '' || rawW === undefined ? 1 : Number(rawW);
                if (!Number.isFinite(parsedW) || parsedW < 0) {
                    toast.error(`成員「${p}」的分攤權重不可為負數或無效數值`);
                    return;
                }
                weights[p] = parsedW;
            }
            const rawShares = splitByWeights(scaledTotal, weights);
            Object.entries(rawShares).forEach(([p, val]) => {
                calculatedShares[p] = scale === 1 ? val : val / scale;
            });
        } else if (splitMode === 'exact') {
            let exactSum = 0;
            for (const p of participants) {
                const rawVal = Number(memberExactAmounts[p]) || 0;
                if (!Number.isFinite(rawVal) || rawVal < 0) {
                    toast.error(`成員「${p}」的自訂分攤金額不可為負數`);
                    return;
                }
                const val = scale === 1
                    ? Math.round(rawVal)
                    : Math.round(rawVal * scale) / scale;
                calculatedShares[p] = val;
                exactSum += val;
            }
            if (Math.abs(exactSum - (scaledTotal / scale)) > (scale === 1 ? 1 : 0.02)) {
                toast.error(`自訂分攤金額總和 ($${exactSum}) 與支出總額 ($${scaledTotal / scale}) 不符，請確認！`);
                return;
            }
        } else if (splitMode === 'personal') {
            const payer = formPaidBy.trim() || '我';
            calculatedShares = { [payer]: scaledTotal / scale };
        }

        const expenseId = editingExpense?.id || `exp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

        let payersList = undefined;
        if (useMultiPayer) {
            const rawPayers = Object.entries(multiPayerAmounts)
                .map(([userId, v]) => ({ userId, rawAmt: parseFloat(v) || 0 }))
                .filter((p) => p.rawAmt > 0);
            if (rawPayers.length === 0) {
                toast.error('請輸入至少一位墊付成員的金額');
                return;
            }
            // P1-15：檢核多人墊付總和須與消費總額一致，並以權重分配 scaledTotal 消除四捨五入誤差
            const rawPayerSum = rawPayers.reduce((s, p) => s + p.rawAmt, 0);
            if (Math.abs(rawPayerSum - amt) > 0.02) {
                toast.error(`多人墊付總和 (${rawPayerSum}) 與消費總額 (${amt}) 不符，請確認！`);
                return;
            }
            const payerWeights = {};
            rawPayers.forEach((p) => { payerWeights[p.userId] = p.rawAmt; });
            const allocatedPayers = splitByWeights(scaledTotal, payerWeights);
            payersList = rawPayers.map((p) => ({
                userId: p.userId,
                amount: scale === 1 ? allocatedPayers[p.userId] : allocatedPayers[p.userId] / scale,
            }));
        }

        const updatedExpense = {
            id: expenseId,
            tripId: editingExpense?.tripId || activeTrip?.id,
            title: formTitle.trim() || '未命名支出',
            category: formCategory,
            amount: amt,
            currency: formCurrency,
            date: formDate,
            dateRange: editingExpense?.dateRange || formDate,
            rateToTripBase: frozen.rateToTripBase,
            rateSource: frozen.rateSource,
            paymentMethod: formPaymentMethod || 'cash',
            baseCurrency,
            baseAmount: frozen.baseAmount,
            frozenAt: frozen.frozenAt,
            paidBy: payersList ? payersList.map((p) => p.userId).join(' + ') : (formPaidBy.trim() || '我'),
            payers: payersList,
            splitType: splitMode,
            participants,
            shares: calculatedShares,
            weights: splitMode === 'ratio' ? memberWeights : undefined,
            exactAmounts: splitMode === 'exact' ? memberExactAmounts : undefined,
            settled: editingExpense?.settled ?? false,
            sourceLabel: editingExpense?.sourceLabel || null,
            isSystemLinked: Boolean(editingExpense?.isSystemLinked),
            hasCustomSplit: true,
            createdAt: editingExpense?.createdAt || Date.now()
        };

        await expenseRepo.save(updatedExpense);
        toast.success(`已儲存「${updatedExpense.title}」之分帳與付款人設定！`);

        setEditingExpense(null);
        setFormTitle('');
        setFormAmount('');
        setFormCustomRate('');
        setFormPaymentMethod('cash');
        setIsAddModalOpen(false);
        await loadCustomExpenses();
    };

    // ── 打開建立新支出 Modal (保證清空殘留狀態) ──────────────────────────────
    const handleOpenCreateModal = () => {
        setEditingExpense(null);
        setFormTitle('');
        setFormCategory('food');
        setFormAmount('');
        setFormCurrency(baseCurrency || 'TWD');
        setFormCustomRate('');
        setFormPaymentMethod('cash');
        setFormDate(new Date().toISOString().slice(0, 10));
        setFormPaidBy('我');
        setUseMultiPayer(false);
        setMultiPayerAmounts({});
        setSplitMode('equal');
        const presetParticipants =
            expenseMemberFilter && expenseMemberFilter !== ALL_MEMBERS_VALUE
                ? [expenseMemberFilter]
                : (tripMembers.length > 0 ? tripMembers : ['我', '旅伴A', '旅伴B']);
        const safeParticipants = presetParticipants.length > 0 ? presetParticipants : ['我'];
        setSelectedMembers(safeParticipants);
        const initWeights = {};
        safeParticipants.forEach((m) => { initWeights[m] = 1; });
        setMemberWeights(initWeights);
        setMemberExactAmounts({});
        setIsAddModalOpen(true);
    };
    handleOpenCreateModalRef.current = handleOpenCreateModal;

    // ── 打開分帳編輯 Modal (支援手動支出與系統自動同步票券) ─────────────────
    const handleOpenSplitModal = (exp) => {
        setEditingExpense(exp);
        setFormTitle(exp.title || '');
        setFormCategory(exp.category || 'other');
        setFormAmount(String(exp.amount || exp.baseAmount || ''));
        setFormCurrency(exp.currency || baseCurrency || 'TWD');
        setFormPaymentMethod(exp.paymentMethod || 'cash');
        setFormCustomRate(exp.rateSource === 'custom' && exp.rateToTripBase ? String(exp.rateToTripBase) : '');
        setFormDate(exp.date || (exp.createdAt ? new Date(exp.createdAt).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10)));
        setFormPaidBy(exp.paidBy || '我');
        if (Array.isArray(exp.payers) && exp.payers.length > 0) {
            const rate = Number(exp.rateToTripBase) || 1;
            const restored = {};
            exp.payers.forEach((p) => {
                if (p?.userId) {
                    restored[p.userId] = String(Math.round((Number(p.amount) / rate) * 100) / 100);
                }
            });
            setUseMultiPayer(true);
            setMultiPayerAmounts(restored);
        } else {
            setUseMultiPayer(false);
            setMultiPayerAmounts({});
        }
        setSplitMode(exp.splitType || 'equal');
        if (Array.isArray(exp.participants) && exp.participants.length > 0) {
            setSelectedMembers(exp.participants);
            setAllMembers(prev => Array.from(new Set([...prev, ...exp.participants])));
        }
        if (exp.exactAmounts) {
            setMemberExactAmounts(exp.exactAmounts);
        } else if (exp.shares) {
            setMemberExactAmounts(exp.shares);
        } else {
            setMemberExactAmounts({});
        }
        if (exp.weights) {
            setMemberWeights(exp.weights);
        } else {
            setMemberWeights({ '我': 1, '旅伴A': 1, '旅伴B': 1 });
        }
        setIsAddModalOpen(true);
    };

    // ── 標記結清切換 ──────────────────────────────────────────────────────
    const handleToggleSettled = async (exp) => {
        if (exp.isSystemLinked && !exp.hasCustomSplit) {
            toast.info('此項目由全域票券管理自動同步，請先點擊「分帳」自訂分帳與結算狀態');
            return;
        }
        const updated = { ...exp, settled: !exp.settled };
        await expenseRepo.save(updated);
        await loadCustomExpenses();
        toast.info(updated.settled ? '已標記為結清' : '已恢復為未結清');
    };

    // ── 刪除支出 ──────────────────────────────────────────────────────────
    const handleDeleteExpense = async (exp) => {
        if (exp.isSystemLinked) {
            if (exp.hasCustomSplit) {
                const ok = await requestConfirm({
                    message: `確定要清除「${exp.title}」的自訂分帳設定，恢復為預設狀態嗎？`,
                    danger: true,
                });
                if (ok) {
                    await expenseRepo.delete(exp.id);
                    await loadCustomExpenses();
                    toast.info('已恢復為預設狀態');
                }
            } else {
                toast.info(`此項目由「${exp.sourceLabel}」自動同步，可點擊「分帳」按鈕自訂分攤與付款人，或至頂部『票券憑證』刪除`);
            }
            return;
        }
        const ok = await requestConfirm({
            message: `確定要刪除支出「${exp.title}」嗎？`,
            danger: true,
        });
        if (ok) {
            await expenseRepo.delete(exp.id);
            await loadCustomExpenses();
            toast.info('支出已刪除');
        }
    };

    // ── 一鍵結清所有債務 (改採單一 IndexedDB saveBatch 原子交易 + 寫入 Settlement Log) ──
    const handleSettleAll = async () => {
        const ok = await requestConfirm({
            message: '確定要將當前所有未結清支出標記為已結清並寫入結算日誌嗎？',
        });
        if (ok) {
            const unsettled = customExpenses
                .filter((exp) => !exp.settled)
                .map((exp) => ({ ...exp, settled: true }));
            if (unsettled.length > 0) {
                await expenseRepo.saveBatch(unsettled);
            }
            if (activeTrip?.id && settleTransactions.length > 0) {
                await settlementLogRepo.save({
                    id: `settle_${Date.now()}`,
                    tripId: activeTrip.id,
                    settledAt: Date.now(),
                    currency: baseCurrency,
                    transactions: settleTransactions,
                    settledCount: unsettled.length,
                });
                await loadSettlementLogs();
            }
            await loadCustomExpenses();
            toast.success('🎉 所有帳目已完成結清並記錄於結算日誌！');
            setIsSettleModalOpen(false);
        }
    };

    const handleSwitchSubView = (mode) => {
        setSubView(mode);
    };

    return (
        <div className="space-y-6 pb-24 md:pb-4">
            {/* ── 頂部財務中心三合一視圖切換器 + Scope 範圍切換 ──────────────── */}
            <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-3 border-b border-gray-200 pb-3">
                {/* 視圖模式切換 */}
                <div className="flex items-center gap-1.5 p-1 bg-slate-100 rounded-xl">
                    <button
                        onClick={() => handleSwitchSubView('split')}
                        className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
                            subView === 'split' 
                                ? 'bg-white text-indigo-700 shadow-sm' 
                                : 'text-slate-600 hover:text-slate-900'
                        }`}
                    >
                        <CreditCard className="w-3.5 h-3.5" />
                        <span>多幣別拆帳與結算 ({unifiedExpenses.length})</span>
                    </button>

                    <button
                        onClick={() => handleSwitchSubView('analytics')}
                        className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
                            subView === 'analytics' 
                                ? 'bg-white text-indigo-700 shadow-sm' 
                                : 'text-slate-600 hover:text-slate-900'
                        }`}
                    >
                        <PieIcon className="w-3.5 h-3.5" />
                        <span>成本與 CP 值分析</span>
                    </button>
                </div>

                {/* 範圍切換 (Scope Switcher) + 動作按鈕 */}
                <div className="flex flex-wrap items-center gap-2">
                    {/* Scope 切換器：當前行程 vs 全域總匯 */}
                    <div className="flex items-center p-1 bg-slate-100 rounded-xl border border-slate-200/80">
                        <button
                            onClick={() => setScope('trip')}
                            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
                                scope === 'trip'
                                    ? 'bg-white text-indigo-700 shadow-sm'
                                    : 'text-slate-600 hover:text-slate-900'
                            }`}
                            title={`僅統計當前行程：${activeTrip?.title || '未選定'}`}
                        >
                            <MapPin className="w-3.5 h-3.5 text-indigo-500" />
                            <span className="max-w-[140px] truncate">{activeTrip?.title || '當前行程'}</span>
                        </button>
                        <button
                            onClick={() => setScope('all')}
                            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
                                scope === 'all'
                                    ? 'bg-white text-indigo-700 shadow-sm'
                                    : 'text-slate-600 hover:text-slate-900'
                            }`}
                            title="聚合全站所有行程的票券與支出"
                        >
                            <Globe className="w-3.5 h-3.5 text-emerald-500" />
                            <span>全域總匯</span>
                        </button>
                    </div>

                    <button
                        onClick={() => exportExpensesToCSV(scope === 'trip' ? (activeTrip?.title || '旅程費用') : '全域財務總匯', sortedUnifiedExpenses, settleTransactions, baseCurrency)}
                        title="匯出 UTF-8 BOM CSV 財務清冊"
                        className="px-3 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-gray-200 rounded-xl text-xs font-bold transition flex items-center gap-1.5 shadow-2xs"
                    >
                        <Download className="w-3.5 h-3.5 text-indigo-600" />
                        <span className="hidden sm:inline">匯出 CSV</span>
                    </button>
                    <button
                        onClick={handleOpenCreateModal}
                        className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold shadow-sm transition flex items-center gap-1.5"
                    >
                        <Plus className="w-3.5 h-3.5" />
                        <span>記一筆支出</span>
                    </button>
                </div>
            </div>

            {/* v0.5.0 功能 #8：交通周遊券回本計算機 */}
            {scope === 'trip' && activeTrip && (
                <TransitPassCalculator activeTrip={activeTrip} updateTrip={updateTrip} />
            )}

            {/* ⭐6.1 日本免稅門檻湊單計算機（嚴格僅統計 JPY 購物） */}
            {(() => {
                const taxFree = calculateJapanTaxFreeProgress(customExpenses, { taxIncluded: true });
                if (taxFree.groups.length === 0) return null;
                return (
                    <div className="bg-amber-50/70 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/70 rounded-2xl p-3.5 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-extrabold text-amber-900 dark:text-amber-200">
                                🏷️ 日本免稅門檻湊單計算機（¥5,500 含稅 · 僅計 JPY 購物）
                            </span>
                            {taxFree.totalEligibleRefundJpy > 0 && (
                                <span className="text-xs font-mono font-extrabold px-2.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800">
                                    預估可退稅 ≈ ¥{taxFree.totalEligibleRefundJpy.toLocaleString()}
                                </span>
                            )}
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                            {taxFree.groups.slice(0, 6).map((g) => (
                                <div key={g.key} className="bg-white dark:bg-slate-900 rounded-xl p-2.5 border border-amber-100 dark:border-amber-900/60 space-y-1 text-xs">
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="font-bold text-slate-800 dark:text-slate-100 truncate">{g.storeName}</span>
                                        <span className="font-mono font-extrabold text-slate-900 dark:text-slate-100 shrink-0">¥{g.totalJpy.toLocaleString()}</span>
                                    </div>
                                    <div className="w-full h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                                        <div className={`h-full rounded-full ${g.reached ? 'bg-emerald-500' : 'bg-amber-400'}`} style={{ width: `${g.progressPct}%` }} />
                                    </div>
                                    <div className={`text-[10px] font-bold ${g.reached ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'}`}>
                                        {g.reached
                                            ? `✅ 已達門檻 · 預估退稅 ¥${g.estimatedRefundJpy.toLocaleString()}（僅供參考）`
                                            : `還差 ¥${g.remainingJpy.toLocaleString()} 達免稅門檻`}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                );
            })()}

            {/* ── 模組 A：成本與 CP 值分析儀表板 ── */}
            {subView === 'analytics' && (
                <div className="space-y-6">
                    {/* 5 大核心指標卡 */}
                    <div className="grid grid-cols-2 md:grid-cols-5 gap-3.5">
                        <div className="bg-gradient-to-tr from-indigo-900 via-indigo-950 to-slate-950 rounded-2xl p-4 text-white shadow-md">
                            <span className="text-xs text-indigo-300 font-bold uppercase tracking-wider">💰 旅費總計</span>
                            <div className="text-2xl font-black mt-1 font-mono">{NT(totalSpentTWD)}</div>
                            <p className="text-[11px] text-indigo-200/80 mt-1">已付: {NT(totalPaidTWD)}</p>
                        </div>

                        <div className={`rounded-2xl border p-4 shadow-sm ${totalPendingTWD > 0 ? 'bg-rose-50/80 border-rose-200' : 'bg-white border-slate-200/80'}`}>
                            <span className="text-xs text-slate-500 font-bold uppercase tracking-wider">⏳ 待付款項</span>
                            <div className={`text-2xl font-black mt-1 font-mono ${totalPendingTWD > 0 ? 'text-rose-600' : 'text-slate-800'}`}>
                                {NT(totalPendingTWD)}
                            </div>
                            <p className="text-[11px] text-slate-400 mt-1">{totalPendingTWD > 0 ? '需留意付款截止日' : '目前無待付款'}</p>
                        </div>

                        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-sm">
                            <span className="text-xs text-slate-500 font-bold uppercase tracking-wider">✈️ 機票支出</span>
                            <div className="text-2xl font-black text-indigo-600 mt-1 font-mono">{NT(breakdownCategoryTWD.flights)}</div>
                            <p className="text-[11px] text-slate-400 mt-1">共 {scopedTickets.length} 筆機票訂單</p>
                        </div>

                        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-sm">
                            <span className="text-xs text-slate-500 font-bold uppercase tracking-wider">🏨 住宿支出</span>
                            <div className="text-2xl font-black text-teal-600 mt-1 font-mono">{NT(breakdownCategoryTWD.lodging)}</div>
                            <p className="text-[11px] text-slate-400 mt-1">共 {scopedHotels.length} 筆飯店住宿</p>
                        </div>

                        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-sm">
                            <span className="text-xs text-slate-500 font-bold uppercase tracking-wider">🎫 活動與雜支</span>
                            <div className="text-2xl font-black text-orange-600 mt-1 font-mono">
                                {NT(breakdownCategoryTWD.other)}
                            </div>
                            <p className="text-[11px] text-slate-400 mt-1">活動 {scopedActivities.length} 項 · 雜支 {customExpenses.length} 筆</p>
                        </div>
                    </div>

                    {/* 圖表分析區：圓餅圖佔比 + 柱狀圖各趟日均支出 */}
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                        {/* 圓餅圖：支出佔比 */}
                        <div className="lg:col-span-6 bg-white rounded-2xl border border-slate-200/80 p-5 shadow-sm">
                            <h3 className="font-extrabold text-slate-700 mb-3 text-xs uppercase tracking-wider flex items-center gap-1.5">
                                <PieIcon className="w-4 h-4 text-indigo-600" /> 支出類別佔比
                            </h3>
                            {pieData.length === 0 ? (
                                <div className="h-[220px] flex items-center justify-center text-slate-400 text-xs">
                                    尚無足夠的費用資料產生圖表
                                </div>
                            ) : (
                                <>
                                    <ResponsiveContainer width="100%" height={210}>
                                        <PieChart>
                                            <Pie
                                                data={pieData}
                                                cx="50%"
                                                cy="50%"
                                                innerRadius={50}
                                                outerRadius={80}
                                                paddingAngle={4}
                                                dataKey="value"
                                                nameKey="name"
                                            >
                                                {pieData.map((entry) => (
                                                    <Cell key={entry.key} fill={COLORS[entry.key] || '#94a3b8'} />
                                                ))}
                                            </Pie>
                                            <Tooltip content={<CustomTooltip />} />
                                        </PieChart>
                                    </ResponsiveContainer>
                                    <div className="flex flex-wrap justify-center gap-3.5 mt-2">
                                        {pieData.map(d => (
                                            <div key={d.key} className="flex items-center gap-1.5 text-xs">
                                                <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: COLORS[d.key] || '#94a3b8' }}></span>
                                                <span className="text-slate-600 font-medium">{d.name}</span>
                                                <span className="font-bold font-mono text-slate-800">
                                                    {totalSpentTWD > 0 ? Math.round(d.value / totalSpentTWD * 100) : 0}%
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                </>
                            )}
                        </div>

                        {/* 柱狀圖：每趟行程日均花費 */}
                        <div className="lg:col-span-6 bg-white rounded-2xl border border-slate-200/80 p-5 shadow-sm">
                            <h3 className="font-extrabold text-slate-700 mb-3 text-xs uppercase tracking-wider flex items-center gap-1.5">
                                <Calendar className="w-4 h-4 text-indigo-600" /> 各趟行程日均機票成本 (CP 值指標)
                            </h3>
                            {barData.length === 0 ? (
                                <div className="h-[220px] flex items-center justify-center text-slate-400 text-xs">
                                    尚無包含有效天數的行程配對資料
                                </div>
                            ) : (
                                <ResponsiveContainer width="100%" height={240}>
                                    <BarChart data={barData} margin={{ top: 5, right: 10, left: 5, bottom: 5 }}>
                                        <CartesianGrid strokeDasharray="3 3" stroke={isDark ? '#334155' : '#f1f5f9'} />
                                        <XAxis dataKey="name" tick={{ fontSize: 11, fill: isDark ? '#cbd5e1' : '#64748b' }} />
                                        <YAxis tick={{ fontSize: 11, fill: isDark ? '#cbd5e1' : '#64748b' }} tickFormatter={v => `$${(v/1000).toFixed(0)}k`} />
                                        <Tooltip
                                            formatter={(value, _, props) => [NT(value), `${props.payload.label} 日均`]}
                                            contentStyle={{
                                                fontSize: 12,
                                                borderRadius: 10,
                                                border: isDark ? '1px solid #334155' : '1px solid #e2e8f0',
                                                backgroundColor: isDark ? '#0f172a' : '#ffffff',
                                                color: isDark ? '#f1f5f9' : '#0f172a',
                                            }}
                                        />
                                        <Bar dataKey="機票日均" fill={COLORS.flights} radius={[4, 4, 0, 0]} />
                                    </BarChart>
                                </ResponsiveContainer>
                            )}
                        </div>
                    </div>

                    {/* 行程費用明細與預算進度條 */}
                    {filteredItinerary.length > 0 && (
                        <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-sm overflow-x-auto">
                            <h3 className="font-extrabold text-slate-700 mb-3 text-xs uppercase tracking-wider">
                                📋 行程預算達成率明細
                            </h3>
                            <table className="w-full text-xs min-w-[550px]">
                                <thead>
                                    <tr className="border-b border-slate-100 text-slate-400">
                                        <th className="text-left py-2 px-2 font-bold uppercase">行程標籤</th>
                                        <th className="text-right py-2 px-2 font-bold uppercase">天數</th>
                                        <th className="text-right py-2 px-2 font-bold uppercase">機票費</th>
                                        <th className="text-right py-2 px-2 font-bold uppercase">住宿費</th>
                                        <th className="text-right py-2 px-2 font-bold uppercase">合計金額</th>
                                        <th className="text-right py-2 px-2 font-bold uppercase">日均成本</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {filteredItinerary.map((trip, i) => {
                                        const flightCost = trip.totalCostTWD ?? 0;
                                        const hotelCost = trip.totalHotelCostTWD ?? 0;
                                        const total = flightCost + hotelCost;
                                        const perDay = trip.tripDays > 0 ? Math.round(total / trip.tripDays) : null;
                                        const tBudget = trip.budget || tripBudgets?.[trip.id] || 0;
                                        const budgetPercent = tBudget > 0 ? Math.min(100, Math.round((total / tBudget) * 100)) : 0;
                                        const isOverBudget = budgetPercent >= 100;

                                        return (
                                            <React.Fragment key={trip.id ?? i}>
                                                <tr className="border-b border-slate-50 hover:bg-slate-50/50 transition-colors">
                                                    <td className="py-2.5 px-2 font-bold text-slate-800">
                                                        {trip.customLabel || `Trip ${i + 1}`}
                                                        {trip.isPast && <span className="ml-2 text-[10px] bg-slate-100 text-slate-400 px-1.5 rounded font-normal">已完成</span>}
                                                    </td>
                                                    <td className="py-2.5 px-2 text-right text-slate-500">{trip.tripDays ?? '—'} 天</td>
                                                    <td className="py-2.5 px-2 text-right font-mono text-indigo-600 font-semibold">{NT(flightCost)}</td>
                                                    <td className="py-2.5 px-2 text-right font-mono text-teal-600 font-semibold">{NT(hotelCost)}</td>
                                                    <td className="py-2.5 px-2 text-right font-mono font-bold text-slate-900">{NT(total)}</td>
                                                    <td className="py-2.5 px-2 text-right font-mono text-slate-500 font-semibold">{perDay ? NT(perDay) : '—'}</td>
                                                </tr>
                                                {tBudget > 0 && (
                                                    <tr className="border-b border-slate-100 bg-slate-50/30">
                                                        <td colSpan="6" className="py-2 px-3">
                                                            <div className="flex items-center gap-3 text-xs">
                                                                <span className="text-slate-500 font-bold w-12">預算</span>
                                                                <div className="flex-1 bg-gray-200 rounded-full h-2 overflow-hidden">
                                                                    <div 
                                                                        className={`h-2 rounded-full ${isOverBudget ? 'bg-red-500' : budgetPercent > 80 ? 'bg-amber-400' : 'bg-emerald-500'}`}
                                                                        style={{ width: `${budgetPercent}%` }}
                                                                    ></div>
                                                                </div>
                                                                <span className={`font-mono font-bold ${isOverBudget ? 'text-red-500' : 'text-slate-600'}`}>
                                                                    {NT(total)} / {NT(tBudget)} ({budgetPercent}%)
                                                                </span>
                                                            </div>
                                                        </td>
                                                    </tr>
                                                )}
                                            </React.Fragment>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>
            )}

            {/* ── 模組 B：多幣別拆帳與結算 ── */}
            {subView !== 'analytics' && (
                <div className="space-y-6">
                    {/* Phase 5C.1: 每人花費明細總覽表 (Per-Person Summary) */}
                    {perPersonSummary.length > 0 && (
                        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-sm space-y-2.5">
                            <div className="flex items-center justify-between">
                                <h3 className="text-xs font-extrabold text-slate-700 flex items-center gap-1.5">
                                    <Users className="w-4 h-4 text-indigo-600" />
                                    <span>每人花費明細總覽 (Per-Person Summary · {baseCurrency})</span>
                                </h3>
                                <span className="text-[11px] text-slate-400">共 {perPersonSummary.length} 位成員</span>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                                {perPersonSummary.map((row) => (
                                    <div key={row.user} className="p-3 rounded-xl bg-slate-50 border border-slate-200/70 text-xs space-y-1">
                                        <div className="flex items-center justify-between">
                                            <span className="font-extrabold text-slate-900">{row.user}</span>
                                            <span className={`font-mono font-black px-2 py-0.5 rounded-full text-[11px] ${
                                                row.netBalance > 0
                                                    ? 'bg-emerald-100 text-emerald-700'
                                                    : row.netBalance < 0
                                                        ? 'bg-rose-100 text-rose-700'
                                                        : 'bg-slate-200 text-slate-600'
                                            }`}>
                                                {row.netBalance > 0 ? `+${row.netBalance.toLocaleString()}` : row.netBalance.toLocaleString()}
                                            </span>
                                        </div>
                                        <div className="flex items-center justify-between text-[11px] text-slate-500 font-mono">
                                            <span>實付 {row.totalPaid.toLocaleString()}</span>
                                            <span>應攤 {row.totalShare.toLocaleString()}</span>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                    {/* 預算、總支出與清帳狀態概覽 */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div className="bg-gradient-to-tr from-slate-900 via-indigo-950 to-slate-950 rounded-2xl p-5 text-white shadow-md">
                            <span className="text-xs text-indigo-300 font-bold uppercase tracking-wider">總累計支出 (含機票與訂單)</span>
                            <div className="text-2xl font-black mt-1 tabular-nums">
                                ${Math.round(totalSpentTWD).toLocaleString()}
                                <span className="text-sm font-normal text-indigo-300 ml-1.5">{baseCurrency}</span>
                            </div>
                            <p className="text-xs text-slate-300 mt-2 tabular-nums">共整合 {unifiedExpenses.length} 筆消費明細</p>
                        </div>

                        <div className="bg-white dark:bg-slate-900 rounded-2xl p-5 border border-slate-200/80 dark:border-slate-700/80 shadow-sm flex flex-col justify-between">
                            <div>
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-xs text-slate-400 font-bold uppercase tracking-wider">
                                        {scope === 'trip' ? '當前旅程總預算' : '全站旅程總預算'}
                                    </span>
                                    {scope === 'trip' && activeTrip && !isEditingBudget && (
                                        <button
                                            type="button"
                                            onClick={handleStartEditBudget}
                                            className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-900/40 text-slate-600 dark:text-slate-300 hover:text-indigo-700 dark:hover:text-indigo-300 text-[11px] font-bold flex items-center gap-1 transition"
                                            title="直接修改當前旅程總預算"
                                        >
                                            <Edit2 className="w-3 h-3" />
                                            <span>{totalBudget > 0 ? '修改' : '設定預算'}</span>
                                        </button>
                                    )}
                                </div>

                                {isEditingBudget && scope === 'trip' ? (
                                    <div className="mt-2 space-y-2">
                                        <div className="flex items-center gap-1.5">
                                            <input
                                                type="number"
                                                min="0"
                                                step="1000"
                                                autoFocus
                                                value={budgetDraft}
                                                onChange={(e) => setBudgetDraft(e.target.value)}
                                                onKeyDown={(e) => {
                                                    if (e.key === 'Enter') handleSaveInlineBudget();
                                                    if (e.key === 'Escape') setIsEditingBudget(false);
                                                }}
                                                placeholder="輸入總預算金額..."
                                                className="w-full px-2.5 py-1.5 text-sm font-mono font-bold bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 border border-indigo-300 dark:border-indigo-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                            />
                                            <span className="text-xs font-bold text-slate-400 shrink-0">{baseCurrency}</span>
                                        </div>
                                        <div className="flex items-center gap-1.5">
                                            <button
                                                type="button"
                                                onClick={handleSaveInlineBudget}
                                                disabled={isSavingBudget}
                                                className="flex-1 py-1 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-lg transition flex items-center justify-center gap-1 disabled:opacity-50"
                                            >
                                                <Check className="w-3.5 h-3.5" />
                                                <span>儲存</span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setIsEditingBudget(false)}
                                                className="px-2.5 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 text-xs font-bold rounded-lg transition flex items-center justify-center"
                                                title="取消"
                                            >
                                                <X className="w-3.5 h-3.5" />
                                            </button>
                                        </div>
                                    </div>
                                ) : (
                                    <>
                                        <div className="text-2xl font-black text-slate-800 dark:text-slate-100 mt-1 font-mono">
                                            {totalBudget > 0 ? `$${totalBudget.toLocaleString()}` : '未設定'}
                                            {totalBudget > 0 && <span className="text-sm font-normal text-slate-400 ml-1.5">{baseCurrency}</span>}
                                        </div>
                                        {budgetRemaining != null && (() => {
                                            const pct = Math.min(100, Math.round((totalSpentTWD / totalBudget) * 100));
                                            const barColor = pct >= 100 ? 'bg-rose-500' : pct >= 80 ? 'bg-amber-500' : 'bg-emerald-500';
                                            return (
                                                <div className="mt-2 space-y-1.5">
                                                    <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                                                        <div className={`h-full rounded-full transition-all duration-300 ${barColor}`} style={{ width: `${pct}%` }} />
                                                    </div>
                                                    <p className={`text-xs font-bold flex items-center justify-between ${budgetRemaining >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                                                        <span>{budgetRemaining >= 0 ? `剩餘額度: $${Math.round(budgetRemaining).toLocaleString()}` : `超出預算: $${Math.round(Math.abs(budgetRemaining)).toLocaleString()}`}</span>
                                                        <span className="font-mono text-[11px] opacity-80">{pct}%</span>
                                                    </p>
                                                </div>
                                            );
                                        })()}
                                    </>
                                )}
                            </div>
                        </div>

                        <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-sm flex flex-col justify-between">
                            <div>
                                <span className="text-xs text-slate-400 font-bold uppercase tracking-wider">旅伴拆帳撮合清帳</span>
                                <div className="text-sm font-bold text-slate-700 mt-1">
                                    {settleReport.hasUnresolvedImbalance ? (
                                        <span className="text-rose-600">
                                            ⚠️ 帳目差額 {settleReport.imbalance > 0 ? `+${settleReport.imbalance}` : settleReport.imbalance} {baseCurrency}（請檢查分攤總額）
                                        </span>
                                    ) : settleTransactions.length > 0 ? (
                                        <span className="text-amber-600">待結清還款 {settleTransactions.length} 筆</span>
                                    ) : (
                                        <span className="text-emerald-600">帳目已全部平衡結清</span>
                                    )}
                                </div>
                            </div>
                            <div className="flex items-center gap-2 pt-3">
                                <button
                                    onClick={() => setIsSettleModalOpen(true)}
                                    className="flex-1 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold text-xs rounded-lg transition text-center"
                                >
                                    查看還款建議 (Settle-up)
                                </button>
                                <button
                                    onClick={() => exportExpensesToCSV(scope === 'trip' ? (activeTrip?.title || '費用清冊') : '全域財務總匯', sortedUnifiedExpenses, settleTransactions, baseCurrency)}
                                    title="匯出 CSV 報表"
                                    className="p-1.5 border border-gray-200 hover:bg-slate-50 text-slate-600 rounded-lg transition"
                                >
                                    <Download className="w-4 h-4" />
                                </button>
                            </div>
                        </div>
                    </div>

                    {/* 消費明細清單標題 */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div>
                            <h3 className="font-bold text-base text-slate-800 flex items-center gap-2">
                                <Wallet className="w-5 h-5 text-indigo-600" />
                                <span>消費與拆帳明細清單</span>
                                <span className="text-xs px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 font-mono">
                                    {displayedExpenses.length} 筆
                                </span>
                            </h3>
                            <p className="text-xs text-slate-400 mt-0.5">
                                {scope === 'trip' 
                                    ? `已過濾為『${activeTrip?.title || '當前行程'}』期間 (${formatDateRangeWithWeekday(activeTrip?.startDate, activeTrip?.endDate, lang)}) 之機票、飯店住宿、活動票券與日常雜支` 
                                    : `已自動匯總全站所有 ${trips.length || 0} 個行程之機票、飯店住宿、活動票券與日常雜支`}
                            </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                            <div className="flex items-center gap-1.5 bg-white border border-slate-200/80 rounded-xl px-2.5 py-1.5 shadow-2xs">
                                <ArrowUpDown className="w-3.5 h-3.5 text-indigo-600" />
                                <span className="text-xs text-slate-400 font-semibold">排序:</span>
                                <select
                                    value={sortBy}
                                    onChange={(e) => setSortBy(e.target.value)}
                                    className="bg-transparent text-xs font-bold text-slate-700 focus:outline-none cursor-pointer"
                                >
                                    <option value="date-asc">📅 日期 (由舊到新)</option>
                                    <option value="date-desc">📅 日期 (由新到舊)</option>
                                    <option value="amount-desc">💰 金額 (大到小)</option>
                                    <option value="amount-asc">💰 金額 (小到大)</option>
                                    <option value="category">🏷️ 類別分組</option>
                                </select>
                            </div>
                            <button
                                onClick={handleOpenCreateModal}
                                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold shadow-md shadow-indigo-600/20 transition flex items-center gap-1.5"
                            >
                                <Plus className="w-4 h-4" />
                                <span>記一筆支出</span>
                            </button>
                        </div>
                    </div>

                    {/* 成員視角快篩列（U4 抽離為獨立子元件） */}
                    <CostMemberFilterBar
                        members={allMembers}
                        activeMember={expenseMemberFilter}
                        onSelect={setExpenseMemberFilter}
                    />

                    {/* 消費明細卡片列表 */}
                    <div className="space-y-2.5">
                        {displayedExpenses.length === 0 ? (
                            <div className="bg-white dark:bg-slate-900 rounded-2xl p-10 text-center text-slate-400 border border-gray-200 dark:border-slate-700 border-dashed space-y-3">
                                <DollarSign className="w-12 h-12 mx-auto text-slate-300 dark:text-slate-600" />
                                <div>
                                    <p className="text-sm font-bold text-slate-700 dark:text-slate-200">此旅程尚無符合條件的支出紀錄</p>
                                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">新增日常消費，或至『票券憑證』登記機票、飯店與活動</p>
                                </div>
                                <button
                                    type="button"
                                    onClick={handleOpenCreateModal}
                                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shadow-sm transition"
                                >
                                    <Plus className="w-4 h-4" />
                                    <span>記一筆支出</span>
                                </button>
                            </div>
                        ) : (
                            displayedExpenses.map(exp => {
                                const cat = EXPENSE_CATEGORIES.find(c => c.key === exp.category) || EXPENSE_CATEGORIES[0];
                                return (
                                    <div
                                        key={exp.id}
                                        className={`bg-white rounded-xl p-4 border transition-all shadow-2xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 ${
                                            exp.settled ? 'opacity-70 border-gray-100 bg-slate-50/50' : 'border-slate-200/80 hover:border-indigo-300'
                                        }`}
                                    >
                                        <div className="flex items-center gap-3.5 flex-1 min-w-0">
                                            <div className="w-10 h-10 rounded-xl bg-slate-100 flex items-center justify-center text-lg shrink-0">
                                                {exp.isSystemLinked ? (
                                                    exp.category === 'lodging' ? '🏨' : exp.category === 'ticket' && exp.title.includes('機票') ? '✈️' : '🎫'
                                                ) : (
                                                    cat.emoji
                                                )}
                                            </div>
                                            <div className="min-w-0 flex-1">
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <span className="font-bold text-sm text-slate-800 truncate">{exp.title}</span>
                                                    {(exp.dateRange || exp.date) && (
                                                        <span className="text-[11px] font-mono font-bold bg-indigo-50/80 text-indigo-700 px-2 py-0.5 rounded-md border border-indigo-200/60 flex items-center gap-1 shrink-0">
                                                            <Calendar className="w-3 h-3 text-indigo-500" />
                                                            <span>{exp.dateRange || exp.date}</span>
                                                        </span>
                                                    )}
                                                    {exp.sourceLabel && (
                                                        <span className="text-[10px] bg-indigo-50 text-indigo-700 font-bold px-1.5 py-0.5 rounded border border-indigo-200/60">
                                                            🔗 {exp.sourceLabel}
                                                        </span>
                                                    )}
                                                    {exp.paymentMethod && exp.paymentMethod !== 'cash' && (
                                                        <span className="text-[10px] bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 font-bold px-1.5 py-0.5 rounded border border-sky-200/60 dark:border-sky-800/60">
                                                            {exp.paymentMethod === 'card' ? '💳 刷卡' : exp.paymentMethod === 'ic' ? '🚃 IC' : exp.paymentMethod === 'mobile' ? '📱 行動支付' : exp.paymentMethod}
                                                        </span>
                                                    )}
                                                    {exp.hasCustomSplit && (
                                                        <span className="text-[10px] bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 font-bold px-1.5 py-0.5 rounded border border-emerald-200/60 dark:border-emerald-800/60 flex items-center gap-0.5">
                                                            ✨ 自訂分帳
                                                        </span>
                                                    )}
                                                    {exp.settled ? (
                                                        <span className="text-[10px] bg-slate-200 text-slate-600 font-bold px-1.5 py-0.5 rounded">已結清</span>
                                                    ) : (
                                                        <span className="text-[10px] bg-amber-100 text-amber-700 font-bold px-1.5 py-0.5 rounded">未結清</span>
                                                    )}
                                                </div>
                                                <div className="text-xs text-slate-400 mt-1 flex flex-wrap items-center gap-2">
                                                    <span>由 <strong>{exp.paidBy}</strong> 先付</span>
                                                    <span>·</span>
                                                    <span>分攤人: {exp.participants?.join(', ') || '全員'}</span>
                                                    {exp.currency !== baseCurrency && (
                                                        <span className="text-[10px] bg-indigo-50 text-indigo-600 px-1.5 py-0.2 rounded font-mono">
                                                            匯率 {exp.rateToTripBase} 已凍結
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        </div>

                                        <div className="flex items-center justify-between sm:justify-end w-full sm:w-auto gap-2.5 sm:gap-3 shrink-0 border-t sm:border-t-0 pt-2 sm:pt-0">
                                            <div className="text-left sm:text-right">
                                                <div className="font-bold text-base text-slate-900 font-mono">
                                                    ${Math.round(exp.baseAmount).toLocaleString()}
                                                    <span className="text-xs font-normal text-slate-400 ml-1">{baseCurrency}</span>
                                                </div>
                                                {exp.currency !== baseCurrency && (
                                                    <div className="text-[11px] text-slate-400 font-mono">
                                                        {exp.currency} {exp.amount?.toLocaleString()}
                                                    </div>
                                                )}
                                            </div>

                                            {/* 分帳設定按鈕 (支援所有手動與自動同步項目) */}
                                            <button
                                                onClick={() => handleOpenSplitModal(exp)}
                                                title={exp.isSystemLinked ? '設定此票券之付款人與分攤對象' : '編輯分帳設定'}
                                                className={`px-2.5 py-1.5 rounded-lg border transition flex items-center gap-1 text-xs font-bold ${
                                                    exp.hasCustomSplit
                                                        ? 'bg-indigo-50 border-indigo-200 text-indigo-700 hover:bg-indigo-100'
                                                        : 'bg-white border-slate-200 text-slate-600 hover:text-indigo-600 hover:border-indigo-300'
                                                }`}
                                            >
                                                <Split className="w-3.5 h-3.5 text-indigo-600" />
                                                <span>分帳</span>
                                            </button>

                                            <button
                                                onClick={() => handleToggleSettled(exp)}
                                                title={exp.settled ? '標記為未結清' : '標記為已結清'}
                                                className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 transition"
                                            >
                                                {exp.settled ? <CheckCircle2 className="w-4 h-4 text-emerald-600" /> : <Circle className="w-4 h-4" />}
                                            </button>

                                            <button
                                                onClick={() => handleDeleteExpense(exp)}
                                                title={exp.isSystemLinked ? (exp.hasCustomSplit ? '清除自訂分帳，恢復為預設狀態' : '全域票券管理項目提示') : '刪除支出'}
                                                className="p-1.5 text-slate-300 hover:text-red-600 hover:bg-red-50 rounded-lg transition"
                                            >
                                                <Trash2 className="w-4 h-4" />
                                            </button>
                                        </div>
                                    </div>
                                );
                            })
                        )}
                    </div>
                </div>
            )}

            {/* ── Modal 1: 記錄新支出 / 編輯分帳 ────────────────────────────────────────── */}
            {isAddModalOpen && (
                <div
                    className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[80] flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-contain"
                    onClick={(e) => { if (e.target === e.currentTarget) { setIsAddModalOpen(false); setEditingExpense(null); } }}
                >
                    <div
                        {...addExpenseDialogProps}
                        aria-label="記錄新支出與分帳"
                        className="bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-2xl max-w-md w-full p-5 sm:p-6 pb-safe shadow-2xl text-slate-800 dark:text-slate-100 animate-in fade-in zoom-in-95 duration-150 max-h-[92dvh] sm:max-h-[90vh] overflow-y-auto"
                    >
                        <div className="flex items-center justify-between mb-4">
                            <h3 className="font-bold text-base flex items-center gap-2">
                                <Split className="w-5 h-5 text-indigo-600" />
                                <span>{editingExpense ? (editingExpense.isSystemLinked ? `設定【${editingExpense.sourceLabel}】分帳與付款人` : '編輯支出與分帳') : '記錄新支出 (支援外幣與凍結匯率)'}</span>
                            </h3>
                            <button
                                onClick={() => { setIsAddModalOpen(false); setEditingExpense(null); }}
                                className="text-slate-400 hover:text-slate-600 text-lg leading-none"
                            >
                                &times;
                            </button>
                        </div>
                        <form onSubmit={handleAddExpenseSubmit} className="space-y-3.5">
                            {/* BYOK AI 收據拍照自動填表 */}
                            <div className="bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-100 dark:border-indigo-800/70 rounded-xl p-2.5 space-y-2">
                                <div className="flex items-center justify-between gap-2">
                                    <button
                                        type="button"
                                        onClick={() => setShowByokPanel((v) => !v)}
                                        className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300 hover:text-indigo-900 dark:hover:text-indigo-200 flex items-center gap-1"
                                    >
                                        <Camera className="w-3.5 h-3.5" />
                                        <span>AI 拍收據自動填表 (BYOK，金鑰僅存本次分頁)</span>
                                    </button>
                                    {(byokConfig.provider === 'workers-ai' || byokConfig.apiKey) && (
                                        <label className="px-2 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold cursor-pointer flex items-center gap-1">
                                            {isScanningReceipt ? <Loader2 className="w-3 h-3 animate-spin" /> : <Camera className="w-3 h-3" />}
                                            <span>{isScanningReceipt ? '辨識中...' : '上傳收據'}</span>
                                            <input type="file" accept="image/*" className="hidden" onChange={handleScanReceipt} disabled={isScanningReceipt} />
                                        </label>
                                    )}
                                </div>
                                {showByokPanel && (
                                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 text-[11px]">
                                        <select
                                            value={byokConfig.provider}
                                            onChange={(e) => setByokConfig((p) => ({ ...p, provider: e.target.value }))}
                                            className="border border-indigo-200 rounded-lg px-2 py-1 bg-white"
                                        >
                                            <option value="workers-ai">☁️ Workers AI (免填 Key)</option>
                                            <option value="gemini">Gemini Flash (BYOK)</option>
                                            <option value="openai">OpenAI / 相容 (BYOK)</option>
                                        </select>
                                        {byokConfig.provider === 'workers-ai' ? (
                                            <div className="sm:col-span-2 px-2.5 py-1 rounded-lg bg-sky-50 border border-sky-200 text-sky-800 font-semibold flex items-center">
                                                使用您的 Cloudflare Worker 內建免費 AI，無需填寫外部 API Key
                                            </div>
                                        ) : (
                                            <input
                                                type="password"
                                                placeholder="貼上 API Key (sessionStorage)"
                                                value={byokConfig.apiKey}
                                                onChange={(e) => setByokConfig((p) => ({ ...p, apiKey: e.target.value }))}
                                                className="sm:col-span-2 border border-indigo-200 rounded-lg px-2 py-1 bg-white font-mono"
                                            />
                                        )}
                                    </div>
                                )}
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-slate-500 mb-1">消費項目</label>
                                <input
                                    type="text"
                                    required
                                    placeholder="例如：居酒屋晚餐、晴空塔門票、計程車"
                                    value={formTitle}
                                    onChange={(e) => setFormTitle(e.target.value)}
                                    className="w-full border border-gray-300 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-indigo-500"
                                />
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                <div>
                                    <label className="block text-xs font-bold text-slate-500 mb-1">消費日期</label>
                                    <input
                                        type="date"
                                        required
                                        value={formDate}
                                        onChange={(e) => setFormDate(e.target.value)}
                                        className="w-full border border-gray-300 rounded-xl px-2.5 py-2 text-sm focus:outline-none focus:border-indigo-500"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-slate-500 mb-1">分類</label>
                                    <select
                                        value={formCategory}
                                        onChange={(e) => setFormCategory(e.target.value)}
                                        className="w-full border border-gray-300 rounded-xl px-2.5 py-2 text-sm focus:outline-none focus:border-indigo-500"
                                    >
                                        {EXPENSE_CATEGORIES.map(c => (
                                            <option key={c.key} value={c.key}>{c.emoji} {c.label}</option>
                                        ))}
                                    </select>
                                </div>
                                <div>
                                    <div className="flex items-center justify-between mb-1">
                                        <label className="block text-xs font-bold text-slate-500">付款人</label>
                                        <button
                                            type="button"
                                            onClick={() => setUseMultiPayer((v) => !v)}
                                            className="text-[10px] font-bold text-indigo-600 hover:underline"
                                        >
                                            {useMultiPayer ? '切回單人' : '多人墊付'}
                                        </button>
                                    </div>
                                    {!useMultiPayer ? (
                                        <input
                                            type="text"
                                            required
                                            value={formPaidBy}
                                            onChange={(e) => setFormPaidBy(e.target.value)}
                                            className="w-full border border-gray-300 rounded-xl px-2.5 py-2 text-sm focus:outline-none focus:border-indigo-500"
                                        />
                                    ) : (
                                        <div className="text-[11px] text-indigo-700 font-bold py-2">請於下方輸入各付款人金額</div>
                                    )}
                                </div>
                            </div>

                            {useMultiPayer && (
                                <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 space-y-1.5 text-xs">
                                    <div className="font-bold text-slate-700">多人共同墊付金額 ({formCurrency})</div>
                                    <div className="grid grid-cols-2 gap-2">
                                        {allMembers.map((m) => (
                                            <label key={m} className="flex items-center justify-between gap-1.5 bg-white border border-slate-200 rounded-lg px-2 py-1">
                                                <span className="truncate font-semibold">{m}</span>
                                                <input
                                                    type="number"
                                                    step="any"
                                                    min="0"
                                                    placeholder="0"
                                                    value={multiPayerAmounts[m] || ''}
                                                    onChange={(e) => setMultiPayerAmounts((prev) => ({ ...prev, [m]: e.target.value }))}
                                                    className="w-20 text-right border border-slate-200 rounded px-1.5 py-0.5 font-mono"
                                                />
                                            </label>
                                        ))}
                                    </div>
                                </div>
                            )}

                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs font-bold text-slate-500 mb-1">金額</label>
                                    <input
                                        type="number"
                                        inputMode="decimal"
                                        step="any"
                                        required
                                        placeholder="0.00"
                                        value={formAmount}
                                        onChange={(e) => setFormAmount(e.target.value)}
                                        className="w-full border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-xl px-3 py-2.5 text-base sm:text-sm font-mono focus:outline-none focus:border-indigo-500"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-slate-500 mb-1">幣別</label>
                                    <select
                                        value={formCurrency}
                                        onChange={(e) => setFormCurrency(e.target.value)}
                                        className="w-full border border-gray-300 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-indigo-500"
                                    >
                                        {SUPPORTED_CURRENCIES.map(curr => (
                                            <option key={curr.code} value={curr.code}>
                                                {curr.code} - {curr.name} ({curr.symbol})
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            </div>

                            {formCurrency !== baseCurrency && (
                                <div className="p-3 bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-100 dark:border-indigo-800 rounded-xl text-xs text-indigo-800 dark:text-indigo-200 space-y-2">
                                    <div className="flex items-center justify-between gap-2">
                                        <span>
                                            {liveRateSource === 'cached-offline'
                                                ? '⚠️ 離線快取匯率'
                                                : liveRateSource === 'fallback'
                                                ? '⚠️ 預設估算匯率'
                                                : '即時預估匯率'}: 1 {formCurrency} ≈ {effectiveRate} {baseCurrency}
                                        </span>
                                        <span className="font-mono font-bold shrink-0">
                                            ≈ ${Math.round((parseFloat(formAmount) || 0) * effectiveRate).toLocaleString()} {baseCurrency}
                                        </span>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <label className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300 shrink-0">自訂匯率</label>
                                        <input
                                            type="number"
                                            step="any"
                                            min="0"
                                            placeholder={`留空使用 ${liveRate}`}
                                            value={formCustomRate}
                                            onChange={(e) => setFormCustomRate(e.target.value)}
                                            className="flex-1 border border-indigo-200 dark:border-indigo-700 bg-white dark:bg-slate-900 rounded-lg px-2 py-1 text-xs font-mono"
                                        />
                                    </div>
                                </div>
                            )}

                            {/* 付款方式（現金 / 信用卡 / 交通 IC 卡） */}
                            <div className="grid grid-cols-3 gap-1.5 bg-slate-50 dark:bg-slate-800/70 p-1 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold">
                                {[
                                    { key: 'cash', label: '💵 現金' },
                                    { key: 'card', label: '💳 信用卡' },
                                    { key: 'ic', label: '🐧 IC 卡' },
                                ].map((pm) => (
                                    <button
                                        key={pm.key}
                                        type="button"
                                        onClick={() => setFormPaymentMethod(pm.key)}
                                        className={`py-1.5 rounded-lg transition ${
                                            formPaymentMethod === pm.key
                                                ? 'bg-indigo-600 text-white shadow-xs'
                                                : 'text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800'
                                        }`}
                                    >
                                        {pm.label}
                                    </button>
                                ))}
                            </div>

                            {/* ── 分帳設定面板 ── */}
                            <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 space-y-3">
                                <div className="flex items-center justify-between">
                                    <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                                        <Users className="w-3.5 h-3.5 text-indigo-600" />
                                        <span>分帳設定方式</span>
                                    </label>
                                    <span className="text-[11px] text-slate-400">
                                        {splitMode === 'equal' && '等額平分 (最大餘數法)'}
                                        {splitMode === 'ratio' && '依設定份額/權重分配'}
                                        {splitMode === 'exact' && '各人自訂固定金額'}
                                        {splitMode === 'personal' && '付款人獨自全額承擔'}
                                    </span>
                                </div>

                                {/* 分帳模式選擇器 */}
                                <div className="grid grid-cols-4 gap-1.5 bg-white p-1 rounded-xl border border-slate-200 text-xs font-bold">
                                    {[
                                        { key: 'equal', label: '👥 等額平分' },
                                        { key: 'ratio', label: '⚖️ 依比例' },
                                        { key: 'exact', label: '💵 自訂金額' },
                                        { key: 'personal', label: '👤 個人自付' }
                                    ].map(m => (
                                        <button
                                            key={m.key}
                                            type="button"
                                            onClick={() => setSplitMode(m.key)}
                                            className={`py-1.5 rounded-lg text-center transition ${
                                                splitMode === m.key
                                                    ? 'bg-indigo-600 text-white shadow-sm'
                                                    : 'text-slate-600 hover:bg-slate-50'
                                            }`}
                                        >
                                            {m.label}
                                        </button>
                                    ))}
                                </div>

                                {splitMode !== 'personal' && (
                                    <div className="space-y-2">
                                        <div className="flex items-center justify-between text-xs font-semibold text-slate-600">
                                            <span>參與分攤旅伴：</span>
                                            <span className="text-[11px] text-indigo-600">已選 {selectedMembers.length} 人</span>
                                        </div>

                                        {/* 快速標籤 Chips */}
                                        <div className="flex flex-wrap items-center gap-1.5">
                                            {allMembers.map(m => {
                                                const isSelected = selectedMembers.includes(m);
                                                return (
                                                    <button
                                                        key={m}
                                                        type="button"
                                                        onClick={() => handleToggleMember(m)}
                                                        className={`px-2.5 py-1 rounded-lg text-xs font-bold transition flex items-center gap-1 border ${
                                                            isSelected
                                                                ? 'bg-indigo-50 border-indigo-300 text-indigo-700'
                                                                : 'bg-white border-slate-200 text-slate-400 hover:border-slate-300'
                                                        }`}
                                                    >
                                                        {isSelected && <Check className="w-3 h-3 text-indigo-600" />}
                                                        <span>{m}</span>
                                                    </button>
                                                );
                                            })}
                                        </div>

                                        {/* 新增旅伴輸入 */}
                                        <div className="flex items-center gap-1.5 pt-1">
                                            <input
                                                type="text"
                                                placeholder="新增旅伴姓名 (如: 小明)"
                                                value={newMemberName}
                                                onChange={(e) => setNewMemberName(e.target.value)}
                                                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddMember(); } }}
                                                className="flex-1 bg-white border border-slate-200 rounded-lg px-2.5 py-1 text-xs focus:outline-none focus:border-indigo-500"
                                            />
                                            <button
                                                type="button"
                                                onClick={handleAddMember}
                                                className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-bold transition flex items-center gap-0.5"
                                            >
                                                <Plus className="w-3 h-3" />
                                                <span>加入</span>
                                            </button>
                                        </div>

                                        {/* 依比例模式：調整各人權重份額 */}
                                        {splitMode === 'ratio' && (
                                            <div className="pt-2 border-t border-slate-200 space-y-1.5">
                                                <div className="text-[11px] text-slate-500 font-bold">設定每位成員的負擔份額 (例: 1 份、2 份)：</div>
                                                <div className="grid grid-cols-2 gap-2">
                                                    {selectedMembers.map(m => (
                                                        <div key={m} className="flex items-center justify-between bg-white px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs">
                                                            <span className="font-bold text-slate-700 truncate">{m}</span>
                                                            <div className="flex items-center gap-1.5">
                                                                <button
                                                                    type="button"
                                                                    onClick={() => setMemberWeights(p => ({ ...p, [m]: Math.max(1, (p[m] || 1) - 1) }))}
                                                                    className="w-5 h-5 flex items-center justify-center bg-slate-100 hover:bg-slate-200 rounded text-slate-600"
                                                                >
                                                                    <Minus className="w-3 h-3" />
                                                                </button>
                                                                <span className="font-mono font-bold w-4 text-center">{memberWeights[m] || 1}</span>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => setMemberWeights(p => ({ ...p, [m]: (p[m] || 1) + 1 }))}
                                                                    className="w-5 h-5 flex items-center justify-center bg-slate-100 hover:bg-slate-200 rounded text-slate-600"
                                                                >
                                                                    <Plus className="w-3 h-3" />
                                                                </button>
                                                                <span className="text-[10px] text-slate-400">份</span>
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        )}

                                        {/* 自訂金額模式：手動輸入固定負擔金額 */}
                                        {splitMode === 'exact' && (
                                            <div className="pt-2 border-t border-slate-200 space-y-1.5">
                                                <div className="flex items-center justify-between text-[11px] font-bold">
                                                    <span className="text-slate-500">輸入每位成員各自負擔金額 ({baseCurrency})：</span>
                                                    <span className={exactDiff === 0 ? 'text-emerald-600 font-bold' : 'text-rose-600 font-bold'}>
                                                        {exactDiff === 0 ? '✓ 完全平衡' : `差額: ${exactDiff > 0 ? `+${exactDiff}` : exactDiff}`}
                                                    </span>
                                                </div>
                                                <div className="grid grid-cols-2 gap-2">
                                                    {selectedMembers.map(m => (
                                                        <div key={m} className="flex items-center justify-between bg-white px-2.5 py-1 rounded-lg border border-slate-200 text-xs">
                                                            <span className="font-bold text-slate-700 truncate mr-2">{m}</span>
                                                            <div className="flex items-center gap-1">
                                                                <span className="text-[10px] text-slate-400">$</span>
                                                                <input
                                                                    type="number"
                                                                    step="any"
                                                                    value={memberExactAmounts[m] ?? ''}
                                                                    onChange={(e) => setMemberExactAmounts(p => ({ ...p, [m]: e.target.value }))}
                                                                    placeholder="0"
                                                                    className="w-16 font-mono text-right bg-slate-50 border border-slate-200 rounded px-1.5 py-0.5 text-xs focus:outline-none focus:border-indigo-500"
                                                                />
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                )}

                                {/* 個人自付提示 */}
                                {splitMode === 'personal' && (
                                    <div className="p-2.5 bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-100 dark:border-indigo-800/70 rounded-lg text-xs text-indigo-800 dark:text-indigo-200 flex items-center gap-2">
                                        <Info className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                                        <span>此筆費用將全額計為【{formPaidBy || '我'}】的個人開銷，不計入其他旅伴的結算拆帳中。</span>
                                    </div>
                                )}

                                {/* 即時試算預覽 */}
                                {liveEstimatedBase > 0 && Object.keys(previewShares).length > 0 && (
                                    <div className="pt-2 border-t border-slate-200/80">
                                        <div className="text-[11px] font-bold text-slate-500 mb-1.5 flex items-center justify-between">
                                            <span>即時試算預覽 ({baseCurrency})：</span>
                                            <span className="font-mono text-indigo-600 font-bold">總計 ${liveEstimatedBase.toLocaleString()}</span>
                                        </div>
                                        <div className="flex flex-wrap gap-1.5">
                                            {Object.entries(previewShares).map(([m, amt]) => (
                                                <span key={m} className="inline-flex items-center gap-1 px-2 py-0.5 bg-white border border-slate-200 rounded text-xs text-slate-700 font-medium">
                                                    <span className="text-slate-500">{m}:</span>
                                                    <span className="font-mono font-bold text-indigo-700">${amt.toLocaleString()}</span>
                                                </span>
                                            ))}
                                        </div>
                                    </div>
                                )}
                            </div>

                            <div className="flex gap-2 pt-3">
                                <button
                                    type="button"
                                    onClick={() => setIsAddModalOpen(false)}
                                    className="flex-1 py-2 rounded-xl text-xs font-bold text-slate-500 hover:bg-slate-100 transition"
                                >
                                    取消
                                </button>
                                <button
                                    type="submit"
                                    className="flex-1 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold shadow-md shadow-indigo-600/20 transition"
                                >
                                    確定儲存並鎖定匯率
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* ── Modal 2: Settle-up 還款結算方案 ────────────────────────────── */}
            {isSettleModalOpen && (
                <div
                    className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[80] flex items-center justify-center p-4"
                    onClick={(e) => { if (e.target === e.currentTarget) setIsSettleModalOpen(false); }}
                >
                    <div {...settleDialogProps} aria-label="旅伴清帳與還款建議方案" className="bg-white dark:bg-slate-900 rounded-2xl max-w-lg w-full p-6 shadow-2xl text-slate-800 dark:text-slate-100 animate-in fade-in zoom-in-95 duration-150">
                        <div className="flex items-center justify-between mb-4">
                            <h3 className="font-bold text-base flex items-center gap-2">
                                <Split className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                                <span>旅伴清帳與還款建議方案</span>
                            </h3>
                            <span className="text-[10px] bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 px-2 py-0.5 rounded font-bold">
                                債務路徑最小化演算法
                            </span>
                        </div>

                        {settleReport.hasUnresolvedImbalance && (
                            <div className="mt-3 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200 font-medium">
                                ⚠️ 偵測到帳務不平衡差額（{settleReport.imbalance > 0 ? `+${settleReport.imbalance}` : settleReport.imbalance} {baseCurrency}），系統已略過靜默吸收，請檢查各筆消費的「實付」與「分攤總額」是否一致。
                            </div>
                        )}

                        {settleTransactions.length === 0 ? (
                            <div className="p-8 text-center text-slate-400">
                                <CheckCircle2 className="w-12 h-12 mx-auto mb-2 text-emerald-500" />
                                <p className="text-sm font-semibold text-slate-700">太棒了！目前無任何待清償債務</p>
                                <p className="text-xs text-slate-400 mt-1">所有旅伴的預付與分攤金額已完全平衡</p>
                            </div>
                        ) : (
                            <div className="space-y-3 my-4 max-h-[60vh] overflow-y-auto">
                                <p className="text-xs text-slate-500">
                                    依據所有人預付與應付額度，以下為最簡轉帳路徑（共需 {settleTransactions.length} 筆轉帳）：
                                </p>
                                {settleTransactions.map((tx, idx) => (
                                    <div
                                        key={idx}
                                        className="p-3.5 bg-slate-50 border border-slate-200/80 rounded-xl flex items-center justify-between"
                                    >
                                        <div className="flex items-center gap-2 text-xs font-bold">
                                            <span className="text-rose-600 bg-rose-50 px-2 py-1 rounded">{tx.from}</span>
                                            <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
                                            <span className="text-emerald-600 bg-emerald-50 px-2 py-1 rounded">{tx.to}</span>
                                        </div>
                                        <div className="font-black text-sm text-slate-900 font-mono">
                                            ${tx.amount.toLocaleString()} <span className="text-xs font-normal text-slate-400">{baseCurrency}</span>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}

                        {/* 結算歷史日誌 (Settlement Log) */}
                        {settlementLogs.length > 0 && (
                            <div className="mt-3 pt-3 border-t border-slate-100 space-y-1.5 max-h-36 overflow-y-auto">
                                <div className="text-[11px] font-extrabold text-slate-500 flex items-center gap-1">
                                    <History className="w-3.5 h-3.5" />
                                    <span>結算歷史日誌 ({settlementLogs.length})</span>
                                </div>
                                {settlementLogs.map((log) => (
                                    <div key={log.id} className="text-[11px] bg-slate-50 border border-slate-200/70 rounded-lg px-2.5 py-1.5 space-y-0.5">
                                        <div className="flex items-center justify-between text-slate-500">
                                            <span>{new Date(log.settledAt).toLocaleString()}</span>
                                            <span>結清 {log.settledCount || 0} 筆帳目</span>
                                        </div>
                                        <div className="flex flex-wrap gap-1.5">
                                            {(log.transactions || []).map((tx, ti) => (
                                                <span key={ti} className="bg-white border border-slate-200 rounded px-1.5 py-0.5 font-mono text-[10px] text-slate-700">
                                                    {tx.from} → {tx.to}: {tx.amount.toLocaleString()} {log.currency}
                                                </span>
                                            ))}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}

                        <div className="flex gap-2 pt-3 border-t border-gray-100">
                            <button
                                onClick={() => setIsSettleModalOpen(false)}
                                className="flex-1 py-2 rounded-xl text-xs font-bold text-slate-500 hover:bg-slate-100 transition"
                            >
                                關閉
                            </button>
                            {settleTransactions.length > 0 && (
                                <button
                                    onClick={handleSettleAll}
                                    className="flex-1 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold shadow-md shadow-emerald-600/20 transition flex items-center justify-center gap-1.5"
                                >
                                    <CheckCircle2 className="w-4 h-4" />
                                    <span>一鍵標記全部結清</span>
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            )}
            {ConfirmDialogElement}
        </div>
    );
}
