/**
 * DayPlanTimeline.jsx
 * 每日日程時間軸排程器：
 * - 顯示每日行程清單 (Day 1, Day 2...)
 * - 整合 Open-Meteo 天氣預報徽章
 * - 支援 2-opt TSP 一鍵路徑最佳化 (鎖定錨點保護)
 * - 支援 OSRM 道路行車線計算與 Google Maps 外部導航
 * - 支援景點搜尋 (OSM Nominatim) 與維基百科圖文富化
 */

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { 
    Calendar, 
    Plus, 
    Sparkles, 
    Lock, 
    Unlock, 
    ArrowUp, 
    ArrowDown, 
    Trash2, 
    MapPin, 
    ExternalLink, 
    Navigation, 
    Search, 
    Loader2, 
    Check, 
    FileText,
    BookOpen,
    Plane,
    Hotel,
    Ticket,
    Tag,
    Building2,
    Edit2,
    Undo2,
    Redo2,
    Train,
    Car,
    Compass,
    Copy,
    GripVertical,
    AlertTriangle,
    Clock,
    Umbrella,
    ThumbsUp,
    ArrowLeftRight,
    Timer,
    Shirt,
    ChevronDown,
    ChevronUp
} from 'lucide-react';
import { toast } from 'sonner';
import { useTrek } from '../../contexts/TrekContext';
import { placeItemRepo, dayPlanRepo, packingRepo } from '../../services/db';
import { optimizeRouteWith2Opt, calculateTotalRouteDistance } from '../../services/map/tspService';
import { getOSRMRoute, getMultiLegRoute, getGoogleMapsRouteUrl } from '../../services/map/routeService';
import { sanitizeImageUrl, compressPlacePhoto } from '../../utils/imageSafety';
import { getStoredApiSyncConfig, uploadMediaToR2 } from '../../services/api/ingestApiService';
import { getDayNavigationLinks, getPlaceNavigationLinks } from '../../services/map/navigationLinks';
import { queryPublicTransitRoute, getGoogleMapsTransitUrl } from '../../services/map/transitousService';
import { computeRoadTripSchedule } from '../../services/map/roadTripService';
import { createUndoManager } from '../../services/trips/undoRedoService';
import { searchPlaces, enrichPlaceWithWikipedia } from '../../services/places/placeSearchService';
import { getDayWeather } from '../../services/weather/weatherService';
import { getOutfitAdvice, isPackingItemDuplicate } from '../../services/weather/outfitAdvisorService';
import { extractRegionName, getCityDefaultCoordinates, AIRPORT_COORDINATES } from '../../utils/geoUtils';
import { formatDateWithWeekday, getWeekdayMeta, parseTimeToMinutes } from '../../utils/dateHelpers';
import { hasTimeInversion, sortPlacesByTime, insertPlaceByTime } from '../../utils/placeTimeSort';
import { recalculateDayTimeline } from '../../utils/placeDurationCascade';
import {
    resolveVoterId,
    addAlternativeToPlace,
    removeAlternativeFromPlace,
    toggleAlternativeVote,
    swapPlaceWithAlternative,
} from '../../utils/placeAlternatives';
import {
    normalizeOpeningHours,
    evaluateOpeningHours,
    fetchOsmOpeningHours,
} from '../../services/places/openingHoursService';
import { getStoredTeamUser } from '../../services/auth/teamAuthService';
import { copyToClipboard } from '../../utils/clipboard';
import { TaxiCardModal } from './TaxiCardModal';
import { STORAGE_KEYS } from '../../constants/storageKeys';
import { useLocalStorage } from '../../hooks/useLocalStorage';
import { useI18n } from '../../i18n';
import { logger } from '../../utils/logger';

