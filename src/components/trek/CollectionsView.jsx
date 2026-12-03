/**
 * CollectionsView.jsx
 * TREK 風格三欄式口袋景點庫 (Collections)
 * - 左側：All saved + 自訂清單分類（附計數）+ _global 雲端雙向同步
 * - 上方：深藍紫漸層 YOUR LIBRARY Hero Banner + 目標旅程日程快選
 * - 中央：篩選膠囊 + 圓角景點卡片（圓形分類圖標、地址、柔彩分類標籤、Visited / Want to go 切換、一鍵排入行程）
 * - 右側：即時 MapLibre 互動地圖，自動標記所有含座標收藏點並支援點擊定位
 */

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
    Plus, Search, Star, MapPin, Trash2, CheckCircle2, Bookmark,
    CloudUpload, CloudDownload, Loader2, Layers, ArrowRightCircle, X, Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';
import { collectionRepo, placeItemRepo } from '../../services/db';
import { pushGlobalDataToCloud, pullGlobalDataFromCloud } from '../../services/api/globalSyncService';
import { getStoredApiSyncConfig } from '../../services/api/ingestApiService';
import { useTrek } from '../../contexts/TrekContext';
import { useI18n } from '../../i18n';
import MapPlaceSearchBox from './MapPlaceSearchBox';
import AiPlaceExtractorPanel from './AiPlaceExtractorPanel';

const COLLECTIONS_MAP_STYLE = {
    version: 8,
    sources: {
        'esri-streets': {
            type: 'raster',
            tiles: [
                'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
            ],
            tileSize: 256,
            attribution: 'Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ, TomTom',
        },
    },
    layers: [
        {
            id: 'esri-streets-layer',
            type: 'raster',
            source: 'esri-streets',
            minzoom: 0,
            maxzoom: 19,
        },
    ],
};

function hasValidCoord(val) {
    return val !== null && val !== undefined && val !== '' && Number.isFinite(Number(val));
}

const CATEGORY_META = {
    restaurant: { labelKey: 'collections.catRestaurant', emoji: '🍜', pill: 'bg-orange-50 text-orange-700 border-orange-200', avatar: 'bg-orange-100 text-orange-700' },
    cafe: { labelKey: 'collections.catCafe', emoji: '☕', pill: 'bg-amber-50 text-amber-700 border-amber-200', avatar: 'bg-amber-100 text-amber-700' },
    attraction: { labelKey: 'collections.catAttraction', emoji: '🏛️', pill: 'bg-sky-50 text-sky-700 border-sky-200', avatar: 'bg-sky-100 text-sky-700' },
    nature: { labelKey: 'collections.catNature', emoji: '🌲', pill: 'bg-emerald-50 text-emerald-700 border-emerald-200', avatar: 'bg-emerald-100 text-emerald-700' },
    shopping: { labelKey: 'collections.catShopping', emoji: '🛍️', pill: 'bg-pink-50 text-pink-700 border-pink-200', avatar: 'bg-pink-100 text-pink-700' },
    hotel: { labelKey: 'collections.catHotel', emoji: '🏨', pill: 'bg-indigo-50 text-indigo-700 border-indigo-200', avatar: 'bg-indigo-100 text-indigo-700' },
};

