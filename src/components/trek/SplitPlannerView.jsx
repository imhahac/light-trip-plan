import React, { useState, useEffect, useCallback, useMemo, Suspense } from 'react';
import { 
    Calendar, 
    MapPin, 
    Plus, 
    FileText, 
    Ticket, 
    Utensils, 
    Hotel, 
    Plane, 
    Maximize2, 
    Minimize2,
    Map as MapIcon,
    ListFilter,
    Sparkles,
    Edit2,
    Trash2,
    Archive,
    ArchiveRestore,
    Share2,
    Download,
    X,
    Mountain,
    MessageSquare,
    Users,
    ShieldCheck,
    MoreHorizontal,
    ChevronDown,
    ChevronUp,
    Navigation,
} from 'lucide-react';
import { toast } from 'sonner';
import { useTrek } from '../../contexts/TrekContext';
import { useConfirmDialog } from '../common/ConfirmDialog';
import { useAccessibleDialog } from '../common/AccessibleModal';
import { getPlaceDirectionsUrl, getGoogleMapsPlaceUrl } from '../../services/map/navigationLinks';
import { getTripStatus, isTripArchivedOrEnded } from '../../services/trips/tripStatusService';
import { forkSharedTripAsTemplate } from '../../services/trips/tripTemplateService';
import { STARTER_TEMPLATES, createTripFromStarterTemplate } from '../../services/trips/starterTemplatesService';
import DayPlanTimeline from './DayPlanTimeline';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
const MapLibreView = lazyWithRetry(() => import('./MapLibreView'));
const ElevationProfileChart = lazyWithRetry(() => import('./ElevationProfileChart'));
const CollabPanel = lazyWithRetry(() => import('./CollabPanel'));
import { parseGpxTrack } from '../../services/import/geoImportService';
import { createStableId } from '../../utils/id';
const ReservationManager = lazyWithRetry(() => import('./ReservationManager'));
const TripTimeline = lazyWithRetry(() => import('../TripTimeline'));
const TripHealthCheckModal = lazyWithRetry(() => import('./TripHealthCheckModal'));
const TripMembersModal = lazyWithRetry(() => import('./TripMembersModal'));
import ShareButton from '../ShareButton';
import { useFilterContext } from '../../contexts/FilterContext';
import { useUIContext } from '../../contexts/UIContext';
import {
    useTicketDataContext,
    useHotelDataContext,
    useActivityDataContext,
    useOverrideDataContext,
} from '../../contexts/DataContext';
import { getUnifiedReservations } from '../../services/reservations/unifiedReservationService';
import { appendSystemLinkedExpenses, filterScopedTripItems } from '../../services/costs/unifiedExpenseAggregator';
import { placeItemRepo, collabItemRepo, savedTourRepo, expenseRepo, withRemoteSyncGuard } from '../../services/db';
import { pushToIngestApi, pullFromIngestApi } from '../../services/api/ingestApiService';
import { resolveSyncAuthContext } from '../../services/auth/teamAuthService';
import { STORAGE_KEYS } from '../../constants/storageKeys';
import { useLocalStorage } from '../../hooks/useLocalStorage';
import { formatDateRangeWithWeekday, getTripCountdown } from '../../utils/dateHelpers';
import { parseIsoDateUtc, formatIsoDateUtc } from '../../hooks/useTripSchedule';
import { isValidCoordPair } from '../../utils/geoUtils';
import {
    ALL_MEMBERS_VALUE,
    normalizeMembers,
    filterItemsForTrip,
    collectAvailableMembers,
    filterItemsByMember,
    matchesMemberPerspective,
} from '../../utils/memberFilter';
import { useI18n } from '../../i18n';

