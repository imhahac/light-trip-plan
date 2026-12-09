import React, { useState, useEffect, useCallback, useMemo, lazy, Suspense } from 'react';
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
    ShieldCheck
} from 'lucide-react';
import { toast } from 'sonner';
import { useTrek } from '../../contexts/TrekContext';
import { getTripStatus, isTripArchivedOrEnded } from '../../services/trips/tripStatusService';
import DayPlanTimeline from './DayPlanTimeline';
const MapLibreView = lazy(() => import('./MapLibreView'));
const ElevationProfileChart = lazy(() => import('./ElevationProfileChart'));
const CollabPanel = lazy(() => import('./CollabPanel'));
import { parseGpxTrack } from '../../services/import/geoImportService';
import { createStableId } from '../../utils/id';
const ReservationManager = lazy(() => import('./ReservationManager'));
const TripTimeline = lazy(() => import('../TripTimeline'));
const TripHealthCheckModal = lazy(() => import('./TripHealthCheckModal'));
const TripMembersModal = lazy(() => import('./TripMembersModal'));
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
import { placeItemRepo, collabItemRepo, savedTourRepo } from '../../services/db';
import { pushToIngestApi, pullFromIngestApi } from '../../services/api/ingestApiService';
import { resolveSyncAuthContext } from '../../services/auth/teamAuthService';
import { STORAGE_KEYS } from '../../constants/storageKeys';
import { useLocalStorage } from '../../hooks/useLocalStorage';
import { formatDateRangeWithWeekday, getTripCountdown } from '../../utils/dateHelpers';
import { parseIsoDateUtc, formatIsoDateUtc } from '../../hooks/useTripSchedule';
import {
    ALL_MEMBERS_VALUE,
    collectAvailableMembers,
    filterItemsByMember,
    matchesMemberPerspective,
} from '../../utils/memberFilter';
import { useI18n } from '../../i18n';