export default function CollectionsView() {
    const { activeTrip, dayPlans = [], refreshTrips } = useTrek();
    const { t } = useI18n();
    const [items, setItems] = useState([]);
    const [search, setSearch] = useState('');
    const [selectedList, setSelectedList] = useState('ALL');
    const [statusFilter, setStatusFilter] = useState('all'); // all | want | visited
    const [showAddForm, setShowAddForm] = useState(false);
    const [showAiExtractor, setShowAiExtractor] = useState(false);
    const [isSyncingGlobal, setIsSyncingGlobal] = useState(false);
    const [targetDayId, setTargetDayId] = useState('');
    const [focusedId, setFocusedId] = useState(null);

    const mapContainerRef = useRef(null);
    const mapRef = useRef(null);
    const markersRef = useRef([]);
    const searchMarkerRef = useRef(null);

    const [draft, setDraft] = useState({
        name: '',
        listName: '日本口袋名單',
        category: 'restaurant',
        address: '',
        lat: '',
        lng: '',
        rating: 5,
        notes: '',
    });

    const loadItems = useCallback(async () => {
        try {
            const list = await collectionRepo.getAll();
            setItems((list || []).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)));
        } catch {
            setItems([]);
        }
    }, []);

    useEffect(() => {
        loadItems();
        if (dayPlans.length > 0 && !targetDayId) {
            setTargetDayId(dayPlans[0].id);
        }
    }, [loadItems, dayPlans, targetDayId]);

    const listStats = useMemo(() => {
        const counts = new Map();
        items.forEach((it) => {
            const name = it.listName || '預設清單';
            counts.set(name, (counts.get(name) || 0) + 1);
        });
        return Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    }, [items]);

    const filtered = useMemo(() => {
        const q = search.trim().toLowerCase();
        return items.filter((it) => {
            if (selectedList !== 'ALL' && (it.listName || '預設清單') !== selectedList) return false;
            if (statusFilter !== 'all' && (it.status || 'want') !== statusFilter) return false;
            if (!q) return true;
            return (
                String(it.name || '').toLowerCase().includes(q) ||
                String(it.address || '').toLowerCase().includes(q) ||
                String(it.notes || '').toLowerCase().includes(q) ||
                String(it.listName || '').toLowerCase().includes(q)
            );
        });
    }, [items, search, selectedList, statusFilter]);

    // Initialize MapLibre Map
    useEffect(() => {
        if (!mapContainerRef.current || mapRef.current) return undefined;
        try {
            const map = new maplibregl.Map({
                container: mapContainerRef.current,
                style: COLLECTIONS_MAP_STYLE,
                center: [139.75, 35.68],
                zoom: 3.5,
                attributionControl: false,
            });
            map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-left');
            map.on('load', () => map.resize());
            mapRef.current = map;
        } catch {
            // ignore headless
        }
        return () => {
            markersRef.current.forEach((m) => m.remove());
            markersRef.current = [];
            if (searchMarkerRef.current) {
                searchMarkerRef.current.remove();
                searchMarkerRef.current = null;
            }
            if (mapRef.current) {
                mapRef.current.remove();
                mapRef.current = null;
            }
        };
    }, []);

    // Sync filtered collection pins onto the map
    useEffect(() => {
        const map = mapRef.current;
        if (!map) return;
        markersRef.current.forEach((m) => m.remove());
        markersRef.current = [];

        const geoItems = filtered.filter((it) => hasValidCoord(it.lat) && hasValidCoord(it.lng));
        const bounds = new maplibregl.LngLatBounds();

        geoItems.forEach((it) => {
            const meta = CATEGORY_META[it.category] || CATEGORY_META.attraction;
            const isSelected = it.id === focusedId;
            const el = document.createElement('div');
            el.title = it.name;
            el.style.cssText = `
                width:${isSelected ? 36 : 30}px;height:${isSelected ? 36 : 30}px;border-radius:999px;
                background:${isSelected ? '#4f46e5' : '#0f172a'};color:#fff;
                border:2.5px solid #fff;box-shadow:0 4px 12px rgba(15,23,42,0.3);
                display:flex;align-items:center;justify-content:center;font-size:14px;cursor:pointer;
                transition:transform .15s;
            `;
            el.textContent = meta.emoji;
            el.onclick = () => setFocusedId(it.id);

            const m = new maplibregl.Marker({ element: el })
                .setLngLat([Number(it.lng), Number(it.lat)])
                .setPopup(new maplibregl.Popup({ offset: 18 }).setText(`${it.name}${it.address ? ` · ${it.address}` : ''}`))
                .addTo(map);
            markersRef.current.push(m);
            bounds.extend([Number(it.lng), Number(it.lat)]);
        });

        if (geoItems.length > 0 && !focusedId) {
            if (geoItems.length === 1) {
                map.flyTo({ center: [Number(geoItems[0].lng), Number(geoItems[0].lat)], zoom: 12, duration: 700 });
            } else {
                map.fitBounds(bounds, { padding: 50, maxZoom: 13, duration: 700 });
            }
        }
    }, [filtered, focusedId]);

    const focusItemOnMap = (item) => {
        setFocusedId(item.id);
        if (mapRef.current && hasValidCoord(item.lat) && hasValidCoord(item.lng)) {
            mapRef.current.flyTo({ center: [Number(item.lng), Number(item.lat)], zoom: 14, duration: 700 });
        }
    };

    const clearSearchMarker = () => {
        if (searchMarkerRef.current) {
            searchMarkerRef.current.remove();
            searchMarkerRef.current = null;
        }
    };

    const handlePreviewSearchResult = (place) => {
        if (!mapRef.current || !hasValidCoord(place.lat) || !hasValidCoord(place.lng)) return;
        const lng = Number(place.lng);
        const lat = Number(place.lat);
        clearSearchMarker();
        const el = document.createElement('div');
        el.style.cssText = 'width:34px;height:34px;border-radius:999px;background:#4f46e5;color:#fff;border:3px solid #fff;box-shadow:0 6px 16px rgba(79,70,229,0.45);display:flex;align-items:center;justify-content:center;font-size:15px;';
        el.textContent = '📍';
        const popup = new maplibregl.Popup({ offset: 18 }).setText(`${place.name}${place.address ? ` · ${place.address}` : ''}`);
        popup.on('close', clearSearchMarker);
        searchMarkerRef.current = new maplibregl.Marker({ element: el })
            .setLngLat([lng, lat])
            .setPopup(popup)
            .addTo(mapRef.current);
        searchMarkerRef.current.togglePopup();
        mapRef.current.flyTo({ center: [lng, lat], zoom: 15, duration: 800 });
    };

    const handleSaveSearchResult = async (place) => {
        const catMap = {
            restaurant: 'restaurant',
            fast_food: 'restaurant',
            cafe: 'cafe',
            bar: 'cafe',
            hotel: 'hotel',
            park: 'nature',
            mall: 'shopping',
            supermarket: 'shopping',
        };
        const listTarget = selectedList !== 'ALL' ? selectedList : (draft.listName || '預設清單');
        await collectionRepo.save({
            name: place.name,
            listName: listTarget,
            category: catMap[place.category] || 'attraction',
            status: 'want',
            rating: 0,
            address: place.address || '',
            notes: '',
            ...(hasValidCoord(place.lat) ? { lat: Number(place.lat) } : {}),
            ...(hasValidCoord(place.lng) ? { lng: Number(place.lng) } : {}),
        });
        toast.success(t('collections.mapSavedToast', { name: place.name }));
        handlePreviewSearchResult(place);
        await loadItems();
    };

    const handleAdd = async (e) => {
        e.preventDefault();
        if (!draft.name.trim()) {
            toast.error('請輸入景點或餐廳名稱');
            return;
        }
        let latNum = draft.lat !== '' ? Number(draft.lat) : null;
        let lngNum = draft.lng !== '' ? Number(draft.lng) : null;
        const coordMatch = String(draft.address || '').match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
        if ((!Number.isFinite(latNum) || !Number.isFinite(lngNum)) && coordMatch) {
            latNum = Number(coordMatch[1]);
            lngNum = Number(coordMatch[2]);
        }

        await collectionRepo.save({
            name: draft.name.trim(),
            listName: draft.listName.trim() || '預設清單',
            category: draft.category || 'attraction',
            status: 'want',
            rating: Number(draft.rating) || 0,
            address: draft.address.trim(),
            notes: draft.notes.trim(),
            ...(Number.isFinite(latNum) ? { lat: latNum } : {}),
            ...(Number.isFinite(lngNum) ? { lng: lngNum } : {}),
        });
        toast.success(`已收藏「${draft.name.trim()}」`);
        setDraft({ name: '', listName: draft.listName, category: 'restaurant', address: '', lat: '', lng: '', rating: 5, notes: '' });
        setShowAddForm(false);
        await loadItems();
    };

    const handleToggleStatus = async (item) => {
        const nextStatus = item.status === 'visited' ? 'want' : 'visited';
        await collectionRepo.save({ ...item, status: nextStatus });
        await loadItems();
    };

    const handleDelete = async (item) => {
        await collectionRepo.delete(item.id);
        toast.success(`已移除「${item.name}」`);
        await loadItems();
    };

    const handleAddToActiveTrip = async (item) => {
        if (!activeTrip || dayPlans.length === 0) {
            toast.error('目前尚無可加入的旅程日程');
            return;
        }
        const day = dayPlans.find((d) => d.id === targetDayId) || dayPlans[0];
        const existing = await placeItemRepo.getByDayPlan(day.id).catch(() => []);
        await placeItemRepo.save({
            id: `place_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            tripId: activeTrip.id,
            dayPlanId: day.id,
            dayIndex: day.dayIndex ?? 0,
            name: item.name,
            address: item.address || '',
            lat: Number.isFinite(Number(item.lat)) ? Number(item.lat) : undefined,
            lng: Number.isFinite(Number(item.lng)) ? Number(item.lng) : undefined,
            category: item.category || 'attraction',
            rating: item.rating || 0,
            notes: item.notes || '',
            orderIndex: existing.length,
            isLocked: false,
        });
        await refreshTrips?.(activeTrip.id);
        toast.success(`已將「${item.name}」加入 Day ${day.dayIndex + 1}`);
    };

    const handleSyncGlobal = async (direction) => {
        const cfg = getStoredApiSyncConfig();
        if (!cfg?.endpointUrl || !cfg?.apiToken) {
            toast.error('請先於「匯入匯出 → API 寫入接口」設定雲端同步金鑰');
            return;
        }
        setIsSyncingGlobal(true);
        try {
            if (direction === 'push') {
                await pushGlobalDataToCloud('merge');
                toast.success('已同步口袋景點庫至雲端 _global');
            } else {
                const res = await pullGlobalDataFromCloud();
                await loadItems();
                toast.success(`已從 _global 拉取 ${res.counts.collections} 筆收藏`);
            }
        } catch (err) {
            toast.error(err.message);
        } finally {
            setIsSyncingGlobal(false);
        }
    };

    return (
        <div className="flex flex-col lg:flex-row gap-5 items-start">
            {/* ── Left Sidebar: Lists & Cloud Sync (TREK style) ───────────── */}
            <aside className="w-full lg:w-64 shrink-0 space-y-3">
                <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-3.5 space-y-2">
                    <button
                        type="button"
                        onClick={() => setShowAddForm((v) => !v)}
                        className="w-full py-2.5 px-3 rounded-xl border border-dashed border-slate-300 hover:border-indigo-400 hover:bg-indigo-50/40 text-xs font-bold text-slate-700 flex items-center justify-center gap-1.5 transition"
                    >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{showAddForm ? t('collections.hideForm') : t('collections.addPlace')}</span>
                    </button>

                    <button
                        type="button"
                        onClick={() => setSelectedList('ALL')}
                        className={`w-full px-3 py-2 rounded-xl text-xs font-bold flex items-center justify-between transition ${
                            selectedList === 'ALL'
                                ? 'bg-slate-100 text-slate-900'
                                : 'text-slate-600 hover:bg-slate-50'
                        }`}
                    >
                        <span className="flex items-center gap-2">
                            <Layers className="w-3.5 h-3.5 text-slate-500" />
                            <span>{t('collections.allSaved')}</span>
                        </span>
                        <span className="text-[11px] font-mono text-slate-400">{items.length}</span>
                    </button>

                    <div className="pt-1 border-t border-slate-100 space-y-0.5 max-h-72 overflow-y-auto">
                        {listStats.map(([name, count]) => (
                            <button
                                key={name}
                                type="button"
                                onClick={() => setSelectedList(name)}
                                className={`w-full px-3 py-2 rounded-xl text-xs font-semibold flex items-center justify-between transition ${
                                    selectedList === name
                                        ? 'bg-indigo-50 text-indigo-800 font-bold'
                                        : 'text-slate-600 hover:bg-slate-50'
                                }`}
                            >
                                <span className="flex items-center gap-2 truncate pr-2">
                                    <span className="w-2 h-2 rounded-full bg-indigo-500 shrink-0" />
                                    <span className="truncate">{name}</span>
                                </span>
                                <span className="text-[11px] font-mono text-slate-400">{count}</span>
                            </button>
                        ))}
                    </div>

                    <div className="pt-2 border-t border-slate-100 flex items-center gap-1.5">
                        <button
                            type="button"
                            disabled={isSyncingGlobal}
                            onClick={() => handleSyncGlobal('pull')}
                            className="flex-1 py-1.5 rounded-lg bg-slate-50 hover:bg-indigo-50 text-indigo-700 text-[11px] font-bold flex items-center justify-center gap-1 border border-slate-200/70"
                        >
                            {isSyncingGlobal ? <Loader2 className="w-3 h-3 animate-spin" /> : <CloudDownload className="w-3 h-3" />}
                            <span>{t('collections.pull')}</span>
                        </button>
                        <button
                            type="button"
                            disabled={isSyncingGlobal}
                            onClick={() => handleSyncGlobal('push')}
                            className="flex-1 py-1.5 rounded-lg bg-slate-50 hover:bg-emerald-50 text-emerald-700 text-[11px] font-bold flex items-center justify-center gap-1 border border-slate-200/70"
                        >
                            <CloudUpload className="w-3 h-3" />
                            <span>{t('collections.push')}</span>
                        </button>
                    </div>
                </div>
            </aside>

            {/* ── Right Main Area: Banner + Cards + Live Map ──────────────── */}
            <div className="flex-1 w-full space-y-4">
                {/* TREK-style Indigo Hero Banner */}
                <div className="rounded-3xl bg-gradient-to-r from-indigo-900 via-indigo-700 to-slate-900 text-white px-6 py-5 shadow-md flex flex-wrap items-end justify-between gap-4">
                    <div>
                        <div className="text-[10px] font-extrabold uppercase tracking-[0.2em] text-indigo-200">
                            {t('collections.bannerEyebrow')}
                        </div>
                        <h2 className="text-2xl sm:text-3xl font-black tracking-tight mt-1">
                            {selectedList === 'ALL' ? t('collections.allSaved') : selectedList}
                        </h2>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                        <button
                            type="button"
                            onClick={() => setShowAiExtractor((v) => !v)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-violet-500/30 hover:bg-violet-500/50 border border-violet-300/40 text-white text-xs font-bold transition"
                        >
                            <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                            <span>{t('aiExtract.btnShort', 'AI 抽景點')}</span>
                        </button>
                        {activeTrip && dayPlans.length > 0 && (
                            <div className="flex items-center gap-2 bg-white/10 backdrop-blur-md px-3 py-1.5 rounded-xl border border-white/15 text-xs">
                                <span className="text-indigo-200 font-semibold">{t('collections.quickAdd')}</span>
                                <select
                                    value={targetDayId}
                                    onChange={(e) => setTargetDayId(e.target.value)}
                                    className="bg-transparent text-white font-bold focus:outline-none"
                                >
                                    {dayPlans.map((d) => (
                                        <option key={d.id} value={d.id} className="text-slate-900">
                                            Day {d.dayIndex + 1} ({d.date || ''})
                                        </option>
                                    ))}
                                </select>
                            </div>
                        )}
                    </div>
                </div>

                {/* v0.5.0 功能 #3：AI 從文章／網址批次抽景點 */}
                {showAiExtractor && (
                    <AiPlaceExtractorPanel
                        channel={activeTrip?.syncChannel || ''}
                        defaultListName={selectedList === 'ALL' ? 'AI 文章口袋名單' : selectedList}
                        onSaveToCollections={async (places, listName) => {
                            for (const p of places) {
                                await collectionRepo.save({
                                    name: p.name,
                                    listName,
                                    category: p.category || 'attraction',
                                    status: 'want',
                                    rating: 0,
                                    address: p.address || '',
                                    notes: p.notes || '',
                                    ...(p.lat !== null && p.lng !== null ? { lat: p.lat, lng: p.lng } : {}),
                                });
                            }
                            toast.success(`已將 ${places.length} 個景點存入口袋庫「${listName}」`);
                            setShowAiExtractor(false);
                            await loadItems();
                        }}
                    />
                )}

                {/* Collapsible Add Form */}
                {showAddForm && (
                    <form onSubmit={handleAdd} className="bg-white rounded-2xl border border-indigo-200 shadow-sm p-4 space-y-3 text-xs">
                        <div className="flex items-center justify-between">
                            <span className="font-extrabold text-slate-800">{t('collections.formTitle')}</span>
                            <button type="button" onClick={() => setShowAddForm(false)} className="text-slate-400 hover:text-slate-700">
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            <input
                                type="text"
                                required
                                placeholder={t('collections.namePlaceholder')}
                                value={draft.name}
                                onChange={(e) => setDraft((p) => ({ ...p, name: e.target.value }))}
                                className="px-3 py-2 rounded-xl border border-slate-200 font-bold"
                            />
                            <input
                                type="text"
                                placeholder={t('collections.listPlaceholder')}
                                value={draft.listName}
                                onChange={(e) => setDraft((p) => ({ ...p, listName: e.target.value }))}
                                className="px-3 py-2 rounded-xl border border-slate-200"
                            />
                            <select
                                value={draft.category}
                                onChange={(e) => setDraft((p) => ({ ...p, category: e.target.value }))}
                                className="px-3 py-2 rounded-xl border border-slate-200 font-bold bg-white"
                            >
                                {Object.entries(CATEGORY_META).map(([k, v]) => (
                                    <option key={k} value={k}>{v.emoji} {t(v.labelKey)}</option>
                                ))}
                            </select>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            <input
                                type="text"
                                placeholder={t('collections.addressPlaceholder')}
                                value={draft.address}
                                onChange={(e) => setDraft((p) => ({ ...p, address: e.target.value }))}
                                className="sm:col-span-2 px-3 py-2 rounded-xl border border-slate-200"
                            />
                            <div className="flex items-center gap-1.5">
                                <input
                                    type="number"
                                    step="any"
                                    placeholder={t('collections.latPlaceholder')}
                                    value={draft.lat}
                                    onChange={(e) => setDraft((p) => ({ ...p, lat: e.target.value }))}
                                    className="w-1/2 px-2.5 py-2 rounded-xl border border-slate-200"
                                />
                                <input
                                    type="number"
                                    step="any"
                                    placeholder={t('collections.lngPlaceholder')}
                                    value={draft.lng}
                                    onChange={(e) => setDraft((p) => ({ ...p, lng: e.target.value }))}
                                    className="w-1/2 px-2.5 py-2 rounded-xl border border-slate-200"
                                />
                            </div>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                            <input
                                type="text"
                                placeholder={t('collections.notesPlaceholder')}
                                value={draft.notes}
                                onChange={(e) => setDraft((p) => ({ ...p, notes: e.target.value }))}
                                className="flex-1 px-3 py-2 rounded-xl border border-slate-200"
                            />
                            <button type="submit" className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-indigo-600 text-white font-bold transition">
                                {t('collections.save')}
                            </button>
                        </div>
                    </form>
                )}

                {/* 2-Column Split: Cards + Live Map */}
                <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
                    {/* Center Cards */}
                    <div className="xl:col-span-6 space-y-3">
                        {/* Filter Pills */}
                        <div className="flex flex-wrap items-center gap-2">
                            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl text-xs font-bold">
                                {[
                                    { id: 'all', label: t('collections.filterAll') },
                                    { id: 'want', label: t('collections.filterWant') },
                                    { id: 'visited', label: t('collections.filterVisited') },
                                ].map((f) => (
                                    <button
                                        key={f.id}
                                        type="button"
                                        onClick={() => setStatusFilter(f.id)}
                                        className={`px-3 py-1 rounded-lg transition ${
                                            statusFilter === f.id
                                                ? 'bg-white text-slate-900 shadow-xs'
                                                : 'text-slate-500 hover:text-slate-800'
                                        }`}
                                    >
                                        {f.label}
                                    </button>
                                ))}
                            </div>
                            <div className="relative flex-1 min-w-[160px]">
                                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                                <input
                                    type="text"
                                    value={search}
                                    onChange={(e) => setSearch(e.target.value)}
                                    placeholder={t('collections.searchPlaceholder')}
                                    className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-medium"
                                />
                            </div>
                        </div>

                        {/* Place Cards */}
                        {filtered.length === 0 ? (
                            <div className="bg-white rounded-2xl border border-dashed border-slate-200 py-14 text-center space-y-2">
                                <Bookmark className="w-8 h-8 text-slate-300 mx-auto" />
                                <p className="text-sm font-bold text-slate-500">{t('collections.emptyTitle')}</p>
                                <p className="text-xs text-slate-400">{t('collections.emptyDesc')}</p>
                            </div>
                        ) : (
                            <div className="space-y-2.5 max-h-[540px] overflow-y-auto pr-1">
                                {filtered.map((item) => {
                                    const meta = CATEGORY_META[item.category] || CATEGORY_META.attraction;
                                    const isVisited = item.status === 'visited';
                                    const isFocused = focusedId === item.id;
                                    return (
                                        <div
                                            key={item.id}
                                            onClick={() => focusItemOnMap(item)}
                                            className={`bg-white rounded-2xl border p-3.5 shadow-xs transition cursor-pointer ${
                                                isFocused
                                                    ? 'border-indigo-400 ring-2 ring-indigo-100'
                                                    : 'border-slate-200/80 hover:border-slate-300'
                                            }`}
                                        >
                                            <div className="flex items-start justify-between gap-3">
                                                <div className="flex items-start gap-3 min-w-0">
                                                    <div className={`w-11 h-11 rounded-full flex items-center justify-center text-lg shrink-0 ${meta.avatar}`}>
                                                        {meta.emoji}
                                                    </div>
                                                    <div className="min-w-0">
                                                        <div className="font-extrabold text-sm text-slate-900 truncate">
                                                            {item.name}
                                                        </div>
                                                        {item.address && (
                                                            <div className="text-[11px] text-slate-500 flex items-center gap-1 mt-0.5 truncate">
                                                                <MapPin className="w-3 h-3 shrink-0 text-slate-400" />
                                                                <span className="truncate">{item.address}</span>
                                                            </div>
                                                        )}
                                                        <div className="flex flex-wrap items-center gap-1.5 mt-2">
                                                            <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${meta.pill}`}>
                                                                {t(meta.labelKey)}
                                                            </span>
                                                            {item.rating > 0 && (
                                                                <span className="text-[10px] font-bold text-amber-500 flex items-center gap-0.5">
                                                                    <Star className="w-3 h-3 fill-amber-400" />
                                                                    {item.rating}
                                                                </span>
                                                            )}
                                                        </div>
                                                    </div>
                                                </div>

                                                <div className="flex flex-col items-end gap-2 shrink-0">
                                                    <button
                                                        type="button"
                                                        onClick={(e) => { e.stopPropagation(); handleToggleStatus(item); }}
                                                        className={`px-2.5 py-1 rounded-full text-[11px] font-bold border flex items-center gap-1 transition ${
                                                            isVisited
                                                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                                                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                                                        }`}
                                                    >
                                                        {isVisited ? <CheckCircle2 className="w-3 h-3" /> : <Bookmark className="w-3 h-3" />}
                                                        <span>{isVisited ? 'Visited' : 'Want to go'}</span>
                                                    </button>

                                                    <div className="flex items-center gap-1">
                                                        {activeTrip && (
                                                            <button
                                                                type="button"
                                                                onClick={(e) => { e.stopPropagation(); handleAddToActiveTrip(item); }}
                                                                className="px-2 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[10px] font-bold flex items-center gap-1"
                                                                title={t('collections.addToTripTitle')}
                                                            >
                                                                <ArrowRightCircle className="w-3 h-3" />
                                                                <span>{t('collections.addToTrip')}</span>
                                                            </button>
                                                        )}
                                                        <button
                                                            type="button"
                                                            onClick={(e) => { e.stopPropagation(); handleDelete(item); }}
                                                            className="p-1 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                                                            title={t('collections.delete')}
                                                        >
                                                            <Trash2 className="w-3.5 h-3.5" />
                                                        </button>
                                                    </div>
                                                </div>
                                            </div>
                                            {item.notes && (
                                                <p className="text-[11px] text-slate-500 mt-2 pl-14 line-clamp-2">{item.notes}</p>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>

                    {/* Right Live MapLibre Map */}
                    <div className="xl:col-span-6 h-[560px] rounded-2xl overflow-hidden border border-slate-200/80 bg-slate-100 relative shadow-xs">
                        <div ref={mapContainerRef} className="w-full h-full" />
                        <div className="absolute top-3 right-3 left-3 sm:left-auto z-10 sm:w-72">
                            <MapPlaceSearchBox
                                onSelectPlace={handlePreviewSearchResult}
                                onClear={clearSearchMarker}
                                onActionPlace={handleSaveSearchResult}
                                actionLabel={t('collections.mapSaveSpot')}
                                className="w-full"
                            />
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
