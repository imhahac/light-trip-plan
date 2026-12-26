/**
 * useDayTimelineActions.js
 * U4 模組化拆分：自 DayPlanTimeline.jsx 抽離的每日排程動作 Hook
 * 涵蓋：Undo/Redo 快捷鍵、鎖定/排序/拖曳/刪除、依停留重算、2-opt TSP 最佳化、
 * OSRM 多段路線、Transitous 大眾運輸、Plan B 備案投票與雨天批次切換、穿搭加入行李。
 */

import { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { placeItemRepo, packingRepo } from '../services/db';
import { optimizeRouteWith2Opt } from '../services/map/tspService';
import { getOSRMRoute, getMultiLegRoute } from '../services/map/routeService';
import { loadTransitCache } from '../services/map/googleMapsProxyService';
import {
    queryPublicTransitRoute,
    isValidRouteCoord,
    isCancelledPlace,
    isNonStopTransportNote,
    resolvePlannedDepartureIso,
} from '../services/map/transitousService';
import { isPackingItemDuplicate } from '../services/weather/outfitAdvisorService';
import { hasTimeInversion, sortPlacesByTime } from '../utils/placeTimeSort';
import { recalculateDayTimeline } from '../utils/placeDurationCascade';
import {
    resolveVoterId,
    addAlternativeToPlace,
    removeAlternativeFromPlace,
    toggleAlternativeVote,
    swapPlaceWithAlternative,
    buildRainyDaySwapPlan,
    applyBatchPlanBSwap,
} from '../utils/placeAlternatives';
import { filterItemsByMember, mergeFilteredDayPlaces } from '../utils/memberFilter';
import { getStoredTeamUser } from '../services/auth/teamAuthService';
import { logger } from '../utils/logger';

export function useDayTimelineActions({
    activeTrip,
    tripDays = [],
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
}) {
    // 1. 依停留重算時間軸（支援 Ctrl+Z 復原）
    const handleRecalculateTimeline = async () => {
        const fullPlaces = dayPlacesMap[selectedDayIndex] || [];
        const visiblePlaces = filterItemsByMember(fullPlaces, activeMemberFilter);
        if (visiblePlaces.length < 2) {
            toast.info('至少需要 2 個景點才能依停留時間重算時間軸');
            return;
        }
        const beforeSnapshot = fullPlaces.map((p, idx) => ({ ...p, orderIndex: idx }));
        const cascadeRes = recalculateDayTimeline(visiblePlaces, legStatsMap);
        const warnMap = {};
        cascadeRes.warnings.forEach((w) => { warnMap[w.placeId] = w; });
        setCascadeWarningsMap(warnMap);

        if (cascadeRes.changedCount === 0 && cascadeRes.warnings.length === 0) {
            toast.info('目前各站時間已與停留／交通時間吻合，無須調整');
            return;
        }

        const dayIdx = selectedDayIndex;
        const afterSnapshot = mergeFilteredDayPlaces(fullPlaces, cascadeRes.places, activeMemberFilter);
        await undoManagerRef.current.push({
            label: '依停留重算時間軸',
            execute: async () => {
                await placeItemRepo.saveBatch(afterSnapshot);
                setDayPlacesMap((prev) => ({ ...prev, [dayIdx]: afterSnapshot }));
            },
            undo: async () => {
                await placeItemRepo.saveBatch(beforeSnapshot);
                setDayPlacesMap((prev) => ({ ...prev, [dayIdx]: beforeSnapshot }));
                setCascadeWarningsMap({});
            },
        }, true);

        const collisionCount = cascadeRes.warnings.filter((w) => w.type === 'locked_collision').length;
        if (collisionCount > 0) {
            toast.warning(`已重算 ${cascadeRes.changedCount} 個站點，但有 ${collisionCount} 個鎖定站可能趕不上（已亮橘燈提醒，可 Ctrl+Z 復原）`);
        } else {
            toast.success(`已依停留與交通時間重算 ${cascadeRes.changedCount} 個站點（可按 Ctrl+Z 復原）`);
        }
    };

    // 2. Plan B 備案管理、旅伴投票與 F2 雨天批次切換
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
            execute: async () => {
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
        }, true);
        toast.success(`已將「${swapped.name}」切換為主行程（原「${beforePlace.name}」退回備案，可 Ctrl+Z 復原）`);
    };

    const [showRainyPlanBPreview, setShowRainyPlanBPreview] = useState(false);
    const [rainyCheckedMap, setRainyCheckedMap] = useState({});
    const [rainySelectedAltMap, setRainySelectedAltMap] = useState({});

    // 切換日程或旅程時自動收合雨天 Plan B 預覽，避免殘留前一日勾選狀態
    useEffect(() => {
        setShowRainyPlanBPreview(false);
        setRainyCheckedMap({});
        setRainySelectedAltMap({});
    }, [selectedDayIndex, activeTrip?.id]);

    const rainySwapPlan = useMemo(
        () => buildRainyDaySwapPlan(activeDayPlaces, currentWeather, 60),
        [activeDayPlaces, currentWeather]
    );

    const handleOpenRainyPlanBPreview = () => {
        const initChecked = {};
        const initAlt = {};
        rainySwapPlan.candidates.forEach(({ place, recommendedAlt }) => {
            initChecked[place.id] = true;
            initAlt[place.id] = recommendedAlt.id;
        });
        setRainyCheckedMap(initChecked);
        setRainySelectedAltMap(initAlt);
        setShowRainyPlanBPreview((v) => !v);
    };

    const handleConfirmBatchRainySwap = async () => {
        const selections = rainySwapPlan.candidates
            .filter(({ place }) => rainyCheckedMap[place.id] !== false)
            .map(({ place, recommendedAlt }) => ({
                placeId: place.id,
                altId: rainySelectedAltMap[place.id] || recommendedAlt.id,
            }));
        if (selections.length === 0) {
            toast.info('請至少勾選 1 個要切換的 Plan B 景點');
            return;
        }
        const dayIdx = selectedDayIndex;
        const { changedItems } = applyBatchPlanBSwap(activeDayPlaces, selections);
        if (changedItems.length === 0) return;

        await undoManagerRef.current.push({
            label: `雨天批次切換 ${changedItems.length} 站 Plan B`,
            execute: async () => {
                await Promise.all(changedItems.map(({ after }) => placeItemRepo.save(after)));
                const afterMap = new Map(changedItems.map(({ after }) => [after.id, after]));
                setDayPlacesMap((prev) => ({
                    ...prev,
                    [dayIdx]: (prev[dayIdx] || []).map((p) => afterMap.get(p.id) || p),
                }));
            },
            undo: async () => {
                await Promise.all(changedItems.map(({ before }) => placeItemRepo.save(before)));
                const beforeMap = new Map(changedItems.map(({ before }) => [before.id, before]));
                setDayPlacesMap((prev) => ({
                    ...prev,
                    [dayIdx]: (prev[dayIdx] || []).map((p) => beforeMap.get(p.id) || p),
                }));
            },
        }, true);

        setShowRainyPlanBPreview(false);
        toast.success(`已批次切換 ${changedItems.length} 站為雨天 Plan B（按 Ctrl+Z 可一鍵全部復原）`);
    };

    // 3. 穿搭建議一鍵加入行李清單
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

    // 4. 景點鎖定 / Undo / Redo 與 Ctrl+Z 快捷鍵
    const handleToggleLock = async (place) => {
        const updated = { ...place, isLocked: !place.isLocked };
        await placeItemRepo.save(updated);
        setDayPlacesMap((prev) => ({
            ...prev,
            [selectedDayIndex]: (prev[selectedDayIndex] || []).map((p) => (p.id === place.id ? updated : p)),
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
    }, [t, undoManagerRef]);

    const handleRedo = useCallback(async () => {
        try {
            const cmd = await undoManagerRef.current.redo();
            if (cmd) toast.info(`${t('undo.redone', '已重做操作')}：${cmd.label}`);
        } catch (err) {
            logger.error('Redo failed:', err);
            toast.error('重做操作失敗');
        }
    }, [t, undoManagerRef]);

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

    // 5. 排序、刪除、OSRM、Transitous、2-opt TSP、拖曳排序與段間交通模式
    const handleMoveOrder = async (index, direction) => {
        const targetIndex = index + direction;
        if (targetIndex < 0 || targetIndex >= activeDayPlaces.length) return;

        const dayIdx = selectedDayIndex;
        const beforeSnapshot = fullActiveDayPlaces.map((p, idx) => ({ ...p, orderIndex: idx }));
        const updatedVisible = [...activeDayPlaces];
        const [moved] = updatedVisible.splice(index, 1);
        updatedVisible.splice(targetIndex, 0, moved);
        const afterSnapshot = mergeFilteredDayPlaces(fullActiveDayPlaces, updatedVisible, activeMemberFilter);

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

    const transitSeqRef = useRef(0);
    const routeSeqRef = useRef(0);
    useEffect(() => {
        transitSeqRef.current += 1;
        routeSeqRef.current += 1;
    }, [selectedDayIndex, activeTrip?.id]);

    const handleQueryTransit = async () => {
        let skippedCancelledCount = 0;
        let skippedTransportNotesCount = 0;
        const routablePlaces = [];
        for (const p of activeDayPlaces) {
            if (isCancelledPlace(p)) {
                skippedCancelledCount += 1;
                continue;
            }
            if (isNonStopTransportNote(p)) {
                skippedTransportNotesCount += 1;
                continue;
            }
            routablePlaces.push(p);
        }
        if (routablePlaces.length < 2) {
            toast.info('至少需要 2 個有效景點才能查詢大眾運輸路線');
            return;
        }
        const reqSeq = ++transitSeqRef.current;
        setIsQueryingTransit(true);
        try {
            const dayDate = tripDays[selectedDayIndex]?.date || activeTrip?.startDate || null;
            const maxLegs = Math.min(routablePlaces.length - 1, 10);
            const legPairs = [];
            for (let i = 0; i < maxLegs; i++) {
                legPairs.push({
                    legIndex: i + 1,
                    from: routablePlaces[i],
                    to: routablePlaces[i + 1],
                });
            }
            const results = await Promise.all(
                legPairs.map(async ({ legIndex, from, to }) => {
                    const departureIso = resolvePlannedDepartureIso(dayDate, from.time, { requireFuture: false });
                    const res = await queryPublicTransitRoute(from, to, departureIso);
                    return {
                        legIndex,
                        fromName: from.name || `站點 ${legIndex}`,
                        toName: to.name || `站點 ${legIndex + 1}`,
                        fromPlace: from,
                        toPlace: to,
                        missingCoordsFrom: !isValidRouteCoord(from),
                        missingCoordsTo: !isValidRouteCoord(to),
                        ...res,
                    };
                })
            );
            if (reqSeq !== transitSeqRef.current) return;
            const hydratedLegs = results.map((leg) => {
                const cachedItins = loadTransitCache(leg?.fromPlace?.id, leg?.toPlace?.id);
                if (cachedItins && cachedItins.length > 0) {
                    return { ...leg, ok: true, source: 'google', itineraries: cachedItins };
                }
                return leg;
            });
            setTransitResult({
                totalLegs: hydratedLegs.length,
                truncated: routablePlaces.length - 1 > maxLegs,
                skippedCancelledCount,
                skippedTransportNotesCount,
                legs: hydratedLegs,
            });
            // 將實測大眾運輸耗時同步回寫 legStatsMap 與上方總耗時（避免於 state updater 內呼叫另一個 setter）
            const transitOverrides = {};
            hydratedLegs.forEach((leg) => {
                const dur = Number(leg?.itineraries?.[0]?.durationMin);
                if (leg?.fromPlace?.id && Number.isFinite(dur) && dur > 0) {
                    transitOverrides[leg.fromPlace.id] = {
                        fromId: leg.fromPlace.id,
                        toId: leg.toPlace?.id || null,
                        durationMinutes: Math.round(dur),
                        mode: 'transit',
                        source: leg.source || 'transitous',
                    };
                }
            });
            if (Object.keys(transitOverrides).length > 0) {
                const merged = { ...(legStatsMap || {}), ...transitOverrides };
                setLegStatsMap(merged);
                const summedMin = Object.values(merged).reduce((s, l) => s + (Number(l?.durationMinutes) || 0), 0);
                if (summedMin > 0) {
                    setRouteStats((prevStats) => (prevStats
                        ? { ...prevStats, durationMinutes: summedMin, modeLabel: 'transit' }
                        : prevStats));
                }
            }
        } finally {
            if (reqSeq === transitSeqRef.current) {
                setIsQueryingTransit(false);
            }
        }
    };

    const handleCalculateOSRM = async (placesToRoute = activeDayPlaces) => {
        if (placesToRoute.length < 2) return;
        const reqSeq = ++routeSeqRef.current;
        const hasCustomModes = placesToRoute.some((p) => p.travelModeToNext && p.travelModeToNext !== 'driving');
        const osrmResult = hasCustomModes
            ? await getMultiLegRoute(placesToRoute)
            : await getOSRMRoute(placesToRoute.map((p) => ({ id: p.id, lat: p.lat, lng: p.lng })), 'driving');

        if (reqSeq !== routeSeqRef.current) return;
        if (osrmResult) {
            const map = {};
            let usedTransitOverride = false;
            if (Array.isArray(osrmResult.legs)) {
                osrmResult.legs.forEach((leg) => {
                    if (leg.fromId) map[leg.fromId] = { ...leg };
                });
            }
            // 若目標景點已有實測大眾運輸摘要 (legTransitSummary)，優先採用真實大眾運輸耗時覆寫開車時間
            for (let i = 0; i < placesToRoute.length - 1; i += 1) {
                const cur = placesToRoute[i];
                const next = placesToRoute[i + 1];
                const realTransitMin = Number(next?.legTransitSummary?.durationMin);
                if (cur?.id && Number.isFinite(realTransitMin) && realTransitMin > 0) {
                    map[cur.id] = {
                        ...(map[cur.id] || { fromId: cur.id, toId: next?.id || null }),
                        durationMinutes: Math.round(realTransitMin),
                        mode: 'transit',
                    };
                    usedTransitOverride = true;
                }
            }
            const legValues = Object.values(map);
            const totalDurationMin = legValues.length > 0
                ? legValues.reduce((sum, l) => sum + (Number(l?.durationMinutes) || 0), 0)
                : osrmResult.durationMinutes;
            setLegStatsMap(map);
            setRouteStats({
                distanceKm: osrmResult.distanceKm,
                durationMinutes: totalDurationMin,
                modeLabel: usedTransitOverride ? 'transit' : (hasCustomModes ? 'mixed' : 'driving'),
            });
            if (onRouteCalculated) {
                onRouteCalculated(osrmResult.geometry);
            }
        }
    };

    const handleSortByTime = async () => {
        if (activeDayPlaces.length < 2) return;
        const dayIdx = selectedDayIndex;
        const beforeSnapshot = fullActiveDayPlaces.map((p, idx) => ({ ...p, orderIndex: idx }));
        const sortedVisible = sortPlacesByTime(activeDayPlaces);
        const changed = sortedVisible.some((p, idx) => p.id !== activeDayPlaces[idx]?.id);
        if (!changed) {
            toast.info('目前景點已依時間順序排列');
            return;
        }
        const afterSnapshot = mergeFilteredDayPlaces(fullActiveDayPlaces, sortedVisible, activeMemberFilter);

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

    const handleOptimizeTSP = async () => {
        if (activeDayPlaces.length < 3) {
            toast.info('至少需要 3 個景點才能進行路徑最佳化');
            return;
        }

        setIsOptimizing(true);
        try {
            const dayIdx = selectedDayIndex;
            const beforeSnapshot = fullActiveDayPlaces.map((p, idx) => ({ ...p, orderIndex: idx }));
            const { optimizedPlaces, improvedKm } = optimizeRouteWith2Opt(activeDayPlaces);
            const afterSnapshot = mergeFilteredDayPlaces(fullActiveDayPlaces, optimizedPlaces, activeMemberFilter);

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

            const invertedAfter = hasTimeInversion(optimizedPlaces);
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

            handleCalculateOSRM(optimizedPlaces);
        } catch (err) {
            logger.error('TSP optimization error:', err);
        } finally {
            setIsOptimizing(false);
        }
    };

    const handleDropOnPlace = async (targetIdx) => {
        if (!draggedPlaceId) return;
        const fromIdx = activeDayPlaces.findIndex((p) => p.id === draggedPlaceId);
        setDraggedPlaceId(null);
        if (fromIdx === -1 || fromIdx === targetIdx) return;

        const dayIdx = selectedDayIndex;
        const beforeSnapshot = fullActiveDayPlaces.map((p, idx) => ({ ...p, orderIndex: idx }));
        const updatedVisible = [...activeDayPlaces];
        const [moved] = updatedVisible.splice(fromIdx, 1);
        updatedVisible.splice(targetIdx, 0, moved);
        const afterSnapshot = mergeFilteredDayPlaces(fullActiveDayPlaces, updatedVisible, activeMemberFilter);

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

    const handleSetLegMode = async (place, nextMode) => {
        setOpenLegPickerId(null);
        if ((place.travelModeToNext || 'driving') === nextMode) return;
        const updated = { ...place, travelModeToNext: nextMode };
        await placeItemRepo.save(updated);
        const nextVisible = activeDayPlaces.map((p) => (p.id === place.id ? updated : p));
        setDayPlacesMap((prev) => ({
            ...prev,
            [selectedDayIndex]: (prev[selectedDayIndex] || []).map((p) => (p.id === place.id ? updated : p)),
        }));
        handleCalculateOSRM(nextVisible);
    };

    return {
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
    };
}
