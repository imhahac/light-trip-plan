/**
 * DayPlanTimeline.jsx
 * 每日日程時間軸排程器：
 * - 顯示每日行程清單 (Day 1, Day 2...)
 * - 整合 Open-Meteo 天氣預報徽章
 * - 支援 2-opt TSP 一鍵路徑最佳化 (鎖定錨點保護)
 * - 支援 OSRM 道路行車線計算與 Google Maps 外部導航
 * - 支援景點搜尋 (OSM Nominatim) 與維基百科圖文富化
 */

import React, { useState, useEffect, useMemo, useCallback, useRef, Suspense } from 'react';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
import { Sparkles, MapPin } from 'lucide-react';
import { toast } from 'sonner';
import { useTrek } from '../../contexts/TrekContext';
import { DECIMAL_CURRENCIES, isCancelledItem } from '@shared';
import { useUIContext } from '../../contexts/UIContext';
import {
    ALL_MEMBERS_VALUE,
    filterItemsByMember,
    matchesMemberPerspective,
    areDisjointMemberGroups,
    normalizeMembers,
} from '../../utils/memberFilter';
import { placeItemRepo, packingRepo, collectionRepo, expenseRepo, fileRepo, withRemoteSyncGuard } from '../../services/db';
import { listMediaFromR2 } from '../../services/api/ingestApiService';
import { resolveSyncAuthContext } from '../../services/auth/teamAuthService';
import { isEffectivelyOffline } from '../../services/sync/offlineModeService';
import { getDayNavigationLinks } from '../../services/map/navigationLinks';
import {
    checkGoogleMapsProxyAvailable,
    queryGoogleTransitRoute,
    saveTransitCache,
    buildCompactLegTransitSummary,
    parseFareText,
} from '../../services/map/googleMapsProxyService';
import { computeRoadTripSchedule } from '../../services/map/roadTripService';
import { resolvePlannedDepartureIso, isCancelledPlace } from '../../services/map/transitousService';
import { freezeExchangeRate } from '../../services/costs/currencyService';
import { createUndoManager } from '../../services/trips/undoRedoService';
import { computeDelayRecovery } from '../../utils/scheduleRecovery';
import { createStableId } from '../../utils/id';
import { searchPlaces, enrichPlaceWithWikipedia } from '../../services/places/placeSearchService';
import { getDayWeather } from '../../services/weather/weatherService';
import { extractRegionName, getCityDefaultCoordinates, AIRPORT_COORDINATES, parseValidCoordPair, isValidCoordPair } from '../../utils/geoUtils';
import { formatDateWithWeekday, getWeekdayMeta, parseTimeToMinutes } from '../../utils/dateHelpers';
import { sortPlacesByTime, insertPlaceByTime } from '../../utils/placeTimeSort';
import RainyPlanBBanner from './RainyPlanBBanner';
import DayTabsStrip from './DayTabsStrip';
import DayTimelineToolbar from './DayTimelineToolbar';
import DayTransitPanel from './DayTransitPanel';
import DayPlaceCard from './DayPlaceCard';
import { useDayTimelineActions } from '../../hooks/useDayTimelineActions';
import { useEditPlaceModalState } from '../../hooks/useEditPlaceModalState';
import DayWeatherAndHotelHeader from './timeline/DayWeatherAndHotelHeader';
import DayReservationsBanner from './timeline/DayReservationsBanner';
const TaxiCardModal = lazyWithRetry(() => import('./TaxiCardModal').then((m) => ({ default: m.TaxiCardModal })));
const AddPlaceModal = lazyWithRetry(() => import('./timeline/AddPlaceModal'));
const EditPlaceModal = lazyWithRetry(() => import('./timeline/EditPlaceModal'));
const PlaceTicketDrawer = lazyWithRetry(() => import('./timeline/PlaceTicketDrawer'));
const LiveTripCompanionView = lazyWithRetry(() => import('./companion/LiveTripCompanionView'));
import { isTripOngoing, resolveTodayDayIndex, getTodayIsoDate, inferDestinationTimeZone } from '../../services/trips/companionModeService';
import { STORAGE_KEYS } from '../../constants/storageKeys';
import { useLocalStorage } from '../../hooks/useLocalStorage';
import { useI18n } from '../../i18n';
import { logger } from '../../utils/logger';