export default function SplitPlannerView({ defaultSubTab = 'daily' }) {
    const { t, lang } = useI18n();
    const { 
        activeTrip, reservations, expenses = [], dayPlans, viewMode, setViewMode, updateTrip, deleteTrip, toggleArchiveTrip, trips,
        isSharedView, sharedTripData, importSharedTripToLocal, exitSharedView, isLoading, refreshTrips
    } = useTrek();
    const { activeTab, setActiveTab, activeMemberFilter, setActiveMemberFilter } = useUIContext();

    // 智能雙欄的子視圖由 activeTab 同步驅動：'daily' | 'timeline' | 'reservations'
    const currentSubTab = useMemo(() => {
        if (activeTab === 'timeline') return 'timeline';
        if (activeTab === 'reservations') return 'reservations';
        if (activeTab === 'planner') return 'daily';
        return defaultSubTab;
    }, [activeTab, defaultSubTab]);
    const [mobileActiveView, setMobileActiveView] = useLocalStorage(STORAGE_KEYS.SPLIT_MOBILE_VIEW, 'planner'); // 'planner' | 'map'
    const [selectedDayByTrip, setSelectedDayByTrip] = useLocalStorage(STORAGE_KEYS.PLANNER_SELECTED_DAY_BY_TRIP, {});
    const [selectedPlaces, setSelectedPlaces] = useState([]);
    const [allTripPlaces, setAllTripPlaces] = useState([]);
    const [routeGeometry, setRouteGeometry] = useState(null);
    const [isFullTripMode, setIsFullTripMode] = useState(false);
    const [gpxTrack, setGpxTrack] = useState(null);
    const [savedTours, setSavedTours] = useState([]);
    const [showCollabPanel, setShowCollabPanel] = useState(false);
    const [showHealthCheck, setShowHealthCheck] = useState(false);
    const [showAllTripsInTimeline, setShowAllTripsInTimeline] = useState(false);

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
        if (confirm(`確定要刪除旅程「${activeTrip.title}」及其所有預訂與日程嗎？此操作無法復原。`)) {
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
        setIsFullTripMode((prev) => {
            const next = !prev;
            if (next) loadAllTripPlaces();
            return next;
        });
    }, [loadAllTripPlaces]);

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
            const remoteItems = pullRes?.data?.collabItems || [];
            for (const item of remoteItems) {
                if (item?.id && (!item.tripId || item.tripId === activeTrip.id)) {
                    await collabItemRepo.save({ ...item, tripId: activeTrip.id });
                }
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
        if (currentSubTab === 'timeline') {
            loadAllTripPlaces();
        }
    }, [currentSubTab, loadAllTripPlaces]);

    // 收集當前旅程可用成員清單（trip.members + 景點 / 機票 / 活動 / 預訂標籤），切換旅程時自動重置無效視角
    const availableMembers = useMemo(
        () => collectAvailableMembers({
            trip: activeTrip,
            places: allTripPlaces,
            tickets,
            activities,
            reservations,
        }),
        [activeTrip, allTripPlaces, tickets, activities, reservations]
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

            if (hotel && Number.isFinite(Number(hotel.lat)) && Number.isFinite(Number(hotel.lng))) {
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
                if (
                    h &&
                    !seenIds.has(h.id) &&
                    Number.isFinite(Number(h.lat)) &&
                    Number.isFinite(Number(h.lng))
                ) {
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
                                if (
                                    p &&
                                    !seenIds.has(p.id) &&
                                    Number.isFinite(Number(p.lat)) &&
                                    Number.isFinite(Number(p.lng))
                                ) {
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
            const valid = (dayPlaces || []).filter(
                (p) => Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng))
            );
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
                <div className="w-9 h-9 border-3 border-indigo-600 border-t-transparent rounded-full animate-spin mb-4" />
                <p className="text-sm font-semibold text-slate-600">{t('planner.loadingTitle')}</p>
                <p className="text-xs text-slate-400 mt-1">{t('planner.loadingSubtitle')}</p>
            </div>
        );
    }

    if (!activeTrip) {
        return (
            <div className="p-12 text-center text-slate-500">
                <Calendar className="w-12 h-12 mx-auto mb-3 text-slate-300" />
                <p className="text-base font-semibold">{t('planner.noTripTitle')}</p>
                <p className="text-xs text-slate-400 mt-1">{t('planner.noTripSubtitle')}</p>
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
                    <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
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

            {/* Mobile View Toggle Bar (僅在手機螢幕顯示) */}
            <div className="lg:hidden flex mb-4 bg-slate-200/80 p-1 rounded-xl text-xs font-bold text-slate-600">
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
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                {/* ── Left Column: Master Timeline / Planner (佔 7 欄或 12 欄) ── */}
                {showPlanner && (
                    <div className={`space-y-4 min-w-0 w-full ${showMap ? 'lg:col-span-7 xl:col-span-6' : 'lg:col-span-12'} ${mobileActiveView !== 'planner' ? 'hidden lg:block' : 'block'}`}>
                        {/* Trip Summary Card */}
                        <div className="bg-gradient-to-r from-indigo-900 via-slate-900 to-slate-950 rounded-2xl p-5 text-white shadow-md relative overflow-hidden">
                            <div className="relative z-10">
                                <div className="flex items-center justify-between gap-3 mb-1">
                                    <h2 className="text-xl font-black tracking-wide truncate">{activeTrip.title}</h2>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                        {!isSharedView && (
                                            <button
                                                type="button"
                                                onClick={() => setShowCollabPanel((v) => !v)}
                                                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition flex items-center gap-1 border ${
                                                    showCollabPanel
                                                        ? 'bg-emerald-500 text-white border-emerald-400'
                                                        : 'bg-white/10 hover:bg-white/20 text-white border-white/20'
                                                }`}
                                                title={t('splitPlanner.collabHint')}
                                            >
                                                <MessageSquare className="w-3.5 h-3.5" />
                                                <span className="hidden sm:inline">{t('splitPlanner.collabBtn')}</span>
                                            </button>
                                        )}
                                        <ShareButton variant="header" />
                                        {isSharedView ? (
                                            <button
                                                onClick={importSharedTripToLocal}
                                                className="px-2.5 py-1 rounded-lg bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-bold transition flex items-center gap-1 shadow-xs"
                                                title={t('splitPlanner.importCopyHint')}
                                            >
                                                <Download className="w-3.5 h-3.5" />
                                                <span className="hidden sm:inline">{t('splitPlanner.importCopyBtn')}</span>
                                            </button>
                                        ) : (
                                            <>
                                                <button
                                                    type="button"
                                                    onClick={() => setIsMembersModalOpen(true)}
                                                    className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-bold transition flex items-center gap-1 border border-white/20"
                                                    title={t('tripMembers.openBtnHint')}
                                                >
                                                    <Users className="w-3.5 h-3.5 text-indigo-300" />
                                                    <span className="hidden sm:inline">{t('tripMembers.openBtn')}</span>
                                                    {availableMembers.length > 0 && (
                                                        <span className="text-[10px] px-1 rounded bg-white/20 text-white">
                                                            {availableMembers.length}
                                                        </span>
                                                    )}
                                                </button>
                                                <button
                                                    onClick={handleOpenEditTrip}
                                                    className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-bold transition flex items-center gap-1 border border-white/20"
                                                    title={t('splitPlanner.editTripHint')}
                                                >
                                                    <Edit2 className="w-3.5 h-3.5" />
                                                    <span className="hidden sm:inline">{t('splitPlanner.editTripBtn')}</span>
                                                </button>
                                                <button
                                                    onClick={() => toggleArchiveTrip(activeTrip.id)}
                                                    className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-bold transition flex items-center gap-1 border border-white/20"
                                                    title={isTripArchivedOrEnded(activeTrip) ? t('splitPlanner.unarchiveHint') : t('splitPlanner.archiveHint')}
                                                >
                                                    {isTripArchivedOrEnded(activeTrip) ? (
                                                        <>
                                                            <ArchiveRestore className="w-3.5 h-3.5 text-emerald-300" />
                                                            <span className="hidden sm:inline">{t('splitPlanner.unarchiveBtn')}</span>
                                                        </>
                                                    ) : (
                                                        <>
                                                            <Archive className="w-3.5 h-3.5 text-amber-300" />
                                                            <span className="hidden sm:inline">{t('splitPlanner.archiveBtn')}</span>
                                                        </>
                                                    )}
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => setShowHealthCheck(true)}
                                                    className="px-2 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-200 hover:text-white text-[11px] font-bold transition border border-emerald-400/30 flex items-center gap-1"
                                                    title={t('healthCheck.openBtnHint')}
                                                >
                                                    <ShieldCheck className="w-3.5 h-3.5" />
                                                    <span className="hidden sm:inline">{t('healthCheck.openBtn')}</span>
                                                </button>
                                                <button
                                                    onClick={handleDeleteCurrentTrip}
                                                    className="p-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/40 text-rose-200 hover:text-white text-xs font-bold transition border border-rose-500/30"
                                                    title={t('splitPlanner.deleteTripHint')}
                                                >
                                                    <Trash2 className="w-3.5 h-3.5" />
                                                </button>
                                            </>
                                        )}
                                        {(() => {
                                            const st = getTripStatus(activeTrip);
                                            if (st === 'ongoing') {
                                                return (
                                                    <span className="text-xs px-2.5 py-1 rounded-full bg-emerald-500/30 text-emerald-200 font-bold border border-emerald-400/40">
                                                        {t('splitPlanner.statusOngoing')}
                                                    </span>
                                                );
                                            }
                                            if (st === 'completed') {
                                                return (
                                                    <span className="text-xs px-2.5 py-1 rounded-full bg-slate-700/80 text-slate-300 font-bold border border-slate-600">
                                                        {t('splitPlanner.statusCompleted')}
                                                    </span>
                                                );
                                            }
                                            if (st === 'archived') {
                                                return (
                                                    <span className="text-xs px-2.5 py-1 rounded-full bg-amber-500/30 text-amber-200 font-bold border border-amber-400/40">
                                                        {t('splitPlanner.statusArchived')}
                                                    </span>
                                                );
                                            }
                                            return (
                                                <span className="text-xs px-2.5 py-1 rounded-full bg-indigo-500/30 text-indigo-200 font-bold border border-indigo-400/30">
                                                    {t('splitPlanner.statusPlanning')}
                                                </span>
                                            );
                                        })()}
                                    </div>
                                </div>
                                <div className="flex flex-wrap items-center gap-3 text-xs text-indigo-200 font-medium mt-2">
                                    <span className="flex items-center gap-1.5">
                                        <Calendar className="w-3.5 h-3.5 text-indigo-300 shrink-0" />
                                        <span>{formatDateRangeWithWeekday(activeTrip.startDate, activeTrip.endDate, lang)}</span>
                                    </span>
                                    {(() => {
                                        const cd = getTripCountdown(activeTrip.startDate, activeTrip.endDate, lang);
                                        if (!cd) return null;
                                        return (
                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/10 border border-white/15 text-[11px] font-bold text-indigo-100">
                                                <span>{cd.durationLabel}</span>
                                                <span className="opacity-50">·</span>
                                                <span className={cd.status === 'ongoing' ? 'text-emerald-300' : 'text-amber-200'}>
                                                    {cd.countdownLabel}
                                                </span>
                                            </span>
                                        );
                                    })()}
                                    <span className="flex items-center gap-1">
                                        <Ticket className="w-3.5 h-3.5 text-emerald-300" />
                                        {t('splitPlanner.bookingCount', { count: unifiedReservations.length })}
                                    </span>
                                </div>
                                {/* 預算水位進度條（僅於有設定預算時顯示） */}
                                {Number(activeTrip.budget) > 0 && (() => {
                                    const budget = Number(activeTrip.budget);
                                    const resTotal = (unifiedReservations || []).reduce((sum, r) => sum + (Number(r.priceTWD ?? r.baseAmount ?? 0) || 0), 0);
                                    const expTotal = (expenses || []).reduce((sum, e) => sum + (Number(e.baseAmount ?? e.amountTWD ?? e.amount ?? 0) || 0), 0);
                                    const spent = Math.round(resTotal + expTotal);
                                    const pct = Math.min(100, Math.round((spent / budget) * 100));
                                    const remaining = budget - spent;
                                    const barColor = pct >= 100 ? 'bg-rose-400' : pct >= 80 ? 'bg-amber-400' : 'bg-emerald-400';
                                    return (
                                        <div className="mt-3 pt-2.5 border-t border-white/10">
                                            <div className="flex items-center justify-between text-[11px] font-semibold text-indigo-100/90 mb-1">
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
                )}

                {/* ── Right Column: Interactive Map Viewport (佔 5 欄或 12 欄) ── */}
                {showMap && (
                    <div className={`sticky top-20 min-w-0 w-full ${showPlanner ? 'lg:col-span-5 xl:col-span-6' : 'lg:col-span-12'} ${mobileActiveView !== 'map' ? 'hidden lg:block' : 'block'}`}>
                        <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden flex flex-col h-[calc(100vh-6rem)]">
                            <div className="p-3 border-b border-gray-100 flex items-center justify-between bg-slate-50/70 text-xs font-bold text-slate-700">
                                <span className="flex items-center gap-1.5">
                                    <MapPin className="w-4 h-4 text-indigo-600" />
                                    <span>互動地圖視窗 (向量圖資 & 路線導航)</span>
                                </span>
                                <div className="flex items-center gap-1.5">
                                    {savedTours.length > 0 && (
                                        <select
                                            value=""
                                            onChange={(e) => {
                                                const found = savedTours.find((t) => t.id === e.target.value);
                                                if (found) setGpxTrack(found);
                                            }}
                                            className="px-2 py-0.5 rounded bg-white border border-slate-200 text-[11px] font-bold text-slate-700 max-w-[120px]"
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
                                        <span>GPX 剖面</span>
                                        <input type="file" accept=".gpx" className="hidden" onChange={handleUploadGpxTrack} />
                                    </label>
                                    <button
                                        onClick={() => setViewMode(viewMode === 'map-only' ? 'split' : 'map-only')}
                                        className="p-1 rounded hover:bg-slate-200 text-slate-500 transition"
                                        title={viewMode === 'map-only' ? '恢復雙欄' : '全螢幕地圖'}
                                    >
                                        {viewMode === 'map-only' ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                                    </button>
                                </div>
                            </div>
                            <div className="flex-1 w-full relative min-h-0 h-full">
                                <Suspense fallback={<div className="w-full h-full bg-slate-100 dark:bg-slate-800/70 animate-pulse flex items-center justify-center text-xs font-semibold text-slate-400">Map loading...</div>}>
                                    <MapLibreView
                                        places={selectedPlaces}
                                        routeGeometry={routeGeometry}
                                        gpxTrackPoints={gpxTrack?.points || null}
                                        isFullTripMode={isFullTripMode}
                                        onToggleFullTrip={handleToggleFullTrip}
                                        onAddPoiToDay={handleAddPoiToDay}
                                        targetDayLabel={`Day ${currentSelectedDayIndex + 1}`}
                                    />
                                </Suspense>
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
                )}
            </div>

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
                        }}
                    />
                </Suspense>
            )}

            {/* 編輯旅程 Modal */}
            {isEditTripModalOpen && (
                <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl text-slate-800 animate-in fade-in zoom-in-95 duration-150">
                        <div className="flex items-center justify-between mb-4 border-b border-gray-100 pb-3">
                            <h3 className="font-bold text-base flex items-center gap-2">
                                <Edit2 className="w-4 h-4 text-indigo-600" />
                                <span>編輯旅程資訊</span>
                            </h3>
                            <button 
                                onClick={() => setIsEditTripModalOpen(false)} 
                                className="text-slate-400 hover:text-slate-600 text-lg leading-none"
                            >
                                &times;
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
                        dataSetters={{ setTickets, setHotels, setActivities }}
                    />
                </Suspense>
            )}
        </div>
    );
}
