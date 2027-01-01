/**
 * AtlasView.jsx
 * TREK 風格全螢幕世界足跡地圖 + 頂部搜尋膠囊 + 底部毛玻璃統計 HUD
 * - MapLibre GL JS + OpenFreeMap Positron 免 Key 向量世界地圖
 * - 標註已造訪國家／機場與金色 ⭐ Bucket List 願望清單，點擊可飛至目的地
 * - 底部毛玻璃卡片支援切換：Stats (足跡總覽與洲別) / Bucket List (願望清單管理) / Routes & Sync (飛行數據與 _global 同步)
 */

import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import maplibregl from '../../utils/maplibreInit';
import {
    Search, Globe, Star, Plane, Trash2, Plus, CloudUpload, CloudDownload, Loader2,
} from 'lucide-react';
import { toast } from 'sonner';
import {
    computeAtlasStats,
    countryCodeToFlag,
    getCountryDisplayName,
    COUNTRY_LABELS,
} from '../../services/atlas/atlasStatsService';
import { atlasBucketRepo, reservationRepo } from '../../services/db';
import { pushGlobalDataToCloud, pullGlobalDataFromCloud, recordGlobalDeletion } from '../../services/api/globalSyncService';
import { searchPlaces } from '../../services/places/placeSearchService';
import { parseValidCoordPair } from '../../utils/geoUtils';
import { useTheme } from '../../contexts/ThemeContext';
import { useTrek } from '../../contexts/TrekContext';
import { useTicketDataContext, useHotelDataContext } from '../../contexts/DataContext';
import { useI18n } from '../../i18n';

const COUNTRY_CENTROIDS = {
    TW: [121.0, 23.7], JP: [138.25, 36.2], KR: [127.77, 35.9], TH: [100.99, 15.87],
    SG: [103.82, 1.35], HK: [114.17, 22.32], MO: [113.54, 22.2], VN: [108.28, 14.06],
    MY: [101.98, 4.21], PH: [121.77, 12.88], ID: [113.92, -0.79], CN: [104.2, 35.86],
    US: [-98.58, 39.83], CA: [-106.35, 56.13], AU: [133.78, -25.27], NZ: [174.89, -40.9],
    GB: [-3.44, 55.38], FR: [2.21, 46.23], DE: [10.45, 51.17], IT: [12.57, 41.87],
    ES: [-3.75, 40.46], CH: [8.23, 46.82], NL: [5.29, 52.13], AT: [14.55, 47.52],
    CZ: [15.47, 49.82], IS: [-19.02, 64.96], NO: [8.47, 60.47], SE: [18.64, 60.13],
    FI: [25.75, 61.92],
};

const COUNTRY_REGION = {
    TW: 'ASIA', JP: 'ASIA', KR: 'ASIA', TH: 'ASIA', SG: 'ASIA', HK: 'ASIA', MO: 'ASIA',
    VN: 'ASIA', MY: 'ASIA', PH: 'ASIA', ID: 'ASIA', CN: 'ASIA',
    GB: 'EUROPE', FR: 'EUROPE', DE: 'EUROPE', IT: 'EUROPE', ES: 'EUROPE', CH: 'EUROPE',
    NL: 'EUROPE', AT: 'EUROPE', CZ: 'EUROPE', IS: 'EUROPE', NO: 'EUROPE', SE: 'EUROPE', FI: 'EUROPE',
    US: 'N_AMERICA', CA: 'N_AMERICA',
    AU: 'OCEANIA', NZ: 'OCEANIA',
};

const ATLAS_LIGHT_MAP_STYLE = {
    version: 8,
    sources: {
        'esri-gray-base': {
            type: 'raster',
            tiles: [
                'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
            ],
            tileSize: 256,
            attribution: 'Tiles &copy; Esri',
        },
        'esri-gray-ref': {
            type: 'raster',
            tiles: [
                'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
            ],
            tileSize: 256,
        },
    },
    layers: [
        {
            id: 'esri-gray-base-layer',
            type: 'raster',
            source: 'esri-gray-base',
            minzoom: 0,
            maxzoom: 16,
        },
        {
            id: 'esri-gray-ref-layer',
            type: 'raster',
            source: 'esri-gray-ref',
            minzoom: 0,
            maxzoom: 16,
        },
    ],
};