export default function DayPlanTimeline({
    onSelectDayPlaces,
    onRouteCalculated,
    unifiedReservations = null,
    availableMembers = [],
    externalEditPlaceId = null,
    onExternalEditPlaceHandled = null,
}) {
    const { t, lang } = useI18n();
    const { activeTrip, reservations = [], dayPlans, dataVersion = 0, refreshTrips, updateTrip, isSharedView, sharedTripData } = useTrek();
    const { activeMemberFilter = ALL_MEMBERS_VALUE, isCompanionMode, setIsCompanionMode } = useUIContext();
    const activeReservations = unifiedReservations || reservations;
    const [selectedDayByTrip, setSelectedDayByTrip] = useLocalStorage(STORAGE_KEYS.PLANNER_SELECTED_DAY_BY_TRIP, {});
    const [dayPlacesMap, setDayPlacesMap] = useState({}); // { [dayIndex]: places[] }
    const dayPlacesMapRef = useRef(dayPlacesMap);
    dayPlacesMapRef.current = dayPlacesMap;
    const [weatherMap, setWeatherMap] = useState({}); // { [dateStr]: weatherObj }
    const [searchQuery, setSearchQuery] = useState('');
    const [searchResults, setSearchResults] = useState([]);
    const [isSearching, setIsSearching] = useState(false);
    const [isAddModalOpen, setIsAddModalOpen] = useState(false);
    const [addPlaceTargetDayIndex, setAddPlaceTargetDayIndex] = useState(0);
    const [isOptimizing, setIsOptimizing] = useState(false);
    const [routeStats, setRouteStats] = useState(null);

    // Phase 1: IndexedDB-backed Undo/Redo Manager
    const undoManagerRef = useRef(null);
    if (!undoManagerRef.current) {
        undoManagerRef.current = createUndoManager(30);
    }
    const [undoState, setUndoState] = useState(() => undoManagerRef.current.getState());

    useEffect(() => {
        const unsub = undoManagerRef.current.subscribe(setUndoState);
        return unsub;
    }, []);

    // Phase 1: Road Trip Mode (off by default) & Public Transit
    const [roadTripEnabled, setRoadTripEnabled] = useState(false);
    const [roadTripStart, setRoadTripStart] = useState('09:00');
    const [roadTripEnd, setRoadTripEnd] = useState('18:00');
    const [roadTripDwell, setRoadTripDwell] = useState(45);
    const [transitResult, setTransitResult] = useState(null);
    const [isQueryingTransit, setIsQueryingTransit] = useState(false);
    const [openNavPlaceId, setOpenNavPlaceId] = useState(null);

    // 1. 根據旅程日期生成天數列表 (Day 1...Day N)，純 UTC 遞增防 DST 跳日＋365 天防凍結上限
    const tripDays = useMemo(() => {
        const days = [];
        if (activeTrip && activeTrip.startDate && activeTrip.endDate) {
            const sMatch = String(activeTrip.startDate).slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
            const eMatch = String(activeTrip.endDate).slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
            if (sMatch && eMatch) {
                const curr = new Date(Date.UTC(Number(sMatch[1]), Number(sMatch[2]) - 1, Number(sMatch[3])));
                const end = new Date(Date.UTC(Number(eMatch[1]), Number(eMatch[2]) - 1, Number(eMatch[3])));
                let idx = 1;
                while (curr <= end && idx <= 365) {
                    days.push({
                        dayIndex: idx,
                        date: curr.toISOString().slice(0, 10)
                    });
                    curr.setUTCDate(curr.getUTCDate() + 1);
                    idx++;
                }
            }
        }
        if (days.length === 0) {
            const baseDate = activeTrip?.startDate || new Date().toISOString().slice(0, 10);
            days.push({ dayIndex: 1, date: baseDate });
        }
        return days;
    }, [activeTrip?.startDate, activeTrip?.endDate]);

    const rawSelectedDayIndex = activeTrip?.id ? (selectedDayByTrip?.[activeTrip.id] ?? 0) : 0;
    const selectedDayIndex = (tripDays.length > 0 && rawSelectedDayIndex >= 0 && rawSelectedDayIndex < tripDays.length)
        ? rawSelectedDayIndex
        : 0;

    const setSelectedDayIndex = useCallback((idxOrUpdater) => {
        if (!activeTrip?.id) return;
        setSelectedDayByTrip((prev) => {
            const current = prev?.[activeTrip.id] ?? 0;
            const next = typeof idxOrUpdater === 'function' ? idxOrUpdater(current) : idxOrUpdater;
            return { ...(prev || {}), [activeTrip.id]: next };
        });
    }, [activeTrip?.id, setSelectedDayByTrip]);

    const [tripMediaFiles, setTripMediaFiles] = useState([]);
    const [ticketDrawerPlace, setTicketDrawerPlace] = useState(null);

    // v0.5.0：骨牌碰撞警示、Plan B 展開/新增、天氣穿搭建議
    const [cascadeWarningsMap, setCascadeWarningsMap] = useState({});
    const [expandedAltPlaceIds, setExpandedAltPlaceIds] = useState({});
    const [addingAltPlaceId, setAddingAltPlaceId] = useState(null);
    const [newAltName, setNewAltName] = useState('');
    const [newAltNotes, setNewAltNotes] = useState('');
    const [showOutfitAdvice, setShowOutfitAdvice] = useState(false);
    const [addingPackingName, setAddingPackingName] = useState(null);
    const [existingPackingItems, setExistingPackingItems] = useState([]);

    // 展開穿搭建議面板時載入既有行李清單，讓按鈕直接顯示「✓ 已在行李」
    useEffect(() => {
        if (!showOutfitAdvice || !activeTrip?.id) return;
        let cancelled = false;
        packingRepo.getByTrip(activeTrip.id)
            .then((items) => { if (!cancelled) setExistingPackingItems(items || []); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [showOutfitAdvice, activeTrip?.id, dataVersion]);

    // Phase 5A: 原生 HTML5 拖曳排序與跨天拖放狀態
    const [draggedPlaceId, setDraggedPlaceId] = useState(null);
    const [dragOverDayIdx, setDragOverDayIdx] = useState(null);
    const [legStatsMap, setLegStatsMap] = useState({});
    const [openLegPickerId, setOpenLegPickerId] = useState(null);
    const [taxiCardTarget, setTaxiCardTarget] = useState(null);
    const dayTabRefs = useRef({});

    // 切換天數時自動平滑捲動至視窗中央，並重置當日暫態提示
    useEffect(() => {
        setCascadeWarningsMap({});
        setShowOutfitAdvice(false);
        const el = dayTabRefs.current[selectedDayIndex];
        if (el && typeof el.scrollIntoView === 'function') {
            el.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
        }
    }, [selectedDayIndex]);

    const [googleProxyEnabled, setGoogleProxyEnabled] = useState(false);
    const [queryingGoogleLegIndex, setQueryingGoogleLegIndex] = useState(null);

    const googleTransitSeqRef = useRef(0);
    useEffect(() => {
        googleTransitSeqRef.current += 1;
        setQueryingGoogleLegIndex(null);
    }, [selectedDayIndex, activeTrip?.id]);

    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        const onFabAdd = (e) => {
            if (e?.detail?.tab === 'planner' && !isSharedView && !isCompanionMode) {
                setAddPlaceTargetDayIndex(selectedDayIndex);
                setIsAddModalOpen(true);
            }
        };
        window.addEventListener('treklite:mobile-fab-add', onFabAdd);
        return () => window.removeEventListener('treklite:mobile-fab-add', onFabAdd);
    }, [selectedDayIndex, isSharedView, isCompanionMode]);

    const swipeTouchStartRef = useRef(null);
    const handleTimelineTouchStart = (e) => {
        if (tripDays.length <= 1 || !e.touches?.[0]) return;
        const tag = e.target?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.closest?.('.overflow-x-auto')) {
            swipeTouchStartRef.current = null;
            return;
        }
        swipeTouchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    };
    const handleTimelineTouchEnd = (e) => {
        const start = swipeTouchStartRef.current;
        swipeTouchStartRef.current = null;
        if (!start || !e.changedTouches?.[0]) return;
        const dx = e.changedTouches[0].clientX - start.x;
        const dy = e.changedTouches[0].clientY - start.y;
        if (Math.abs(dx) > 72 && Math.abs(dx) > Math.abs(dy) * 1.8) {
            const nextIdx = dx < 0
                ? Math.min(tripDays.length - 1, selectedDayIndex + 1)
                : Math.max(0, selectedDayIndex - 1);
            if (nextIdx !== selectedDayIndex) {
                setSelectedDayIndex(nextIdx);
                setRouteStats(null);
                setLegStatsMap({});
                setOpenLegPickerId(null);
            }
        }
    };

    const searchBiasCenter = useMemo(() => {
        const collectValid = (arr) => (arr || []).filter((p) => isValidCoordPair(p));
        const activeBiasDay = isAddModalOpen ? addPlaceTargetDayIndex : selectedDayIndex;
        const targetDayValid = collectValid(dayPlacesMap[activeBiasDay]);
        const allTripValid =
            targetDayValid.length > 0
                ? targetDayValid
                : collectValid(Object.values(dayPlacesMap).flat());
        if (allTripValid.length > 0) {
            const lat =
                allTripValid.reduce((s, p) => s + Number(p.lat), 0) / allTripValid.length;
            const lng =
                allTripValid.reduce((s, p) => s + Number(p.lng), 0) / allTripValid.length;
            return { lat, lng };
        }
        const hotelWithCoord = (unifiedReservations || []).find((r) => isValidCoordPair(r));
        if (hotelWithCoord) {
            const hCoords = parseValidCoordPair(hotelWithCoord.lat, hotelWithCoord.lng);
            if (hCoords) return hCoords;
        }
        const region = extractRegionName(activeTrip?.title || '');
        const fallback = region ? getCityDefaultCoordinates(region) : null;
        return fallback ? { lat: fallback.lat, lng: fallback.lng } : null;
    }, [dayPlacesMap, isAddModalOpen, addPlaceTargetDayIndex, selectedDayIndex, unifiedReservations, activeTrip?.title]);

    const editState = useEditPlaceModalState({
        activeTrip,
        updateTrip,
        tripDays,
        selectedDayIndex,
        dayPlacesMap,
        setDayPlacesMap,
        activeMemberFilter,
        legStatsMap,
        undoManagerRef,
        setCascadeWarningsMap,
        searchBiasCenter,
        googleProxyEnabled,
        lang,
        t,
    });
    const {
        editingPlace,
        editPlaceName, setEditPlaceName,
        editPlaceTime, setEditPlaceTime,
        editPlaceDurationMin, setEditPlaceDurationMin,
        editCascadeFollowing, setEditCascadeFollowing,
        editOhOpen, setEditOhOpen,
        editOhClose, setEditOhClose,
        editOhClosedDays, setEditOhClosedDays,
        editOhIs24h, setEditOhIs24h,
        editOhRawOsm,
        showOhSection, setShowOhSection,
        isFetchingOsmOh,
        isFetchingGoogleEnrich,
        editGoogleRating,
        editGoogleRatingCount,
        editGoogleEnrichedAt,
        editPlaceAddress, setEditPlaceAddress,
        editPlaceLat, setEditPlaceLat,
        editPlaceLng, setEditPlaceLng,
        isGeocodingEditPlace,
        isGoogleGeocodingEditPlace,
        editGeocodeCandidates,
        editGeocodeQueryUsed,
        editGeocodeTarget,
        editPlaceDayIndex, setEditPlaceDayIndex,
        editPlaceRating, setEditPlaceRating,
        editPlacePhotoUrl, setEditPlacePhotoUrl,
        editPlaceMembers, setEditPlaceMembers,
        editLinkedReservationIds, setEditLinkedReservationIds,
        editLinkedMediaIds, setEditLinkedMediaIds,
        handleOpenEditPlace,
        handleCloseEditPlace,
        handleRegeocodeEditPlace,
        handleGoogleGeocodeEditPlace,
        handleApplyGeocodeCandidate,
        handleUploadCustomPhoto,
        handleLookupOsmHours,
        handleLookupGoogleEnrich,
        handleSaveEditPlace,
    } = editState;

    useEffect(() => {
        if (isSharedView || (!editingPlace && !transitResult)) return undefined;
        let cancelled = false;
        checkGoogleMapsProxyAvailable().then((ok) => {
            if (!cancelled) setGoogleProxyEnabled(Boolean(ok));
        });
        return () => { cancelled = true; };
    }, [isSharedView, editingPlace, transitResult]);

    // 桌面版導航／交通模式下拉選單：點擊外部或按 Escape 自動收合
    useEffect(() => {
        if (!openNavPlaceId && !openLegPickerId) return undefined;
        const onDocMouseDown = (e) => {
            const target = e.target;
            if (openNavPlaceId && !(target?.closest?.('[data-nav-menu-root]'))) {
                setOpenNavPlaceId(null);
            }
            if (openLegPickerId && !(target?.closest?.('[data-leg-picker-root]'))) {
                setOpenLegPickerId(null);
            }
        };
        const onKeyDown = (e) => {
            if (e.key === 'Escape') {
                setOpenNavPlaceId(null);
                setOpenLegPickerId(null);
            }
        };
        document.addEventListener('mousedown', onDocMouseDown);
        document.addEventListener('keydown', onKeyDown);
        return () => {
            document.removeEventListener('mousedown', onDocMouseDown);
            document.removeEventListener('keydown', onKeyDown);
        };
    }, [openNavPlaceId, openLegPickerId]);

    // 由外部（如地圖缺座標氣泡或健檢跳轉）指定直接開啟編輯特定景點
    useEffect(() => {
        if (!externalEditPlaceId) return;
        const allLoaded = Object.values(dayPlacesMapRef.current || {}).flat();
        const found = allLoaded.find((p) => String(p?.id) === String(externalEditPlaceId));
        if (found) {
            if (typeof found.dayIndex === 'number' && found.dayIndex !== selectedDayIndex) {
                setSelectedDayIndex(found.dayIndex);
            }
            handleOpenEditPlace(found);
            onExternalEditPlaceHandled?.();
        }
    }, [externalEditPlaceId, dayPlacesMap, selectedDayIndex, setSelectedDayIndex, onExternalEditPlaceHandled]);

    const handleQueryGoogleTransitLeg = async (legRes) => {
        if (!legRes?.fromPlace || !legRes?.toPlace || queryingGoogleLegIndex !== null) return;
        const reqSeq = ++googleTransitSeqRef.current;
        const reqDayIndex = selectedDayIndex;
        setQueryingGoogleLegIndex(legRes.legIndex);
        try {
            const dayDate = tripDays[reqDayIndex]?.date || activeTrip?.startDate || null;
            const departureIso = resolvePlannedDepartureIso(dayDate, legRes.fromPlace.time, { requireFuture: true });
            const gRes = await queryGoogleTransitRoute({
                from: legRes.fromPlace,
                to: legRes.toPlace,
                departureIso,
                lang,
            });
            // 切換日期或發起新查詢後丟棄過期回應，避免污染新頁面狀態
            if (reqSeq !== googleTransitSeqRef.current) return;
            setTransitResult((prev) => {
                if (!prev || !Array.isArray(prev.legs)) return prev;
                return {
                    ...prev,
                    legs: prev.legs.map((l) =>
                        l.legIndex === legRes.legIndex
                            ? { ...l, ok: gRes.ok, source: 'google', itineraries: gRes.itineraries }
                            : l
                    ),
                };
            });
            if (gRes.ok && Array.isArray(gRes.itineraries) && gRes.itineraries.length > 0) {
                // 24h 本機快取詳細轉乘站點 + 寫入 <200 bytes 精簡摘要至目標景點（持久化不爆 D1 上限）
                saveTransitCache(legRes.fromPlace.id, legRes.toPlace.id, gRes.itineraries);
                const compact = buildCompactLegTransitSummary(gRes.itineraries[0]);
                if (compact && legRes.toPlace?.id) {
                    const updatedTarget = { ...legRes.toPlace, legTransitSummary: compact };
                    placeItemRepo.save(updatedTarget).catch(() => {});
                    setDayPlacesMap((prev) => ({
                        ...prev,
                        [reqDayIndex]: (prev[reqDayIndex] || []).map((p) =>
                            p.id === updatedTarget.id ? updatedTarget : p
                        ),
                    }));
                    // 即時同步單段實測轉乘分鐘數至 legStatsMap 與頂部總耗時（避免於 state updater 內呼叫另一個 setter）
                    if (legRes.fromPlace?.id && compact.durationMin > 0) {
                        const nextMap = {
                            ...(legStatsMap || {}),
                            [legRes.fromPlace.id]: {
                                ...(legStatsMap?.[legRes.fromPlace.id] || { fromId: legRes.fromPlace.id, toId: legRes.toPlace.id }),
                                durationMinutes: compact.durationMin,
                                mode: 'transit',
                                source: 'google',
                            },
                        };
                        setLegStatsMap(nextMap);
                        const summedMin = Object.values(nextMap).reduce((s, l) => s + (Number(l?.durationMinutes) || 0), 0);
                        if (summedMin > 0) {
                            setRouteStats((prevStats) => (prevStats
                                ? { ...prevStats, durationMinutes: summedMin, modeLabel: 'transit' }
                                : prevStats));
                        }
                    }
                }
            } else {
                toast.info(t('mapsProxy.googleTransitNoResult'));
            }
        } catch (err) {
            if (reqSeq === googleTransitSeqRef.current) {
                toast.error(err.message || t('mapsProxy.googleTransitFailed'));
            }
        } finally {
            if (reqSeq === googleTransitSeqRef.current) {
                setQueryingGoogleLegIndex(null);
            }
        }
    };

    const handleLogTransitFare = async (legRes, itinerary) => {
        if (!activeTrip?.id || !itinerary?.fareText) return;
        const parsed = parseFareText(itinerary.fareText);
        if (!parsed) {
            toast.error('無法解析車資金額');
            return;
        }
        try {
            const baseCurrency = activeTrip.baseCurrency || 'TWD';
            const frozen = await freezeExchangeRate(parsed.amount, parsed.currency, baseCurrency);
            const scale = DECIMAL_CURRENCIES.has(baseCurrency) ? 100 : 1;
            const scaledBase = Math.round((Number(frozen.baseAmount ?? parsed.amount) || 0) * scale) / scale;
            const expense = {
                id: `exp_transit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                tripId: activeTrip.id,
                title: `交通：${legRes.fromName} → ${legRes.toName}`,
                amount: parsed.amount,
                currency: parsed.currency,
                rateToTripBase: frozen.rateToTripBase || 1,
                rateSource: frozen.rateSource,
                baseCurrency,
                baseAmount: scaledBase,
                frozenAt: frozen.frozenAt,
                category: 'transport',
                date: tripDays[selectedDayIndex]?.date || activeTrip.startDate || new Date().toISOString().slice(0, 10),
                paidBy: '我',
                participants: ['我'],
                shares: { '我': scaledBase },
                settled: false,
                notes: `${itinerary.durationMin}分 · 轉乘${itinerary.transfers}次（Google 轉乘估算）`,
                createdAt: Date.now(),
            };
            await expenseRepo.save(expense);
            window.dispatchEvent(new CustomEvent('treklite:expense-updated'));
            toast.success(t('transit.logFareSuccess', { fare: itinerary.fareText }));
        } catch (err) {
            toast.error(err?.message || '記帳失敗');
        }
    };

    // ── 依停留重算、Plan B、穿搭、排序、最佳化與路線動作（U4 抽離為 useDayTimelineActions） ──

    // 快速換日（直接由卡片選取，若有時間則自動依時間插入，支援 Ctrl+Z 復原）
    const handleQuickMoveDay = async (place, targetDayIndex) => {
        const originDayIndex = place.dayIndex ?? selectedDayIndex;
        if (targetDayIndex === originDayIndex) return;

        const targetPlaces = dayPlacesMap[targetDayIndex] || [];
        const beforePlace = { ...place, dayIndex: originDayIndex };
        const beforeTargetSnapshot = targetPlaces.map((p, idx) => ({ ...p, orderIndex: idx }));
        const nextDayDate = tripDays[targetDayIndex]?.date || '';
        const movedPlace = {
            ...place,
            dayIndex: targetDayIndex,
            ...(nextDayDate ? { sourceDate: nextDayDate } : {}),
            ...(nextDayDate && place.date !== undefined ? { date: nextDayDate } : {}),
            orderIndex: targetPlaces.length
        };
        const afterTargetSnapshot = insertPlaceByTime(beforeTargetSnapshot, movedPlace);

        await undoManagerRef.current.push({
            label: `跨天移動 (${place.name})`,
            execute: async () => {
                await placeItemRepo.saveBatch(afterTargetSnapshot);
                setDayPlacesMap((prev) => ({
                    ...prev,
                    [originDayIndex]: (prev[originDayIndex] || []).filter((p) => p.id !== place.id),
                    [targetDayIndex]: afterTargetSnapshot,
                }));
            },
            undo: async () => {
                await placeItemRepo.saveBatch([beforePlace, ...beforeTargetSnapshot]);
                setDayPlacesMap((prev) => ({
                    ...prev,
                    [targetDayIndex]: beforeTargetSnapshot,
                    [originDayIndex]: [...(prev[originDayIndex] || []).filter((p) => p.id !== place.id), beforePlace]
                        .sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0)),
                }));
            },
        }, true);

        const targetDayInfo = tripDays[targetDayIndex];
        const dayLabel = targetDayInfo ? `Day ${targetDayInfo.dayIndex} (${targetDayInfo.date.slice(5)})` : `Day ${targetDayIndex + 1}`;
        toast.success(`已將「${place.name}」移至 ${dayLabel}（可按 Ctrl+Z 復原）`);
    };

    // 2. 載入景點資料（唯讀靜態快照優先讀取 sharedTripData.places）
    useEffect(() => {
        if (!activeTrip) return undefined;
        let cancelled = false;
        async function loadPlaces() {
            const rawPlaces = isSharedView && Array.isArray(sharedTripData?.places)
                ? sharedTripData.places
                : await placeItemRepo.getByTrip(activeTrip.id);
            if (cancelled) return;
            let allPlaces = rawPlaces;

            // 自癒超出目前旅程天數範圍之異常 dayIndex（例如先前跨裝置日期暫時漂移產生的 dayIndex=68..79）
            if (!isSharedView && tripDays.length > 0 && Array.isArray(rawPlaces) && rawPlaces.length > 0) {
                const orphaned = rawPlaces.filter((p) => {
                    const d = Number(p?.dayIndex ?? 0);
                    return !Number.isInteger(d) || d < 0 || d >= tripDays.length;
                });
                if (orphaned.length > 0) {
                    const dateToDayIdx = new Map(tripDays.map((d, idx) => [d.date, idx]));
                    const actDateById = new Map();
                    const actDateByName = new Map();
                    (activeReservations || []).forEach((r) => {
                        if (!r || r.type === 'flight' || r.type === 'hotel' || r.type === 'accommodation') return;
                        const evDate = String(r.activityDetails?.date || r.startDate || '').slice(0, 10);
                        if (!evDate || !dateToDayIdx.has(evDate)) return;
                        if (r.legacyId) actDateById.set(String(r.legacyId), evDate);
                        if (r.id) actDateById.set(String(r.id), evDate);
                        const nm = String(r.title || '').trim().toLowerCase();
                        if (nm && !actDateByName.has(nm)) actDateByName.set(nm, evDate);
                    });

                    // 若無日期可對應，偵測是否為整體等距平移（例如 68..79 平移回 0..11）
                    const orphanedIdxs = orphaned.map((p) => Number(p?.dayIndex)).filter((n) => Number.isInteger(n) && n >= tripDays.length);
                    const minOrphan = orphanedIdxs.length > 0 ? Math.min(...orphanedIdxs) : null;
                    const maxOrphan = orphanedIdxs.length > 0 ? Math.max(...orphanedIdxs) : null;
                    const canUniformShift = minOrphan !== null && maxOrphan !== null && (maxOrphan - minOrphan) < tripDays.length;

                    const healedList = [];
                    allPlaces = rawPlaces.map((p) => {
                        const d = Number(p?.dayIndex ?? 0);
                        if (Number.isInteger(d) && d >= 0 && d < tripDays.length) return p;
                        const rawDate = String(p.sourceDate || p.date || '').slice(0, 10);
                        const strippedId = typeof p.id === 'string' && p.id.startsWith('place_') ? p.id.slice('place_'.length) : '';
                        const matchedDate = (rawDate && dateToDayIdx.has(rawDate) ? rawDate : '')
                            || (p.activityId ? actDateById.get(String(p.activityId)) : '')
                            || (strippedId ? actDateById.get(strippedId) : '')
                            || actDateByName.get(String(p.name || '').trim().toLowerCase())
                            || '';
                        let targetIdx = matchedDate && dateToDayIdx.has(matchedDate) ? dateToDayIdx.get(matchedDate) : null;
                        if (targetIdx === null && canUniformShift && Number.isInteger(d) && d >= minOrphan) {
                            targetIdx = d - minOrphan;
                        }
                        if (targetIdx !== null && targetIdx >= 0 && targetIdx < tripDays.length) {
                            const fixed = {
                                ...p,
                                dayIndex: targetIdx,
                                ...(matchedDate ? { sourceDate: matchedDate } : (tripDays[targetIdx]?.date ? { sourceDate: tripDays[targetIdx].date } : {})),
                            };
                            healedList.push(fixed);
                            return fixed;
                        }
                        return p;
                    });

                    if (healedList.length > 0) {
                        await withRemoteSyncGuard(() => placeItemRepo.saveBatch(healedList)).catch(() => {});
                        toast.info(`已自動修復 ${healedList.length} 筆日期偏移之行程景點，請按右上角雲端推送以同步至雲端`);
                    }
                }
            }

            const mapping = {};
            tripDays.forEach((_, i) => { mapping[i] = []; });

            allPlaces.forEach(p => {
                const dayIdx = p.dayIndex ?? 0;
                if (!mapping[dayIdx]) mapping[dayIdx] = [];
                mapping[dayIdx].push(p);
            });

            // 依 orderIndex 排序
            Object.keys(mapping).forEach(k => {
                mapping[k].sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));
            });

            if (!cancelled) setDayPlacesMap(mapping);
        }
        loadPlaces();
        return () => {
            cancelled = true;
        };
    }, [activeTrip?.id, tripDays.length, dataVersion, isSharedView, sharedTripData]);

    const fullActiveDayPlaces = useMemo(
        () => dayPlacesMap[selectedDayIndex] || [],
        [dayPlacesMap, selectedDayIndex]
    );
    const activeDayPlaces = useMemo(
        () => filterItemsByMember(fullActiveDayPlaces, activeMemberFilter),
        [fullActiveDayPlaces, activeMemberFilter]
    );
    const activeDayInfo = tripDays[selectedDayIndex] || { dayIndex: 1, date: activeTrip?.startDate };

    // 3. 當選中特定天或切換成員視角時，將篩選後的當日景點傳遞給父層地圖視窗
    useEffect(() => {
        if (onSelectDayPlaces) {
            onSelectDayPlaces(activeDayPlaces);
        }
    }, [activeDayPlaces, onSelectDayPlaces]);

    // 切換成員視角時清除舊路線與大眾運輸快取，避免殘留其他成員路徑
    useEffect(() => {
        setRouteStats(null);
        setLegStatsMap({});
        setTransitResult(null);
        if (onRouteCalculated) onRouteCalculated(null);
    }, [activeMemberFilter]);

    // ── 整合當日預訂 (機票、飯店、以及尚未轉入當日景點列表之活動；尊重成員視角篩選) ──────────
    const dayReservations = useMemo(() => {
        if (!activeDayInfo?.date || !activeReservations || activeReservations.length === 0) return [];
        const dateStr = activeDayInfo.date;
        const placeNameSet = new Set((fullActiveDayPlaces || []).map(p => (p.name || '').trim()));
        const placeIdSet = new Set((fullActiveDayPlaces || []).flatMap(p => [p.id, p.activityId].filter(Boolean)));

        return activeReservations.filter(r => {
            if (!matchesMemberPerspective(r, activeMemberFilter)) return false;
            if (r.type === 'flight') {
                const depDate = r.flightDetails?.departureTime?.slice(0, 10) || r.startDate?.slice(0, 10);
                const arrDate = r.flightDetails?.arrivalTime?.slice(0, 10) || r.endDate?.slice(0, 10);
                return depDate === dateStr || arrDate === dateStr;
            }
            if (r.type === 'hotel' || r.type === 'accommodation') {
                const checkIn = r.accommodationDetails?.checkInDate?.slice(0, 10) || r.startDate?.slice(0, 10);
                const checkOut = r.accommodationDetails?.checkOutDate?.slice(0, 10) || r.endDate?.slice(0, 10);
                if (checkIn === dateStr || checkOut === dateStr) return true;
                if (checkIn && checkOut && dateStr > checkIn && dateStr < checkOut) return true;
                return false;
            }
            // 若該活動已存在於下方當日景點排程列表 (fullActiveDayPlaces)，不再重複顯示於頂部黑框
            if (
                (r.legacyId && (placeIdSet.has(r.legacyId) || placeIdSet.has(`place_${r.legacyId}`))) ||
                (r.title && placeNameSet.has(r.title.trim()))
            ) {
                return false;
            }
            const eventDate = r.activityDetails?.date?.slice(0, 10) || r.startDate?.slice(0, 10);
            return eventDate === dateStr;
        });
    }, [activeDayInfo?.date, activeReservations, fullActiveDayPlaces, activeMemberFilter]);

    // 尚未轉入當日下方時間軸的活動項目（排除機票與住宿）
    const unmergedDayActivities = useMemo(
        () => dayReservations.filter((r) => r.type !== 'flight' && r.type !== 'hotel' && r.type !== 'accommodation'),
        [dayReservations]
    );

    const handleSyncDayActivitiesToTimeline = async () => {
        if (!activeTrip?.id || unmergedDayActivities.length === 0) return;
        const dayIdx = selectedDayIndex;
        const currentPlaces = dayPlacesMap[dayIdx] || [];
        const beforeSnapshot = currentPlaces.map((p) => ({ ...p }));

        const converted = unmergedDayActivities.map((res, idx) => {
            const parsedCoords = parseValidCoordPair(res.activityDetails?.lat ?? res.lat, res.activityDetails?.lng ?? res.lng);
            const lat = parsedCoords ? parsedCoords.lat : null;
            const lng = parsedCoords ? parsedCoords.lng : null;
            const actTime = res.activityDetails?.time || res.time || (res.startDate && res.startDate.includes('T') ? res.startDate.slice(11, 16) : '');
            return {
                id: res.legacyId ? `place_${res.legacyId}` : `place_${res.id || `${Date.now()}_${idx}`}`,
                activityId: res.legacyId || res.id,
                tripId: activeTrip.id,
                dayIndex: dayIdx,
                sourceDate: activeDayInfo?.date || '',
                name: (res.title || '未命名活動').trim(),
                lat,
                lng,
                address: res.activityDetails?.location || res.location || res.address || '',
                notes: res.notes || '',
                time: actTime,
                category: res.activityDetails?.category || res.category || 'attraction',
                members: normalizeMembers(res.members),
                isLocked: false,
                orderIndex: currentPlaces.length + idx,
                createdAt: Date.now(),
            };
        });

        const merged = sortPlacesByTime([...currentPlaces, ...converted]);
        await undoManagerRef.current.push({
            label: `同步 ${converted.length} 筆活動至時間軸`,
            execute: async () => {
                await placeItemRepo.saveBatch(merged);
                setDayPlacesMap((prev) => ({ ...prev, [dayIdx]: merged }));
            },
            undo: async () => {
                for (const c of converted) {
                    await placeItemRepo.delete(c.id);
                }
                if (beforeSnapshot.length > 0) {
                    await placeItemRepo.saveBatch(beforeSnapshot);
                }
                setDayPlacesMap((prev) => ({ ...prev, [dayIdx]: beforeSnapshot }));
            },
        }, true);
        toast.success(`已將 ${converted.length} 筆當日活動整合進時間軸（支援停留重算、Plan B 與 Ctrl+Z 復原）`);
    };

    // UX-01：一鍵將整趟旅程「所有尚無整合的活動」一次同步進對應日期的時間軸
    const handleSyncAllTripActivitiesToTimeline = async () => {
        if (!activeTrip?.id || !Array.isArray(activeReservations) || activeReservations.length === 0) return;
        const dateToDayIdx = new Map(tripDays.map((d, idx) => [d.date, idx]));
        const nextMap = { ...dayPlacesMap };
        const allNewPlaces = [];

        activeReservations.forEach((res, idx) => {
            if (!res || isCancelledItem(res) || res.type === 'flight' || res.type === 'hotel' || res.type === 'accommodation') return;
            const eventDate = res.activityDetails?.date?.slice(0, 10) || res.startDate?.slice(0, 10);
            if (!eventDate || !dateToDayIdx.has(eventDate)) return;
            const dayIdx = dateToDayIdx.get(eventDate);
            const curDayPlaces = nextMap[dayIdx] || [];
            const nameSet = new Set(curDayPlaces.map((p) => (p.name || '').trim()));
            const idSet = new Set(curDayPlaces.flatMap((p) => [p.id, p.activityId].filter(Boolean)));
            if (
                (res.legacyId && (idSet.has(res.legacyId) || idSet.has(`place_${res.legacyId}`))) ||
                (res.title && nameSet.has(res.title.trim()))
            ) {
                return;
            }
            const parsedCoords = parseValidCoordPair(res.activityDetails?.lat ?? res.lat, res.activityDetails?.lng ?? res.lng);
            const lat = parsedCoords ? parsedCoords.lat : null;
            const lng = parsedCoords ? parsedCoords.lng : null;
            const actTime = res.activityDetails?.time || res.time || (res.startDate && res.startDate.includes('T') ? res.startDate.slice(11, 16) : '');
            const place = {
                id: res.legacyId ? `place_${res.legacyId}` : `place_${res.id || `${Date.now()}_${idx}`}`,
                activityId: res.legacyId || res.id,
                tripId: activeTrip.id,
                dayIndex: dayIdx,
                sourceDate: eventDate,
                name: (res.title || '未命名活動').trim(),
                lat,
                lng,
                address: res.activityDetails?.location || res.location || res.address || '',
                notes: res.notes || '',
                time: actTime,
                category: res.activityDetails?.category || res.category || 'attraction',
                members: normalizeMembers(res.members),
                isLocked: false,
                orderIndex: curDayPlaces.length,
                createdAt: Date.now(),
            };
            nextMap[dayIdx] = sortPlacesByTime([...curDayPlaces, place]);
            allNewPlaces.push(place);
        });

        if (allNewPlaces.length === 0) {
            toast.info('整趟旅程所有活動都已整合至時間軸');
            return;
        }
        const affectedPlaces = Object.values(nextMap).flat();
        await placeItemRepo.saveBatch(affectedPlaces);
        setDayPlacesMap(nextMap);
        toast.success(`已一次將整趟旅程 ${allNewPlaces.length} 筆活動全部整合進對應日期時間軸！`);
    };

    // ── 計算當日天氣代表地區與坐標 ──────────────────────────
    const currentDayLocation = useMemo(() => {
        // 全球動態坐標回退解析：1. 旅程目的地/標題對應城市 2. 機票抵達機場坐標 3. 預設東京
        const dest = activeTrip?.destination || activeTrip?.title || '';
        let defaultCoords = getCityDefaultCoordinates(dest);

        if (!defaultCoords) {
            const flightRes = (activeReservations || []).find(r => r.type === 'flight');
            const arrCode = flightRes?.flightDetails?.arrivalAirport || flightRes?.flightDetails?.destinationAirport;
            if (arrCode && AIRPORT_COORDINATES[arrCode.toUpperCase()]) {
                defaultCoords = AIRPORT_COORDINATES[arrCode.toUpperCase()];
            }
        }
        if (!defaultCoords) {
            defaultCoords = { lat: 35.6812, lng: 139.7671 };
        }

        // 基礎地區標籤備援
        const fallbackRegion = activeTrip?.destination
            ? (activeTrip.destination.endsWith('區') || activeTrip.destination.endsWith('市') || activeTrip.destination.endsWith('都')
                ? activeTrip.destination
                : `${activeTrip.destination}市區`)
            : (activeTrip?.title?.includes('Tokyo') || activeTrip?.title?.includes('東京') ? '東京市區' : '當地市區');

        // 1. 若當天有景點：精準抓取景點坐標供微氣候 API 查詢，標籤「只顯示行政地區」避免與下方景點清單重複
        if (activeDayPlaces.length > 0) {
            const first = activeDayPlaces[0];
            // 優先從第一景點提取純地區（例如：澀谷區、臺東區、Manhattan、Camden），若無則嘗試從當日其餘景點提取
            let region = extractRegionName(first.address);
            if (!region) {
                const otherWithRegion = activeDayPlaces.find(p => p.address && extractRegionName(p.address));
                if (otherWithRegion) {
                    region = extractRegionName(otherWithRegion.address);
                }
            }

            return {
                lat: first.lat || defaultCoords.lat,
                lng: first.lng || defaultCoords.lng,
                label: region || fallbackRegion
            };
        }

        // 2. 當天無景點，次之檢查當天飯店住宿
        const hotelRes = dayReservations.find(r => r.type === 'hotel' || r.type === 'accommodation');
        if (hotelRes) {
            const hotelAddress = hotelRes.accommodationDetails?.address || hotelRes.address || '';
            const hotelRegion = extractRegionName(hotelAddress);
            return {
                lat: defaultCoords.lat,
                lng: defaultCoords.lng,
                label: hotelRegion || fallbackRegion
            };
        }

        // 3. 預設行程目的地或基準中心
        return {
            lat: defaultCoords.lat,
            lng: defaultCoords.lng,
            label: fallbackRegion
        };
    }, [activeDayPlaces, dayReservations, activeTrip, activeReservations]);

    // 4. 抓取當前選取日期的天氣預報 (依 tripId + 日期 + 座標快取，避免初期空清單鎖死台北天氣或跨旅程污染)
    const activeWeatherKey = `${activeTrip?.id || ''}:${activeDayInfo.date}:${Number(currentDayLocation.lat).toFixed(2)},${Number(currentDayLocation.lng).toFixed(2)}`;
    useEffect(() => {
        const dayInfo = tripDays[selectedDayIndex];
        if (!dayInfo) return undefined;
        const { lat, lng } = currentDayLocation;
        const cacheKey = `${activeTrip?.id || ''}:${dayInfo.date}:${Number(lat).toFixed(2)},${Number(lng).toFixed(2)}`;
        if (weatherMap[cacheKey]) return undefined;
        let cancelled = false;
        getDayWeather(lat, lng, dayInfo.date).then(w => {
            if (!cancelled && w) {
                setWeatherMap(prev => ({ ...prev, [cacheKey]: w }));
            }
        });
        return () => {
            cancelled = true;
        };
    }, [activeTrip?.id, selectedDayIndex, tripDays, currentDayLocation, weatherMap]);

    const currentWeather = weatherMap[activeWeatherKey];

    // ── 每日排程動作（U4 抽離至 useDayTimelineActions Hook） ──────────────
    const {
        currentVoterId,
        rainySwapPlan,
        showRainyPlanBPreview,
        setShowRainyPlanBPreview,
        rainyCheckedMap,
        setRainyCheckedMap,
        rainySelectedAltMap,
        setRainySelectedAltMap,
        handleOpenRainyPlanBPreview,
        handleConfirmBatchRainySwap,
        handleRecalculateTimeline,
        handleAddAlternative,
        handleRemoveAlternative,
        handleToggleAltVote,
        handleSwapAlternative,
        handleAddOutfitPackingItem,
        handleToggleLock,
        handleUndo,
        handleRedo,
        handleMoveOrder,
        handleDeletePlace,
        handleQueryTransit,
        handleCalculateOSRM,
        handleSortByTime,
        handleOptimizeTSP,
        handleDropOnPlace,
        handleDropOnDayTab,
        handleSetLegMode,
    } = useDayTimelineActions({
        activeTrip,
        tripDays,
        selectedDayIndex,
        dayPlacesMap,
        setDayPlacesMap,
        fullActiveDayPlaces,
        activeDayPlaces,
        activeMemberFilter,
        currentWeather,
        legStatsMap,
        setLegStatsMap,
        setRouteStats,
        setCascadeWarningsMap,
        setExistingPackingItems,
        setAddingPackingName,
        setIsOptimizing,
        setIsQueryingTransit,
        setTransitResult,
        setOpenLegPickerId,
        draggedPlaceId,
        setDraggedPlaceId,
        setDragOverDayIdx,
        newAltName,
        setNewAltName,
        newAltNotes,
        setNewAltNotes,
        setAddingAltPlaceId,
        setExpandedAltPlaceIds,
        undoManagerRef,
        handleQuickMoveDay,
        onRouteCalculated,
        t,
    });

    const roadTripSchedule = useMemo(() => {
        if (!roadTripEnabled || activeDayPlaces.length === 0) return null;
        return computeRoadTripSchedule(activeDayPlaces, {
            dayStartTime: roadTripStart,
            dayEndTime: roadTripEnd,
            defaultDwellMin: Number(roadTripDwell) || 45,
        });
    }, [roadTripEnabled, activeDayPlaces, roadTripStart, roadTripEnd, roadTripDwell]);

    const dayNavLinks = useMemo(() => {
        const modeCounts = { driving: 0, walking: 0, transit: 0 };
        activeDayPlaces.forEach((p) => {
            const m = String(p?.travelModeToNext || '').toLowerCase();
            if (m === 'transit' || m === 'walking' || m === 'driving') {
                modeCounts[m] += 1;
            }
        });
        let dominantMode = 'driving';
        if (modeCounts.transit > modeCounts.driving && modeCounts.transit >= modeCounts.walking) {
            dominantMode = 'transit';
        } else if (modeCounts.walking > modeCounts.driving && modeCounts.walking > modeCounts.transit) {
            dominantMode = 'walking';
        }
        return getDayNavigationLinks(activeDayPlaces, dominantMode);
    }, [activeDayPlaces]);
    const hasDayTimeInversion = useMemo(() => {
        if (activeDayPlaces.length < 2) return false;
        for (let i = 0; i < activeDayPlaces.length - 1; i++) {
            const cur = activeDayPlaces[i];
            const nxt = activeDayPlaces[i + 1];
            if (areDisjointMemberGroups(cur, nxt)) continue;
            const cMin = parseTimeToMinutes(cur.time);
            const nMin = parseTimeToMinutes(nxt.time);
            if (cMin !== null && nMin !== null && nMin < cMin) return true;
        }
        return false;
    }, [activeDayPlaces]);

    // 當晚住宿與換宿自動偵測（貼心管家提示）
    const hotelSwitchInfo = useMemo(() => {
        const dateStr = activeDayInfo?.date;
        if (!dateStr || !Array.isArray(dayReservations) || dayReservations.length === 0) return null;
        const hotels = dayReservations.filter((r) => r.type === 'hotel' || r.type === 'accommodation');
        if (hotels.length === 0) return null;
        const getCheckIn = (r) => r.accommodationDetails?.checkInDate?.slice(0, 10) || r.startDate?.slice(0, 10) || '';
        const getCheckOut = (r) => r.accommodationDetails?.checkOutDate?.slice(0, 10) || r.endDate?.slice(0, 10) || '';
        const checkoutHotel = hotels.find((r) => getCheckOut(r) === dateStr) || null;
        const checkinHotel = hotels.find((r) => getCheckIn(r) === dateStr) || null;
        const stayingHotel = hotels.find((r) => {
            const ci = getCheckIn(r);
            const co = getCheckOut(r);
            return ci && co && dateStr >= ci && dateStr < co;
        }) || checkinHotel;

        if (checkoutHotel && checkinHotel && checkoutHotel.id !== checkinHotel.id) {
            return { type: 'switch', checkoutHotel, checkinHotel };
        }
        if (stayingHotel) {
            return { type: checkinHotel && checkinHotel.id === stayingHotel.id ? 'checkin' : 'stay', hotel: stayingHotel };
        }
        if (checkoutHotel) {
            return { type: 'checkout', hotel: checkoutHotel };
        }
        return null;
    }, [activeDayInfo?.date, dayReservations]);

    // 當日早晨出發飯店（供第 1 站智慧導航預設「飯店 → 第 1 站」使用）
    const morningHotelOrigin = useMemo(() => {
        if (!hotelSwitchInfo) return null;
        const rawHotel = hotelSwitchInfo.type === 'switch'
            ? hotelSwitchInfo.checkoutHotel
            : (hotelSwitchInfo.type === 'stay' || hotelSwitchInfo.type === 'checkout')
                ? hotelSwitchInfo.hotel
                : null;
        if (!rawHotel || isCancelledPlace(rawHotel)) return null;
        const hCoords = parseValidCoordPair(rawHotel.lat, rawHotel.lng);
        return {
            id: rawHotel.id,
            name: rawHotel.accommodationDetails?.hotelName || rawHotel.title || '',
            address: rawHotel.accommodationDetails?.address || rawHotel.location || '',
            lat: hCoords ? hCoords.lat : null,
            lng: hCoords ? hCoords.lng : null,
        };
    }, [hotelSwitchInfo]);

    // ── 地點搜尋與加入（支援地理加權、AbortController 防競態、樂觀即時寫入與背景維基富化） ──
    const searchAbortRef = useRef(null);
    const [modalCollections, setModalCollections] = useState([]);

    useEffect(() => {
        if (!isAddModalOpen) {
            searchAbortRef.current?.abort();
            return;
        }
        let cancelled = false;
        collectionRepo
            .getAll()
            .then((list) => {
                if (!cancelled) setModalCollections(Array.isArray(list) ? list : []);
            })
            .catch(() => {
                if (!cancelled) setModalCollections([]);
            });
        return () => {
            cancelled = true;
        };
    }, [isAddModalOpen]);

    const runPlaceSearch = useCallback(
        async (rawQuery) => {
            const q = String(rawQuery || '').trim();
            if (!q) {
                setSearchResults([]);
                return;
            }
            searchAbortRef.current?.abort();
            const controller = new AbortController();
            searchAbortRef.current = controller;

            setIsSearching(true);
            try {
                const results = await searchPlaces(q, {
                    biasLat: searchBiasCenter?.lat,
                    biasLng: searchBiasCenter?.lng,
                    signal: controller.signal,
                });
                if (!controller.signal.aborted) {
                    setSearchResults(results);
                }
            } finally {
                if (!controller.signal.aborted) {
                    setIsSearching(false);
                }
            }
        },
        [searchBiasCenter]
    );

    const handleSearch = async (e) => {
        e.preventDefault();
        if (!searchQuery.trim()) return;
        await runPlaceSearch(searchQuery);
    };

    const handleAddPlace = async (result) => {
        if (isSharedView || !activeTrip?.id || !result?.name) return;
        const targetDay = Number(addPlaceTargetDayIndex);
        const targetDate = tripDays[targetDay]?.date || '';
        const coords = parseValidCoordPair(result.lat, result.lng);
        const resolvedTime = String(result.time || result.startTime || '').trim();

        const newPlace = {
            id: `place_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            tripId: activeTrip.id,
            dayIndex: targetDay,
            ...(targetDate ? { sourceDate: targetDate } : {}),
            name: result.name,
            lat: coords ? coords.lat : null,
            lng: coords ? coords.lng : null,
            address: result.cleanAddress || result.address || '',
            time: resolvedTime,
            startTime: result.startTime || resolvedTime || null,
            notes: result.notes || '',
            openingHours: result.openingHours || null,
            ...(result.googlePlaceId ? { googlePlaceId: result.googlePlaceId } : {}),
            ...(result.googleMapsUri ? { googleMapsUri: result.googleMapsUri } : {}),
            members: activeMemberFilter !== ALL_MEMBERS_VALUE ? [activeMemberFilter] : [],
            orderIndex: 0,
            isLocked: false,
            enrichment: null,
            createdAt: Date.now(),
        };

        // V-01 & V-02：同步從 dayPlacesMapRef 計算前後快照（避免 React 18 批次更新拿到空陣列未落盤），並以標準 Command 格式推入 UndoManager
        const beforeSnapshot = (dayPlacesMapRef.current[targetDay] || []).map((item, idx) => ({
            ...item,
            orderIndex: idx,
        }));
        const afterSnapshot = newPlace.startTime
            ? insertPlaceByTime(beforeSnapshot, newPlace).map((item, idx) => ({
                  ...item,
                  orderIndex: idx,
              }))
            : [...beforeSnapshot, { ...newPlace, orderIndex: beforeSnapshot.length }];

        // 同步更新 ref，避免連續快速連點加入兩筆時 orderIndex 競態
        dayPlacesMapRef.current = { ...dayPlacesMapRef.current, [targetDay]: afterSnapshot };

        await undoManagerRef.current.push(
            {
                label: `新增景點 (${newPlace.name})`,
                execute: async () => {
                    await placeItemRepo.saveBatch(afterSnapshot);
                    setDayPlacesMap((prev) => ({ ...prev, [targetDay]: afterSnapshot }));
                },
                undo: async () => {
                    await placeItemRepo.delete(newPlace.id);
                    if (beforeSnapshot.length > 0) {
                        await placeItemRepo.saveBatch(beforeSnapshot);
                    }
                    setDayPlacesMap((prev) => ({ ...prev, [targetDay]: beforeSnapshot }));
                },
            },
            true
        );

        const targetDayInfo = tripDays[targetDay];
        const dayLabel = targetDayInfo
            ? `Day ${targetDayInfo.dayIndex} (${formatDateWithWeekday(targetDayInfo.date, lang)})`
            : `Day ${targetDay + 1}`;
        toast.success(`已將「${newPlace.name}」排入 ${dayLabel}`);

        // V-03：背景非同步補齊維基百科富化；寫回前重讀最新記錄，避免覆蓋編輯或復活已刪除景點
        enrichPlaceWithWikipedia(newPlace.name)
            .then(async (enrichment) => {
                if (!enrichment) return;
                const latest = await placeItemRepo.get(newPlace.id);
                if (!latest) return;
                const enrichedPlace = { ...latest, enrichment };
                await placeItemRepo.save(enrichedPlace);
                setDayPlacesMap((prev) => ({
                    ...prev,
                    [targetDay]: (prev[targetDay] || []).map((p) =>
                        p.id === newPlace.id ? { ...p, enrichment } : p
                    ),
                }));
            })
            .catch(() => {});
    };

    const handleAddManualPlace = async ({ name, startTime, address, notes }) => {
        await handleAddPlace({
            name,
            startTime: startTime || null,
            address: address || '',
            notes: notes || '',
            lat: null,
            lng: null,
        });
    };

    const activeDayMeta = getWeekdayMeta(activeDayInfo?.date, lang);

    useEffect(() => {
        if (!activeTrip?.id) {
            setTripMediaFiles([]);
            return undefined;
        }
        let cancelled = false;
        (async () => {
            const localList = (await fileRepo.getByTrip(activeTrip.id).catch(() => [])).filter((f) => !f.isTrash);
            let merged = [...localList];
            const channel = String(activeTrip?.syncChannel || '').trim();
            if (channel && !isEffectivelyOffline()) {
                const { endpointUrl, apiToken, hasAuth } = resolveSyncAuthContext();
                if (endpointUrl && hasAuth) {
                    try {
                        const r2Res = await listMediaFromR2({ endpointUrl, apiToken, channel });
                        const seenR2 = new Set(localList.map((f) => f.r2MediaId).filter(Boolean));
                        for (const rm of r2Res?.items || []) {
                            if (!rm?.id || seenR2.has(rm.id)) continue;
                            merged.push({
                                id: rm.id,
                                r2MediaId: rm.id,
                                fileName: rm.fileName || rm.id,
                                mimeType: rm.contentType || 'application/octet-stream',
                                signedUrl: rm.signedUrl || null,
                                r2SignedUrl: rm.signedUrl || null,
                            });
                        }
                    } catch {
                        // 離線或未授權時靜默降級回本地附件
                    }
                }
            }
            if (!cancelled) setTripMediaFiles(merged);
        })();
        return () => {
            cancelled = true;
        };
    }, [activeTrip?.id, activeTrip?.syncChannel, dataVersion]);

    const tripIsOngoing = useMemo(() => isTripOngoing(activeTrip), [activeTrip]);

    const handleVotePlace = useCallback(async (placeId, kind = 'up') => {
        if (isSharedView || !placeId) return;
        const dayKey = Number(selectedDayIndex);
        const list = Array.isArray(dayPlacesMap[dayKey]) ? dayPlacesMap[dayKey] : [];
        const target = list.find((p) => p.id === placeId);
        if (!target) return;
        const voter = currentVoterId || 'local';
        const otherKind = kind === 'up' ? 'down' : 'up';
        const curList = Array.isArray(target.reactions?.[kind]) ? target.reactions[kind] : [];
        const otherList = Array.isArray(target.reactions?.[otherKind]) ? target.reactions[otherKind] : [];
        const adding = !curList.includes(voter);
        const nextList = adding ? [...curList, voter] : curList.filter((id) => id !== voter);
        const nextOther = adding ? otherList.filter((id) => id !== voter) : otherList;
        const updated = {
            ...target,
            reactions: { ...(target.reactions || {}), [kind]: nextList, [otherKind]: nextOther },
        };
        setDayPlacesMap((prev) => ({
            ...prev,
            [dayKey]: (prev[dayKey] || []).map((p) => (p.id === placeId ? updated : p)),
        }));
        await placeItemRepo.save(updated).catch(() => {});
    }, [isSharedView, dayPlacesMap, selectedDayIndex, currentVoterId]);

    const handleAddPlaceComment = useCallback(async (placeId, text) => {
        if (isSharedView) return;
        const clean = String(text || '').trim().slice(0, 300);
        if (!placeId || !clean) return;
        const dayKey = Number(selectedDayIndex);
        const list = Array.isArray(dayPlacesMap[dayKey]) ? dayPlacesMap[dayKey] : [];
        const target = list.find((p) => p.id === placeId);
        if (!target) return;
        const nextComments = [
            ...(Array.isArray(target.comments) ? target.comments : []),
            {
                id: createStableId('cmt'),
                author: activeMemberFilter && activeMemberFilter !== 'all' ? activeMemberFilter : '我',
                text: clean,
                createdAt: new Date().toISOString(),
            },
        ].slice(-50);
        const updated = { ...target, comments: nextComments };
        setDayPlacesMap((prev) => ({
            ...prev,
            [dayKey]: (prev[dayKey] || []).map((p) => (p.id === placeId ? updated : p)),
        }));
        await placeItemRepo.save(updated).catch(() => {});
    }, [isSharedView, dayPlacesMap, selectedDayIndex, activeMemberFilter]);

    const handleQuickDelayRecovery = useCallback(async (delayMin = 30) => {
        if (isSharedView) return;
        const res = computeDelayRecovery(fullActiveDayPlaces, delayMin);
        if (res.shiftedCount === 0) {
            toast.info('今日沒有可順延的未鎖定站點');
            return;
        }
        const dayKey = Number(selectedDayIndex);
        const beforeSnapshot = (dayPlacesMap[dayKey] || []).map((p) => ({ ...p }));
        const shiftedClean = res.updatedPlaces
            .filter((p) => p.shifted)
            .map(({ shifted: _s, originalTime: _o, ...rest }) => rest);
        const byId = new Map(shiftedClean.map((p) => [p.id, p]));
        const afterSnapshot = beforeSnapshot.map((p) => byId.get(p.id) || p);

        await undoManagerRef.current.push({
            label: `延誤順延 +${delayMin} 分`,
            execute: async () => {
                setDayPlacesMap((prev) => ({ ...prev, [dayKey]: afterSnapshot }));
                await placeItemRepo.saveBatch(shiftedClean).catch(() => {});
            },
            undo: async () => {
                setDayPlacesMap((prev) => ({ ...prev, [dayKey]: beforeSnapshot }));
                await placeItemRepo.saveBatch(beforeSnapshot).catch(() => {});
            },
        }, true);

        if (res.collisions.length > 0) {
            toast.warning(`已順延 ${res.shiftedCount} 站（可 Ctrl+Z 復原），注意與鎖定點「${res.collisions[0].name}」時間衝突`);
        } else {
            toast.success(`已順延 ${res.shiftedCount} 站 (+${delayMin} 分鐘，鎖定點不動，可 Ctrl+Z 復原)`);
        }
    }, [isSharedView, fullActiveDayPlaces, selectedDayIndex, dayPlacesMap]);

    if (isCompanionMode && activeTrip) {
        return (
            <Suspense fallback={null}>
            <LiveTripCompanionView
                activeTrip={activeTrip}
                dayDate={activeDayInfo.date}
                dayIndex={selectedDayIndex}
                places={activeDayPlaces}
                reservations={unifiedReservations || reservations}
                mediaFiles={tripMediaFiles}
                isOngoing={tripIsOngoing}
                onExit={() => setIsCompanionMode(false)}
                onPlacesMutated={() => {
                    if (activeTrip?.id) {
                        placeItemRepo.getByTrip(activeTrip.id).then((all) => {
                            const grouped = {};
                            (all || []).forEach((p) => {
                                const d = Number(p.dayIndex ?? 0);
                                if (!grouped[d]) grouped[d] = [];
                                grouped[d].push(p);
                            });
                            Object.keys(grouped).forEach((k) => {
                                grouped[k].sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));
                            });
                            setDayPlacesMap(grouped);
                        }).catch(() => {});
                    }
                }}
            />
            </Suspense>
        );
    }

    return (
        <div className="space-y-2.5 sm:space-y-4">
            {/* ⭐1 旅途進行中自動置頂「隨身模式」快捷條（手機端收斂至 Sticky 日期條內以省首屏高度） */}
            {!isSharedView && activeTrip && fullActiveDayPlaces.length > 0 && (
                <div className="flex justify-end">
                    <button
                        type="button"
                        onClick={() => handleQuickDelayRecovery(30)}
                        className="min-h-[36px] sm:min-h-0 px-3 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-800 text-[11px] font-bold transition"
                        title="將今日未鎖定站點智慧順延 30 分鐘（保留新幹線與訂位鎖定點，支援 Ctrl+Z 復原）"
                    >
                        ⚡ 行程延誤 +30 分
                    </button>
                </div>
            )}
            {!isSharedView && activeTrip && (
                <div className={`hidden sm:flex items-center justify-between gap-2 px-3 py-2 rounded-xl border ${
                    tripIsOngoing
                        ? 'bg-gradient-to-r from-indigo-600 to-violet-600 text-white border-indigo-500 shadow-sm'
                        : 'bg-indigo-50/90 dark:bg-indigo-950/50 text-indigo-900 dark:text-indigo-200 border-indigo-200/80 dark:border-indigo-800/70'
                }`}>
                    <div className="text-xs font-bold truncate">
                        {tripIsOngoing ? `🧭 ${t('companion.ongoingBanner')}` : `🧭 ${t('companion.previewBanner')}`}
                    </div>
                    <button
                        type="button"
                        onClick={() => {
                            if (tripIsOngoing) {
                                setSelectedDayIndex(resolveTodayDayIndex(tripDays, getTodayIsoDate(new Date(), inferDestinationTimeZone(activeTrip))));
                            }
                            setIsCompanionMode(true);
                        }}
                        className={`px-3 py-1 rounded-lg text-[11px] font-extrabold shrink-0 transition ${
                            tripIsOngoing
                                ? 'bg-white text-indigo-700 hover:bg-indigo-50'
                                : 'bg-indigo-600 hover:bg-indigo-700 text-white'
                        }`}
                    >
                        {tripIsOngoing ? t('companion.enterLiveBtn') : t('companion.enterPreviewBtn')}
                    </button>
                </div>
            )}

            {/* 1. 每日標籤橫向滑動列（U4 抽離為 DayTabsStrip） */}
            <DayTabsStrip
                tripDays={tripDays}
                lang={lang}
                selectedDayIndex={selectedDayIndex}
                dayPlacesMap={dayPlacesMap}
                activeMemberFilter={activeMemberFilter}
                dayTabRefs={dayTabRefs}
                dragOverDayIdx={dragOverDayIdx}
                onSelectDay={(idx) => {
                    setSelectedDayIndex(idx);
                    setRouteStats(null);
                    setLegStatsMap({});
                    setOpenLegPickerId(null);
                }}
                onDragOverDay={setDragOverDayIdx}
                onDragLeaveDay={() => setDragOverDayIdx(null)}
                onDropOnDay={handleDropOnDayTab}
                onOpenCompanion={!isSharedView && activeTrip ? () => {
                    if (tripIsOngoing) {
                        setSelectedDayIndex(resolveTodayDayIndex(tripDays, getTodayIsoDate(new Date(), inferDestinationTimeZone(activeTrip))));
                    }
                    setIsCompanionMode(true);
                } : null}
                companionBtnLabel={tripIsOngoing ? t('companion.enterLiveBtn') : t('companion.enterPreviewBtn')}
                tripIsOngoing={tripIsOngoing}
            />

            {/* 2. 當日頂部卡片：日期含星期、天氣預報、穿搭建議與住宿提示 */}
            <DayWeatherAndHotelHeader
                activeDayInfo={activeDayInfo}
                activeDayMeta={activeDayMeta}
                placesCount={activeDayPlaces.length}
                routeStats={routeStats}
                currentWeather={currentWeather}
                currentDayLocation={currentDayLocation}
                showOutfitAdvice={showOutfitAdvice}
                onToggleOutfitAdvice={() => setShowOutfitAdvice((v) => !v)}
                onCloseOutfitAdvice={() => setShowOutfitAdvice(false)}
                existingPackingItems={existingPackingItems}
                addingPackingName={addingPackingName}
                onAddOutfitPackingItem={handleAddOutfitPackingItem}
                hotelSwitchInfo={hotelSwitchInfo}
                onOpenTaxiCard={setTaxiCardTarget}
                t={t}
            />

            {/* 2.5 當日交通、住宿與活動整合時序卡片 */}
            <DayReservationsBanner
                dayReservations={dayReservations}
                unmergedDayActivities={unmergedDayActivities}
                activeDayDate={activeDayInfo.date}
                onSyncDayActivities={handleSyncDayActivitiesToTimeline}
                onSyncAllTripActivities={handleSyncAllTripActivitiesToTimeline}
            />

            {/* 3. 工具列與公路旅行面板（U4 抽離為 DayTimelineToolbar） */}
            <DayTimelineToolbar
                undoState={undoState}
                onUndo={handleUndo}
                onRedo={handleRedo}
                isOptimizing={isOptimizing}
                activeDayPlaces={activeDayPlaces}
                onOptimizeTSP={handleOptimizeTSP}
                hasDayTimeInversion={hasDayTimeInversion}
                onSortByTime={handleSortByTime}
                onRecalculateTimeline={handleRecalculateTimeline}
                onCalculateOSRM={handleCalculateOSRM}
                isQueryingTransit={isQueryingTransit}
                onQueryTransit={handleQueryTransit}
                roadTripEnabled={roadTripEnabled}
                onToggleRoadTrip={() => setRoadTripEnabled((v) => !v)}
                roadTripStart={roadTripStart}
                roadTripEnd={roadTripEnd}
                roadTripDwell={roadTripDwell}
                onChangeRoadTripStart={setRoadTripStart}
                onChangeRoadTripEnd={setRoadTripEnd}
                onChangeRoadTripDwell={setRoadTripDwell}
                roadTripSchedule={roadTripSchedule}
                dayNavLinks={dayNavLinks}
                onOpenAddPlace={() => {
                    setAddPlaceTargetDayIndex(selectedDayIndex);
                    setIsAddModalOpen(true);
                }}
            />

            {/* 3.3 Transitous ＋ 按需 Google Routes 逐段大眾運輸規劃結果卡片 */}
            <DayTransitPanel
                transitResult={transitResult}
                onClose={() => setTransitResult(null)}
                googleProxyEnabled={googleProxyEnabled}
                queryingGoogleLegIndex={queryingGoogleLegIndex}
                onQueryGoogleLeg={handleQueryGoogleTransitLeg}
                onLogFare={handleLogTransitFare}
                onEditPlace={handleOpenEditPlace}
            />

            {/* F2：雨天 Plan B 預覽勾選與批次切換橫幅（U4 抽離為獨立子元件） */}
            <RainyPlanBBanner
                rainySwapPlan={rainySwapPlan}
                showPreview={showRainyPlanBPreview}
                checkedMap={rainyCheckedMap}
                selectedAltMap={rainySelectedAltMap}
                onTogglePreview={handleOpenRainyPlanBPreview}
                onToggleChecked={(placeId, checked) =>
                    setRainyCheckedMap((prev) => ({ ...prev, [placeId]: checked }))
                }
                onSelectAlt={(placeId, altId) =>
                    setRainySelectedAltMap((prev) => ({ ...prev, [placeId]: altId }))
                }
                onCancel={() => setShowRainyPlanBPreview(false)}
                onConfirmSwap={handleConfirmBatchRainySwap}
            />

            {/* 4. 景點列表 (依 orderIndex 排序；手機支援左右滑動切換天數，底部預留空間避免被導覽列與 FAB 遮擋) */}
            <div
                className="space-y-2.5 pb-24 md:pb-4"
                onTouchStart={handleTimelineTouchStart}
                onTouchEnd={handleTimelineTouchEnd}
            >
                {activeDayPlaces.length === 0 ? (
                    <div className="bg-white dark:bg-slate-900 rounded-xl p-8 text-center text-slate-400 border border-gray-200 dark:border-slate-700 border-dashed">
                        <MapPin className="w-10 h-10 mx-auto mb-2 text-slate-300 dark:text-slate-600" />
                        <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">{t('timeline.emptyTitle')}</p>
                        <p className="text-xs text-slate-400 mt-1">{t('timeline.emptySubtitle')}</p>
                        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                            {!isSharedView && (
                                <>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setAddPlaceTargetDayIndex(selectedDayIndex);
                                            setIsAddModalOpen(true);
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 dark:bg-indigo-600 hover:bg-indigo-600 dark:hover:bg-indigo-500 text-white text-xs font-bold shadow-sm transition cursor-pointer"
                                    >
                                        <span>＋ {t('timeline.addPlaceBtn', '加入景點')}</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => window.dispatchEvent(new CustomEvent('treklite:open-ai-assistant'))}
                                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 text-indigo-700 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-800 text-xs font-bold transition cursor-pointer"
                                    >
                                        <Sparkles className="w-3.5 h-3.5" />
                                        <span>{t('timeline.askAiDraft', '請 AI 規劃今日行程')}</span>
                                    </button>
                                </>
                            )}
                            {unmergedDayActivities.length > 0 && (
                                <button
                                    type="button"
                                    onClick={handleSyncDayActivitiesToTimeline}
                                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shadow-sm transition cursor-pointer"
                                >
                                    <Sparkles className="w-3.5 h-3.5 text-amber-200" />
                                    <span>{t('timeline.syncUnmergedBtn', { count: unmergedDayActivities.length })}</span>
                                </button>
                            )}
                        </div>
                    </div>
                ) : (
                    activeDayPlaces.map((place, idx) => {
                        let prevPlace = null;
                        for (let k = idx - 1; k >= 0; k -= 1) {
                            if (activeDayPlaces[k] && !isCancelledPlace(activeDayPlaces[k])) {
                                prevPlace = activeDayPlaces[k];
                                break;
                            }
                        }
                        return (
                        <DayPlaceCard
                            key={place.id}
                            place={place}
                            idx={idx}
                            totalPlaces={activeDayPlaces.length}
                            prevPlace={prevPlace}
                            dayHotel={prevPlace ? null : morningHotelOrigin}
                            nextPlace={activeDayPlaces[idx + 1] || null}
                            activeDayDate={activeDayInfo.date}
                            selectedDayIndex={selectedDayIndex}
                            tripDays={tripDays}
                            rtStop={roadTripSchedule?.stops?.[idx]}
                            legStat={legStatsMap[place.id]}
                            cascadeWarn={cascadeWarningsMap[place.id] || null}
                            draggedPlaceId={draggedPlaceId}
                            openNavPlaceId={openNavPlaceId}
                            openLegPickerId={openLegPickerId}
                            isAltsExpanded={Boolean(expandedAltPlaceIds[place.id] || addingAltPlaceId === place.id)}
                            isAddingAlt={addingAltPlaceId === place.id}
                            currentVoterId={currentVoterId}
                            newAltName={newAltName}
                            newAltNotes={newAltNotes}
                            onDragStart={setDraggedPlaceId}
                            onDragEnd={() => { setDraggedPlaceId(null); setDragOverDayIdx(null); }}
                            onDropOnPlace={handleDropOnPlace}
                            onToggleNavMenu={(id) => setOpenNavPlaceId((prev) => (prev === id ? null : id))}
                            onCloseNavMenu={() => setOpenNavPlaceId(null)}
                            onOpenTaxiCard={setTaxiCardTarget}
                            onOpenTicketDrawer={setTicketDrawerPlace}
                            onToggleAltsExpand={(id) => setExpandedAltPlaceIds((prev) => ({ ...prev, [id]: !prev[id] }))}
                            onToggleAddAltForm={(id) => {
                                setAddingAltPlaceId((prev) => (prev === id ? null : id));
                                setExpandedAltPlaceIds((prev) => ({ ...prev, [id]: true }));
                            }}
                            onToggleAltVote={handleToggleAltVote}
                            onSwapAlternative={handleSwapAlternative}
                            onRemoveAlternative={handleRemoveAlternative}
                            onChangeNewAltName={setNewAltName}
                            onChangeNewAltNotes={setNewAltNotes}
                            onAddAlternative={handleAddAlternative}
                            onCancelAddAlt={() => {
                                setAddingAltPlaceId(null);
                                setNewAltName('');
                                setNewAltNotes('');
                            }}
                            onQuickMoveDay={handleQuickMoveDay}
                            onToggleLock={handleToggleLock}
                            onMoveOrder={handleMoveOrder}
                            onOpenEditPlace={handleOpenEditPlace}
                            onDeletePlace={handleDeletePlace}
                            onToggleLegPicker={(id) => setOpenLegPickerId((prev) => (prev === id ? null : id))}
                            onSortByTime={handleSortByTime}
                            onSetLegMode={handleSetLegMode}
                            onVotePlace={isSharedView ? null : handleVotePlace}
                            onAddPlaceComment={isSharedView ? null : handleAddPlaceComment}
                        />
                        );
                    })
                )}
            </div>

            {/* 5. 新增景點 Modal（按需懶載入瘦身首屏） */}
            {isAddModalOpen && (
                <Suspense fallback={null}>
                    <AddPlaceModal
                        isOpen={isAddModalOpen}
                        onClose={() => setIsAddModalOpen(false)}
                        tripDays={tripDays}
                        targetDayIndex={addPlaceTargetDayIndex}
                        onTargetDayChange={setAddPlaceTargetDayIndex}
                        searchQuery={searchQuery}
                        onSearchQueryChange={setSearchQuery}
                        isSearching={isSearching}
                        searchResults={searchResults}
                        onSearchSubmit={handleSearch}
                        onAutoSearch={runPlaceSearch}
                        onSelectResult={handleAddPlace}
                        collections={modalCollections}
                        onAddManualPlace={handleAddManualPlace}
                        biasLat={searchBiasCenter?.lat}
                        biasLng={searchBiasCenter?.lng}
                    />
                </Suspense>
            )}

            {/* 6. 修改景點 Modal（按需懶載入瘦身首屏） */}
            {editingPlace && (
                <Suspense fallback={null}>
                    <EditPlaceModal
                        editingPlace={editingPlace}
                        onClose={handleCloseEditPlace}
                        onSubmit={handleSaveEditPlace}
                        tripDays={tripDays}
                        selectedDayIndex={selectedDayIndex}
                        editPlaceDayIndex={editPlaceDayIndex}
                        setEditPlaceDayIndex={setEditPlaceDayIndex}
                        editPlaceTime={editPlaceTime}
                        setEditPlaceTime={setEditPlaceTime}
                        editPlaceDurationMin={editPlaceDurationMin}
                        setEditPlaceDurationMin={setEditPlaceDurationMin}
                        editCascadeFollowing={editCascadeFollowing}
                        setEditCascadeFollowing={setEditCascadeFollowing}
                        editPlaceName={editPlaceName}
                        setEditPlaceName={setEditPlaceName}
                        editPlaceAddress={editPlaceAddress}
                        setEditPlaceAddress={setEditPlaceAddress}
                        editPlaceLat={editPlaceLat}
                        setEditPlaceLat={setEditPlaceLat}
                        editPlaceLng={editPlaceLng}
                        setEditPlaceLng={setEditPlaceLng}
                        isGeocodingEditPlace={isGeocodingEditPlace}
                        onRegeocodePlace={handleRegeocodeEditPlace}
                        isGoogleGeocodingEditPlace={isGoogleGeocodingEditPlace}
                        onGoogleGeocodePlace={handleGoogleGeocodeEditPlace}
                        geocodeCandidates={editGeocodeCandidates}
                        geocodeQueryUsed={editGeocodeQueryUsed}
                        geocodeTarget={editGeocodeTarget}
                        onApplyGeocodeCandidate={handleApplyGeocodeCandidate}
                        searchBiasCenter={searchBiasCenter}
                        showOhSection={showOhSection}
                        setShowOhSection={setShowOhSection}
                        editOhIs24h={editOhIs24h}
                        setEditOhIs24h={setEditOhIs24h}
                        editOhOpen={editOhOpen}
                        setEditOhOpen={setEditOhOpen}
                        editOhClose={editOhClose}
                        setEditOhClose={setEditOhClose}
                        editOhClosedDays={editOhClosedDays}
                        setEditOhClosedDays={setEditOhClosedDays}
                        editOhRawOsm={editOhRawOsm}
                        isFetchingOsmOh={isFetchingOsmOh}
                        onLookupOsmHours={handleLookupOsmHours}
                        googleProxyEnabled={googleProxyEnabled}
                        isFetchingGoogleEnrich={isFetchingGoogleEnrich}
                        onLookupGoogleEnrich={handleLookupGoogleEnrich}
                        editGoogleRating={editGoogleRating}
                        editGoogleRatingCount={editGoogleRatingCount}
                        editGoogleEnrichedAt={editGoogleEnrichedAt}
                        editPlaceRating={editPlaceRating}
                        setEditPlaceRating={setEditPlaceRating}
                        editPlacePhotoUrl={editPlacePhotoUrl}
                        setEditPlacePhotoUrl={setEditPlacePhotoUrl}
                        onUploadCustomPhoto={handleUploadCustomPhoto}
                        availableMembers={availableMembers}
                        editPlaceMembers={editPlaceMembers}
                        setEditPlaceMembers={setEditPlaceMembers}
                        availableReservations={unifiedReservations || reservations}
                        availableMediaFiles={tripMediaFiles}
                        editLinkedReservationIds={editLinkedReservationIds}
                        setEditLinkedReservationIds={setEditLinkedReservationIds}
                        editLinkedMediaIds={editLinkedMediaIds}
                        setEditLinkedMediaIds={setEditLinkedMediaIds}
                    />
                </Suspense>
            )}

            {/* ⭐2 原地全螢幕高亮驗票抽屜 */}
            {ticketDrawerPlace && (
                <Suspense fallback={null}>
                    <PlaceTicketDrawer
                        isOpen={Boolean(ticketDrawerPlace)}
                        onClose={() => setTicketDrawerPlace(null)}
                        place={ticketDrawerPlace}
                        reservations={unifiedReservations || reservations}
                        mediaFiles={tripMediaFiles}
                    />
                </Suspense>
            )}
            {/* 7. 給計程車司機看大字地址卡（含 1,271 行指指通語料，按需懶載入） */}
            {taxiCardTarget && (
                <Suspense fallback={null}>
                    <TaxiCardModal
                        isOpen={Boolean(taxiCardTarget)}
                        onClose={() => setTaxiCardTarget(null)}
                        title={taxiCardTarget?.title}
                        address={taxiCardTarget?.address}
                        confirmationNo={taxiCardTarget?.confirmationNo}
                        subtitle={taxiCardTarget?.subtitle}
                        trip={activeTrip}
                    />
                </Suspense>
            )}
        </div>
    );
}