export default function DayPlanTimeline({ onSelectDayPlaces, onRouteCalculated, unifiedReservations = null }) {
    const { t, lang } = useI18n();
    const { activeTrip, reservations = [], dayPlans, dataVersion = 0, refreshTrips } = useTrek();
    const activeReservations = unifiedReservations || reservations;
    const [selectedDayByTrip, setSelectedDayByTrip] = useLocalStorage(STORAGE_KEYS.PLANNER_SELECTED_DAY_BY_TRIP, {});
    const [dayPlacesMap, setDayPlacesMap] = useState({}); // { [dayIndex]: places[] }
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

    // 1. 根據旅程日期生成天數列表 (Day 1...Day N)
    const tripDays = useMemo(() => {
        const days = [];
        if (activeTrip && activeTrip.startDate && activeTrip.endDate) {
            const start = new Date(activeTrip.startDate);
            const end = new Date(activeTrip.endDate);
            let curr = new Date(start);
            let idx = 1;
            while (curr <= end) {
                days.push({
                    dayIndex: idx,
                    date: curr.toISOString().slice(0, 10)
                });
                curr.setDate(curr.getDate() + 1);
                idx++;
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

    // 景點修改狀態 (支援改名、時間、停留時間、營業時間、備註、星等評分、安全自訂照片與更換所屬日程)
    const [editingPlace, setEditingPlace] = useState(null);
    const [editPlaceName, setEditPlaceName] = useState('');
    const [editPlaceTime, setEditPlaceTime] = useState('');
    const [editPlaceDurationMin, setEditPlaceDurationMin] = useState('');
    const [editCascadeFollowing, setEditCascadeFollowing] = useState(false);
    const [editOhOpen, setEditOhOpen] = useState('');
    const [editOhClose, setEditOhClose] = useState('');
    const [editOhClosedDays, setEditOhClosedDays] = useState([]);
    const [editOhIs24h, setEditOhIs24h] = useState(false);
    const [editOhRawOsm, setEditOhRawOsm] = useState('');
    const [showOhSection, setShowOhSection] = useState(false);
    const [isFetchingOsmOh, setIsFetchingOsmOh] = useState(false);
    const [editPlaceAddress, setEditPlaceAddress] = useState('');
    const [editPlaceDayIndex, setEditPlaceDayIndex] = useState(0);
    const [editPlaceRating, setEditPlaceRating] = useState(0);
    const [editPlacePhotoUrl, setEditPlacePhotoUrl] = useState('');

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

    const handleOpenEditPlace = (place) => {
        setEditingPlace(place);
        setEditPlaceName(place.name || '');
        setEditPlaceTime(place.time || '');
        setEditPlaceDurationMin(place.durationMin ? String(place.durationMin) : '');
        setEditCascadeFollowing(false);
        const normOh = normalizeOpeningHours(place.openingHours);
        setEditOhOpen(normOh?.open || '');
        setEditOhClose(normOh?.close || '');
        setEditOhClosedDays(normOh?.closedDays || []);
        setEditOhIs24h(Boolean(normOh?.is24h));
        setEditOhRawOsm(normOh?.rawOsm || '');
        setShowOhSection(Boolean(normOh && (normOh.open || normOh.close || normOh.closedDays.length > 0 || normOh.is24h || normOh.rawOsm)));
        setEditPlaceAddress(place.address || '');
        setEditPlaceDayIndex(place.dayIndex ?? selectedDayIndex);
        setEditPlaceRating(Number(place.rating) || 0);
        setEditPlacePhotoUrl(place.customPhotoUrl || '');
    };

    const handleUploadCustomPhoto = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
            const apiCfg = getStoredApiSyncConfig();
            if (apiCfg.endpointUrl && apiCfg.apiToken) {
                try {
                    const r2Res = await uploadMediaToR2({
                        endpointUrl: apiCfg.endpointUrl,
                        apiToken: apiCfg.apiToken,
                        channel: apiCfg.channel,
                        file,
                    });
                    if (r2Res?.signedUrl) {
                        setEditPlacePhotoUrl(r2Res.signedUrl);
                        toast.success('☁️ 已上傳高畫質照片至 Cloudflare R2');
                        return;
                    }
                } catch {
                    // R2 未綁定或離線時無縫回退本地壓縮 Base64
                }
            }
            const compressed = await compressPlacePhoto(file, 480, 0.75);
            setEditPlacePhotoUrl(compressed);
            toast.success('已壓縮並套用自訂景點照片');
        } catch (err) {
            toast.error(`圖片處理失敗：${err.message}`);
        } finally {
            e.target.value = '';
        }
    };

    const handleLookupOsmHours = async () => {
        if (!editingPlace) return;
        const lat = Number(editingPlace.lat);
        const lng = Number(editingPlace.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
            toast.info('此景點尚無座標，請手動填寫營業時間');
            return;
        }
        setIsFetchingOsmOh(true);
        try {
            const found = await fetchOsmOpeningHours(lat, lng, editPlaceName || editingPlace.name);
            if (!found) {
                toast.info('OSM 暫無此地點營業時間資料，請直接手動填寫');
                return;
            }
            setEditOhOpen(found.open || '');
            setEditOhClose(found.close || '');
            setEditOhClosedDays(found.closedDays || []);
            setEditOhIs24h(Boolean(found.is24h));
            setEditOhRawOsm(found.rawOsm || '');
            setShowOhSection(true);
            toast.success(found.is24h ? '已帶入 OSM 24 小時營業資訊' : `已帶入 OSM 營業時間${found.open && found.close ? ` (${found.open}–${found.close})` : ''}`);
        } finally {
            setIsFetchingOsmOh(false);
        }
    };

    const handleSaveEditPlace = async (e) => {
        e.preventDefault();
        if (!editingPlace || !editPlaceName.trim()) return;

        const safePhoto = editPlacePhotoUrl.trim() ? sanitizeImageUrl(editPlacePhotoUrl) : '';
        if (editPlacePhotoUrl.trim() && !safePhoto) {
            toast.error('圖片網址僅支援 https:// 或壓縮圖片格式');
            return;
        }

        const originDayIndex = editingPlace.dayIndex ?? selectedDayIndex;
        const targetDayIndex = Number(editPlaceDayIndex);
        const isDayChanged = targetDayIndex !== originDayIndex;
        const trimmedTime = editPlaceTime.trim();
        const isTimeChanged = trimmedTime !== String(editingPlace.time || '').trim();
        const parsedDuration = editPlaceDurationMin !== '' && Number.isFinite(Number(editPlaceDurationMin)) && Number(editPlaceDurationMin) > 0
            ? Math.min(1440, Math.round(Number(editPlaceDurationMin)))
            : null;

        const hasOpeningHours = Boolean(editOhIs24h || editOhOpen.trim() || editOhClose.trim() || editOhClosedDays.length > 0 || editOhRawOsm.trim());
        const openingHoursObj = hasOpeningHours
            ? {
                open: editOhIs24h ? '00:00' : editOhOpen.trim(),
                close: editOhIs24h ? '23:59' : editOhClose.trim(),
                closedDays: editOhIs24h ? [] : [...editOhClosedDays].sort((a, b) => a - b),
                is24h: Boolean(editOhIs24h),
                ...(editOhRawOsm.trim() ? { rawOsm: editOhRawOsm.trim() } : {}),
            }
            : null;

        const targetPlaces = dayPlacesMap[targetDayIndex] || [];
        const updated = {
            ...editingPlace,
            name: editPlaceName.trim(),
            time: trimmedTime,
            durationMin: parsedDuration,
            openingHours: openingHoursObj,
            address: editPlaceAddress.trim(),
            rating: Number(editPlaceRating) || 0,
            customPhotoUrl: safePhoto || null,
            dayIndex: targetDayIndex,
            orderIndex: isDayChanged ? targetPlaces.length : (editingPlace.orderIndex || 0)
        };

        // R-06：若同日修改時間/停留且勾選「順延後續未鎖定景點」，先依原順序執行骨牌重算（避免被 insertPlaceByTime 跳位）
        if (!isDayChanged && editCascadeFollowing) {
            const beforeSnapshot = targetPlaces.map((p) => ({ ...p }));
            const editIdx = targetPlaces.findIndex((p) => p.id === updated.id);
            const replacedList = targetPlaces.map((p) => (p.id === updated.id ? updated : p));
            const cascadeRes = recalculateDayTimeline(replacedList, legStatsMap, {
                startIndex: editIdx >= 0 ? editIdx : 0,
            });
            const afterSnapshot = cascadeRes.places;
            await undoManagerRef.current.push({
                label: '修改景點並順延時間軸',
                do: async () => {
                    await placeItemRepo.saveBatch(afterSnapshot);
                    setDayPlacesMap((prev) => ({ ...prev, [originDayIndex]: afterSnapshot }));
                },
                undo: async () => {
                    await placeItemRepo.saveBatch(beforeSnapshot);
                    setDayPlacesMap((prev) => ({ ...prev, [originDayIndex]: beforeSnapshot }));
                },
            });
            const warnMap = {};
            cascadeRes.warnings.forEach((w) => { warnMap[w.placeId] = w; });
            setCascadeWarningsMap(warnMap);
            setEditingPlace(null);
            toast.success(
                cascadeRes.warnings.length > 0
                    ? `已更新並順延後續站點（另有 ${cascadeRes.warnings.length} 處鎖定/跨日提醒，可 Ctrl+Z 復原）`
                    : `已更新「${updated.name}」並順延後續未鎖定站點（可 Ctrl+Z 復原）`
            );
            return;
        }

        const shouldAutoPosition = (isDayChanged && parseTimeToMinutes(trimmedTime) !== null)
            || (!isDayChanged && isTimeChanged && parseTimeToMinutes(trimmedTime) !== null);

        if (isDayChanged) {
            const updatedTarget = shouldAutoPosition
                ? insertPlaceByTime(targetPlaces, updated)
                : [...targetPlaces.filter((p) => p.id !== updated.id), updated].map((p, idx) => ({ ...p, orderIndex: idx }));
            await placeItemRepo.saveBatch(updatedTarget);
            setDayPlacesMap((prev) => ({
                ...prev,
                [originDayIndex]: (prev[originDayIndex] || []).filter((p) => p.id !== updated.id),
                [targetDayIndex]: updatedTarget,
            }));
        } else if (shouldAutoPosition) {
            const reordered = insertPlaceByTime(targetPlaces, updated);
            await placeItemRepo.saveBatch(reordered);
            setDayPlacesMap((prev) => ({
                ...prev,
                [originDayIndex]: reordered,
            }));
        } else {
            await placeItemRepo.save(updated);
            setDayPlacesMap((prev) => ({
                ...prev,
                [originDayIndex]: (prev[originDayIndex] || []).map((p) => (p.id === updated.id ? updated : p)),
            }));
        }

        setEditingPlace(null);
        if (isDayChanged) {
            const targetDayInfo = tripDays[targetDayIndex];
            const dayLabel = targetDayInfo ? `Day ${targetDayInfo.dayIndex} (${targetDayInfo.date})` : `Day ${targetDayIndex + 1}`;
            toast.success(`已將「${updated.name}」移至 ${dayLabel}`);
        } else if (shouldAutoPosition) {
            toast.success(`已更新景點並依時間排入順序：${updated.name}`);
        } else {
            toast.success(`已更新景點：${updated.name}`);
        }
    };

    // v0.5.0 功能 #1：工具列「⏱️ 依停留重算」骨牌重算（支援 Ctrl+Z 復原）
    const handleRecalculateTimeline = async () => {
        const currentPlaces = dayPlacesMap[selectedDayIndex] || [];
        if (currentPlaces.length < 2) {
            toast.info('至少需要 2 個景點才能依停留時間重算時間軸');
            return;
        }
        const beforeSnapshot = currentPlaces.map((p) => ({ ...p }));
        const cascadeRes = recalculateDayTimeline(currentPlaces, legStatsMap);
        const warnMap = {};
        cascadeRes.warnings.forEach((w) => { warnMap[w.placeId] = w; });
        setCascadeWarningsMap(warnMap);

        if (cascadeRes.changedCount === 0 && cascadeRes.warnings.length === 0) {
            toast.info('目前各站時間已與停留／交通時間吻合，無須調整');
            return;
        }

        const dayIdx = selectedDayIndex;
        const afterSnapshot = cascadeRes.places;
        await undoManagerRef.current.push({
            label: '依停留重算時間軸',
            do: async () => {
                await placeItemRepo.saveBatch(afterSnapshot);
                setDayPlacesMap((prev) => ({ ...prev, [dayIdx]: afterSnapshot }));
            },
            undo: async () => {
                await placeItemRepo.saveBatch(beforeSnapshot);
                setDayPlacesMap((prev) => ({ ...prev, [dayIdx]: beforeSnapshot }));
                setCascadeWarningsMap({});
            },
        });

        const collisionCount = cascadeRes.warnings.filter((w) => w.type === 'locked_collision').length;
        if (collisionCount > 0) {
            toast.warning(`已重算 ${cascadeRes.changedCount} 個站點，但有 ${collisionCount} 個鎖定站可能趕不上（已亮橘燈提醒，可 Ctrl+Z 復原）`);
        } else {
            toast.success(`已依停留與交通時間重算 ${cascadeRes.changedCount} 個站點（可按 Ctrl+Z 復原）`);
        }
    };

    // v0.5.0 功能 #2：雨天備案 Plan B 管理與旅伴投票
    const currentVoterId = useMemo(() => {
        const teamUser = getStoredTeamUser();
        return resolveVoterId(teamUser?.email || '');
    }, []);

    const handleAddAlternative = async (place) => {
        const name = newAltName.trim();
        if (!name) return;
        const updated = addAlternativeToPlace(place, { name, notes: newAltNotes.trim() });
        await placeItemRepo.save(updated);
        setDayPlacesMap((prev) => ({
            ...prev,
            [selectedDayIndex]: (prev[selectedDayIndex] || []).map((p) => (p.id === place.id ? updated : p)),
        }));
        setNewAltName('');
        setNewAltNotes('');
        setAddingAltPlaceId(null);
        setExpandedAltPlaceIds((prev) => ({ ...prev, [place.id]: true }));
        toast.success(`已新增 Plan B 備案：${name}`);
    };

    const handleRemoveAlternative = async (place, altId) => {
        const updated = removeAlternativeFromPlace(place, altId);
        await placeItemRepo.save(updated);
        setDayPlacesMap((prev) => ({
            ...prev,
            [selectedDayIndex]: (prev[selectedDayIndex] || []).map((p) => (p.id === place.id ? updated : p)),
        }));
    };

    const handleToggleAltVote = async (place, altId) => {
        const updated = toggleAlternativeVote(place, altId, currentVoterId);
        await placeItemRepo.save(updated);
        setDayPlacesMap((prev) => ({
            ...prev,
            [selectedDayIndex]: (prev[selectedDayIndex] || []).map((p) => (p.id === place.id ? updated : p)),
        }));
    };

    const handleSwapAlternative = async (place, altId) => {
        const beforePlace = { ...place };
        const swapped = swapPlaceWithAlternative(place, altId);
        const dayIdx = selectedDayIndex;
        await undoManagerRef.current.push({
            label: `切換 Plan B：${swapped.name}`,
            do: async () => {
                await placeItemRepo.save(swapped);
                setDayPlacesMap((prev) => ({
                    ...prev,
                    [dayIdx]: (prev[dayIdx] || []).map((p) => (p.id === swapped.id ? swapped : p)),
                }));
            },
            undo: async () => {
                await placeItemRepo.save(beforePlace);
                setDayPlacesMap((prev) => ({
                    ...prev,
                    [dayIdx]: (prev[dayIdx] || []).map((p) => (p.id === beforePlace.id ? beforePlace : p)),
                }));
            },
        });
        toast.success(`已將「${swapped.name}」切換為主行程（原「${beforePlace.name}」退回備案，可 Ctrl+Z 復原）`);
    };

    // v0.5.0 功能 #8：穿搭建議一鍵加入行李清單（R-04 對齊 packingRepo + itemName 去重）
    const handleAddOutfitPackingItem = async (suggested) => {
        if (!activeTrip?.id || !suggested?.itemName) return;
        setAddingPackingName(suggested.itemName);
        try {
            const existing = await packingRepo.getByTrip(activeTrip.id);
            if (isPackingItemDuplicate(existing, suggested.itemName)) {
                toast.info(`行李清單中已有「${suggested.itemName}」`);
                return;
            }
            const newPackItem = {
                id: `pack_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                tripId: activeTrip.id,
                category: suggested.category || 'clothes',
                itemName: suggested.itemName,
                notes: suggested.notes || '',
                isPacked: false,
                assignee: '全體',
                visibilityTier: 'all',
                weightGrams: Number(suggested.weightGrams) || 150,
                bagName: '隨身背包',
                createdAt: Date.now(),
            };
            await packingRepo.save(newPackItem);
            setExistingPackingItems((prev) => [...prev, newPackItem]);
            toast.success(`已將「${suggested.itemName}」加入行李清單`);
        } catch (err) {
            toast.error(`加入行李清單失敗：${err?.message || '請稍後再試'}`);
        } finally {
            setAddingPackingName(null);
        }
    };

    // 快速換日（直接由卡片選取，若有時間則自動依時間插入，支援 Ctrl+Z 復原）
    const handleQuickMoveDay = async (place, targetDayIndex) => {
        const originDayIndex = place.dayIndex ?? selectedDayIndex;
        if (targetDayIndex === originDayIndex) return;

        const targetPlaces = dayPlacesMap[targetDayIndex] || [];
        const beforePlace = { ...place, dayIndex: originDayIndex };
        const beforeTargetSnapshot = targetPlaces.map((p, idx) => ({ ...p, orderIndex: idx }));
        const movedPlace = {
            ...place,
            dayIndex: targetDayIndex,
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

    // 2. 載入景點資料
    useEffect(() => {
        if (!activeTrip) return;
        async function loadPlaces() {
            const allPlaces = await placeItemRepo.getByTrip(activeTrip.id);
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

            setDayPlacesMap(mapping);
        }
        loadPlaces();
    }, [activeTrip?.id, dataVersion]);

    // 3. 當選中特定天時，將該天景點傳遞給父層地圖視窗
    useEffect(() => {
        const currentPlaces = dayPlacesMap[selectedDayIndex] || [];
        if (onSelectDayPlaces) {
            onSelectDayPlaces(currentPlaces);
        }
    }, [selectedDayIndex, dayPlacesMap, onSelectDayPlaces]);

    const activeDayPlaces = dayPlacesMap[selectedDayIndex] || [];
    const activeDayInfo = tripDays[selectedDayIndex] || { dayIndex: 1, date: activeTrip?.startDate };

    // ── 整合當日預訂 (機票、飯店、以及尚未轉入當日景點列表之活動) ──────────────────────────
    const dayReservations = useMemo(() => {
        if (!activeDayInfo?.date || !activeReservations || activeReservations.length === 0) return [];
        const dateStr = activeDayInfo.date;
        const placeNameSet = new Set((activeDayPlaces || []).map(p => (p.name || '').trim()));
        const placeIdSet = new Set((activeDayPlaces || []).flatMap(p => [p.id, p.activityId].filter(Boolean)));

        return activeReservations.filter(r => {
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
            // 若該活動已存在於下方當日景點排程列表 (activeDayPlaces)，不再重複顯示於頂部黑框
            if (
                (r.legacyId && (placeIdSet.has(r.legacyId) || placeIdSet.has(`place_${r.legacyId}`))) ||
                (r.title && placeNameSet.has(r.title.trim()))
            ) {
                return false;
            }
            const eventDate = r.activityDetails?.date?.slice(0, 10) || r.startDate?.slice(0, 10);
            return eventDate === dateStr;
        });
    }, [activeDayInfo?.date, activeReservations, activeDayPlaces]);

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
            const rawLat = res.activityDetails?.lat ?? res.lat;
            const rawLng = res.activityDetails?.lng ?? res.lng;
            const lat = rawLat !== undefined && rawLat !== null && rawLat !== '' && Number.isFinite(Number(rawLat)) ? Number(rawLat) : null;
            const lng = rawLng !== undefined && rawLng !== null && rawLng !== '' && Number.isFinite(Number(rawLng)) ? Number(rawLng) : null;
            const actTime = res.activityDetails?.time || res.time || (res.startDate && res.startDate.includes('T') ? res.startDate.slice(11, 16) : '');
            return {
                id: res.legacyId ? `place_${res.legacyId}` : `place_${res.id || `${Date.now()}_${idx}`}`,
                activityId: res.legacyId || res.id,
                tripId: activeTrip.id,
                dayIndex: dayIdx,
                name: (res.title || '未命名活動').trim(),
                lat,
                lng,
                address: res.activityDetails?.location || res.location || res.address || '',
                notes: res.notes || '',
                time: actTime,
                category: res.activityDetails?.category || res.category || 'attraction',
                isLocked: false,
                orderIndex: currentPlaces.length + idx,
                createdAt: Date.now(),
            };
        });

        const merged = sortPlacesByTime([...currentPlaces, ...converted]);
        await undoManagerRef.current.push({
            label: `同步 ${converted.length} 筆活動至時間軸`,
            do: async () => {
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
        });
        toast.success(`已將 ${converted.length} 筆當日活動整合進時間軸（支援停留重算、Plan B 與 Ctrl+Z 復原）`);
    };

    // UX-01：一鍵將整趟旅程「所有尚無整合的活動」一次同步進對應日期的時間軸
    const handleSyncAllTripActivitiesToTimeline = async () => {
        if (!activeTrip?.id || !Array.isArray(activeReservations) || activeReservations.length === 0) return;
        const dateToDayIdx = new Map(tripDays.map((d, idx) => [d.date, idx]));
        const nextMap = { ...dayPlacesMap };
        const allNewPlaces = [];

        activeReservations.forEach((res, idx) => {
            if (!res || res.type === 'flight' || res.type === 'hotel' || res.type === 'accommodation') return;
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
            const rawLat = res.activityDetails?.lat ?? res.lat;
            const rawLng = res.activityDetails?.lng ?? res.lng;
            const lat = rawLat !== undefined && rawLat !== null && rawLat !== '' && Number.isFinite(Number(rawLat)) ? Number(rawLat) : null;
            const lng = rawLng !== undefined && rawLng !== null && rawLng !== '' && Number.isFinite(Number(rawLng)) ? Number(rawLng) : null;
            const actTime = res.activityDetails?.time || res.time || (res.startDate && res.startDate.includes('T') ? res.startDate.slice(11, 16) : '');
            const place = {
                id: res.legacyId ? `place_${res.legacyId}` : `place_${res.id || `${Date.now()}_${idx}`}`,
                activityId: res.legacyId || res.id,
                tripId: activeTrip.id,
                dayIndex: dayIdx,
                name: (res.title || '未命名活動').trim(),
                lat,
                lng,
                address: res.activityDetails?.location || res.location || res.address || '',
                notes: res.notes || '',
                time: actTime,
                category: res.activityDetails?.category || res.category || 'attraction',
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

    // 4. 抓取當前選取日期的天氣預報 (依 currentDayLocation 動態查詢微氣候)
    useEffect(() => {
        const dayInfo = tripDays[selectedDayIndex];
        if (!dayInfo) return;
        const { lat, lng } = currentDayLocation;

        if (!weatherMap[dayInfo.date]) {
            getDayWeather(lat, lng, dayInfo.date).then(w => {
                if (w) setWeatherMap(prev => ({ ...prev, [dayInfo.date]: w }));
            });
        }
    }, [selectedDayIndex, tripDays, currentDayLocation, weatherMap]);

    const currentWeather = weatherMap[activeDayInfo.date];

    // ── 景點操作 ──────────────────────────────────────────────────────────

    const handleToggleLock = async (place) => {
        const updated = { ...place, isLocked: !place.isLocked };
        await placeItemRepo.save(updated);
        setDayPlacesMap(prev => ({
            ...prev,
            [selectedDayIndex]: prev[selectedDayIndex].map(p => p.id === place.id ? updated : p)
        }));
    };

    const handleUndo = useCallback(async () => {
        try {
            const cmd = await undoManagerRef.current.undo();
            if (cmd) toast.info(`${t('undo.undone', '已復原上一步操作')}：${cmd.label}`);
        } catch (err) {
            logger.error('Undo failed:', err);
            toast.error('復原操作失敗');
        }
    }, [t]);

    const handleRedo = useCallback(async () => {
        try {
            const cmd = await undoManagerRef.current.redo();
            if (cmd) toast.info(`${t('undo.redone', '已重做操作')}：${cmd.label}`);
        } catch (err) {
            logger.error('Redo failed:', err);
            toast.error('重做操作失敗');
        }
    }, [t]);

    // 快捷鍵支援 Ctrl/Cmd+Z 與 Ctrl/Cmd+Shift+Z
    useEffect(() => {
        const onKeyDown = (e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
                e.preventDefault();
                if (e.shiftKey) {
                    handleRedo();
                } else {
                    handleUndo();
                }
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [handleUndo, handleRedo]);

    const handleMoveOrder = async (index, direction) => {
        const targetIndex = index + direction;
        if (targetIndex < 0 || targetIndex >= activeDayPlaces.length) return;

        const dayIdx = selectedDayIndex;
        const beforeSnapshot = activeDayPlaces.map((p, idx) => ({ ...p, orderIndex: idx }));
        const updated = [...beforeSnapshot];
        const [moved] = updated.splice(index, 1);
        updated.splice(targetIndex, 0, moved);
        const afterSnapshot = updated.map((p, idx) => ({ ...p, orderIndex: idx }));

        await undoManagerRef.current.push({
            label: `調整順序 (${moved.name})`,
            execute: async () => {
                await placeItemRepo.saveBatch(afterSnapshot);
                setDayPlacesMap((prev) => ({ ...prev, [dayIdx]: afterSnapshot }));
            },
            undo: async () => {
                await placeItemRepo.saveBatch(beforeSnapshot);
                setDayPlacesMap((prev) => ({ ...prev, [dayIdx]: beforeSnapshot }));
            },
        }, true);
    };

    const handleDeletePlace = async (id) => {
        const dayIdx = selectedDayIndex;
        const target = activeDayPlaces.find((p) => p.id === id);
        if (!target) return;

        await undoManagerRef.current.push({
            label: `刪除景點 (${target.name})`,
            execute: async () => {
                await placeItemRepo.delete(id);
                setDayPlacesMap((prev) => ({
                    ...prev,
                    [dayIdx]: (prev[dayIdx] || []).filter((p) => p.id !== id),
                }));
            },
            undo: async () => {
                await placeItemRepo.save(target);
                setDayPlacesMap((prev) => {
                    const restored = [...(prev[dayIdx] || []), target].sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));
                    return { ...prev, [dayIdx]: restored };
                });
            },
        }, true);
        toast.info(`景點「${target.name}」已移除（可按 Ctrl+Z 復原）`);
    };

    const handleQueryTransit = async () => {
        if (activeDayPlaces.length < 2) {
            toast.info('至少需要 2 個景點才能查詢大眾運輸路線');
            return;
        }
        setIsQueryingTransit(true);
        try {
            const maxLegs = Math.min(activeDayPlaces.length - 1, 10);
            const legPairs = [];
            for (let i = 0; i < maxLegs; i++) {
                legPairs.push({
                    legIndex: i + 1,
                    from: activeDayPlaces[i],
                    to: activeDayPlaces[i + 1],
                });
            }
            const results = await Promise.all(
                legPairs.map(async ({ legIndex, from, to }) => {
                    const res = await queryPublicTransitRoute(from, to);
                    return {
                        legIndex,
                        fromName: from.name || `站點 ${legIndex}`,
                        toName: to.name || `站點 ${legIndex + 1}`,
                        ...res,
                    };
                })
            );
            setTransitResult({
                totalLegs: results.length,
                truncated: activeDayPlaces.length - 1 > maxLegs,
                legs: results,
            });
        } finally {
            setIsQueryingTransit(false);
        }
    };

    const roadTripSchedule = useMemo(() => {
        if (!roadTripEnabled || activeDayPlaces.length === 0) return null;
        return computeRoadTripSchedule(activeDayPlaces, {
            dayStartTime: roadTripStart,
            dayEndTime: roadTripEnd,
            defaultDwellMin: Number(roadTripDwell) || 45,
        });
    }, [roadTripEnabled, activeDayPlaces, roadTripStart, roadTripEnd, roadTripDwell]);

    const dayNavLinks = useMemo(() => getDayNavigationLinks(activeDayPlaces, 'driving'), [activeDayPlaces]);
    const hasDayTimeInversion = useMemo(() => hasTimeInversion(activeDayPlaces), [activeDayPlaces]);

    // ── 一鍵依預計時間排序（支援 Ctrl+Z 復原）──────────────────────────────
    const handleSortByTime = async () => {
        if (activeDayPlaces.length < 2) return;
        const dayIdx = selectedDayIndex;
        const beforeSnapshot = activeDayPlaces.map((p, idx) => ({ ...p, orderIndex: idx }));
        const afterSnapshot = sortPlacesByTime(beforeSnapshot);
        const changed = afterSnapshot.some((p, idx) => p.id !== beforeSnapshot[idx]?.id);
        if (!changed) {
            toast.info('目前景點已依時間順序排列');
            return;
        }

        setRouteStats(null);
        setLegStatsMap({});
        if (onRouteCalculated) onRouteCalculated(null);

        await undoManagerRef.current.push({
            label: '依時間排序',
            execute: async () => {
                await placeItemRepo.saveBatch(afterSnapshot);
                setDayPlacesMap((prev) => ({ ...prev, [dayIdx]: afterSnapshot }));
            },
            undo: async () => {
                await placeItemRepo.saveBatch(beforeSnapshot);
                setDayPlacesMap((prev) => ({ ...prev, [dayIdx]: beforeSnapshot }));
            },
        }, true);

        toast.success('⏱️ 已依時間順序重新排列（可按 Ctrl+Z 復原）');
    };

    // ── 智慧 2-opt TSP 排程最佳化 ──────────────────────────────────────────

    const handleOptimizeTSP = async () => {
        if (activeDayPlaces.length < 3) {
            toast.info('至少需要 3 個景點才能進行路徑最佳化');
            return;
        }

        setIsOptimizing(true);
        try {
            const dayIdx = selectedDayIndex;
            const beforeSnapshot = activeDayPlaces.map((p, idx) => ({ ...p, orderIndex: idx }));
            const { optimizedPlaces, improvedKm } = optimizeRouteWith2Opt(activeDayPlaces);
            const afterSnapshot = optimizedPlaces.map((p, idx) => ({ ...p, orderIndex: idx }));

            await undoManagerRef.current.push({
                label: '2-opt 智慧路徑最佳化',
                execute: async () => {
                    await placeItemRepo.saveBatch(afterSnapshot);
                    setDayPlacesMap((prev) => ({ ...prev, [dayIdx]: afterSnapshot }));
                },
                undo: async () => {
                    await placeItemRepo.saveBatch(beforeSnapshot);
                    setDayPlacesMap((prev) => ({ ...prev, [dayIdx]: beforeSnapshot }));
                },
            }, true);

            const invertedAfter = hasTimeInversion(afterSnapshot);
            if (invertedAfter) {
                toast.warning(
                    improvedKm > 0
                        ? `路徑已最佳化（省 ${improvedKm} km），但產生時間順序倒掛，可點「依時間排序」或按 Ctrl+Z 復原`
                        : '路徑重排後產生時間順序倒掛，可點「依時間排序」或按 Ctrl+Z 復原'
                );
            } else if (improvedKm > 0) {
                toast.success(`✨ 最佳化完成！預估減少 ${improvedKm} km 繞路距離（可按 Ctrl+Z 復原）`);
            } else {
                toast.success('當前順序已是最優路徑！');
            }

            // 自動觸發 OSRM 繪製路線
            handleCalculateOSRM(afterSnapshot);
        } catch (err) {
            logger.error('TSP optimization error:', err);
        } finally {
            setIsOptimizing(false);
        }
    };

    // Phase 5A.1: 拖曳景點卡片交換當日順序（支援 Undo/Redo 並清除舊路線快取）
    const handleDropOnPlace = async (targetIdx) => {
        if (!draggedPlaceId) return;
        const fromIdx = activeDayPlaces.findIndex((p) => p.id === draggedPlaceId);
        setDraggedPlaceId(null);
        if (fromIdx === -1 || fromIdx === targetIdx) return;

        const dayIdx = selectedDayIndex;
        const beforeSnapshot = activeDayPlaces.map((p, idx) => ({ ...p, orderIndex: idx }));
        const updated = [...beforeSnapshot];
        const [moved] = updated.splice(fromIdx, 1);
        updated.splice(targetIdx, 0, moved);
        const afterSnapshot = updated.map((p, idx) => ({ ...p, orderIndex: idx }));

        setRouteStats(null);
        setLegStatsMap({});
        if (onRouteCalculated) onRouteCalculated(null);

        await undoManagerRef.current.push({
            label: `拖曳排序 (${moved.name})`,
            execute: async () => {
                await placeItemRepo.saveBatch(afterSnapshot);
                setDayPlacesMap((prev) => ({ ...prev, [dayIdx]: afterSnapshot }));
            },
            undo: async () => {
                await placeItemRepo.saveBatch(beforeSnapshot);
                setDayPlacesMap((prev) => ({ ...prev, [dayIdx]: beforeSnapshot }));
            },
        }, true);
    };

    // Phase 5A.1: 拖曳景點卡片放至上方 Day N 分頁標籤直接跨天移動
    const handleDropOnDayTab = async (targetDayIndex) => {
        setDragOverDayIdx(null);
        if (!draggedPlaceId) return;
        const place = activeDayPlaces.find((p) => p.id === draggedPlaceId);
        setDraggedPlaceId(null);
        if (!place) return;
        setRouteStats(null);
        setLegStatsMap({});
        if (onRouteCalculated) onRouteCalculated(null);
        await handleQuickMoveDay(place, targetDayIndex);
    };

    // 單段交通模式直選 ('driving' | 'transit' | 'walking' | 'cycling')
    const handleSetLegMode = async (place, nextMode) => {
        setOpenLegPickerId(null);
        if ((place.travelModeToNext || 'driving') === nextMode) return;
        const updated = { ...place, travelModeToNext: nextMode };
        await placeItemRepo.save(updated);
        const nextList = activeDayPlaces.map((p) => (p.id === place.id ? updated : p));
        setDayPlacesMap((prev) => ({ ...prev, [selectedDayIndex]: nextList }));
        handleCalculateOSRM(nextList);
    };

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

    // ── OSRM 多段交通模式實際道路計算 ──────────────────────────────────────

    const handleCalculateOSRM = async (placesToRoute = activeDayPlaces) => {
        if (placesToRoute.length < 2) return;
        const hasCustomModes = placesToRoute.some((p) => p.travelModeToNext && p.travelModeToNext !== 'driving');
        const osrmResult = hasCustomModes
            ? await getMultiLegRoute(placesToRoute)
            : await getOSRMRoute(placesToRoute.map(p => ({ lat: p.lat, lng: p.lng })), 'driving');

        if (osrmResult) {
            setRouteStats({
                distanceKm: osrmResult.distanceKm,
                durationMinutes: osrmResult.durationMinutes
            });
            if (Array.isArray(osrmResult.legs)) {
                const map = {};
                osrmResult.legs.forEach((leg) => {
                    map[leg.fromId] = leg;
                });
                setLegStatsMap(map);
            } else {
                setLegStatsMap({});
            }
            if (onRouteCalculated) {
                onRouteCalculated(osrmResult.geometry);
            }
        }
    };

    // ── 地點搜尋與加入 ──────────────────────────────────────────────────────

    const handleSearch = async (e) => {
        e.preventDefault();
        if (!searchQuery.trim()) return;
        setIsSearching(true);
        const results = await searchPlaces(searchQuery);
        setSearchResults(results);
        setIsSearching(false);
    };

    const handleAddPlace = async (result) => {
        // 富化維基百科介紹
        const enrichment = await enrichPlaceWithWikipedia(result.name);
        const targetDay = Number(addPlaceTargetDayIndex);
        const targetPlaces = dayPlacesMap[targetDay] || [];

        const newPlace = {
            id: `place_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            tripId: activeTrip.id,
            dayIndex: targetDay,
            name: result.name,
            lat: result.lat,
            lng: result.lng,
            address: result.address,
            orderIndex: targetPlaces.length,
            isLocked: false,
            enrichment: enrichment || null,
            createdAt: Date.now()
        };

        await placeItemRepo.save(newPlace);
        setDayPlacesMap(prev => ({
            ...prev,
            [targetDay]: [...(prev[targetDay] || []), newPlace]
        }));

        const targetDayInfo = tripDays[targetDay];
        const dayLabel = targetDayInfo
            ? `Day ${targetDayInfo.dayIndex} (${formatDateWithWeekday(targetDayInfo.date, lang)})`
            : `Day ${targetDay + 1}`;
        toast.success(`已將「${newPlace.name}」排入 ${dayLabel}`);
        setIsAddModalOpen(false);
        setSearchQuery('');
        setSearchResults([]);
    };

    const activeDayMeta = getWeekdayMeta(activeDayInfo?.date, lang);

    return (
        <div className="space-y-4">
            {/* 1. 每日標籤橫向滑動列 (支援拖曳景點卡片直接放上 Day 標籤換日 + 星期週末色標 + 自動置中) */}
            <div className="flex items-center gap-2 overflow-x-auto pb-2 scrollbar-none">
                {tripDays.map((day, idx) => {
                    const meta = getWeekdayMeta(day.date, lang);
                    const isSelected = selectedDayIndex === idx;
                    const count = (dayPlacesMap[idx] || []).length;
                    const weekdayColorClass = isSelected
                        ? (meta?.isSunday ? 'text-rose-200' : meta?.isSaturday ? 'text-sky-200' : 'text-indigo-100')
                        : (meta?.isSunday ? 'text-rose-500 dark:text-rose-400' : meta?.isSaturday ? 'text-sky-600 dark:text-sky-400' : 'text-slate-400 dark:text-slate-400');

                    return (
                        <button
                            key={day.date}
                            ref={(el) => { dayTabRefs.current[idx] = el; }}
                            onClick={() => { setSelectedDayIndex(idx); setRouteStats(null); setLegStatsMap({}); setOpenLegPickerId(null); }}
                            onDragOver={(e) => { e.preventDefault(); setDragOverDayIdx(idx); }}
                            onDragLeave={() => setDragOverDayIdx(null)}
                            onDrop={(e) => { e.preventDefault(); handleDropOnDayTab(idx); }}
                            className={`px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition flex items-center gap-1.5 ${
                                dragOverDayIdx === idx
                                    ? 'bg-emerald-600 text-white ring-2 ring-emerald-300 scale-105'
                                    : isSelected
                                        ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/20'
                                        : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 border border-gray-200 dark:border-slate-700'
                            }`}
                        >
                            <span>Day {day.dayIndex}</span>
                            <span className={`text-[11px] font-semibold ${isSelected ? 'opacity-90' : 'text-slate-500 dark:text-slate-400'}`}>
                                · {meta ? meta.shortDate : day.date.slice(5)}
                            </span>
                            {meta && (
                                <span className={`text-[11px] font-bold ${weekdayColorClass}`}>
                                    {meta.label}
                                </span>
                            )}
                            {count > 0 && (
                                <span className={`ml-0.5 text-[10px] px-1.5 py-0.2 rounded-full font-mono ${
                                    isSelected
                                        ? 'bg-white/20 text-white'
                                        : 'bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-300'
                                }`}>
                                    {count}
                                </span>
                            )}
                        </button>
                    );
                })}
            </div>

            {/* 2. 當日頂部卡片：日期含星期與天氣預報 */}
            <div className="bg-white dark:bg-slate-900 rounded-xl p-4 border border-gray-200 dark:border-slate-700/80 shadow-sm space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <h3 className="text-base font-black text-slate-800 dark:text-slate-100 flex items-center gap-2 flex-wrap">
                            <span>Day {activeDayInfo.dayIndex} 行程</span>
                            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                                {activeDayInfo.date}
                            </span>
                            {activeDayMeta && (
                                <span className={`text-xs font-extrabold px-1.5 py-0.5 rounded-md ${
                                    activeDayMeta.isSunday
                                        ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-300'
                                        : activeDayMeta.isSaturday
                                            ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-600 dark:text-sky-300'
                                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                                }`}>
                                    {activeDayMeta.label}
                                </span>
                            )}
                        </h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                            共 {activeDayPlaces.length} 個行程停靠點
                            {routeStats && (
                                <span className="ml-2 font-bold text-indigo-600 dark:text-indigo-400">
                                    · 全程約 {routeStats.distanceKm} km (約 {routeStats.durationMinutes} 分鐘)
                                </span>
                            )}
                        </p>
                    </div>

                    {/* 天氣預報 Badge (含 v0.5.0 點擊展開穿搭建議) */}
                    {currentWeather ? (() => {
                        const cleanDesc = (currentWeather.condition || currentWeather.desc || '晴朗').replace(/\s*\(歷年氣候預估\)/, '');
                        return (
                            <button
                                type="button"
                                onClick={() => setShowOutfitAdvice((v) => !v)}
                                className="text-left flex items-center gap-3 bg-gradient-to-br from-sky-50/90 via-sky-50/50 to-blue-50/30 dark:from-sky-950/50 dark:via-slate-800/80 dark:to-slate-900 hover:border-sky-300 dark:hover:border-sky-600 border border-sky-100/90 dark:border-sky-800/60 px-3.5 py-2 rounded-2xl shadow-2xs transition cursor-pointer"
                                title={t('outfit.toggleHint', '點擊查看當日穿搭建議並加入行李清單')}
                            >
                                <span className="text-2xl shrink-0 select-none filter drop-shadow-xs">{currentWeather.icon}</span>
                                <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap leading-tight">
                                    <span className="text-xs font-black text-slate-800 dark:text-slate-100 tracking-tight">
                                        {cleanDesc}
                                    </span>
                                    {currentWeather.isHistoricalEstimate ? (
                                        <span className="text-[10px] font-semibold bg-amber-100/80 dark:bg-amber-900/50 text-amber-700 dark:text-amber-300 px-1.5 py-0.2 rounded border border-amber-200/50 dark:border-amber-700/50 shrink-0">
                                            歷年預估
                                        </span>
                                    ) : (
                                        <span className="text-[10px] font-semibold bg-emerald-100/80 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 px-1.5 py-0.2 rounded border border-emerald-200/50 dark:border-emerald-700/50 shrink-0">
                                            即時預報
                                        </span>
                                    )}
                                    {currentDayLocation.label && (
                                        <span className="text-[10px] font-bold bg-white dark:bg-slate-800 text-sky-700 dark:text-sky-300 px-1.5 py-0.2 rounded border border-sky-200/60 dark:border-sky-800 shadow-2xs flex items-center gap-0.5 shrink-0">
                                            <MapPin className="w-2.5 h-2.5 shrink-0 text-sky-500" />
                                            <span>{currentDayLocation.label}</span>
                                        </span>
                                    )}
                                    <span className="text-[10px] font-bold bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 px-1.5 py-0.2 rounded border border-indigo-200/70 dark:border-indigo-800 flex items-center gap-0.5 shrink-0">
                                        <Shirt className="w-2.5 h-2.5" />
                                        <span>{t('outfit.btnLabel', '穿搭')}</span>
                                        {showOutfitAdvice ? <ChevronUp className="w-2.5 h-2.5" /> : <ChevronDown className="w-2.5 h-2.5" />}
                                    </span>
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 flex items-center gap-2 font-mono">
                                    <span className="font-semibold text-slate-700 dark:text-slate-200">
                                        {currentWeather.tempMin}°C ~ {currentWeather.tempMax}°C
                                    </span>
                                    <span className="text-slate-300 dark:text-slate-600">·</span>
                                    <span className={currentWeather.rainProb >= 40 ? 'text-blue-600 dark:text-blue-400 font-bold' : 'text-slate-500 dark:text-slate-400'}>
                                        💧 降雨 {currentWeather.rainProb}%
                                    </span>
                                </div>
                            </div>
                        </button>
                    );
                })() : (
                    <div className="text-xs text-slate-400 bg-slate-50 dark:bg-slate-800 px-3 py-2 rounded-xl border border-dashed border-slate-200 dark:border-slate-700">
                        載入天氣中...
                    </div>
                )}
                </div>

                {/* v0.5.0 功能 #8：Inline 天氣穿搭建議與一鍵加入行李清單面板 */}
                {showOutfitAdvice && currentWeather && (() => {
                    const outfit = getOutfitAdvice(currentWeather);
                    if (!outfit) return null;
                    return (
                        <div className="rounded-xl p-3 bg-gradient-to-br from-indigo-50/70 via-sky-50/40 to-white dark:from-slate-800/90 dark:via-slate-800/70 dark:to-slate-900 border border-sky-200/80 dark:border-sky-800/60 space-y-2.5 animate-in fade-in duration-150">
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                                <div className="flex items-center gap-2 flex-wrap">
                                    <span className="text-xs font-black text-slate-800 dark:text-slate-100">{outfit.badge}</span>
                                    {outfit.isHistoricalEstimate && (
                                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100/90 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200 border border-amber-200/70 dark:border-amber-700/60">
                                            {t('outfit.historicalNotice', '歷年同期氣候參考（出發前 16 天自動切換即時預報）')}
                                        </span>
                                    )}
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setShowOutfitAdvice(false)}
                                    className="text-[11px] font-bold text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 px-1.5 py-0.5 rounded"
                                >
                                    {t('common.close', '關閉')}
                                </button>
                            </div>
                            <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">{outfit.summary}</p>
                            <div className="flex flex-wrap gap-1.5">
                                {outfit.layers.map((layer, i) => (
                                    <span key={i} className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-white/90 dark:bg-slate-800 border border-sky-200/70 dark:border-slate-700 text-slate-700 dark:text-slate-200">
                                        {layer}
                                    </span>
                                ))}
                            </div>
                            {outfit.suggestedPacking.length > 0 && (
                                <div className="pt-2 border-t border-sky-200/60 dark:border-slate-700/70 flex items-center gap-1.5 flex-wrap">
                                    <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mr-1">
                                        🎒 {t('outfit.quickPacking', '一鍵加入行李：')}
                                    </span>
                                    {outfit.suggestedPacking.map((item) => {
                                        const alreadyInPacking = isPackingItemDuplicate(existingPackingItems, item.itemName);
                                        return (
                                            <button
                                                key={item.itemName}
                                                type="button"
                                                disabled={alreadyInPacking || addingPackingName === item.itemName}
                                                onClick={() => handleAddOutfitPackingItem(item)}
                                                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-bold transition ${
                                                    alreadyInPacking
                                                        ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 cursor-default'
                                                        : 'bg-white dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-900/50 border-indigo-200/80 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 disabled:opacity-50'
                                                }`}
                                                title={alreadyInPacking ? '已在行李清單中' : item.notes}
                                            >
                                                {alreadyInPacking ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                                                <span>{item.itemName}{alreadyInPacking ? ' (已在行李)' : ''}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    );
                })()}

                {/* 當晚住宿 & 換宿日貼心提示條 */}
                {hotelSwitchInfo && (() => {
                    const targetHotel = hotelSwitchInfo.type === 'switch' ? hotelSwitchInfo.checkinHotel : hotelSwitchInfo.hotel;
                    const hotelAddr = targetHotel?.accommodationDetails?.address || targetHotel?.address || '';
                    const hotelConf = targetHotel?.confirmationCode || targetHotel?.confirmationNo || '';
                    return (
                        <div className={`rounded-xl px-3 py-2 border flex flex-wrap items-center justify-between gap-2 text-xs ${
                            hotelSwitchInfo.type === 'switch'
                                ? 'bg-amber-50/90 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200'
                                : hotelSwitchInfo.type === 'checkout'
                                    ? 'bg-slate-50 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                                    : 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200/80 dark:border-emerald-800/50 text-emerald-900 dark:text-emerald-200'
                        }`}>
                            <div className="flex items-center gap-2 min-w-0 flex-1">
                                <span className="shrink-0 font-black">
                                    {hotelSwitchInfo.type === 'switch'
                                        ? '🧳 今日換宿'
                                        : hotelSwitchInfo.type === 'checkout'
                                            ? '🧳 今日退房'
                                            : hotelSwitchInfo.type === 'checkin'
                                                ? '🏨 今日入住'
                                                : '🏨 今晚入住'}
                                </span>
                                <span className="truncate font-semibold">
                                    {hotelSwitchInfo.type === 'switch'
                                        ? `退房 ${hotelSwitchInfo.checkoutHotel.title} ➔ 入住 ${hotelSwitchInfo.checkinHotel.title}`
                                        : targetHotel?.title}
                                </span>
                                {hotelConf && (
                                    <button
                                        type="button"
                                        onClick={() => copyToClipboard(hotelConf, '訂房確認號')}
                                        className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-800 border border-current/20 font-mono text-[10px] font-bold hover:opacity-80 transition"
                                        title="一鍵複製訂房確認號"
                                    >
                                        <span>#{hotelConf}</span>
                                        <Copy className="w-2.5 h-2.5" />
                                    </button>
                                )}
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                                {hotelAddr && (
                                    <button
                                        type="button"
                                        onClick={() => copyToClipboard(hotelAddr, '飯店地址')}
                                        className="px-2 py-0.5 rounded-lg bg-white/80 dark:bg-slate-800 hover:bg-white border border-current/15 text-[11px] font-bold flex items-center gap-1 transition"
                                        title="複製飯店地址"
                                    >
                                        <Copy className="w-3 h-3" />
                                        <span className="hidden sm:inline">複製地址</span>
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={() => setTaxiCardTarget({
                                        title: targetHotel?.title,
                                        address: hotelAddr,
                                        confirmationNo: hotelConf,
                                        subtitle: hotelSwitchInfo.type === 'switch' ? '今日入住飯店' : undefined,
                                    })}
                                    className="px-2 py-0.5 rounded-lg bg-amber-400/90 hover:bg-amber-400 text-slate-950 text-[11px] font-black flex items-center gap-1 shadow-2xs transition"
                                    title="開啟大字地址卡，方便直接出示給計程車司機或飯店櫃檯"
                                >
                                    <span>🚕 大字卡</span>
                                </button>
                            </div>
                        </div>
                    );
                })()}
            </div>

            {/* 2.5 當日交通、住宿與活動整合時序卡片 */}
            {dayReservations.length > 0 ? (
                <div className="bg-slate-900 text-white rounded-xl p-3.5 shadow-sm space-y-2.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                            <Plane className="w-3.5 h-3.5 text-indigo-400" />
                            <span>當日交通與住宿排程 ({dayReservations.length})</span>
                        </span>
                        {unmergedDayActivities.length > 0 ? (
                            <div className="flex items-center gap-1.5 flex-wrap">
                                <button
                                    type="button"
                                    onClick={handleSyncDayActivitiesToTimeline}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-[11px] font-bold shadow-xs transition cursor-pointer"
                                    title="將當日這些活動正式匯入下方互動時間軸，即可使用停留重算、Plan B、營業預警與路線繪製"
                                >
                                    <Sparkles className="w-3 h-3 text-amber-200" />
                                    <span>同步本日 ({unmergedDayActivities.length}) 至時間軸</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={handleSyncAllTripActivitiesToTimeline}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-700 hover:bg-slate-600 text-slate-100 text-[11px] font-bold border border-slate-600 transition cursor-pointer"
                                    title="一次將整趟旅程所有天數的未整合活動全部同步至對應日期時間軸"
                                >
                                    <span>整趟全部同步</span>
                                </button>
                            </div>
                        ) : (
                            <span className="text-[10px] text-emerald-300 font-medium">✅ 已整合至時間表</span>
                        )}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                        {dayReservations.map(res => {
                            const isFlight = res.type === 'flight';
                            const isHotel = res.type === 'hotel' || res.type === 'accommodation';
                            const checkIn = res.accommodationDetails?.checkInDate?.slice(0, 10);
                            const checkOut = res.accommodationDetails?.checkOutDate?.slice(0, 10);
                            const isCheckInDay = checkIn === activeDayInfo.date;
                            const isCheckOutDay = checkOut === activeDayInfo.date;

                            return (
                                <div 
                                    key={res.id} 
                                    className="bg-slate-800/90 border border-slate-700/80 rounded-lg p-2.5 flex items-start gap-2.5 hover:bg-slate-800 transition"
                                >
                                    <div className="p-1.5 rounded-md bg-indigo-500/20 text-indigo-300 shrink-0 mt-0.5">
                                        {isFlight ? <Plane className="w-4 h-4" /> : isHotel ? <Hotel className="w-4 h-4" /> : <Ticket className="w-4 h-4" />}
                                    </div>
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center justify-between gap-1">
                                            <span className="text-xs font-bold text-white truncate">
                                                {isFlight 
                                                    ? `${res.flightDetails?.airline || ''} ${res.flightDetails?.flightNumber || res.title}`
                                                    : isHotel 
                                                        ? (res.accommodationDetails?.hotelName || res.title)
                                                        : res.title
                                                }
                                            </span>
                                            {isHotel && (
                                                <span className={`text-[10px] px-1.5 py-0.2 rounded font-bold shrink-0 ${
                                                    isCheckInDay ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30' :
                                                    isCheckOutDay ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30' :
                                                    'bg-sky-500/20 text-sky-300 border border-sky-500/30'
                                                }`}>
                                                    {isCheckInDay ? '辦理入住' : isCheckOutDay ? '辦理退房' : '住宿中'}
                                                </span>
                                            )}
                                            {isFlight && res.confirmationCode && (
                                                <span className="text-[10px] font-mono bg-indigo-500/30 text-indigo-200 px-1 rounded shrink-0">
                                                    {res.confirmationCode}
                                                </span>
                                            )}
                                        </div>

                                        {isFlight && (
                                            <div className="text-[11px] text-slate-300 mt-1 flex items-center gap-1.5">
                                                <span className="font-semibold text-indigo-300">
                                                    {res.flightDetails?.from || '出發站'} ➔ {res.flightDetails?.to || '抵達站'}
                                                </span>
                                                {(res.flightDetails?.departureTime || res.flightDetails?.arrivalTime) && (
                                                    <span className="text-slate-400 text-[10px]">
                                                        {res.flightDetails?.departureTime ? res.flightDetails.departureTime.slice(11, 16) : ''}
                                                        {res.flightDetails?.arrivalTime ? ` ~ ${res.flightDetails.arrivalTime.slice(11, 16)}` : ''}
                                                    </span>
                                                )}
                                            </div>
                                        )}

                                        {isHotel && (
                                            <div className="text-[11px] text-slate-400 mt-0.5 truncate">
                                                {res.accommodationDetails?.address || res.notes || '已確認預約'}
                                            </div>
                                        )}

                                        {!isFlight && !isHotel && (
                                            <div className="text-[11px] text-slate-400 mt-0.5">
                                                {res.activityDetails?.location || res.notes || '票券憑證'}
                                            </div>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>
            ) : null}

            {/* 3. 工具列：Undo/Redo、智慧最佳化、大眾運輸、公路旅行模式、外部導航 */}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                    <button
                        type="button"
                        onClick={handleUndo}
                        disabled={!undoState.canUndo}
                        className="px-2 py-1.5 bg-white hover:bg-slate-50 border border-gray-200 text-slate-700 rounded-lg text-xs font-bold transition flex items-center gap-1 disabled:opacity-40"
                        title={undoState.undoLabel ? `${t('undo.undo', '復原')}: ${undoState.undoLabel} (Ctrl+Z)` : `${t('undo.undo', '復原')} (Ctrl+Z)`}
                    >
                        <Undo2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                        type="button"
                        onClick={handleRedo}
                        disabled={!undoState.canRedo}
                        className="px-2 py-1.5 bg-white hover:bg-slate-50 border border-gray-200 text-slate-700 rounded-lg text-xs font-bold transition flex items-center gap-1 disabled:opacity-40"
                        title={undoState.redoLabel ? `${t('undo.redo', '重做')}: ${undoState.redoLabel} (Ctrl+Shift+Z)` : `${t('undo.redo', '重做')} (Ctrl+Shift+Z)`}
                    >
                        <Redo2 className="w-3.5 h-3.5" />
                    </button>

                    <button
                        onClick={handleOptimizeTSP}
                        disabled={isOptimizing || activeDayPlaces.length < 3}
                        className="px-3 py-1.5 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white rounded-lg text-xs font-bold shadow-sm transition flex items-center gap-1.5 disabled:opacity-50"
                        title="透過 2-opt 演算法重排未鎖定之景點，最小化繞路距離"
                    >
                        <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                        <span>智慧最佳化 (2-opt)</span>
                    </button>

                    <button
                        type="button"
                        onClick={handleSortByTime}
                        disabled={activeDayPlaces.length < 2}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1 border disabled:opacity-50 ${
                            hasDayTimeInversion
                                ? 'bg-rose-50 hover:bg-rose-100 border-rose-300 text-rose-700 shadow-xs animate-pulse'
                                : 'bg-white hover:bg-slate-50 border-gray-200 text-slate-700'
                        }`}
                        title="依景點預計時間（HH:mm）由早到晚重新排序，支援 Ctrl+Z 復原"
                    >
                        <Clock className={`w-3.5 h-3.5 ${hasDayTimeInversion ? 'text-rose-600' : 'text-indigo-600'}`} />
                        <span>依時間排序</span>
                    </button>

                    <button
                        type="button"
                        onClick={handleRecalculateTimeline}
                        disabled={activeDayPlaces.length < 2}
                        className="px-2.5 py-1.5 bg-white hover:bg-amber-50 border border-amber-200 text-amber-800 rounded-lg text-xs font-bold transition flex items-center gap-1 disabled:opacity-50"
                        title={t('timeline.cascadeHint', '依各站停留時間與站間交通骨牌式重算未鎖定景點時間（鎖定站不動，支援 Ctrl+Z 復原）')}
                    >
                        <Timer className="w-3.5 h-3.5 text-amber-600" />
                        <span>{t('timeline.cascadeBtn', '依停留重算')}</span>
                    </button>

                    <button
                        onClick={() => handleCalculateOSRM()}
                        disabled={activeDayPlaces.length < 2}
                        className="px-2.5 py-1.5 bg-white hover:bg-slate-50 border border-gray-200 text-slate-700 rounded-lg text-xs font-bold transition flex items-center gap-1 disabled:opacity-50"
                    >
                        <Navigation className="w-3.5 h-3.5 text-indigo-600" />
                        <span>繪製路線</span>
                    </button>

                    <button
                        type="button"
                        onClick={handleQueryTransit}
                        disabled={isQueryingTransit || activeDayPlaces.length < 2}
                        className="px-2.5 py-1.5 bg-white hover:bg-sky-50 border border-sky-200 text-sky-700 rounded-lg text-xs font-bold transition flex items-center gap-1 disabled:opacity-50"
                        title="透過免費 Transitous 查詢首站至末站大眾運輸轉乘"
                    >
                        {isQueryingTransit ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Train className="w-3.5 h-3.5" />}
                        <span>{t('transit.title', '大眾運輸')}</span>
                    </button>

                    <button
                        type="button"
                        onClick={() => setRoadTripEnabled((v) => !v)}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1 border ${
                            roadTripEnabled
                                ? 'bg-amber-600 text-white border-amber-600'
                                : 'bg-white hover:bg-amber-50 border-gray-200 text-slate-600'
                        }`}
                        title="選用開關：計算自駕行車時段與抵達時間"
                    >
                        <Car className="w-3.5 h-3.5" />
                        <span>{t('roadtrip.title', '公路旅行')}</span>
                    </button>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                    {activeDayPlaces.length > 0 && (
                        <>
                            <a
                                href={dayNavLinks.googleMapsUrl || getGoogleMapsRouteUrl(activeDayPlaces)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="px-2.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-700 rounded-lg text-xs font-bold transition flex items-center gap-1"
                            >
                                <ExternalLink className="w-3.5 h-3.5" />
                                <span>Google Maps</span>
                            </a>
                            {dayNavLinks.coMapsUrl && (
                                <a
                                    href={dayNavLinks.coMapsUrl}
                                    className="px-2.5 py-1.5 bg-teal-50 hover:bg-teal-100 border border-teal-200 text-teal-700 rounded-lg text-xs font-bold transition flex items-center gap-1"
                                    title="在 CoMaps 開啟當日路線"
                                >
                                    <Compass className="w-3.5 h-3.5" />
                                    <span>CoMaps</span>
                                </a>
                            )}
                        </>
                    )}

                    <button
                        onClick={() => {
                            setAddPlaceTargetDayIndex(selectedDayIndex);
                            setIsAddModalOpen(true);
                        }}
                        className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-bold shadow-sm transition flex items-center gap-1"
                    >
                        <Plus className="w-3.5 h-3.5" />
                        <span>加入景點</span>
                    </button>
                </div>
            </div>

            {/* 3.2 Road Trip 公路旅行模式設定與警示列 (預設關閉) */}
            {roadTripEnabled && (
                <div className="bg-amber-50/80 border border-amber-200 rounded-xl p-3 text-xs space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-extrabold text-amber-900 flex items-center gap-1.5">
                            <Car className="w-4 h-4 text-amber-600" />
                            <span>{t('roadtrip.title', '公路旅行模式')}</span>
                        </span>
                        <div className="flex flex-wrap items-center gap-2 text-[11px]">
                            <label className="flex items-center gap-1 text-amber-900 font-semibold">
                                出發 <input type="time" value={roadTripStart} onChange={(e) => setRoadTripStart(e.target.value)} className="border border-amber-300 rounded px-1.5 py-0.5 bg-white" />
                            </label>
                            <label className="flex items-center gap-1 text-amber-900 font-semibold">
                                結束 <input type="time" value={roadTripEnd} onChange={(e) => setRoadTripEnd(e.target.value)} className="border border-amber-300 rounded px-1.5 py-0.5 bg-white" />
                            </label>
                            <label className="flex items-center gap-1 text-amber-900 font-semibold">
                                停留(分) <input type="number" min="0" max="480" value={roadTripDwell} onChange={(e) => setRoadTripDwell(e.target.value)} className="w-14 border border-amber-300 rounded px-1.5 py-0.5 bg-white" />
                            </label>
                        </div>
                    </div>
                    {roadTripSchedule && (
                        <div className="flex flex-wrap items-center gap-3 text-[11px] text-amber-900">
                            <span>預估總自駕：<strong>{roadTripSchedule.totalDistanceKm} km</strong> · <strong>{roadTripSchedule.totalDriveMin} 分鐘</strong></span>
                            {roadTripSchedule.hasOverrun && (
                                <span className="px-2 py-0.5 rounded bg-rose-600 text-white font-bold">
                                    ⚠️ {t('roadtrip.overrun', '超出當日行車時段')} ({roadTripSchedule.windowEnd})
                                </span>
                            )}
                        </div>
                    )}
                </div>
            )}

            {/* 3.3 Transitous 逐段大眾運輸規劃結果卡片 (1➔2➔3...N) */}
            {transitResult && Array.isArray(transitResult.legs) && (
                <div className="bg-sky-50 border border-sky-200 rounded-xl p-3 text-xs space-y-2.5">
                    <div className="flex items-center justify-between border-b border-sky-200/70 pb-2">
                        <span className="font-extrabold text-sky-900 flex items-center gap-1.5">
                            <Train className="w-4 h-4 text-sky-600" />
                            <span>當日逐段大眾運輸規劃（共 {transitResult.totalLegs} 段接駁）</span>
                        </span>
                        <button type="button" onClick={() => setTransitResult(null)} className="text-sky-500 hover:text-sky-800 font-bold text-sm leading-none">&times;</button>
                    </div>

                    <div className="space-y-2">
                        {transitResult.legs.map((legRes) => (
                            <div key={legRes.legIndex} className="bg-white rounded-lg p-2.5 border border-sky-100 space-y-1.5">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="font-extrabold text-slate-800 flex items-center gap-1.5 min-w-0">
                                        <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 font-mono text-[10px] shrink-0">
                                            {legRes.legIndex} ➔ {legRes.legIndex + 1}
                                        </span>
                                        <span className="truncate">{legRes.fromName} ➔ {legRes.toName}</span>
                                    </div>
                                    {legRes.fallbackUrl && (
                                        <a
                                            href={legRes.fallbackUrl}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="px-2 py-0.5 bg-sky-600 text-white rounded-md text-[11px] font-bold hover:bg-sky-700 shrink-0"
                                        >
                                            Google 大眾運輸
                                        </a>
                                    )}
                                </div>

                                {legRes.ok && legRes.itineraries?.length > 0 ? (
                                    <div className="space-y-1">
                                        {legRes.itineraries.slice(0, 2).map((it, i) => (
                                            <div key={i} className="bg-sky-50/60 rounded p-1.5 flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                                                <span className="font-bold text-slate-700">
                                                    方案 {i + 1}：約 {it.durationMin} 分 · 轉乘 {it.transfers} 次
                                                </span>
                                                <div className="flex flex-wrap gap-1 text-[10px]">
                                                    {it.legs.map((sub, li) => (
                                                        <span key={li} className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 font-semibold">
                                                            {sub.mode}{sub.routeShortName ? ` ${sub.routeShortName}` : ''} ({sub.durationMin}m)
                                                        </span>
                                                    ))}
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                ) : (
                                    <div className="text-[11px] text-slate-500">
                                        {t('transit.fallback', '查無即時轉乘資料，可點擊右側按鈕於 Google Maps 開啟此段大眾運輸')}
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* 4. 景點列表 (依 orderIndex 排序) */}
            <div className="space-y-2.5">
                {activeDayPlaces.length === 0 ? (
                    <div className="bg-white dark:bg-slate-900 rounded-xl p-8 text-center text-slate-400 border border-gray-200 dark:border-slate-700 border-dashed">
                        <MapPin className="w-10 h-10 mx-auto mb-2 text-slate-300 dark:text-slate-600" />
                        <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">這一天尚未安排任何景點</p>
                        <p className="text-xs text-slate-400 mt-1">點擊上方「加入景點」以搜尋並排入行程</p>
                        {unmergedDayActivities.length > 0 && (
                            <button
                                type="button"
                                onClick={handleSyncDayActivitiesToTimeline}
                                className="mt-3 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shadow-sm transition cursor-pointer"
                            >
                                <Sparkles className="w-3.5 h-3.5 text-amber-200" />
                                <span>一鍵將上方 {unmergedDayActivities.length} 筆活動同步至時間軸</span>
                            </button>
                        )}
                    </div>
                ) : (
                    activeDayPlaces.map((place, idx) => {
                        const rtStop = roadTripSchedule?.stops?.[idx];
                        const navLinks = getPlaceNavigationLinks(place);
                        const legMode = place.travelModeToNext || 'driving';
                        const legStat = legStatsMap[place.id];
                        const nextPlace = activeDayPlaces[idx + 1] || null;
                        const curMin = parseTimeToMinutes(place.time);
                        const nextMin = nextPlace ? parseTimeToMinutes(nextPlace.time) : null;
                        const timeGapMin = curMin !== null && nextMin !== null ? nextMin - curMin : null;
                        const isTimeInverted = timeGapMin !== null && timeGapMin < 0;
                        const dwellMin = Number.isFinite(Number(place.durationMin)) && Number(place.durationMin) > 0 ? Number(place.durationMin) : 0;
                        const transitMin = legStat?.durationMinutes > 0 ? legStat.durationMinutes : 0;
                        const requiredGapMin = dwellMin + transitMin;
                        const isTransferTight = !isTimeInverted && timeGapMin !== null && requiredGapMin > 0 && timeGapMin < requiredGapMin;
                        const ohWarning = evaluateOpeningHours(place, activeDayInfo.date);
                        const cascadeWarn = cascadeWarningsMap[place.id] || null;
                        const placeAlts = Array.isArray(place.alternatives) ? place.alternatives : [];
                        const isAltsExpanded = Boolean(expandedAltPlaceIds[place.id] || addingAltPlaceId === place.id);
                        const transitNavUrl = legMode === 'transit' && nextPlace
                            ? (legStat?.transitUrl || getGoogleMapsTransitUrl(place, nextPlace))
                            : null;
                        const modeBadge =
                            legMode === 'transit'
                                ? '🚇 大眾運輸'
                                : legMode === 'walking'
                                    ? '🚶 步行'
                                    : legMode === 'cycling'
                                        ? '🚲 單車'
                                        : '🚗 開車';
                        return (
                        <React.Fragment key={place.id}>
                        <div
                            draggable
                            onDragStart={() => setDraggedPlaceId(place.id)}
                            onDragEnd={() => { setDraggedPlaceId(null); setDragOverDayIdx(null); }}
                            onDragOver={(e) => e.preventDefault()}
                            onDrop={(e) => { e.preventDefault(); handleDropOnPlace(idx); }}
                            className={`bg-white dark:bg-slate-900 rounded-xl p-3.5 border transition-all shadow-sm flex items-start justify-between gap-3 cursor-grab active:cursor-grabbing ${
                                draggedPlaceId === place.id
                                    ? 'opacity-50 ring-2 ring-indigo-400'
                                    : rtStop?.exceedsWindow
                                        ? 'border-rose-300 dark:border-rose-700 bg-rose-50/30 dark:bg-rose-950/20'
                                        : place.isLocked
                                            ? 'border-amber-200 dark:border-amber-700/70 bg-amber-50/20 dark:bg-amber-950/20'
                                            : 'border-gray-200 dark:border-slate-700/80'
                            }`}
                        >
                            <div className="flex items-start gap-2.5 flex-1 min-w-0">
                                {/* 拖曳把手 + 景點序號 */}
                                <div className="flex items-center gap-1 shrink-0 mt-0.5">
                                    <GripVertical className="w-3.5 h-3.5 text-slate-300 dark:text-slate-600" aria-hidden="true" />
                                    <div className="w-6 h-6 rounded-full bg-indigo-100 dark:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 flex items-center justify-center text-xs font-black">
                                        {idx + 1}
                                    </div>
                                </div>
                                <div className="flex-1 min-w-0">
                                    <div className="flex items-center gap-2 flex-wrap">
                                        {rtStop && (
                                            <span className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded ${rtStop.exceedsWindow ? 'bg-rose-600 text-white' : 'bg-amber-100 text-amber-800'}`}>
                                                🚗 {rtStop.arrivalTime}{rtStop.dwellMin > 0 ? `–${rtStop.departureTime}` : ''}
                                            </span>
                                        )}
                                        {navLinks.length > 0 && (
                                            <div className="relative inline-block">
                                                <button
                                                    type="button"
                                                    onClick={() => setOpenNavPlaceId((prev) => (prev === place.id ? null : place.id))}
                                                    className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 text-slate-600 dark:text-slate-300 hover:text-indigo-700 dark:hover:text-indigo-300 flex items-center gap-0.5"
                                                    title="開啟 7 款導航 App"
                                                >
                                                    <Compass className="w-3 h-3" />
                                                    <span>{t('map.openInNav', '導航')}</span>
                                                </button>
                                                {openNavPlaceId === place.id && (
                                                    <div className="absolute left-0 top-6 z-30 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg shadow-xl p-1.5 w-36 space-y-0.5">
                                                        {navLinks.map((lnk) => (
                                                            <a
                                                                key={lnk.id}
                                                                href={lnk.url}
                                                                target="_blank"
                                                                rel="noopener noreferrer"
                                                                onClick={() => setOpenNavPlaceId(null)}
                                                                className="block px-2 py-1 rounded text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-indigo-50 dark:hover:bg-indigo-900/40 hover:text-indigo-700 dark:hover:text-indigo-300"
                                                            >
                                                                {lnk.label}
                                                            </a>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                        )}
                                        {place.time && (
                                            <span className="text-[11px] font-mono font-bold bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800 px-1.5 py-0.5 rounded shrink-0">
                                                {place.time}{dwellMin > 0 ? ` · ${dwellMin}分` : ''}
                                            </span>
                                        )}
                                        {!place.time && dwellMin > 0 && (
                                            <span className="text-[10px] font-mono font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 px-1.5 py-0.5 rounded shrink-0">
                                                ⏱️ {dwellMin}分
                                            </span>
                                        )}
                                        <span className="font-bold text-sm text-slate-800 dark:text-slate-100 truncate">{place.name}</span>
                                        {place.isLocked && (
                                            <span className="text-[10px] bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200 font-bold px-1.5 py-0.2 rounded flex items-center gap-0.5">
                                                <Lock className="w-2.5 h-2.5" /> 鎖定
                                            </span>
                                        )}
                                        {ohWarning && (
                                            <span
                                                className={`text-[10px] font-bold px-1.5 py-0.5 rounded flex items-center gap-0.5 shrink-0 border ${
                                                    ohWarning.severity === 'error'
                                                        ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                                                        : 'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 border-amber-200 dark:border-amber-800'
                                                }`}
                                                title={ohWarning.detail}
                                            >
                                                <AlertTriangle className="w-2.5 h-2.5" />
                                                <span>{ohWarning.detail}</span>
                                            </span>
                                        )}
                                        {cascadeWarn?.type === 'locked_collision' && (
                                            <span
                                                className="text-[10px] font-bold px-1.5 py-0.5 rounded flex items-center gap-0.5 shrink-0 bg-orange-50 dark:bg-orange-950/60 text-orange-700 dark:text-orange-300 border border-orange-300 dark:border-orange-800"
                                                title={`前站預計 ${cascadeWarn.expectedTime} 抵達，超過鎖定時間 ${cascadeWarn.lockedTime}`}
                                            >
                                                <AlertTriangle className="w-2.5 h-2.5" />
                                                <span>前站延誤 {cascadeWarn.delayMin} 分，恐趕不上鎖定點</span>
                                            </span>
                                        )}
                                    </div>
                                    {place.address && (
                                        <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
                                            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">📍 {place.address}</p>
                                            <button
                                                type="button"
                                                onClick={() => copyToClipboard(place.address, '地點地址')}
                                                className="shrink-0 p-0.5 rounded text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition"
                                                title="複製地址"
                                            >
                                                <Copy className="w-3 h-3" />
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setTaxiCardTarget({ title: place.name, address: place.address })}
                                                className="shrink-0 px-1.5 py-0.2 rounded bg-amber-100/80 dark:bg-amber-900/40 hover:bg-amber-200 dark:hover:bg-amber-800/60 text-amber-800 dark:text-amber-200 text-[10px] font-bold transition"
                                                title="放大顯示給計程車司機看"
                                            >
                                                🚕
                                            </button>
                                        </div>
                                    )}
                                    {place.notes && (
                                        <p className="text-xs text-slate-600 dark:text-slate-300 mt-1.5 bg-slate-50 dark:bg-slate-800/80 p-2 rounded-lg border border-slate-100 dark:border-slate-700/60 leading-relaxed">
                                            {place.notes}
                                        </p>
                                    )}

                                    {/* 維基百科富化簡介 */}
                                    {place.enrichment?.description && (
                                        <div className="mt-2 text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/80 p-2 rounded-lg border border-slate-100 dark:border-slate-700/60 flex items-start gap-2">
                                            {place.enrichment.thumbnailUrl && (
                                                <img 
                                                    src={place.enrichment.thumbnailUrl} 
                                                    alt={place.name}
                                                    className="w-12 h-12 object-cover rounded shrink-0" 
                                                />
                                            )}
                                            <p className="line-clamp-2 leading-relaxed text-[11px] text-slate-500 dark:text-slate-400">
                                                {place.enrichment.description}
                                            </p>
                                        </div>
                                    )}
                                    {/* v0.5.0 功能 #2：雨天備案 Plan B 折疊列（無備案時零高度佔用，UX-02） */}
                                    {(placeAlts.length > 0 || addingAltPlaceId === place.id) && (
                                        <div className="mt-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                                            <div className="flex items-center justify-between gap-2">
                                                <button
                                                    type="button"
                                                    onClick={() => setExpandedAltPlaceIds((prev) => ({ ...prev, [place.id]: !prev[place.id] }))}
                                                    className="inline-flex items-center gap-1 text-[11px] font-bold text-sky-700 dark:text-sky-300 hover:text-sky-900 dark:hover:text-sky-200 transition"
                                                >
                                                    <Umbrella className="w-3 h-3" />
                                                    <span>Plan B ({placeAlts.length})</span>
                                                    {isAltsExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setAddingAltPlaceId((prev) => (prev === place.id ? null : place.id));
                                                        setExpandedAltPlaceIds((prev) => ({ ...prev, [place.id]: true }));
                                                    }}
                                                    className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
                                                >
                                                    + 新增備案
                                                </button>
                                            </div>

                                            {isAltsExpanded && (
                                                <div className="mt-1.5 space-y-1.5">
                                                    {placeAlts.map((alt) => {
                                                        const votes = Array.isArray(alt.votes) ? alt.votes : [];
                                                        const hasVoted = votes.includes(currentVoterId);
                                                        return (
                                                            <div key={alt.id} className="flex items-center justify-between gap-2 bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200/70 dark:border-sky-800/60 rounded-lg px-2.5 py-1.5 text-xs">
                                                                <div className="min-w-0 flex-1">
                                                                    <div className="font-bold text-slate-800 dark:text-slate-100 truncate">{alt.name}</div>
                                                                    {alt.notes && <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">{alt.notes}</div>}
                                                                </div>
                                                                <div className="flex items-center gap-1 shrink-0">
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handleToggleAltVote(place, alt.id)}
                                                                        className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-bold border transition ${
                                                                            hasVoted
                                                                                ? 'bg-indigo-600 text-white border-indigo-600'
                                                                                : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-indigo-300'
                                                                        }`}
                                                                        title="旅伴投票（再次點擊收回）"
                                                                    >
                                                                        <ThumbsUp className="w-2.5 h-2.5" />
                                                                        <span>{votes.length}</span>
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handleSwapAlternative(place, alt.id)}
                                                                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-white dark:bg-slate-800 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-[10px] font-bold transition"
                                                                        title="一鍵切換為主行程（原主行程自動退回備案，保留時間與鎖定）"
                                                                    >
                                                                        <ArrowLeftRight className="w-2.5 h-2.5" />
                                                                        <span className="hidden sm:inline">切換為主</span>
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handleRemoveAlternative(place, alt.id)}
                                                                        className="p-0.5 text-slate-400 hover:text-rose-500 transition"
                                                                        title="移除備案"
                                                                    >
                                                                        <Trash2 className="w-3 h-3" />
                                                                    </button>
                                                                </div>
                                                            </div>
                                                        );
                                                    })}

                                                    {addingAltPlaceId === place.id && (
                                                        <div className="flex flex-wrap items-center gap-1.5 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-lg p-2">
                                                            <input
                                                                type="text"
                                                                value={newAltName}
                                                                onChange={(e) => setNewAltName(e.target.value)}
                                                                placeholder="備案名稱（如：國立西洋美術館）"
                                                                className="flex-1 min-w-[140px] px-2 py-1 text-xs rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                                                                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddAlternative(place); } }}
                                                            />
                                                            <input
                                                                type="text"
                                                                value={newAltNotes}
                                                                onChange={(e) => setNewAltNotes(e.target.value)}
                                                                placeholder="備註（選填，例：雨天室內）"
                                                                className="w-36 px-2 py-1 text-xs rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                                                                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddAlternative(place); } }}
                                                            />
                                                            <button
                                                                type="button"
                                                                onClick={() => handleAddAlternative(place)}
                                                                disabled={!newAltName.trim()}
                                                                className="px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-[11px] font-bold"
                                                            >
                                                                加入
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => { setAddingAltPlaceId(null); setNewAltName(''); setNewAltNotes(''); }}
                                                                className="px-2 py-1 rounded text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-700 text-[11px] font-bold"
                                                            >
                                                                取消
                                                            </button>
                                                        </div>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            </div>

                            {/* 景點右側操作按鈕 */}
                            <div className="flex items-center gap-1.5 shrink-0">
                                {/* v0.5.0 快速新增/展開雨天備案 Plan B */}
                                <button
                                    type="button"
                                    onClick={() => {
                                        if (placeAlts.length === 0) {
                                            setAddingAltPlaceId((prev) => (prev === place.id ? null : place.id));
                                            setExpandedAltPlaceIds((prev) => ({ ...prev, [place.id]: true }));
                                        } else {
                                            setExpandedAltPlaceIds((prev) => ({ ...prev, [place.id]: !prev[place.id] }));
                                        }
                                    }}
                                    title={placeAlts.length > 0 ? `展開/收合 Plan B (${placeAlts.length})` : '新增雨天／臨時備案 (Plan B)'}
                                    className={`p-1.5 rounded-lg border transition ${
                                        placeAlts.length > 0
                                            ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-600 dark:text-sky-300 border-sky-200 dark:border-sky-800'
                                            : 'text-slate-400 hover:text-sky-600 hover:bg-sky-50 dark:hover:bg-slate-800 border-gray-200 dark:border-slate-700'
                                    }`}
                                >
                                    <Umbrella className="w-3.5 h-3.5" />
                                </button>
                                {/* 快速更換所屬日程 (含星期) */}
                                {tripDays.length > 1 && (
                                    <div className="relative flex items-center">
                                        <select
                                            value={place.dayIndex ?? selectedDayIndex}
                                            onChange={(e) => handleQuickMoveDay(place, Number(e.target.value))}
                                            className="text-[11px] bg-slate-50 dark:bg-slate-800 hover:bg-indigo-50/70 dark:hover:bg-indigo-900/40 hover:text-indigo-600 dark:hover:text-indigo-300 text-slate-600 dark:text-slate-300 font-bold border border-gray-200 dark:border-slate-700 rounded-lg px-2 py-1.5 cursor-pointer transition focus:outline-none focus:ring-1 focus:ring-indigo-500"
                                            title="更換日程（快速移動至其他天）"
                                        >
                                            {tripDays.map((d, dIdx) => {
                                                const m = getWeekdayMeta(d.date, lang);
                                                return (
                                                    <option key={d.date} value={dIdx}>
                                                        移至 Day {d.dayIndex} ({m ? `${m.shortDate} ${m.label}` : d.date.slice(5)})
                                                    </option>
                                                );
                                            })}
                                        </select>
                                    </div>
                                )}

                                <button
                                    onClick={() => handleToggleLock(place)}
                                    title={place.isLocked ? '解鎖排序' : '鎖定此位置 (最佳化時不調動)'}
                                    className={`p-1.5 rounded-lg border transition ${
                                        place.isLocked ? 'bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-700' : 'text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 border-gray-200 dark:border-slate-700'
                                    }`}
                                >
                                    {place.isLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                                </button>
                                <button
                                    onClick={() => handleMoveOrder(idx, -1)}
                                    disabled={idx === 0}
                                    className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-lg disabled:opacity-30"
                                >
                                    <ArrowUp className="w-3.5 h-3.5" />
                                </button>
                                <button
                                    onClick={() => handleMoveOrder(idx, 1)}
                                    disabled={idx === activeDayPlaces.length - 1}
                                    className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-lg disabled:opacity-30"
                                >
                                    <ArrowDown className="w-3.5 h-3.5" />
                                </button>
                                <button
                                    onClick={() => handleOpenEditPlace(place)}
                                    title="修改景點資訊與更換日程"
                                    className="p-1.5 text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-900/40 border border-gray-200 dark:border-slate-700 rounded-lg transition"
                                >
                                    <Edit2 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                    onClick={() => handleDeletePlace(place.id)}
                                    className="p-1.5 text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/40 border border-gray-200 dark:border-slate-700 rounded-lg"
                                >
                                    <Trash2 className="w-3.5 h-3.5" />
                                </button>
                            </div>
                        </div>
                        {idx < activeDayPlaces.length - 1 && (
                            <div className="flex flex-col items-center justify-center gap-1 py-0.5">
                                <div className="flex items-center justify-center gap-1.5 flex-wrap">
                                    <button
                                        type="button"
                                        onClick={() => setOpenLegPickerId((prev) => (prev === place.id ? null : place.id))}
                                        className={`px-2.5 py-0.5 rounded-full border text-[10px] font-bold transition flex items-center gap-1.5 ${
                                            legMode === 'transit'
                                                ? 'bg-sky-50 dark:bg-sky-950/60 hover:bg-sky-100 border-sky-200 dark:border-sky-800 text-sky-700 dark:text-sky-300'
                                                : 'bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-900/40 border-slate-200 dark:border-slate-700 hover:border-indigo-200 text-slate-600 dark:text-slate-300 hover:text-indigo-700 dark:hover:text-indigo-300'
                                        }`}
                                        title="點擊直接選擇此段交通模式（開車 / 大眾運輸 / 步行 / 單車）"
                                    >
                                        <span>{modeBadge}</span>
                                        {legStat && (
                                            <span className={`font-mono ${legMode === 'transit' ? 'text-sky-700 dark:text-sky-300' : 'text-indigo-600 dark:text-indigo-400'}`}>
                                                · {legStat.distanceKm} km / {legStat.durationMinutes} 分
                                                {legStat.transitSummary ? ` (${legStat.transitSummary})` : ''}
                                                {legStat.estimated ? ' (估)' : ''}
                                            </span>
                                        )}
                                    </button>
                                    {transitNavUrl && (
                                        <a
                                            href={transitNavUrl}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="px-2 py-0.5 rounded-full bg-white dark:bg-slate-800 hover:bg-sky-50 dark:hover:bg-sky-900/40 border border-sky-200 dark:border-sky-800 text-[10px] font-bold text-sky-600 dark:text-sky-300 hover:text-sky-800 transition"
                                            title="於 Google Maps 開啟此段大眾運輸即時轉乘路線"
                                        >
                                            轉乘詳情 ↗
                                        </a>
                                    )}
                                    {isTimeInverted && (
                                        <button
                                            type="button"
                                            onClick={handleSortByTime}
                                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-50 dark:bg-rose-950/60 hover:bg-rose-100 dark:hover:bg-rose-900/70 border border-rose-200 dark:border-rose-800 text-[10px] font-bold text-rose-600 dark:text-rose-300 transition cursor-pointer"
                                            title="點擊一鍵依時間順序重新排列（支援 Ctrl+Z 復原）"
                                        >
                                            <AlertTriangle className="w-3 h-3" />
                                            <span>時間順序倒掛 ({place.time} → {nextPlace.time}) · 點擊排順</span>
                                        </button>
                                    )}
                                    {isTransferTight && (
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 text-[10px] font-bold text-amber-700 dark:text-amber-300">
                                            <AlertTriangle className="w-3 h-3" />
                                            時間緊湊：間隔 {timeGapMin} 分 &lt; {dwellMin > 0 ? `停留 ${dwellMin} 分${transitMin > 0 ? ` + 交通 ${transitMin} 分` : ''}` : `交通 ${transitMin} 分`}
                                        </span>
                                    )}
                                </div>
                                {/* 展開 4 選 1 直選交通模式氣泡 */}
                                {openLegPickerId === place.id && (
                                    <div className="inline-flex items-center gap-1 p-1 rounded-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-md animate-in fade-in zoom-in-95 duration-100">
                                        {[
                                            { id: 'driving', label: '🚗 開車' },
                                            { id: 'transit', label: '🚇 大眾運輸' },
                                            { id: 'walking', label: '🚶 步行' },
                                            { id: 'cycling', label: '🚲 單車' },
                                        ].map((opt) => (
                                            <button
                                                key={opt.id}
                                                type="button"
                                                onClick={() => handleSetLegMode(place, opt.id)}
                                                className={`px-2.5 py-1 rounded-full text-[10px] font-bold transition ${
                                                    legMode === opt.id
                                                        ? 'bg-indigo-600 text-white shadow-xs'
                                                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                                                }`}
                                            >
                                                {opt.label}
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}
                        </React.Fragment>
                        );
                    })
                )}
            </div>

            {/* 5. 新增景點 Modal (Nominatim 搜尋 + 即時維基圖文) */}
            {isAddModalOpen && (
                <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl text-slate-800 animate-in fade-in zoom-in-95 duration-150">
                        <div className="flex items-center justify-between mb-3">
                            <h3 className="font-bold text-base flex items-center gap-2">
                                <MapPin className="w-5 h-5 text-indigo-600" /> 加入景點
                            </h3>
                            <button onClick={() => setIsAddModalOpen(false)} className="text-slate-400 hover:text-slate-600">&times;</button>
                        </div>

                        {tripDays.length > 0 && (
                            <div className="flex items-center gap-2 mb-3 bg-indigo-50/60 p-2.5 rounded-xl border border-indigo-100 text-xs">
                                <Calendar className="w-4 h-4 text-indigo-600 shrink-0" />
                                <span className="font-bold text-slate-700 shrink-0">加入至日程：</span>
                                <select
                                    value={addPlaceTargetDayIndex}
                                    onChange={(e) => setAddPlaceTargetDayIndex(Number(e.target.value))}
                                    className="flex-1 bg-white border border-gray-300 rounded-lg px-2.5 py-1 text-xs font-bold text-slate-700 focus:outline-none focus:border-indigo-500"
                                >
                                    {tripDays.map((d, dIdx) => (
                                        <option key={d.date} value={dIdx}>
                                            Day {d.dayIndex} ({d.date})
                                        </option>
                                    ))}
                                </select>
                            </div>
                        )}

                        <form onSubmit={handleSearch} className="flex gap-2 mb-4">
                            <input
                                type="text"
                                placeholder="輸入景點、餐廳或地名 (例如: 東京鐵塔, 淺草寺)"
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                className="flex-1 border border-gray-300 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-indigo-500"
                                autoFocus
                            />
                            <button
                                type="submit"
                                disabled={isSearching}
                                className="px-4 py-2 bg-indigo-600 text-white rounded-xl text-sm font-bold hover:bg-indigo-500 transition flex items-center gap-1"
                            >
                                {isSearching ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                                <span>搜尋</span>
                            </button>
                        </form>

                        <div className="max-h-72 overflow-y-auto space-y-2">
                            {searchResults.length === 0 && !isSearching && (
                                <p className="text-xs text-slate-400 text-center py-6">請輸入關鍵字搜尋 OpenStreetMap 開放圖資</p>
                            )}
                            {searchResults.map((res) => (
                                <div
                                    key={res.id}
                                    onClick={() => handleAddPlace(res)}
                                    className="p-3 rounded-xl border border-gray-200 hover:border-indigo-500 hover:bg-indigo-50/30 cursor-pointer transition flex items-center justify-between gap-3"
                                >
                                    <div className="truncate">
                                        <div className="font-bold text-sm text-slate-800">{res.name}</div>
                                        <div className="text-xs text-slate-400 truncate">{res.address}</div>
                                    </div>
                                    <button className="px-3 py-1 bg-indigo-600 text-white text-xs font-bold rounded-lg shrink-0">
                                        加入
                                    </button>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            )}

            {/* 6. 修改景點 Modal (v0.5.0 UX-01：max-h-[90vh] 可捲動 + 暗色模式 + 停留時間 + 營業時間/公休日 + OSM 查詢) */}
            {editingPlace && (
                <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl max-w-md w-full max-h-[90vh] flex flex-col shadow-2xl text-slate-800 dark:text-slate-100 animate-in fade-in zoom-in-95 duration-150">
                        <div className="flex items-center justify-between px-6 pt-5 pb-3 border-b border-gray-100 dark:border-slate-800 shrink-0">
                            <h3 className="font-bold text-base flex items-center gap-2">
                                <Edit2 className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                                <span>修改景點資訊</span>
                            </h3>
                            <button
                                onClick={() => setEditingPlace(null)}
                                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 text-lg leading-none"
                            >
                                &times;
                            </button>
                        </div>
                        <form onSubmit={handleSaveEditPlace} className="flex flex-col min-h-0 flex-1">
                            <div className="overflow-y-auto px-6 py-4 space-y-3.5">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1 flex items-center gap-1">
                                        <Calendar className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                                        <span>所屬日程 (更換日期)</span>
                                    </label>
                                    <select
                                        value={editPlaceDayIndex}
                                        onChange={(e) => setEditPlaceDayIndex(Number(e.target.value))}
                                        className="w-full border border-gray-300 dark:border-slate-700 rounded-xl px-3 py-2 text-sm font-semibold text-slate-700 dark:text-slate-100 focus:outline-none focus:border-indigo-500 bg-white dark:bg-slate-800"
                                    >
                                        {tripDays.map((d, dIdx) => (
                                            <option key={d.date} value={dIdx}>
                                                Day {d.dayIndex} ({d.date})
                                            </option>
                                        ))}
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1 flex items-center gap-1">
                                        <Clock className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                                        <span>預計時間 (HH:mm)</span>
                                    </label>
                                    <input
                                        type="time"
                                        value={editPlaceTime}
                                        onChange={(e) => setEditPlaceTime(e.target.value)}
                                        className="w-full border border-gray-300 dark:border-slate-700 rounded-xl px-3 py-2 text-sm font-mono font-semibold text-slate-700 dark:text-slate-100 focus:outline-none focus:border-indigo-500 bg-white dark:bg-slate-800"
                                    />
                                </div>
                            </div>

                            {/* v0.5.0 功能 #1：預計停留時間快選 + 骨牌順延選項 (R-06) */}
                            <div>
                                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1 flex items-center gap-1">
                                    <Timer className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                                    <span>預計停留時間（分鐘）</span>
                                </label>
                                <div className="flex items-center gap-1.5 flex-wrap">
                                    {[30, 60, 90, 120].map((m) => (
                                        <button
                                            key={m}
                                            type="button"
                                            onClick={() => setEditPlaceDurationMin(String(m))}
                                            className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition ${
                                                Number(editPlaceDurationMin) === m
                                                    ? 'bg-amber-500 text-white border-amber-500'
                                                    : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-amber-400'
                                            }`}
                                        >
                                            {m}分
                                        </button>
                                    ))}
                                    <input
                                        type="number"
                                        min="0"
                                        max="1440"
                                        placeholder="自訂"
                                        value={editPlaceDurationMin}
                                        onChange={(e) => setEditPlaceDurationMin(e.target.value)}
                                        className="w-20 border border-gray-300 dark:border-slate-700 rounded-lg px-2 py-1 text-xs font-mono bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-amber-500"
                                    />
                                </div>
                                {Number(editPlaceDayIndex) === (editingPlace.dayIndex ?? selectedDayIndex) && (
                                    <label className="mt-2 flex items-center gap-2 text-[11px] font-semibold text-amber-800 dark:text-amber-300 bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-800/50 rounded-lg px-2.5 py-1.5 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            checked={editCascadeFollowing}
                                            onChange={(e) => setEditCascadeFollowing(e.target.checked)}
                                            className="rounded border-amber-400 text-amber-600 focus:ring-amber-500"
                                        />
                                        <span>儲存時順延後續未鎖定景點時間（鎖定站不動，支援 Ctrl+Z）</span>
                                    </label>
                                )}
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">景點名稱</label>
                                <input
                                    type="text"
                                    required
                                    value={editPlaceName}
                                    onChange={(e) => setEditPlaceName(e.target.value)}
                                    className="w-full border border-gray-300 dark:border-slate-700 rounded-xl px-3 py-2 text-sm bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">地址 / 備註資訊</label>
                                <textarea
                                    rows="2"
                                    value={editPlaceAddress}
                                    onChange={(e) => setEditPlaceAddress(e.target.value)}
                                    className="w-full border border-gray-300 dark:border-slate-700 rounded-xl px-3 py-2 text-sm bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                                />
                            </div>

                            {/* v0.5.0 功能 #4：可折疊營業時間與公休日設定 + 免費 OSM 查詢 */}
                            <div className="border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden">
                                <button
                                    type="button"
                                    onClick={() => setShowOhSection((v) => !v)}
                                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800/80 flex items-center justify-between text-xs font-bold text-slate-700 dark:text-slate-200"
                                >
                                    <span className="flex items-center gap-1.5">
                                        <Clock className="w-3.5 h-3.5 text-amber-600" />
                                        <span>營業時間與公休日預警</span>
                                        {(editOhOpen || editOhIs24h || editOhClosedDays.length > 0) && (
                                            <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200">已設定</span>
                                        )}
                                    </span>
                                    {showOhSection ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                                </button>
                                {showOhSection && (
                                    <div className="p-3 space-y-2.5 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-700">
                                        <div className="flex items-center justify-between gap-2">
                                            <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    checked={editOhIs24h}
                                                    onChange={(e) => setEditOhIs24h(e.target.checked)}
                                                    className="rounded border-slate-300 text-indigo-600"
                                                />
                                                <span>24 小時營業（不觸發打烊預警）</span>
                                            </label>
                                            <button
                                                type="button"
                                                onClick={handleLookupOsmHours}
                                                disabled={isFetchingOsmOh}
                                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-sky-50 dark:bg-sky-950/60 hover:bg-sky-100 border border-sky-200 dark:border-sky-800 text-[11px] font-bold text-sky-700 dark:text-sky-300 disabled:opacity-50"
                                            >
                                                {isFetchingOsmOh ? <Loader2 className="w-3 h-3 animate-spin" /> : <Search className="w-3 h-3" />}
                                                <span>自動查 OSM</span>
                                            </button>
                                        </div>
                                        {!editOhIs24h && (
                                            <>
                                                <div className="grid grid-cols-2 gap-2">
                                                    <div>
                                                        <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-0.5">開門時間</label>
                                                        <input
                                                            type="time"
                                                            value={editOhOpen}
                                                            onChange={(e) => setEditOhOpen(e.target.value)}
                                                            className="w-full border border-gray-300 dark:border-slate-700 rounded-lg px-2 py-1 text-xs font-mono bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                                                        />
                                                    </div>
                                                    <div>
                                                        <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-0.5">打烊時間（支援跨夜）</label>
                                                        <input
                                                            type="time"
                                                            value={editOhClose}
                                                            onChange={(e) => setEditOhClose(e.target.value)}
                                                            className="w-full border border-gray-300 dark:border-slate-700 rounded-lg px-2 py-1 text-xs font-mono bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                                                        />
                                                    </div>
                                                </div>
                                                <div>
                                                    <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">每週公休日（點擊切換）</label>
                                                    <div className="flex items-center gap-1">
                                                        {['日', '一', '二', '三', '四', '五', '六'].map((lbl, dIdx) => {
                                                            const active = editOhClosedDays.includes(dIdx);
                                                            return (
                                                                <button
                                                                    key={dIdx}
                                                                    type="button"
                                                                    onClick={() => setEditOhClosedDays((prev) => (prev.includes(dIdx) ? prev.filter((x) => x !== dIdx) : [...prev, dIdx]))}
                                                                    className={`flex-1 py-1 rounded-lg text-xs font-bold border transition ${
                                                                        active
                                                                            ? 'bg-rose-600 text-white border-rose-600'
                                                                            : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-rose-300'
                                                                    }`}
                                                                >
                                                                    {lbl}
                                                                </button>
                                                            );
                                                        })}
                                                    </div>
                                                </div>
                                            </>
                                        )}
                                        {editOhRawOsm && (
                                            <p className="text-[10px] font-mono text-slate-400 truncate" title={editOhRawOsm}>
                                                OSM 原文：{editOhRawOsm}
                                            </p>
                                        )}
                                    </div>
                                )}
                            </div>

                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">景點評分 (1–5★)</label>
                                    <div className="flex items-center gap-1 pt-1">
                                        {[1, 2, 3, 4, 5].map((star) => (
                                            <button
                                                key={star}
                                                type="button"
                                                onClick={() => setEditPlaceRating(editPlaceRating === star ? 0 : star)}
                                                className={`text-lg leading-none transition ${star <= editPlaceRating ? 'text-amber-400 scale-110' : 'text-slate-300 hover:text-amber-300'}`}
                                            >
                                                ★
                                            </button>
                                        ))}
                                    </div>
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">自訂照片 (壓縮上傳)</label>
                                    <label className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-900/40 border border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-700 dark:text-slate-200 cursor-pointer">
                                        <span>📷 選擇照片</span>
                                        <input type="file" accept="image/*" className="hidden" onChange={handleUploadCustomPhoto} />
                                    </label>
                                </div>
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">自訂照片網址 (僅限 https://)</label>
                                <input
                                    type="text"
                                    placeholder="https://..."
                                    value={editPlacePhotoUrl}
                                    onChange={(e) => setEditPlacePhotoUrl(e.target.value)}
                                    className="w-full border border-gray-300 dark:border-slate-700 rounded-xl px-3 py-1.5 text-xs bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                                />
                            </div>
                            </div>
                            <div className="flex justify-end gap-2 px-6 py-3.5 border-t border-gray-100 dark:border-slate-800 shrink-0">
                                <button
                                    type="button"
                                    onClick={() => setEditingPlace(null)}
                                    className="px-4 py-2 text-xs font-bold text-slate-500 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition"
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
            {/* 7. 給計程車司機看大字地址卡 */}
            <TaxiCardModal
                isOpen={Boolean(taxiCardTarget)}
                onClose={() => setTaxiCardTarget(null)}
                title={taxiCardTarget?.title}
                address={taxiCardTarget?.address}
                confirmationNo={taxiCardTarget?.confirmationNo}
                subtitle={taxiCardTarget?.subtitle}
            />
        </div>
    );
}