export default function SplitPlannerView({ defaultSubTab = 'daily' }) {
    const { t, lang } = useI18n();
    const { confirm: requestConfirm, ConfirmDialogElement } = useConfirmDialog();
    const { 
        activeTrip, reservations, dayPlans, dataVersion = 0, viewMode, setViewMode, updateTrip, deleteTrip, toggleArchiveTrip, trips,
        isSharedView, sharedTripData, importSharedTripToLocal, exitSharedView, isLoading, refreshTrips, selectTrip
    } = useTrek();
    const [tripExpenses, setTripExpenses] = useState([]);
    const [isHeroMenuOpen, setIsHeroMenuOpen] = useState(false);
    const heroMenuRef = React.useRef(null);

    useEffect(() => {
        let cancelled = false;
        if (!activeTrip?.id) {
            setTripExpenses([]);
            return undefined;
        }
        if (isSharedView && Array.isArray(sharedTripData?.expenses)) {
            setTripExpenses(sharedTripData.expenses);
            return undefined;
        }
        expenseRepo.getByTrip(activeTrip.id)
            .then((rows) => { if (!cancelled) setTripExpenses(Array.isArray(rows) ? rows : []); })
            .catch(() => { if (!cancelled) setTripExpenses([]); });
        return () => { cancelled = true; };
    }, [activeTrip?.id, dataVersion, isSharedView, sharedTripData?.expenses]);

    useEffect(() => {
        if (!isHeroMenuOpen) return undefined;
        const onDocClick = (e) => {
            if (heroMenuRef.current && !heroMenuRef.current.contains(e.target)) {
                setIsHeroMenuOpen(false);
            }
        };
        document.addEventListener('mousedown', onDocClick);
        return () => document.removeEventListener('mousedown', onDocClick);
    }, [isHeroMenuOpen]);
    const { activeTab, setActiveTab, activeMemberFilter, setActiveMemberFilter, mobilePlannerPane, setMobilePlannerPane } = useUIContext();

    // 智能雙欄的子視圖由 activeTab 同步驅動：'daily' | 'timeline' | 'reservations'
    const currentSubTab = useMemo(() => {
        if (activeTab === 'timeline') return 'timeline';
        if (activeTab === 'reservations') return 'reservations';
        if (activeTab === 'planner') return 'daily';
        return defaultSubTab;
    }, [activeTab, defaultSubTab]);
    const mobileActiveView = mobilePlannerPane || 'planner';
    const setMobileActiveView = setMobilePlannerPane;
    const [isDesktopLg, setIsDesktopLg] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 1024 : true));
    const [hasMountedMap, setHasMountedMap] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 1024 : true));
    const [isHeroExpanded, setIsHeroExpanded] = useState(false);
    const [isMobileActionsOpen, setIsMobileActionsOpen] = useState(false);
    const { dialogProps: mobileActionsDialogProps } = useAccessibleDialog({
        isOpen: isMobileActionsOpen,
        onClose: () => setIsMobileActionsOpen(false),
    });
    const [focusedMapPlaceId, setFocusedMapPlaceId] = useState(null);
    const [externalEditPlaceId, setExternalEditPlaceId] = useState(null);
    const [selectedDayByTrip, setSelectedDayByTrip] = useLocalStorage(STORAGE_KEYS.PLANNER_SELECTED_DAY_BY_TRIP, {});

    useEffect(() => {
        if (mobileActiveView === 'map') {
            setHasMountedMap(true);
            const t1 = setTimeout(() => window.dispatchEvent(new Event('resize')), 80);
            const t2 = setTimeout(() => window.dispatchEvent(new Event('resize')), 260);
            return () => { clearTimeout(t1); clearTimeout(t2); };
        }
        return undefined;
    }, [mobileActiveView]);

    useEffect(() => {
        const onResize = () => {
            const desktop = window.innerWidth >= 1024;
            setIsDesktopLg(desktop);
            if (desktop) setHasMountedMap(true);
        };
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
    }, []);
    const [selectedPlaces, setSelectedPlaces] = useState([]);
    const [allTripPlaces, setAllTripPlaces] = useState([]);
    const [routeGeometry, setRouteGeometry] = useState(null);
    const [isFullTripMode, setIsFullTripMode] = useState(false);
    const [gpxTrack, setGpxTrack] = useState(null);
    const [savedTours, setSavedTours] = useState([]);
    const [showCollabPanel, setShowCollabPanel] = useState(false);
    const [showHealthCheck, setShowHealthCheck] = useState(false);
    const [showAllTripsInTimeline, setShowAllTripsInTimeline] = useState(false);
    const [isForkModalOpen, setIsForkModalOpen] = useState(false);
    const [forkTitle, setForkTitle] = useState('');
    const [forkStartDate, setForkStartDate] = useState('');
    const [isForking, setIsForking] = useState(false);

    const loadSavedTours = useCallback(async () => {
        const list = await savedTourRepo.getAll().catch(() => []);
        list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        setSavedTours(list);
    }, []);

    useEffect(() => {
        loadSavedTours();
    }, [loadSavedTours]);

    const handleSaveTourToCollection = async (track) => {
        if (!track) return;
        const entry = {
            ...track,
            id: createStableId('tour_'),
            tripId: activeTrip?.id || null,
            name: track.name || `GPX 軌跡 (${track.totalDistanceKm} km)`,
            createdAt: Date.now(),
        };
        await savedTourRepo.save(entry);
        await loadSavedTours();
        toast.success(`💾 已收藏軌跡「${entry.name}」至個人軌跡庫`);
    };

    // 旅程編輯與成員中心 Modal 狀態
    const [isEditTripModalOpen, setIsEditTripModalOpen] = useState(false);
    const [isMembersModalOpen, setIsMembersModalOpen] = useState(false);
    const { dialogProps: forkDialogProps } = useAccessibleDialog({
        isOpen: isForkModalOpen && isSharedView,
        onClose: () => setIsForkModalOpen(false),
    });
    const { dialogProps: editTripDialogProps } = useAccessibleDialog({
        isOpen: isEditTripModalOpen,
        onClose: () => setIsEditTripModalOpen(false),
    });
    const [editTripForm, setEditTripForm] = useState({
        title: '',
        startDate: '',
        endDate: '',
        baseCurrency: 'TWD',
        budget: 0,
        status: 'planning',
    });

    const handleOpenEditTrip = () => {
        if (!activeTrip) return;
        setEditTripForm({
            title: activeTrip.title || '',
            startDate: activeTrip.startDate || '',
            endDate: activeTrip.endDate || '',
            baseCurrency: activeTrip.baseCurrency || 'TWD',
            budget: activeTrip.budget || 0,
            status: activeTrip.status || 'planning',
        });
        setIsEditTripModalOpen(true);
    };

    const handleSaveTrip = async (e) => {
        e.preventDefault();
        if (!activeTrip || !editTripForm.title.trim()) return;
        await updateTrip({
            ...activeTrip,
            title: editTripForm.title.trim(),
            startDate: editTripForm.startDate,
            endDate: editTripForm.endDate,
            baseCurrency: editTripForm.baseCurrency,
            budget: Number(editTripForm.budget) || 0,
            status: editTripForm.status,
        });
        setIsEditTripModalOpen(false);
    };

    const handleDeleteCurrentTrip = async () => {
        if (!activeTrip) return;
        const ok = await requestConfirm({
            message: `確定要刪除旅程「${activeTrip.title}」及其所有預訂與日程嗎？此操作無法復原。`,
            danger: true,
        });
        if (ok) {
            await deleteTrip(activeTrip.id);
        }
    };

    // 傳統外站票與行程配對資料 (供全景時間軸連動)
    const { filteredItinerary, filteredHotels } = useFilterContext();
    const { tickets, setTickets, tripLabels, setTripLabels } = useTicketDataContext();
    const { rawHotels, setHotels } = useHotelDataContext();
    const { activities, setActivities } = useActivityDataContext();
    const { tripOverrides, removeSegment, restoreSegment, moveSegmentToTrip, clearAllOverrides } = useOverrideDataContext();

    // 整合全域機票、飯店、活動與當前旅程預訂
    const unifiedReservations = useMemo(() => {
        return getUnifiedReservations(activeTrip, reservations, tickets, rawHotels, activities);
    }, [activeTrip, reservations, tickets, rawHotels, activities]);

    // 當切換到全景時間軸或全行程總覽模式時，抓取該旅程所有景點呈現於右側地圖
    const loadAllTripPlaces = useCallback(async () => {
        if (!activeTrip) return;
        const allPlaces = isSharedView && Array.isArray(sharedTripData?.places)
            ? sharedTripData.places
            : await placeItemRepo.getByTrip(activeTrip.id);
        setAllTripPlaces(allPlaces || []);
        setSelectedPlaces(allPlaces || []);
        setRouteGeometry(null);
    }, [activeTrip, isSharedView, sharedTripData]);

    const handleToggleFullTrip = useCallback(async () => {
        const next = !isFullTripMode;
        setIsFullTripMode(next);
        if (next) {
            await loadAllTripPlaces();
        }
    }, [isFullTripMode, loadAllTripPlaces]);

    const currentSelectedDayIndex = activeTrip?.id ? (selectedDayByTrip?.[activeTrip.id] ?? 0) : 0;

    const handleAddPoiToDay = useCallback(async (poi) => {
        if (!activeTrip || !poi) return;
        const targetDayIndex = selectedDayByTrip?.[activeTrip.id] ?? 0;
        const existing = await placeItemRepo.getByTrip(activeTrip.id);
        const dayItems = existing.filter((p) => (p.dayIndex ?? 0) === targetDayIndex);
        const newPlace = {
            id: createStableId('place_'),
            tripId: activeTrip.id,
            dayIndex: targetDayIndex,
            orderIndex: dayItems.length,
            name: poi.name || '未命名地點',
            lat: Number(poi.lat),
            lng: Number(poi.lng),
            address: poi.address || (poi.openingHours ? `營業時間: ${poi.openingHours}` : ''),
            openingHours: poi.openingHours || null,
            category: poi.category || 'sightseeing',
            isLocked: false,
            notes: '',
        };
        await placeItemRepo.save(newPlace);
        await refreshTrips(activeTrip.id);
        if (currentSubTab === 'timeline') {
            await loadAllTripPlaces();
        }
        toast.success(`已將「${newPlace.name}」加入 Day ${targetDayIndex + 1}`);
    }, [activeTrip, selectedDayByTrip, refreshTrips, currentSubTab, loadAllTripPlaces]);

    const handleSyncCollab = useCallback(async () => {
        if (!activeTrip?.id) return;
        const { cfg, endpointUrl, apiToken: effectiveToken, hasAuth } = resolveSyncAuthContext();
        const channel = (activeTrip?.syncChannel || cfg.channel || 'default').trim() || 'default';
        if (!endpointUrl || !hasAuth) {
            toast.info('請先登入「👥 團隊登入」或於「匯入匯出 & 手冊 → 雲端 API 同步」設定同步金鑰');
            return;
        }
        try {
            const localItems = await collabItemRepo.getByTrip(activeTrip.id);
            const pushRes = await pushToIngestApi({
                endpointUrl,
                apiToken: effectiveToken,
                channel,
                mode: 'merge',
                payload: { collabItems: localItems },
            });
            if (pushRes.queuedOffline) {
                toast.info('目前離線，旅伴共筆已加入離線待送佇列');
                return;
            }
            const pullRes = await pullFromIngestApi({
                endpointUrl,
                apiToken: effectiveToken,
                channel,
                sinceRevision: 0,
            });
            const remoteItems = (pullRes?.data?.collabItems || [])
                .filter((item) => item?.id)
                .map((item) => ({ ...item, tripId: activeTrip.id }));
            if (remoteItems.length > 0) {
                await withRemoteSyncGuard(async () => {
                    await collabItemRepo.saveBatch(remoteItems);
                });
            }
            toast.success(`旅伴共筆已與雲端通道「${channel}」完成同步`);
        } catch (err) {
            toast.error(`共筆同步失敗：${err.message}`);
        }
    }, [activeTrip?.id, activeTrip?.syncChannel]);

    const handleUploadGpxTrack = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
            const text = await file.text();
            const parsed = parseGpxTrack(text);
            if (!parsed.points.length) {
                toast.error('此 GPX 檔案中找不到軌跡點 (<trkpt>)');
                return;
            }
            setGpxTrack(parsed);
            toast.success(`已載入 GPX 軌跡：${parsed.name || file.name} (${parsed.totalDistanceKm} km)`);
        } catch (err) {
            toast.error(`GPX 解析失敗：${err.message}`);
        } finally {
            e.target.value = '';
        }
    };

    useEffect(() => {
        if (currentSubTab === 'timeline' || currentSubTab === 'reservations') {
            loadAllTripPlaces();
        }
    }, [currentSubTab, loadAllTripPlaces, dataVersion]);

    // 僅取屬於當前旅程的票券與活動，避免其他歷史旅程的成員標籤跨旅程污染可用成員清單
    const tripScopedTickets = useMemo(
        () => filterItemsForTrip(tickets, activeTrip),
        [tickets, activeTrip]
    );
    const tripScopedActivities = useMemo(
        () => filterItemsForTrip(activities, activeTrip),
        [activities, activeTrip]
    );

    // 正式旅程成員名單（與「旅程成員中心」完全同步計數）
    const officialMembers = useMemo(
        () => normalizeMembers(activeTrip?.members),
        [activeTrip?.members]
    );

    // 收集當前旅程可用成員清單（trip.members + 當前旅程景點 / 機票 / 活動 / 預訂標籤），切換旅程時自動重置無效視角
    const availableMembers = useMemo(
        () => collectAvailableMembers({
            trip: activeTrip,
            places: allTripPlaces,
            tickets: tripScopedTickets,
            activities: tripScopedActivities,
            reservations,
        }),
        [activeTrip, allTripPlaces, tripScopedTickets, tripScopedActivities, reservations]
    );

    useEffect(() => {
        if (activeMemberFilter !== ALL_MEMBERS_VALUE && !availableMembers.includes(activeMemberFilter)) {
            setActiveMemberFilter(ALL_MEMBERS_VALUE);
        }
    }, [activeTrip?.id, availableMembers, activeMemberFilter, setActiveMemberFilter]);

    // 篩選僅屬於當前 activeTrip 日期區間（前後寬容 ±2 天含跨夜航班）的配對行程，並套用成員視角過濾
    const activeTripItinerary = useMemo(() => {
        if (!filteredItinerary || filteredItinerary.length === 0) return [];
        const applyMemberFilterToTrips = (list) => {
            if (!activeMemberFilter || activeMemberFilter === ALL_MEMBERS_VALUE) return list;
            return list
                .map((tr) => {
                    const segs = (tr.segments || []).filter((s) => matchesMemberPerspective(s?.ticket, activeMemberFilter));
                    const acts = filterItemsByMember(tr.matchedActivities || [], activeMemberFilter);
                    return { ...tr, segments: segs, matchedActivities: acts };
                })
                .filter((tr) => (tr.segments || []).length > 0 || (tr.matchedHotels || []).length > 0 || (tr.matchedActivities || []).length > 0);
        };
        if (showAllTripsInTimeline) return applyMemberFilterToTrips(filteredItinerary);
        const startMs = parseIsoDateUtc(activeTrip?.startDate);
        const endMs = parseIsoDateUtc(activeTrip?.endDate || activeTrip?.startDate);
        if (startMs === null || endMs === null) {
            return applyMemberFilterToTrips(filteredItinerary.filter((t) => !t.isPast));
        }
        const padMs = 2 * 86400000;
        const winStart = formatIsoDateUtc(startMs - padMs);
        const winEnd = formatIsoDateUtc(endMs + padMs);

        const scoped = filteredItinerary.filter((t) => {
            const dates = [
                t.startDate,
                t.endDate,
                ...(t.segments || []).map((s) => s.date),
                ...(t.segments || []).map((s) => s.arrivalDate),
                ...(t.matchedHotels || []).map((h) => h.checkIn),
                ...(t.matchedHotels || []).map((h) => h.checkOut),
                ...(t.matchedActivities || []).map((a) => a.startDate),
                ...(t.matchedActivities || []).map((a) => a.endDate),
            ]
                .filter((d) => parseIsoDateUtc(d) !== null)
                .sort();
            if (dates.length === 0) return false;
            const minD = dates[0];
            const maxD = dates[dates.length - 1];
            return minD <= winEnd && maxD >= winStart;
        });
        return applyMemberFilterToTrips(scoped);
    }, [filteredItinerary, showAllTripsInTimeline, activeTrip?.startDate, activeTrip?.endDate, activeMemberFilter]);

    // 依絕對日期 (YYYY-MM-DD) 整理當前旅程的每日景點，供全景時間軸精準對應（支援成員視角篩選）
    const placesByDateMap = useMemo(() => {
        if (!activeTrip?.startDate) return null;
        const startMs = parseIsoDateUtc(activeTrip.startDate);
        if (startMs === null) return null;

        const map = {};
        const endMs = activeTrip.endDate ? parseIsoDateUtc(activeTrip.endDate) : startMs;
        const totalDays =
            endMs !== null && endMs >= startMs
                ? Math.min(60, Math.round((endMs - startMs) / 86400000) + 1)
                : 1;

        for (let idx = 0; idx < totalDays; idx++) {
            const dateStr = formatIsoDateUtc(startMs + idx * 86400000);
            map[dateStr] = { dayIndex: idx, places: [] };
        }

        const memberFiltered = filterItemsByMember(allTripPlaces || [], activeMemberFilter);
        const sorted = [...memberFiltered].sort(
            (a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0)
        );
        for (const p of sorted) {
            const idx = Number.isInteger(p.dayIndex) ? p.dayIndex : 0;
            const dateStr = formatIsoDateUtc(startMs + idx * 86400000);
            if (!map[dateStr]) {
                map[dateStr] = { dayIndex: idx, places: [] };
            }
            map[dateStr].places.push(p);
        }

        return map;
    }, [activeTrip?.startDate, activeTrip?.endDate, allTripPlaces, activeMemberFilter]);

    // 點選時間軸上的飯店時，在地圖上高亮該飯店（同時相容 hotelId 字串與 hotel 物件）
    const handleSelectHotelForTimeline = useCallback(
        (hotelOrId) => {
            const targetId = typeof hotelOrId === 'string' ? hotelOrId : hotelOrId?.id;
            const hotel =
                (filteredHotels || []).find((h) => h.id === targetId) ||
                (rawHotels || []).find((h) => h.id === targetId) ||
                (typeof hotelOrId === 'object' ? hotelOrId : null);

            if (hotel && isValidCoordPair(hotel)) {
                setSelectedPlaces([
                    {
                        id: hotel.id,
                        name: hotel.name,
                        lat: Number(hotel.lat),
                        lng: Number(hotel.lng),
                        address: hotel.address || hotel.city || '',
                        isAnchorStart: true,
                    },
                ]);
                setRouteGeometry(null);
                if (typeof window !== 'undefined' && window.innerWidth < 1024) {
                    setMobileActiveView('map');
                }
                toast.success(`📍 已在地圖定位飯店：${hotel.name}`);
            } else {
                toast.info(`「${hotel?.name || '此飯店'}」尚未設定經緯度座標，無法在地圖定位`);
            }
        },
        [filteredHotels, rawHotels, setMobileActiveView]
    );

    // 點選時間軸上的趟次／航班「在地圖上查看」時，聚焦該趟次相關飯店與景點
    const handleSelectTripForTimelineMap = useCallback(
        (tripId) => {
            const targetTrip = (filteredItinerary || []).find((t) => t.id === tripId);
            if (!targetTrip) {
                loadAllTripPlaces();
                return;
            }

            const points = [];
            const seenIds = new Set();

            (targetTrip.matchedHotels || []).forEach((h) => {
                if (h && !seenIds.has(h.id) && isValidCoordPair(h)) {
                    seenIds.add(h.id);
                    points.push({
                        id: h.id,
                        name: h.name,
                        lat: Number(h.lat),
                        lng: Number(h.lng),
                        address: h.address || h.city || '',
                        isAnchorStart: true,
                    });
                }
            });

            if (placesByDateMap) {
                const tripDates = [
                    ...(targetTrip.segments || []).map((s) => s.date),
                    ...(targetTrip.segments || []).map((s) => s.arrivalDate),
                    ...(targetTrip.matchedHotels || []).map((h) => h.checkIn),
                    ...(targetTrip.matchedHotels || []).map((h) => h.checkOut),
                    ...(targetTrip.matchedActivities || []).map((a) => a.startDate),
                    ...(targetTrip.matchedActivities || []).map((a) => a.endDate),
                ]
                    .filter(Boolean)
                    .sort();
                const minD = targetTrip.startDate || tripDates[0];
                const maxD = targetTrip.endDate || tripDates[tripDates.length - 1] || minD;
                if (minD && maxD) {
                    Object.entries(placesByDateMap).forEach(([dateStr, entry]) => {
                        if (dateStr >= minD && dateStr <= maxD) {
                            (entry.places || []).forEach((p) => {
                                if (p && !seenIds.has(p.id) && isValidCoordPair(p)) {
                                    seenIds.add(p.id);
                                    points.push(p);
                                }
                            });
                        }
                    });
                }
            }

            if (points.length > 0) {
                setSelectedPlaces(points);
                setRouteGeometry(null);
                if (typeof window !== 'undefined' && window.innerWidth < 1024) {
                    setMobileActiveView('map');
                }
                const label = tripLabels?.[tripId] || targetTrip.customLabel || '此趟次';
                toast.success(`🗺️ 已在地圖聚焦「${label}」（${points.length} 個地點）`);
            } else {
                loadAllTripPlaces();
                toast.info('此趟次尚無含座標的飯店或景點，已切換顯示全旅程地點');
            }
        },
        [filteredItinerary, placesByDateMap, tripLabels, loadAllTripPlaces, setMobileActiveView]
    );

    const handleSelectDayPlacesForMap = useCallback(
        (dayPlaces, dateStr) => {
            const valid = (dayPlaces || []).filter((p) => isValidCoordPair(p));
            if (valid.length > 0) {
                setSelectedPlaces(valid);
                setRouteGeometry(null);
                if (typeof window !== 'undefined' && window.innerWidth < 1024) {
                    setMobileActiveView('map');
                }
                toast.success(`📍 已在地圖聚焦 ${dateStr}（${valid.length} 個景點）`);
            } else {
                toast.info(`${dateStr} 的景點尚未設定經緯度座標`);
            }
        },
        [setMobileActiveView]
    );

    const handleJumpToDayFromTimeline = useCallback(
        (dayIndex) => {
            if (!activeTrip?.id || typeof dayIndex !== 'number') return;
            setSelectedDayByTrip((prev) => ({
                ...(prev || {}),
                [activeTrip.id]: dayIndex,
            }));
            setActiveTab('planner');
        },
        [activeTrip?.id, setSelectedDayByTrip, setActiveTab]
    );

    if (isLoading) {
        return (
            <div className="p-16 flex flex-col items-center justify-center min-h-[400px] text-slate-400">
                <div className="w-9 h-9 border-[3px] border-indigo-600 border-t-transparent rounded-full animate-spin mb-4" />
                <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">{t('planner.loadingTitle')}</p>
                <p className="text-xs text-slate-400 mt-1">{t('planner.loadingSubtitle')}</p>
            </div>
        );
    }

    if (!activeTrip) {
        return (
            <div className="max-w-4xl mx-auto px-4 py-8 sm:py-12 space-y-8">
                {/* Commercial Welcome Hero */}
                <div className="rounded-3xl border border-slate-200/80 dark:border-slate-800 bg-gradient-to-br from-indigo-50/90 via-white to-emerald-50/60 dark:from-slate-900 dark:via-slate-900 dark:to-indigo-950/40 p-6 sm:p-10 text-center shadow-sm space-y-5">
                    <div className="w-14 h-14 mx-auto rounded-2xl bg-gradient-to-tr from-indigo-600 via-indigo-500 to-emerald-400 flex items-center justify-center shadow-lg shadow-indigo-500/25">
                        <Calendar className="w-7 h-7 text-white" />
                    </div>
                    <div className="space-y-2 max-w-xl mx-auto">
                        <h2 className="text-xl sm:text-2xl font-black tracking-tight text-slate-900 dark:text-white">
                            {t('planner.noTripTitle')}
                        </h2>
                        <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                            {t('planner.noTripSubtitle')}
                        </p>
                    </div>

                    <div className="flex flex-wrap items-center justify-center gap-2 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                        <span className="px-2.5 py-1 rounded-full bg-white/90 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 shadow-2xs">
                            {t('onboarding.pillOffline', '✓ 離線可用')}
                        </span>
                        <span className="px-2.5 py-1 rounded-full bg-white/90 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 shadow-2xs">
                            {t('onboarding.pillMap', '✓ 雙欄互動地圖')}
                        </span>
                        <span className="px-2.5 py-1 rounded-full bg-white/90 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 shadow-2xs">
                            {t('onboarding.pillFinance', '✓ 多幣別拆帳')}
                        </span>
                        <span className="px-2.5 py-1 rounded-full bg-white/90 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 shadow-2xs">
                            {t('onboarding.pillAi', '✓ AI 行程助手')}
                        </span>
                    </div>

                    <div className="flex flex-col sm:flex-row items-center justify-center gap-2.5 pt-1">
                        <button
                            type="button"
                            onClick={() => window.dispatchEvent(new CustomEvent('treklite:open-create-trip'))}
                            className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs sm:text-sm font-extrabold shadow-md shadow-indigo-600/20 flex items-center justify-center gap-1.5 transition"
                        >
                            <Plus className="w-4 h-4" />
                            <span>{t('onboarding.createTripBtn', '建立我的專屬旅程')}</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => window.dispatchEvent(new CustomEvent('treklite:open-export-import'))}
                            className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-100 border border-slate-200 dark:border-slate-700 text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 transition"
                        >
                            <Download className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                            <span>{t('onboarding.importBtn', '匯入行程 / 票券')}</span>
                        </button>
                    </div>
                </div>

                {/* UX-05 / PO-03：精選離線行程範本市集（3 秒一鍵體驗完整功能） */}
                <div className="text-left space-y-3">
                    <div className="text-xs font-extrabold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                        <Sparkles className="w-4 h-4 text-indigo-500" />
                        <span>{t('onboarding.templatesTitle', '一鍵套用精選範本快速開始')}</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                        {STARTER_TEMPLATES.map((tpl) => (
                            <button
                                key={tpl.id}
                                type="button"
                                onClick={async () => {
                                    try {
                                        const res = await createTripFromStarterTemplate(tpl.id);
                                        await refreshTrips();
                                        if (res?.trip?.id) selectTrip(res.trip.id);
                                        setActiveTab('planner');
                                        setMobilePlannerPane('planner');
                                        toast.success(`✨ 已建立「${tpl.title}」（${res.counts.days} 天 · ${res.counts.places} 景點）`);
                                    } catch (err) {
                                        toast.error(err?.message || '建立範本旅程失敗');
                                    }
                                }}
                                className="rounded-2xl overflow-hidden bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-indigo-400 dark:hover:border-indigo-500 shadow-xs hover:shadow-md transition text-left flex flex-col justify-between group"
                            >
                                <div className={`h-2 w-full bg-gradient-to-r ${tpl.accentGradient || 'from-indigo-500 to-sky-400'}`} />
                                <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                                    <div>
                                        <div className="flex items-center justify-between gap-2 mb-2">
                                            <span className="text-2xl">{tpl.emoji}</span>
                                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 tabular-nums">
                                                {tpl.daysCount}D
                                            </span>
                                        </div>
                                        <div className="text-sm font-black text-slate-900 dark:text-slate-100 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition">
                                            {tpl.title}
                                        </div>
                                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                                            {tpl.subtitle}
                                        </div>
                                    </div>
                                    <div className="flex items-center justify-between text-[11px] font-bold text-indigo-600 dark:text-indigo-400 pt-2.5 border-t border-slate-100 dark:border-slate-800">
                                        <span className="tabular-nums">{tpl.daysCount} 天行程</span>
                                        <span>一鍵載入 →</span>
                                    </div>
                                </div>
                            </button>
                        ))}
                    </div>
                </div>
            </div>
        );
    }

    const showPlanner = viewMode !== 'map-only';
    const showMap = viewMode !== 'planner-only';

    return (
        <div className="relative">
            {/* 唯讀分享模式專屬橫幅 */}
            {isSharedView && (
                <div className="mb-4 bg-gradient-to-r from-indigo-500/10 via-purple-500/10 to-indigo-500/10 border border-indigo-200 dark:border-indigo-800/60 rounded-xl p-3.5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-xs">
                    <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-lg bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                            <Share2 className="w-4 h-4" />
                        </div>
                        <div>
                            <div className="flex items-center gap-2">
                                <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 dark:bg-indigo-900/50 dark:text-indigo-300">
                                    唯讀分享預覽
                                </span>
                                <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">
                                    正在檢視分享行程：{activeTrip.title}
                                </h3>
                            </div>
                            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                                此為他人分享的行程快照。點擊「匯入至我的旅程」即可複製一份到本地並自由編輯。
                            </p>
                        </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-end">
                        <button
                            type="button"
                            onClick={() => {
                                setForkTitle(`${activeTrip.title || '旅程'}（我的範本）`);
                                setForkStartDate(activeTrip.startDate || new Date().toISOString().slice(0, 10));
                                setIsForkModalOpen(true);
                            }}
                            className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-lg shadow-sm transition active:scale-95"
                        >
                            <Calendar className="w-3.5 h-3.5" />
                            <span>套用為我的範本</span>
                        </button>
                        <button
                            onClick={importSharedTripToLocal}
                            className="flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-lg shadow-sm transition active:scale-95"
                        >
                            <Download className="w-3.5 h-3.5" />
                            <span>匯入至我的旅程</span>
                        </button>
                        <button
                            onClick={exitSharedView}
                            className="flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 text-xs font-semibold rounded-lg transition active:scale-95"
                        >
                            <X className="w-3.5 h-3.5" />
                            <span>退出預覽</span>
                        </button>
                    </div>
                </div>
            )}

            {/* ⭐5 套用為我的範本（自訂出發日）彈窗 */}
            {isForkModalOpen && isSharedView && (
                <div
                    className="fixed inset-0 z-[80] bg-black/55 backdrop-blur-xs flex items-center justify-center p-4"
                    onClick={() => setIsForkModalOpen(false)}
                >
                    <form
                        {...forkDialogProps}
                        aria-label="套用為我的旅程範本"
                        onClick={(e) => e.stopPropagation()}
                        onSubmit={async (e) => {
                            e.preventDefault();
                            if (!forkStartDate || isForking) return;
                            setIsForking(true);
                            try {
                                const res = await forkSharedTripAsTemplate({
                                    sourceBundle: {
                                        trip: activeTrip,
                                        dayPlans: sharedTripData?.dayPlans || [],
                                        places: sharedTripData?.places || [],
                                        packing: sharedTripData?.packing || [],
                                        todos: sharedTripData?.todos || [],
                                    },
                                    newStartDate: forkStartDate,
                                    newTitle: forkTitle,
                                });
                                setIsForkModalOpen(false);
                                toast.success(`🎉 已套用範本「${res.trip.title}」（平移 ${res.dayDiff >= 0 ? `+${res.dayDiff}` : res.dayDiff} 天，已清空個人機票與確認號）`);
                                if (res.closedDayIssues?.length > 0) {
                                    toast.warning(`⚠️ 新出發日有 ${res.closedDayIssues.length} 個景點撞到公休日：${res.closedDayIssues.slice(0, 3).map((x) => x.title).join('、')}`, { duration: 7000 });
                                }
                                exitSharedView();
                                await refreshTrips?.(res.trip.id);
                            } catch (err) {
                                toast.error(err?.message || '套用範本失敗');
                            } finally {
                                setIsForking(false);
                            }
                        }}
                        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl max-w-md w-full p-5 shadow-2xl space-y-4"
                    >
                        <div className="flex items-center justify-between">
                            <h3 className="text-base font-black text-slate-900 dark:text-white flex items-center gap-2">
                                <Calendar className="w-5 h-5 text-emerald-600" />
                                <span>套用為我的旅程範本</span>
                            </h3>
                            <button type="button" onClick={() => setIsForkModalOpen(false)} className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition">
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                            將保留所有景點、動線、Plan B 備案與通用行李清單，自動重編全新 ID 並<strong>清空個人確認號、機票、實際花費與成員名單</strong>，同時依新出發日自動檢查公休日衝突。
                        </p>
                        <div className="space-y-3">
                            <div>
                                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">新旅程名稱</label>
                                <input
                                    type="text"
                                    required
                                    value={forkTitle}
                                    onChange={(e) => setForkTitle(e.target.value)}
                                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">新出發日期</label>
                                <input
                                    type="date"
                                    required
                                    value={forkStartDate}
                                    onChange={(e) => setForkStartDate(e.target.value)}
                                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm font-mono"
                                />
                            </div>
                        </div>
                        <div className="flex justify-end gap-2 pt-1">
                            <button type="button" onClick={() => setIsForkModalOpen(false)} className="px-3.5 py-2 text-xs font-bold text-slate-500 hover:bg-slate-100 rounded-xl">
                                取消
                            </button>
                            <button
                                type="submit"
                                disabled={isForking}
                                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-extrabold rounded-xl"
                            >
                                {isForking ? '套用中...' : '確認套用並建立新旅程'}
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* Tablet View Toggle Bar (僅平板 md~lg 顯示；手機 < md 由底部導覽列單一控制，消除重複切換器) */}
            <div className="hidden md:flex lg:hidden mb-3 bg-slate-200/80 p-1 rounded-xl text-xs font-bold text-slate-600">
                <button
                    onClick={() => setMobileActiveView('planner')}
                    className={`flex-1 py-2 rounded-lg flex items-center justify-center gap-1.5 transition ${mobileActiveView === 'planner' ? 'bg-white text-indigo-700 shadow-sm' : ''}`}
                >
                    <ListFilter className="w-3.5 h-3.5" />
                    <span>日程與預訂</span>
                </button>
                <button
                    onClick={() => setMobileActiveView('map')}
                    className={`flex-1 py-2 rounded-lg flex items-center justify-center gap-1.5 transition ${mobileActiveView === 'map' ? 'bg-white text-indigo-700 shadow-sm' : ''}`}
                >
                    <MapIcon className="w-3.5 h-3.5" />
                    <span>地圖模式</span>
                </button>
            </div>

            {/* Desktop & Tablet Split View Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-6 items-start">
                {/* ── Left Column: Master Timeline / Planner (手機無視 viewMode 杜絕白屏死鎖) ── */}
                <div className={`space-y-2 sm:space-y-4 min-w-0 w-full ${!showPlanner ? 'lg:hidden' : (showMap ? 'lg:col-span-7 xl:col-span-6' : 'lg:col-span-12')} ${mobileActiveView !== 'planner' ? 'hidden lg:block' : 'block'}`}>
                    {/* 手機超精簡 1 行旅程摘要列（省 110px 首屏高度；完整深藍卡保留給 sm+ 桌面/平板） */}
                    <div className="sm:hidden flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-slate-900 text-white text-[11px] shadow-xs">
                        <span className="truncate font-semibold text-indigo-100">
                            {formatDateRangeWithWeekday(activeTrip.startDate, activeTrip.endDate, lang, true)}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                            <ShareButton variant="header" />
                            {!isSharedView && (
                                <button
                                    type="button"
                                    onClick={() => setIsMembersModalOpen(true)}
                                    className="min-h-[36px] px-2 rounded-lg bg-white/10 text-white text-[11px] font-bold flex items-center gap-1 border border-white/20"
                                >
                                    <Users className="w-3.5 h-3.5 text-indigo-300" />
                                    <span>{officialMembers.length || 1}</span>
                                </button>
                            )}
                            {!isSharedView && (
                                <button
                                    type="button"
                                    onClick={() => setIsMobileActionsOpen(true)}
                                    className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 text-white border border-white/20"
                                    title={t('splitPlanner.moreActions')}
                                >
                                    <MoreHorizontal className="w-4 h-4" />
                                </button>
                            )}
                        </div>
                    </div>

                    {/* Trip Summary Card（桌面與平板完整 Hero 摘要卡：標題滿寬不被擠壓，次要操作收進 ⋯ 選單） */}
                    <div className="hidden sm:block bg-gradient-to-br from-indigo-950 via-slate-900 to-slate-950 rounded-2xl p-4 sm:p-5 text-white shadow-md border border-indigo-900/40 relative">
                        <div className="relative z-10">
                            <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0 flex-1 flex items-center gap-2.5 flex-wrap">
                                    <h2 className="text-lg sm:text-xl font-black tracking-tight text-white leading-snug">
                                        {activeTrip.title}
                                    </h2>
                                    {(() => {
                                        const st = getTripStatus(activeTrip);
                                        if (st === 'ongoing') {
                                            return (
                                                <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-emerald-500/25 text-emerald-200 font-bold border border-emerald-400/40 shrink-0">
                                                    {t('splitPlanner.statusOngoing')}
                                                </span>
                                            );
                                        }
                                        if (st === 'completed') {
                                            return (
                                                <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-slate-700/80 text-slate-200 font-bold border border-slate-600 shrink-0">
                                                    {t('splitPlanner.statusCompleted')}
                                                </span>
                                            );
                                        }
                                        if (st === 'archived') {
                                            return (
                                                <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-amber-500/25 text-amber-200 font-bold border border-amber-400/40 shrink-0">
                                                    {t('splitPlanner.statusArchived')}
                                                </span>
                                            );
                                        }
                                        return (
                                            <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-indigo-500/25 text-indigo-200 font-bold border border-indigo-400/35 shrink-0">
                                                {t('splitPlanner.statusPlanning')}
                                            </span>
                                        );
                                    })()}
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                    <ShareButton variant="header" />
                                    {isSharedView ? (
                                        <button
                                            onClick={importSharedTripToLocal}
                                            className="px-2.5 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-bold transition flex items-center gap-1 shadow-xs"
                                            title={t('splitPlanner.importCopyHint')}
                                        >
                                            <Download className="w-3.5 h-3.5" />
                                            <span>{t('splitPlanner.importCopyBtn')}</span>
                                        </button>
                                    ) : (
                                        <>
                                            <button
                                                type="button"
                                                onClick={() => setIsMembersModalOpen(true)}
                                                className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-bold transition flex items-center gap-1.5 border border-white/20"
                                                title={t('tripMembers.openBtnHint')}
                                            >
                                                <Users className="w-3.5 h-3.5 text-indigo-300" />
                                                <span>{t('tripMembers.openBtn')}</span>
                                                {officialMembers.length > 0 && (
                                                    <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-white/20 text-white tabular-nums">
                                                        {officialMembers.length}
                                                    </span>
                                                )}
                                            </button>
                                            <div className="relative" ref={heroMenuRef}>
                                                <button
                                                    type="button"
                                                    onClick={() => setIsHeroMenuOpen((v) => !v)}
                                                    aria-expanded={isHeroMenuOpen}
                                                    aria-haspopup="menu"
                                                    aria-label={t('splitPlanner.moreActions')}
                                                    className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white border border-white/20 transition"
                                                    title={t('splitPlanner.moreActions')}
                                                >
                                                    <MoreHorizontal className="w-4 h-4" />
                                                </button>
                                                {isHeroMenuOpen && (
                                                    <div
                                                        role="menu"
                                                        className="absolute right-0 mt-2 w-48 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl p-1.5 z-50 text-slate-800 dark:text-slate-100 animate-in fade-in zoom-in-95"
                                                    >
                                                        <button
                                                            type="button"
                                                            role="menuitem"
                                                            onClick={() => { setShowCollabPanel((v) => !v); setIsHeroMenuOpen(false); }}
                                                            className="w-full px-2.5 py-2 rounded-lg text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 text-left transition"
                                                        >
                                                            <MessageSquare className={`w-3.5 h-3.5 ${showCollabPanel ? 'text-emerald-500' : 'text-indigo-500'}`} />
                                                            <span>{t('splitPlanner.collabBtn')}</span>
                                                        </button>
                                                        <button
                                                            type="button"
                                                            role="menuitem"
                                                            onClick={() => { setShowHealthCheck(true); setIsHeroMenuOpen(false); }}
                                                            className="w-full px-2.5 py-2 rounded-lg text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 text-left transition"
                                                        >
                                                            <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                                                            <span>{t('healthCheck.openBtn')}</span>
                                                        </button>
                                                        <button
                                                            type="button"
                                                            role="menuitem"
                                                            onClick={() => { handleOpenEditTrip(); setIsHeroMenuOpen(false); }}
                                                            className="w-full px-2.5 py-2 rounded-lg text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 text-left transition"
                                                        >
                                                            <Edit2 className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                                                            <span>{t('splitPlanner.editTripBtn')}</span>
                                                        </button>
                                                        <button
                                                            type="button"
                                                            role="menuitem"
                                                            onClick={() => { toggleArchiveTrip(activeTrip.id); setIsHeroMenuOpen(false); }}
                                                            className="w-full px-2.5 py-2 rounded-lg text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 text-left transition"
                                                        >
                                                            {isTripArchivedOrEnded(activeTrip) ? (
                                                                <>
                                                                    <ArchiveRestore className="w-3.5 h-3.5 text-emerald-500" />
                                                                    <span>{t('splitPlanner.unarchiveBtn')}</span>
                                                                </>
                                                            ) : (
                                                                <>
                                                                    <Archive className="w-3.5 h-3.5 text-amber-500" />
                                                                    <span>{t('splitPlanner.archiveBtn')}</span>
                                                                </>
                                                            )}
                                                        </button>
                                                        <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                                                        <button
                                                            type="button"
                                                            role="menuitem"
                                                            onClick={() => { handleDeleteCurrentTrip(); setIsHeroMenuOpen(false); }}
                                                            className="w-full px-2.5 py-2 rounded-lg text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 flex items-center gap-2 text-left transition"
                                                        >
                                                            <Trash2 className="w-3.5 h-3.5" />
                                                            <span>{t('splitPlanner.deleteTripHint')}</span>
                                                        </button>
                                                    </div>
                                                )}
                                            </div>
                                        </>
                                    )}
                                </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-3 text-xs text-indigo-200 font-medium mt-2.5">
                                <span className="flex items-center gap-1.5 tabular-nums">
                                    <Calendar className="w-3.5 h-3.5 text-indigo-300 shrink-0" />
                                    <span>{formatDateRangeWithWeekday(activeTrip.startDate, activeTrip.endDate, lang)}</span>
                                </span>
                                {(() => {
                                    const cd = getTripCountdown(activeTrip.startDate, activeTrip.endDate, lang);
                                    if (!cd) return null;
                                    return (
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/10 border border-white/15 text-[11px] font-bold text-indigo-100 tabular-nums">
                                            <span>{cd.durationLabel}</span>
                                            <span className="opacity-50">·</span>
                                            <span className={cd.status === 'ongoing' ? 'text-emerald-300' : 'text-amber-200'}>
                                                {cd.countdownLabel}
                                            </span>
                                        </span>
                                    );
                                })()}
                                <span className="flex items-center gap-1 tabular-nums">
                                    <Ticket className="w-3.5 h-3.5 text-emerald-300" />
                                    {t('splitPlanner.bookingCount', { count: unifiedReservations.length })}
                                </span>
                            </div>
                            {/* 預算水位進度條（與財務中心共用唯一真實計算引擎，杜絕 $0 或重複計算） */}
                            {Number(activeTrip.budget) > 0 && (() => {
                                const budget = Number(activeTrip.budget);
                                const scoped = filterScopedTripItems({
                                    activeTrip,
                                    tickets,
                                    hotels: rawHotels,
                                    activities,
                                    scope: 'trip',
                                });
                                const unifiedCosts = appendSystemLinkedExpenses({
                                    baseList: tripExpenses,
                                    ...scoped,
                                    reservations,
                                    activeTripId: activeTrip.id,
                                    scope: 'trip',
                                    tripBaseCurrency: activeTrip.baseCurrency || 'TWD',
                                });
                                const spent = Math.round(unifiedCosts.reduce((sum, e) => sum + (Number(e.baseAmount) || 0), 0));
                                const pct = Math.min(100, Math.round((spent / budget) * 100));
                                const remaining = budget - spent;
                                const barColor = pct >= 100 ? 'bg-rose-400' : pct >= 80 ? 'bg-amber-400' : 'bg-emerald-400';
                                return (
                                    <div className="mt-3 pt-2.5 border-t border-white/10">
                                        <div className="flex items-center justify-between text-[11px] font-semibold text-indigo-100/90 mb-1 tabular-nums">
                                            <span>
                                                {t('splitPlanner.budgetProgress', {
                                                    spent: spent.toLocaleString(),
                                                    budget: budget.toLocaleString(),
                                                    currency: activeTrip.baseCurrency || 'TWD',
                                                    pct,
                                                })}
                                            </span>
                                            <span className={remaining < 0 ? 'text-rose-300 font-bold' : 'text-emerald-300'}>
                                                {remaining < 0
                                                    ? t('splitPlanner.budgetOver', { amount: Math.abs(remaining).toLocaleString() })
                                                    : t('splitPlanner.budgetRemaining', { amount: remaining.toLocaleString() })}
                                            </span>
                                        </div>
                                        <div className="h-1.5 w-full rounded-full bg-white/15 overflow-hidden">
                                            <div
                                                className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                                                style={{ width: `${pct}%` }}
                                            />
                                        </div>
                                    </div>
                                );
                            })()}
                        </div>
                    </div>

                        {/* 非同步旅伴共筆面板（筆記 / 連結 / 投票 / What's Next） */}
                        {showCollabPanel && !isSharedView && (
                            <Suspense fallback={<div className="h-32 rounded-2xl bg-slate-100 dark:bg-slate-800/70 animate-pulse" />}>
                                <CollabPanel tripId={activeTrip.id} onManualSync={handleSyncCollab} />
                            </Suspense>
                        )}

                        {/* 多人分組視角篩選列（僅於旅程已設定成員或標記成員標籤時自動顯示，單人行程零干擾） */}
                        {availableMembers.length > 0 && (
                            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0 sm:flex-wrap bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-700/80 rounded-xl px-3 py-2 shadow-2xs">
                                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 dark:text-slate-400 shrink-0 mr-1">
                                    <Users className="w-3.5 h-3.5 text-indigo-500" />
                                    <span>檢視視角</span>
                                </span>
                                <button
                                    type="button"
                                    onClick={() => setActiveMemberFilter(ALL_MEMBERS_VALUE)}
                                    className={`px-2.5 py-1 rounded-lg text-xs font-bold transition shrink-0 ${
                                        activeMemberFilter === ALL_MEMBERS_VALUE
                                            ? 'bg-indigo-600 text-white shadow-xs'
                                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-indigo-50 dark:hover:bg-indigo-900/40'
                                    }`}
                                >
                                    全體
                                </button>
                                {availableMembers.map((member) => (
                                    <button
                                        key={member}
                                        type="button"
                                        onClick={() => setActiveMemberFilter(member)}
                                        className={`px-2.5 py-1 rounded-lg text-xs font-bold transition shrink-0 ${
                                            activeMemberFilter === member
                                                ? 'bg-indigo-600 text-white shadow-xs'
                                                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-indigo-50 dark:hover:bg-indigo-900/40'
                                        }`}
                                    >
                                        {member}
                                    </button>
                                ))}
                                {!isSharedView && (
                                    <button
                                        type="button"
                                        onClick={() => setIsMembersModalOpen(true)}
                                        className="ml-auto px-2 py-1 rounded-lg text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-900/40 transition shrink-0"
                                        title={t('tripMembers.openBtnHint')}
                                    >
                                        + {t('tripMembers.manageBtn')}
                                    </button>
                                )}
                            </div>
                        )}

                        {/* SubTab 核心內容區 */}
                        {currentSubTab === 'daily' && (
                            <DayPlanTimeline 
                                onSelectDayPlaces={setSelectedPlaces} 
                                onRouteCalculated={setRouteGeometry} 
                                unifiedReservations={unifiedReservations}
                                availableMembers={availableMembers}
                                externalEditPlaceId={externalEditPlaceId}
                                onExternalEditPlaceHandled={() => setExternalEditPlaceId(null)}
                            />
                        )}

                        {currentSubTab === 'timeline' && (
                            <div className="space-y-4">
                                <div className="p-3 bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-100 dark:border-indigo-900/60 rounded-xl text-xs text-indigo-800 dark:text-indigo-200 flex flex-wrap items-center justify-between gap-2">
                                    <span>
                                        💡 {showAllTripsInTimeline
                                            ? t('splitPlanner.showingAllTrips', { count: filteredItinerary.length })
                                            : t('splitPlanner.showingCurrentTripOnly', { title: activeTrip?.title || t('splitPlanner.currentTripFallback') })}
                                    </span>
                                    <div className="flex items-center gap-3 shrink-0 ml-auto">
                                        {filteredItinerary.length > activeTripItinerary.length || showAllTripsInTimeline ? (
                                            <button
                                                type="button"
                                                onClick={() => setShowAllTripsInTimeline((v) => !v)}
                                                className="font-bold text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-300 hover:underline"
                                            >
                                                {showAllTripsInTimeline
                                                    ? t('splitPlanner.onlyCurrentTripBtn')
                                                    : t('splitPlanner.viewAllTripsBtn', { count: filteredItinerary.length })}
                                            </button>
                                        ) : null}
                                        <button
                                            type="button"
                                            onClick={loadAllTripPlaces}
                                            className="font-bold text-indigo-600 dark:text-indigo-300 hover:underline"
                                        >
                                            {t('splitPlanner.resetMapBounds')}
                                        </button>
                                    </div>
                                </div>
                                <Suspense fallback={<div className="space-y-3"><div className="h-24 rounded-2xl bg-slate-100 dark:bg-slate-800/70 animate-pulse" /><div className="h-40 rounded-2xl bg-slate-100 dark:bg-slate-800/70 animate-pulse" /></div>}>
                                    <TripTimeline
                                        trips={activeTripItinerary}
                                        tripLabels={tripLabels}
                                        onUpdateLabel={(id, val) => setTripLabels(p => ({ ...p, [id]: val }))}
                                        overrideState={tripOverrides}
                                        onRemoveSegment={removeSegment}
                                        onRestoreSegment={restoreSegment}
                                        onMoveSegmentToTrip={moveSegmentToTrip}
                                        onClearAllOverrides={clearAllOverrides}
                                        onSelectHotelForMap={handleSelectHotelForTimeline}
                                        onSelectTripForMap={handleSelectTripForTimelineMap}
                                        placesByDateMap={placesByDateMap}
                                        onJumpToDay={handleJumpToDayFromTimeline}
                                        onSelectDayPlacesForMap={handleSelectDayPlacesForMap}
                                        onGoToReservations={() => setActiveTab('reservations')}
                                        showLocalSearch={true}
                                        scopedToActiveTrip={!showAllTripsInTimeline}
                                    />
                                </Suspense>
                            </div>
                        )}

                        {currentSubTab === 'reservations' && (
                            <Suspense fallback={<div className="space-y-3"><div className="h-28 rounded-2xl bg-slate-100 dark:bg-slate-800/70 animate-pulse" /><div className="h-28 rounded-2xl bg-slate-100 dark:bg-slate-800/70 animate-pulse" /></div>}>
                                <ReservationManager unifiedReservations={unifiedReservations} />
                            </Suspense>
                        )}
                    </div>

                {/* ── Right Column: Interactive Map Viewport (Lazy-Once + Visibility 防手機 WebGL 0x0 白屏) ── */}
                <div
                    className={`min-w-0 w-full ${!showMap ? 'lg:hidden' : (showPlanner ? 'lg:col-span-5 xl:col-span-6 lg:sticky lg:top-20' : 'lg:col-span-12 lg:sticky lg:top-20')} ${
                        mobileActiveView !== 'map'
                            ? 'invisible pointer-events-none h-0 overflow-hidden lg:visible lg:pointer-events-auto lg:h-auto lg:overflow-visible'
                            : 'block'
                    }`}
                >
                    <div className="bg-white rounded-none lg:rounded-2xl border-0 lg:border border-gray-200 shadow-none lg:shadow-sm overflow-hidden flex flex-col h-[calc(100dvh-7rem-env(safe-area-inset-bottom,0px))] lg:h-[calc(100vh-6rem)]">
                        <div className="hidden lg:flex p-2.5 sm:p-3 border-b border-gray-100 items-center justify-between gap-2 bg-slate-50/70 text-xs font-bold text-slate-700 shrink-0">
                            <span className="flex items-center gap-1.5 min-w-0">
                                <MapPin className="w-4 h-4 text-indigo-600 shrink-0" />
                                <span className="truncate">互動地圖視窗</span>
                            </span>
                            <div className="flex items-center gap-1.5 shrink-0">
                                {savedTours.length > 0 && (
                                    <select
                                        value=""
                                        onChange={(e) => {
                                            const found = savedTours.find((t) => t.id === e.target.value);
                                            if (found) setGpxTrack(found);
                                        }}
                                        className="px-2 py-0.5 rounded bg-white border border-slate-200 text-[11px] font-bold text-slate-700 max-w-[110px]"
                                        title="載入已收藏的戶外軌跡"
                                    >
                                        <option value="">軌跡庫 ({savedTours.length})</option>
                                        {savedTours.map((tour) => (
                                            <option key={tour.id} value={tour.id}>
                                                {tour.name} ({tour.totalDistanceKm}km)
                                            </option>
                                        ))}
                                    </select>
                                )}
                                <label
                                    className="px-2 py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-[11px] font-bold cursor-pointer flex items-center gap-1 transition"
                                    title="載入 GPX 戶外軌跡並檢視海拔高度剖面圖"
                                >
                                    <Mountain className="w-3 h-3" />
                                    <span>GPX</span>
                                    <input type="file" accept=".gpx" className="hidden" onChange={handleUploadGpxTrack} />
                                </label>
                                <button
                                    onClick={() => setViewMode(viewMode === 'map-only' ? 'split' : 'map-only')}
                                    className="hidden lg:inline-flex p-1 rounded hover:bg-slate-200 text-slate-500 transition"
                                    title={viewMode === 'map-only' ? '恢復雙欄' : '全螢幕地圖'}
                                >
                                    {viewMode === 'map-only' ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                                </button>
                            </div>
                        </div>
                        <div className="flex-1 w-full relative min-h-0 h-full">
                            {hasMountedMap && (
                                <Suspense fallback={<div className="w-full h-full bg-slate-100 dark:bg-slate-800/70 animate-pulse flex items-center justify-center text-xs font-semibold text-slate-400">Map loading...</div>}>
                                    <MapLibreView
                                        places={selectedPlaces}
                                        activePlaceId={focusedMapPlaceId}
                                        isVisible={isDesktopLg || mobileActiveView === 'map'}
                                        onPlaceClick={(pl) => setFocusedMapPlaceId(pl?.id || null)}
                                        onMissingPlaceClick={(mp) => {
                                            if (mp?.id) {
                                                setFocusedMapPlaceId(mp.id);
                                                setMobilePlannerPane('planner');
                                                setExternalEditPlaceId(mp.id);
                                            }
                                        }}
                                        routeGeometry={routeGeometry}
                                        gpxTrackPoints={gpxTrack?.points || null}
                                        isFullTripMode={isFullTripMode}
                                        onToggleFullTrip={handleToggleFullTrip}
                                        onAddPoiToDay={handleAddPoiToDay}
                                        targetDayLabel={`Day ${currentSelectedDayIndex + 1}`}
                                    />
                                </Suspense>
                            )}
                            {/* 手機地圖模式底部可滑動景點預覽條（Horizontal Peek Cards） */}
                            {mobileActiveView === 'map' && selectedPlaces.length > 0 && (
                                <div className="lg:hidden absolute bottom-2 left-2 right-2 z-20 flex gap-2 overflow-x-auto snap-x snap-mandatory pb-1">
                                    {selectedPlaces.map((pl, idx) => {
                                        const isFocused = focusedMapPlaceId === pl.id;
                                        const navUrl = getPlaceDirectionsUrl(pl) || getGoogleMapsPlaceUrl(pl);
                                        return (
                                            <div
                                                key={pl.id || idx}
                                                onClick={() => setFocusedMapPlaceId(pl.id)}
                                                className={`snap-center shrink-0 w-56 rounded-xl p-2.5 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shadow-lg border cursor-pointer transition ${
                                                    isFocused ? 'border-indigo-500 ring-2 ring-indigo-300' : 'border-slate-200 dark:border-slate-700'
                                                }`}
                                            >
                                                <div className="flex items-center justify-between gap-1.5">
                                                    <div className="flex items-center gap-1.5 min-w-0">
                                                        <span className="w-5 h-5 rounded-full bg-indigo-600 text-white text-[10px] font-black flex items-center justify-center shrink-0">
                                                            {idx + 1}
                                                        </span>
                                                        <span className="text-xs font-extrabold text-slate-800 dark:text-slate-100 truncate">{pl.name}</span>
                                                    </div>
                                                    <div className="flex items-center gap-1 shrink-0">
                                                        {!isSharedView && pl.id && (
                                                            <button
                                                                type="button"
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    setMobilePlannerPane('planner');
                                                                    setExternalEditPlaceId(pl.id);
                                                                }}
                                                                className="min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700"
                                                                title={t('editPlace.title', '編輯')}
                                                            >
                                                                <Edit2 className="w-3.5 h-3.5" />
                                                            </button>
                                                        )}
                                                        {navUrl && (
                                                            <a
                                                                href={navUrl}
                                                                target="_blank"
                                                                rel="noopener noreferrer"
                                                                onClick={(e) => e.stopPropagation()}
                                                                className="min-h-[34px] px-2.5 rounded-lg bg-indigo-600 text-white text-[11px] font-bold flex items-center gap-1 shrink-0"
                                                            >
                                                                <Navigation className="w-3 h-3" />
                                                                <span>導航</span>
                                                            </a>
                                                        )}
                                                    </div>
                                                </div>
                                                <div className="text-[10px] text-slate-500 truncate mt-1">
                                                    {pl.time ? `${pl.time} · ` : ''}{pl.address || '點擊地圖查看位置'}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                        {gpxTrack && (
                            <div className="p-2.5 bg-slate-50 border-t border-slate-200 shrink-0">
                                <Suspense fallback={<div className="h-28 rounded-xl bg-slate-200/70 animate-pulse" />}>
                                    <ElevationProfileChart
                                        plannedTrack={gpxTrack}
                                        onClearPlanned={() => setGpxTrack(null)}
                                        onSaveTour={handleSaveTourToCollection}
                                        onAddCorridorPoi={handleAddPoiToDay}
                                    />
                                </Suspense>
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* 手機版旅程更多動作底部 Action Sheet（取代橫幅 6 顆擁擠圖示，防誤刪） */}
            {isMobileActionsOpen && !isSharedView && (
                <div
                    className="sm:hidden fixed inset-0 z-[80] bg-black/45 backdrop-blur-xs flex items-end overscroll-contain"
                    onClick={() => setIsMobileActionsOpen(false)}
                >
                    <div
                        {...mobileActionsDialogProps}
                        aria-label={activeTrip.title}
                        className="w-full bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-700 rounded-t-2xl p-4 space-y-2 shadow-2xl animate-in slide-in-from-bottom-4 duration-150"
                        style={{ paddingBottom: 'calc(1rem + env(safe-area-inset-bottom, 0px))' }}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-600 mx-auto mb-1" />
                        <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
                            <span className="text-sm font-extrabold text-slate-800 dark:text-slate-100 truncate">{activeTrip.title}</span>
                            <button type="button" onClick={() => setIsMobileActionsOpen(false)} aria-label={t('common.close', '關閉')} className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition">
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            <button
                                type="button"
                                onClick={() => { setIsMobileActionsOpen(false); setShowCollabPanel((v) => !v); }}
                                className="min-h-[46px] flex items-center gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-800 dark:text-slate-100"
                            >
                                <MessageSquare className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                                <span>{t('splitPlanner.collabBtn')}</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => { setIsMobileActionsOpen(false); setShowHealthCheck(true); }}
                                className="min-h-[46px] flex items-center gap-2 p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 text-xs font-bold text-emerald-800 dark:text-emerald-200"
                            >
                                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                                <span>{t('healthCheck.openBtn')}</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => { setIsMobileActionsOpen(false); handleOpenEditTrip(); }}
                                className="min-h-[46px] flex items-center gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-800 dark:text-slate-100"
                            >
                                <Edit2 className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                                <span>{t('splitPlanner.editTripBtn')}</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => { setIsMobileActionsOpen(false); toggleArchiveTrip(activeTrip.id); }}
                                className="min-h-[46px] flex items-center gap-2 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/50 text-xs font-bold text-amber-800 dark:text-amber-200"
                            >
                                {isTripArchivedOrEnded(activeTrip) ? <ArchiveRestore className="w-4 h-4" /> : <Archive className="w-4 h-4" />}
                                <span>{isTripArchivedOrEnded(activeTrip) ? t('splitPlanner.unarchiveBtn') : t('splitPlanner.archiveBtn')}</span>
                            </button>
                        </div>
                        <button
                            type="button"
                            onClick={() => { setIsMobileActionsOpen(false); handleDeleteCurrentTrip(); }}
                            className="w-full min-h-[46px] flex items-center justify-center gap-2 p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-200 border border-rose-200 dark:border-rose-800 text-xs font-bold"
                        >
                            <Trash2 className="w-4 h-4" />
                            <span>{t('splitPlanner.deleteTripHint')}</span>
                        </button>
                    </div>
                </div>
            )}

            {/* F6：本地 0 成本行程健檢 Modal */}
            {showHealthCheck && activeTrip && (
                <Suspense fallback={null}>
                    <TripHealthCheckModal
                        isOpen={showHealthCheck}
                        onClose={() => setShowHealthCheck(false)}
                        trip={activeTrip}
                        dayPlans={dayPlans}
                        hotels={rawHotels}
                        reservations={unifiedReservations}
                        onJumpToFix={(target) => {
                            if (target?.tab) setActiveTab(target.tab);
                            if (typeof target?.dayIndex === 'number' && activeTrip?.id) {
                                setSelectedDayByTrip((prev) => ({ ...prev, [activeTrip.id]: target.dayIndex }));
                            }
                            if (target?.placeId) {
                                setMobilePlannerPane('planner');
                                setFocusedMapPlaceId(target.placeId);
                                setExternalEditPlaceId(target.placeId);
                            } else if (target?.tab === 'planner' || typeof target?.dayIndex === 'number') {
                                setMobilePlannerPane('planner');
                            }
                        }}
                    />
                </Suspense>
            )}

            {/* 編輯旅程 Modal */}
            {isEditTripModalOpen && (
                <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[80] flex items-center justify-center p-4" onClick={() => setIsEditTripModalOpen(false)}>
                    <div
                        {...editTripDialogProps}
                        aria-label="編輯旅程資訊"
                        onClick={(e) => e.stopPropagation()}
                        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl max-w-md w-full p-6 shadow-2xl text-slate-800 dark:text-slate-100 animate-in fade-in zoom-in-95 duration-150"
                    >
                        <div className="flex items-center justify-between mb-4 border-b border-gray-100 dark:border-slate-800 pb-3">
                            <h3 className="font-bold text-base flex items-center gap-2">
                                <Edit2 className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                                <span>編輯旅程資訊</span>
                            </h3>
                            <button 
                                type="button"
                                aria-label={t('common.close', '關閉')}
                                onClick={() => setIsEditTripModalOpen(false)} 
                                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        </div>

                        <form onSubmit={handleSaveTrip} className="space-y-3.5">
                            <div>
                                <label className="block text-xs font-bold text-slate-700 mb-1">旅程名稱</label>
                                <input
                                    type="text"
                                    value={editTripForm.title}
                                    onChange={(e) => setEditTripForm(p => ({ ...p, title: e.target.value }))}
                                    className="w-full border border-gray-300 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-indigo-500"
                                    required
                                />
                            </div>

                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs font-bold text-slate-700 mb-1">開始日期</label>
                                    <input
                                        type="date"
                                        value={editTripForm.startDate}
                                        onChange={(e) => setEditTripForm(p => ({ ...p, startDate: e.target.value }))}
                                        className="w-full border border-gray-300 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-indigo-500"
                                        required
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-slate-700 mb-1">結束日期</label>
                                    <input
                                        type="date"
                                        value={editTripForm.endDate}
                                        onChange={(e) => setEditTripForm(p => ({ ...p, endDate: e.target.value }))}
                                        className="w-full border border-gray-300 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-indigo-500"
                                        required
                                    />
                                </div>
                            </div>

                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs font-bold text-slate-700 mb-1">基準幣別</label>
                                    <select
                                        value={editTripForm.baseCurrency}
                                        onChange={(e) => setEditTripForm(p => ({ ...p, baseCurrency: e.target.value }))}
                                        className="w-full border border-gray-300 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-indigo-500 bg-white"
                                    >
                                        <option value="TWD">TWD 新台幣</option>
                                        <option value="JPY">JPY 日圓</option>
                                        <option value="USD">USD 美元</option>
                                        <option value="EUR">EUR 歐元</option>
                                        <option value="KRW">KRW 韓圓</option>
                                        <option value="THB">THB 泰銖</option>
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-slate-700 mb-1">旅程狀態</label>
                                    <select
                                        value={editTripForm.status}
                                        onChange={(e) => setEditTripForm(p => ({ ...p, status: e.target.value }))}
                                        className="w-full border border-gray-300 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-indigo-500 bg-white"
                                    >
                                        <option value="planning">規劃中 (依行程日期自動運作)</option>
                                        <option value="ongoing">進行中 (手動指定)</option>
                                        <option value="completed">已結束 (Completed)</option>
                                        <option value="archived">已封存 (Archived)</option>
                                    </select>
                                </div>
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-slate-700 mb-1">預算金額</label>
                                <input
                                    type="number"
                                    min="0"
                                    value={editTripForm.budget}
                                    onChange={(e) => setEditTripForm(p => ({ ...p, budget: e.target.value }))}
                                    className="w-full border border-gray-300 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-indigo-500"
                                />
                            </div>

                            <div>
                                <div className="flex items-center justify-between mb-1.5">
                                    <label className="block text-xs font-bold text-slate-700">
                                        👥 {t('tripMembers.title')}
                                    </label>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setIsEditTripModalOpen(false);
                                            setIsMembersModalOpen(true);
                                        }}
                                        className="text-xs font-bold text-indigo-600 hover:text-indigo-800 transition"
                                    >
                                        {t('tripMembers.manageBtn')} →
                                    </button>
                                </div>
                                <div className="flex flex-wrap gap-1.5 p-2.5 rounded-xl bg-slate-50 border border-slate-200 min-h-[40px]">
                                    {availableMembers.length > 0 ? (
                                        availableMembers.map((m) => (
                                            <span key={m} className="px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-semibold">
                                                {m}
                                            </span>
                                        ))
                                    ) : (
                                        <span className="text-xs text-slate-400">{t('tripMembers.emptyRoster')}</span>
                                    )}
                                </div>
                            </div>

                            <div className="flex items-center justify-end gap-2 pt-3 border-t border-gray-100">
                                <button
                                    type="button"
                                    onClick={() => setIsEditTripModalOpen(false)}
                                    className="px-4 py-2 text-xs font-bold text-slate-500 hover:bg-slate-100 rounded-xl transition"
                                >
                                    取消
                                </button>
                                <button
                                    type="submit"
                                    className="px-5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-xl shadow-sm transition"
                                >
                                    儲存修改
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
            {isMembersModalOpen && activeTrip && (
                <Suspense fallback={null}>
                    <TripMembersModal
                        isOpen={isMembersModalOpen}
                        onClose={() => setIsMembersModalOpen(false)}
                        activeTrip={activeTrip}
                        updateTrip={updateTrip}
                        refreshTrips={refreshTrips}
                        activeMemberFilter={activeMemberFilter}
                        setActiveMemberFilter={setActiveMemberFilter}
                        tickets={tripScopedTickets}
                        activities={tripScopedActivities}
                        dataSetters={{ setTickets, setHotels, setActivities }}
                    />
                </Suspense>
            )}
            {ConfirmDialogElement}
        </div>
    );
}