const ATLAS_DARK_MAP_STYLE = {
    version: 8,
    sources: {
        'esri-dark-base': {
            type: 'raster',
            tiles: [
                'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
            ],
            tileSize: 256,
            attribution: 'Tiles &copy; Esri',
        },
        'esri-dark-ref': {
            type: 'raster',
            tiles: [
                'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
            ],
            tileSize: 256,
        },
    },
    layers: [
        { id: 'esri-dark-base-layer', type: 'raster', source: 'esri-dark-base', minzoom: 0, maxzoom: 16 },
        { id: 'esri-dark-ref-layer', type: 'raster', source: 'esri-dark-ref', minzoom: 0, maxzoom: 16 },
    ],
};

const MARKER_PALETTE = ['#f97316', '#ef4444', '#38bdf8', '#a855f7', '#10b981', '#6366f1', '#ec4899'];

export default function AtlasView() {
    const { resolvedTheme } = useTheme();
    const { trips = [] } = useTrek();
    const { tickets = [] } = useTicketDataContext();
    const { rawHotels = [] } = useHotelDataContext();
    const { t, lang } = useI18n();

    const mapContainerRef = useRef(null);
    const mapRef = useRef(null);
    const markersRef = useRef([]);
    const searchMarkerRef = useRef(null);

    const [stats, setStats] = useState(null);
    const [hudTab, setHudTab] = useState('stats'); // stats | bucket | routes
    const [search, setSearch] = useState('');
    const [searchFocused, setSearchFocused] = useState(false);
    const [placeResults, setPlaceResults] = useState([]);
    const [isSearchingPlaces, setIsSearchingPlaces] = useState(false);
    const [isSyncing, setIsSyncing] = useState(false);

    const refreshStats = useCallback(async () => {
        const [manualBucket, reservations] = await Promise.all([
            atlasBucketRepo.getAll().catch(() => []),
            reservationRepo.getAll().catch(() => []),
        ]);
        const computed = await computeAtlasStats({ trips, tickets, hotels: rawHotels, reservations, manualBucket });
        setStats(computed);
    }, [trips, tickets, rawHotels]);

    useEffect(() => {
        refreshStats();
    }, [refreshStats]);

    // Initialize MapLibre World Map
    useEffect(() => {
        if (!mapContainerRef.current || mapRef.current) return undefined;
        let map;
        try {
            map = new maplibregl.Map({
                container: mapContainerRef.current,
                style: resolvedTheme === 'dark' ? ATLAS_DARK_MAP_STYLE : ATLAS_LIGHT_MAP_STYLE,
                center: [105, 28],
                zoom: 2.1,
                attributionControl: false,
            });
            map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
            map.on('load', () => map.resize());
            mapRef.current = map;
        } catch {
            // Gracefully ignore in headless / WebGL-less environments
        }
        return () => {
            markersRef.current.forEach((m) => m.remove());
            markersRef.current = [];
            if (mapRef.current) {
                mapRef.current.remove();
                mapRef.current = null;
            }
        };
    }, []);

    // Render visited & bucket markers on the world map
    useEffect(() => {
        const map = mapRef.current;
        if (!map || !stats) return;
        markersRef.current.forEach((m) => m.remove());
        markersRef.current = [];

        // 1. Visited countries (colored flag pill markers)
        stats.visitedCountries.forEach((cc, idx) => {
            const coords = COUNTRY_CENTROIDS[cc];
            if (!coords) return;
            const el = document.createElement('div');
            el.className = 'atlas-visited-pin';
            el.style.cssText = `
                background:${MARKER_PALETTE[idx % MARKER_PALETTE.length]};
                color:#fff;font-size:11px;font-weight:800;padding:4px 9px;
                border-radius:999px;border:2px solid #fff;box-shadow:0 4px 12px rgba(15,23,42,0.22);
                cursor:pointer;white-space:nowrap;
            `;
            el.textContent = `${countryCodeToFlag(cc)} ${getCountryDisplayName(cc, lang)}`;
            const marker = new maplibregl.Marker({ element: el })
                .setLngLat(coords)
                .addTo(map);
            markersRef.current.push(marker);
        });

        // 2. Bucket list countries (gold ⭐ circles just like TREK!)
        stats.bucketCountries.forEach((cc) => {
            const coords = COUNTRY_CENTROIDS[cc];
            if (!coords) return;
            const el = document.createElement('div');
            el.title = `${t('atlas.bucketLabel')}: ${getCountryDisplayName(cc, lang)}`;
            el.style.cssText = `
                width:28px;height:28px;border-radius:999px;background:#fbbf24;color:#fff;
                border:2.5px solid #fff;box-shadow:0 4px 12px rgba(245,158,11,0.4);
                display:flex;align-items:center;justify-content:center;font-size:13px;cursor:pointer;
            `;
            el.textContent = '★';
            const marker = new maplibregl.Marker({ element: el })
                .setLngLat(coords)
                .addTo(map);
            markersRef.current.push(marker);
        });
    }, [stats]);

    const flyToCountry = (cc) => {
        const coords = COUNTRY_CENTROIDS[cc];
        if (coords && mapRef.current) {
            mapRef.current.flyTo({ center: coords, zoom: 4.2, duration: 900 });
        }
    };

    const clearSearchMarker = () => {
        if (searchMarkerRef.current) {
            searchMarkerRef.current.remove();
            searchMarkerRef.current = null;
        }
    };

    const flyToPlace = (place) => {
        const map = mapRef.current;
        const coords = parseValidCoordPair(place?.lat, place?.lng);
        if (!map || !coords) return;
        const { lat, lng } = coords;
        clearSearchMarker();
        const el = document.createElement('div');
        el.style.cssText = 'width:32px;height:32px;border-radius:999px;background:#4f46e5;color:#fff;border:3px solid #fff;box-shadow:0 6px 16px rgba(79,70,229,0.45);display:flex;align-items:center;justify-content:center;font-size:14px;';
        el.textContent = '📍';
        const popup = new maplibregl.Popup({ offset: 18 }).setText(`${place.name}${place.address ? ` · ${place.address}` : ''}`);
        popup.on('close', clearSearchMarker);
        searchMarkerRef.current = new maplibregl.Marker({ element: el })
            .setLngLat([lng, lat])
            .setPopup(popup)
            .addTo(map);
        searchMarkerRef.current.togglePopup();
        map.flyTo({ center: [lng, lat], zoom: 12, duration: 900 });
        setSearchFocused(false);
    };

    useEffect(() => {
        const q = search.trim();
        if (q.length < 2) {
            setPlaceResults([]);
            return undefined;
        }
        const controller = new AbortController();
        const timer = setTimeout(async () => {
            setIsSearchingPlaces(true);
            try {
                const res = await searchPlaces(q, { signal: controller.signal });
                if (!controller.signal.aborted) setPlaceResults((res || []).slice(0, 5));
            } catch {
                if (!controller.signal.aborted) setPlaceResults([]);
            } finally {
                if (!controller.signal.aborted) setIsSearchingPlaces(false);
            }
        }, 350);
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [search]);

    const handleMarkCountry = async (cc, status) => {
        await atlasBucketRepo.save({ countryCode: cc, name: getCountryDisplayName(cc), status });
        toast.success(`已將 ${countryCodeToFlag(cc)} ${getCountryDisplayName(cc)} 標記為${status === 'visited' ? '已造訪' : '願望清單'}`);
        setSearch('');
        setSearchFocused(false);
        await refreshStats();
        flyToCountry(cc);
    };

    const handleRemoveCountry = async (cc) => {
        await atlasBucketRepo.delete(cc);
        recordGlobalDeletion('atlasBucket', cc);
        await refreshStats();
    };

    const handleRemoveVisitedCountry = async (cc) => {
        const isAutoDerived = (stats?.autoVisitedCountries || []).includes(cc);
        if (isAutoDerived) {
            await atlasBucketRepo.save({
                countryCode: cc,
                name: getCountryDisplayName(cc),
                status: 'excluded',
            });
        } else {
            await atlasBucketRepo.delete(cc);
            recordGlobalDeletion('atlasBucket', cc);
        }
        toast.info(`已從已造訪移除 ${countryCodeToFlag(cc)} ${getCountryDisplayName(cc)}`);
        await refreshStats();
    };

    const handleSyncGlobal = async (dir) => {
        setIsSyncing(true);
        try {
            if (dir === 'push') {
                await pushGlobalDataToCloud('merge');
                toast.success('已同步世界足跡至雲端 _global');
            } else {
                const res = await pullGlobalDataFromCloud();
                await refreshStats();
                toast.success(`已從 _global 拉取 ${res.counts.atlasBucket} 筆足跡紀錄`);
            }
        } catch (err) {
            toast.error(err.message);
        } finally {
            setIsSyncing(false);
        }
    };

    const searchMatches = useMemo(() => {
        const q = search.trim().toLowerCase();
        return Object.entries(COUNTRY_LABELS)
            .filter(([cc, name]) => !q || cc.toLowerCase().includes(q) || name.toLowerCase().includes(q))
            .slice(0, 8);
    }, [search]);

    const regionCounts = useMemo(() => {
        const counts = { ASIA: 0, EUROPE: 0, N_AMERICA: 0, OCEANIA: 0 };
        (stats?.visitedCountries || []).forEach((cc) => {
            const r = COUNTRY_REGION[cc];
            if (r && counts[r] !== undefined) counts[r] += 1;
        });
        return counts;
    }, [stats]);

    return (
        <div className="relative h-[calc(100vh-190px)] min-h-[540px] rounded-3xl overflow-hidden border border-slate-200/80 bg-slate-100 shadow-sm">
            {/* ── Full-bleed MapLibre World Map ────────────────────────────── */}
            <div ref={mapContainerRef} className="w-full h-full" />

            {/* ── Floating Top-Center Search Pill (TREK style) ─────────────── */}
            <div className="absolute top-4 left-1/2 -translate-x-1/2 z-20 w-[92%] max-w-md">
                <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 absolute left-4 top-1/2 -translate-y-1/2" />
                    <input
                        type="text"
                        value={search}
                        onFocus={() => setSearchFocused(true)}
                        onBlur={() => setTimeout(() => setSearchFocused(false), 180)}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder={t('atlas.searchPlaceholder')}
                        className="w-full pl-10 pr-4 py-2.5 rounded-full bg-white/90 backdrop-blur-md border border-slate-200/80 shadow-lg text-xs font-semibold text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                    />
                    {searchFocused && (searchMatches.length > 0 || placeResults.length > 0 || isSearchingPlaces) && (
                        <div className="absolute top-full mt-2 inset-x-0 bg-white/95 backdrop-blur-xl rounded-2xl shadow-2xl border border-slate-200/80 p-1.5 max-h-72 overflow-y-auto">
                            {searchMatches.map(([cc, name]) => (
                                <div key={cc} className="flex items-center justify-between px-3 py-2 rounded-xl hover:bg-slate-50 text-xs">
                                    <button
                                        type="button"
                                        onMouseDown={() => flyToCountry(cc)}
                                        className="font-bold text-slate-800 flex items-center gap-2"
                                    >
                                        <span className="text-base">{countryCodeToFlag(cc)}</span>
                                        <span>{name}</span>
                                        <span className="text-[10px] font-mono text-slate-400">{cc}</span>
                                    </button>
                                    <div className="flex items-center gap-1.5">
                                        <button
                                            type="button"
                                            onMouseDown={() => handleMarkCountry(cc, 'visited')}
                                            className="px-2.5 py-1 rounded-full bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-bold text-[11px]"
                                        >
                                            {t('atlas.markVisited')}
                                        </button>
                                        <button
                                            type="button"
                                            onMouseDown={() => handleMarkCountry(cc, 'bucket')}
                                            className="px-2.5 py-1 rounded-full bg-amber-50 hover:bg-amber-100 text-amber-700 font-bold text-[11px]"
                                        >
                                            {t('atlas.markBucket')}
                                        </button>
                                    </div>
                                </div>
                            ))}
                            {isSearchingPlaces && (
                                <div className="px-3 py-2 text-[11px] text-slate-400 flex items-center gap-2">
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                    <span>{t('collections.mapSearching')}</span>
                                </div>
                            )}
                            {placeResults.map((place) => (
                                <button
                                    key={place.id}
                                    type="button"
                                    onMouseDown={() => flyToPlace(place)}
                                    className="w-full text-left px-3 py-2 rounded-xl hover:bg-indigo-50/70 text-xs flex items-start gap-2"
                                >
                                    <span className="text-sm shrink-0">📍</span>
                                    <div className="min-w-0">
                                        <div className="font-bold text-slate-800 truncate">{place.name}</div>
                                        <div className="text-[10px] text-slate-400 truncate">{place.address}</div>
                                    </div>
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            </div>

            {/* ── Floating Bottom-Center Frosted Glass HUD (TREK signature) ── */}
            <div className="absolute bottom-5 left-1/2 -translate-x-1/2 z-20 w-[94%] max-w-3xl">
                <div className="bg-white/85 backdrop-blur-xl rounded-3xl shadow-2xl border border-white/70 p-4 space-y-3">
                    {/* Segmented Switcher */}
                    <div className="grid grid-cols-3 gap-1 bg-slate-200/60 p-1 rounded-2xl text-xs font-bold">
                        <button
                            type="button"
                            onClick={() => setHudTab('stats')}
                            className={`py-1.5 rounded-xl flex items-center justify-center gap-1.5 transition ${
                                hudTab === 'stats' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                            }`}
                        >
                            <Globe className="w-3.5 h-3.5" />
                            <span>{t('atlas.tabStats')}</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setHudTab('bucket')}
                            className={`py-1.5 rounded-xl flex items-center justify-center gap-1.5 transition ${
                                hudTab === 'bucket' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                            }`}
                        >
                            <Star className="w-3.5 h-3.5 text-amber-500" />
                            <span>{t('atlas.tabBucket')} ({stats?.bucketCountries?.length || 0})</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setHudTab('routes')}
                            className={`py-1.5 rounded-xl flex items-center justify-center gap-1.5 transition ${
                                hudTab === 'routes' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                            }`}
                        >
                            <Plane className="w-3.5 h-3.5 text-sky-600" />
                            <span>{t('atlas.tabRoutes')}</span>
                        </button>
                    </div>

                    {/* Tab 1: Stats */}
                    {hudTab === 'stats' && stats && (
                        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-4">
                            <div className="px-5 py-3 rounded-2xl bg-slate-200/60 flex items-baseline gap-2 shrink-0">
                                <span className="text-3xl font-black text-slate-950 tracking-tight">
                                    {stats.visitedCountries.length}
                                </span>
                                <span className="text-xs font-bold text-slate-600">Countries</span>
                            </div>

                            <div className="flex-1 grid grid-cols-4 gap-2 text-center sm:border-r border-slate-200/80 sm:pr-3">
                                <div>
                                    <div className="text-lg font-black text-slate-900">{stats.totalTrips}</div>
                                    <div className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400">TRIPS</div>
                                </div>
                                <div>
                                    <div className="text-lg font-black text-slate-900">{stats.visitedAirports.length}</div>
                                    <div className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400">AIRPORTS</div>
                                </div>
                                <div>
                                    <div className="text-lg font-black text-slate-900">{stats.totalTripDays}</div>
                                    <div className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400">DAYS</div>
                                </div>
                                <div>
                                    <div className="text-lg font-black text-sky-700">{stats.earthLaps}</div>
                                    <div className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400">LAPS</div>
                                </div>
                            </div>

                            <div className="grid grid-cols-4 gap-2 text-center shrink-0">
                                <div>
                                    <div className="text-base font-black text-slate-800">{regionCounts.ASIA}</div>
                                    <div className="text-[9px] font-extrabold text-slate-400">ASIA</div>
                                </div>
                                <div>
                                    <div className="text-base font-black text-slate-800">{regionCounts.EUROPE}</div>
                                    <div className="text-[9px] font-extrabold text-slate-400">EUROPE</div>
                                </div>
                                <div>
                                    <div className="text-base font-black text-slate-800">{regionCounts.N_AMERICA}</div>
                                    <div className="text-[9px] font-extrabold text-slate-400">N. AMER</div>
                                </div>
                                <div>
                                    <div className="text-base font-black text-slate-800">{regionCounts.OCEANIA}</div>
                                    <div className="text-[9px] font-extrabold text-slate-400">OCEANIA</div>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Tab 2: Bucket List & Visited Chips */}
                    {hudTab === 'bucket' && stats && (
                        <div className="space-y-2 max-h-36 overflow-y-auto pr-1">
                            <div className="flex flex-wrap gap-1.5 items-center">
                                <span className="text-[10px] font-extrabold text-emerald-700 uppercase mr-1">{t('atlas.visitedLabel')}</span>
                                {stats.visitedCountries.length === 0 ? (
                                    <span className="text-[11px] text-slate-400">{t('atlas.visitedEmpty')}</span>
                                ) : stats.visitedCountries.map((cc) => (
                                    <span
                                        key={cc}
                                        className="px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-[11px] font-bold text-emerald-800 flex items-center gap-1.5 hover:bg-emerald-100/80 transition"
                                    >
                                        <button
                                            type="button"
                                            onClick={() => flyToCountry(cc)}
                                            className="flex items-center gap-1"
                                        >
                                            <span>{countryCodeToFlag(cc)} {getCountryDisplayName(cc, lang)}</span>
                                        </button>
                                        <button
                                            type="button"
                                            aria-label={`Remove ${getCountryDisplayName(cc, lang)}`}
                                            onClick={() => handleRemoveVisitedCountry(cc)}
                                            title={t('atlas.removeTitle')}
                                            className="text-emerald-600/70 hover:text-rose-500 transition"
                                        >
                                            <Trash2 className="w-3 h-3" />
                                        </button>
                                    </span>
                                ))}
                            </div>
                            <div className="flex flex-wrap gap-1.5 items-center pt-1">
                                <span className="text-[10px] font-extrabold text-amber-700 uppercase mr-1">{t('atlas.bucketLabel')}</span>
                                {stats.bucketCountries.length === 0 ? (
                                    <span className="text-[11px] text-slate-400">{t('atlas.bucketEmpty')}</span>
                                ) : stats.bucketCountries.map((cc) => (
                                    <span
                                        key={cc}
                                        className="px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-[11px] font-bold text-amber-800 flex items-center gap-1.5"
                                    >
                                        <button type="button" onClick={() => flyToCountry(cc)}>
                                            {countryCodeToFlag(cc)} {getCountryDisplayName(cc, lang)}
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => handleMarkCountry(cc, 'visited')}
                                            aria-label={t('atlas.markVisitedTitle')}
                                            title={t('atlas.markVisitedTitle')}
                                            className="text-emerald-600 hover:text-emerald-800"
                                        >
                                            <Plus className="w-3 h-3" />
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => handleRemoveCountry(cc)}
                                            aria-label={t('atlas.removeTitle')}
                                            title={t('atlas.removeTitle')}
                                            className="text-slate-400 hover:text-rose-500"
                                        >
                                            <Trash2 className="w-3 h-3" />
                                        </button>
                                    </span>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Tab 3: Flight Metrics & Cloud Sync */}
                    {hudTab === 'routes' && stats && (
                        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                            <div className="flex flex-wrap items-center gap-4">
                                <div>
                                    <span className="text-[10px] text-slate-400 font-bold block">{t('atlas.totalDistance')}</span>
                                    <span className="font-black text-slate-900">{stats.totalFlightKm.toLocaleString()} km ({t('atlas.segments', { count: stats.totalSegments })})</span>
                                </div>
                                <div>
                                    <span className="text-[10px] text-slate-400 font-bold block">{t('atlas.topAirline')}</span>
                                    <span className="font-black text-slate-900">{stats.topAirline}</span>
                                </div>
                                <div>
                                    <span className="text-[10px] text-slate-400 font-bold block">{t('atlas.flightsAndStays')}</span>
                                    <span className="font-black text-indigo-700">NT$ {stats.totalSpendTWD.toLocaleString()}</span>
                                </div>
                            </div>
                            <div className="flex items-center gap-1.5">
                                <button
                                    type="button"
                                    disabled={isSyncing}
                                    onClick={() => handleSyncGlobal('pull')}
                                    className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-indigo-700 font-bold flex items-center gap-1 hover:bg-indigo-50"
                                >
                                    {isSyncing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CloudDownload className="w-3.5 h-3.5" />}
                                    <span>{t('atlas.pull')}</span>
                                </button>
                                <button
                                    type="button"
                                    disabled={isSyncing}
                                    onClick={() => handleSyncGlobal('push')}
                                    className="px-3 py-1.5 rounded-xl bg-slate-900 text-white font-bold flex items-center gap-1 hover:bg-indigo-600"
                                >
                                    <CloudUpload className="w-3.5 h-3.5" />
                                    <span>{t('atlas.pushGlobal')}</span>
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
