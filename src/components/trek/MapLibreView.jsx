/**
 * MapLibreView.jsx
 * 現代化向量地圖視窗 (MapLibre GL JS + OpenFreeMap Liberty 向量圖資)
 * - 100% 免 Token、高流暢度 (60 FPS) 向量旋轉與俯仰
 * - 支援景點標記、編號標籤、起訖飯店標記
 * - 支援 OSRM 實際道路轉折線 (GeoJSON LineString) 繪製
 * - 內建 WebGL 上下文釋放防護 (嚴格 map.remove cleanup)
 */

import React, { useEffect, useRef, useState } from 'react';
import maplibregl from '../../utils/maplibreInit';
import { Loader2, Mountain, Layers, Route, Image as ImageIcon } from 'lucide-react';
import { toast } from 'sonner';
import { fetchViewportPOIs } from '../../services/places/placeSearchService';
import { searchNearbyPlaces } from '../../services/map/exploreNearbyService';
import { collectionRepo } from '../../services/db';
import { buildGradedTrackGeoJson } from '../../services/import/geoImportService';
import { sanitizeImageUrl } from '../../utils/imageSafety';
import { classifyMapPlaces, applyOverlapMicroOffsets, groupPlacesByScreenProximity, clusterGeographicZones } from '../../utils/mapMarkerLayout';
import { isValidCoordPair } from '../../utils/geoUtils';
import { isEffectivelyOffline } from '../../services/sync/offlineModeService';
import { useI18n } from '../../i18n';
import MapPlaceSearchBox from './MapPlaceSearchBox';

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export const MAP_STYLES = [
    {
        id: 'streets',
        label: '🏙️ 商業街圖',
        style: {
            version: 8,
            sources: {
                'esri-streets': {
                    type: 'raster',
                    tiles: [
                        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}'
                    ],
                    tileSize: 256,
                    attribution: 'Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ, TomTom'
                }
            },
            layers: [
                {
                    id: 'esri-streets-layer',
                    type: 'raster',
                    source: 'esri-streets',
                    minzoom: 0,
                    maxzoom: 19
                }
            ]
        }
    },
    {
        id: 'osm',
        label: '🗺️ 開放圖資 (OSM)',
        style: {
            version: 8,
            sources: {
                'osm-raster': {
                    type: 'raster',
                    tiles: [
                        'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
                    ],
                    tileSize: 256,
                    attribution: '&copy; OpenStreetMap contributors'
                }
            },
            layers: [
                {
                    id: 'osm-raster-layer',
                    type: 'raster',
                    source: 'osm-raster',
                    minzoom: 0,
                    maxzoom: 19
                }
            ]
        }
    },
    {
        id: 'topo',
        label: '⛰️ 商務地形',
        style: {
            version: 8,
            sources: {
                'esri-topo': {
                    type: 'raster',
                    tiles: [
                        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}'
                    ],
                    tileSize: 256,
                    attribution: 'Tiles &copy; Esri &mdash; USGS, Esri, TANA, DeLorme'
                }
            },
            layers: [
                {
                    id: 'esri-topo-layer',
                    type: 'raster',
                    source: 'esri-topo',
                    minzoom: 0,
                    maxzoom: 19
                }
            ]
        }
    },
    {
        id: 'satellite',
        label: '🛰️ 衛星影像',
        style: {
            version: 8,
            sources: {
                'esri-imagery': {
                    type: 'raster',
                    tiles: [
                        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
                    ],
                    tileSize: 256,
                    attribution: 'Source: Esri, Maxar, Earthstar Geographics'
                }
            },
            layers: [
                {
                    id: 'esri-imagery-layer',
                    type: 'raster',
                    source: 'esri-imagery',
                    minzoom: 0,
                    maxzoom: 19
                }
            ]
        }
    }
];

export default function MapLibreView({ 
    places = [], 
    activePlaceId = null,
    isVisible = true,
    onPlaceClick = null,
    onMissingPlaceClick = null,
    onAddPoiToDay = null,
    targetDayLabel = '',
    routeGeometry = null,
    gpxTrackPoints = null,
    isFullTripMode = false,
    onToggleFullTrip = null,
    defaultCenter = [121.5654, 25.0330], // [lng, lat] 預設台北 (101)
    defaultZoom = 12
}) {
    const { t } = useI18n();
    const [showMobileMapFilters, setShowMobileMapFilters] = useState(false);
    const mapContainerRef = useRef(null);
    const mapRef = useRef(null);
    const markersRef = useRef([]);
    const poiMarkersRef = useRef([]);
    const searchMarkerRef = useRef(null);
    const [isMapLoaded, setIsMapLoaded] = useState(false);
    const [styleVersion, setStyleVersion] = useState(0);
    const [currentStyleId, setCurrentStyleId] = useState('streets');
    const [is3dTerrain, setIs3dTerrain] = useState(false);
    const [useCluster, setUseCluster] = useState(false);
    const [showPhotoMarkers, setShowPhotoMarkers] = useState(false);
    const [showMissingCoords, setShowMissingCoords] = useState(false);
    const [zoomBucket, setZoomBucket] = useState(0);
    const [activeZoneId, setActiveZoneId] = useState('all');
    const lastFitKeyRef = useRef('');
    const pendingFitRef = useRef(false);
    const lastBoundsRef = useRef(null);
    const isVisibleRef = useRef(isVisible);
    isVisibleRef.current = isVisible;

    const { validPlaces: classifiedValidPlaces, missingCoordPlaces, maxSpanKm } = React.useMemo(
        () => classifyMapPlaces(places),
        [places]
    );
    const geoZones = React.useMemo(
        () => (maxSpanKm > 30 ? clusterGeographicZones(classifiedValidPlaces, 25) : []),
        [classifiedValidPlaces, maxSpanKm]
    );
    const placesKey = React.useMemo(
        () => classifiedValidPlaces.map((p) => `${p.id}:${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join('|'),
        [classifiedValidPlaces]
    );
    useEffect(() => {
        setActiveZoneId('all');
    }, [placesKey]);
    const [poiCategory, setPoiCategory] = useState(null); // 'sights' | 'food' | 'convenience' | null
    const [pois, setPois] = useState([]);
    const [isFetchingPoi, setIsFetchingPoi] = useState(false);

    // 1. 初始化 MapLibre GL 實例
    useEffect(() => {
        if (!mapContainerRef.current) return;

        let center = defaultCenter;
        if (places && places.length > 0 && places[0].lat && places[0].lng) {
            center = [places[0].lng, places[0].lat];
        }

        const selectedStyleObj = MAP_STYLES.find(s => s.id === currentStyleId) || MAP_STYLES[0];

        const map = new maplibregl.Map({
            container: mapContainerRef.current,
            style: selectedStyleObj.style,
            center: center,
            zoom: defaultZoom,
            pitch: 0,
            bearing: 0,
            attributionControl: true
        });

        map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');

        map.on('load', () => {
            setIsMapLoaded(true);
            setStyleVersion((v) => v + 1);
            mapRef.current = map;
            setZoomBucket(Math.round((map.getZoom?.() ?? defaultZoom) * 2) / 2);
            map.resize();
            setTimeout(() => { if (mapRef.current) mapRef.current.resize(); }, 150);
            setTimeout(() => { if (mapRef.current) mapRef.current.resize(); }, 500);
        });

        const onZoomEnd = () => {
            const z = map.getZoom?.();
            if (Number.isFinite(z)) {
                setZoomBucket(Math.round(z * 2) / 2);
            }
        };
        map.on('zoomend', onZoomEnd);

        // 綁定 ResizeObserver，當切換雙欄/全螢幕或容器大小變動時自動觸發 resize（隱藏時略過避免浪費流量）
        const resizeObserver = new ResizeObserver(() => {
            if (mapRef.current && isVisibleRef.current) {
                mapRef.current.resize();
            }
        });
        resizeObserver.observe(mapContainerRef.current);

        // 嚴格銷毀 WebGL Context，防止記憶體洩漏與 Context Loss
        return () => {
            map.off('zoomend', onZoomEnd);
            resizeObserver.disconnect();
            markersRef.current.forEach(m => m.remove());
            markersRef.current = [];
            poiMarkersRef.current.forEach(m => m.remove());
            poiMarkersRef.current = [];
            if (searchMarkerRef.current) {
                searchMarkerRef.current.remove();
                searchMarkerRef.current = null;
            }
            map.remove();
            mapRef.current = null;
            setIsMapLoaded(false);
        };
    }, []);

    // 當使用者手動切換圖資樣式：style.load 後遞增 styleVersion 強制重建所有動態圖層與 3D 地形
    const handleSwitchStyle = (styleId) => {
        const map = mapRef.current;
        if (styleId === currentStyleId || !map) return;
        const target = MAP_STYLES.find(s => s.id === styleId);
        if (target) {
            setCurrentStyleId(styleId);
            map.setStyle(target.style);
            map.once('style.load', () => {
                map.resize();
                setStyleVersion((v) => v + 1);
            });
        }
    };

    // 1.5 3D 地形 (AWS Terrarium DEM，免 API Key)
    useEffect(() => {
        const map = mapRef.current;
        if (!map || !isMapLoaded) return;

        const demSourceId = 'terrarium-dem';
        try {
            if (is3dTerrain) {
                if (!map.getSource(demSourceId)) {
                    map.addSource(demSourceId, {
                        type: 'raster-dem',
                        tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
                        encoding: 'terrarium',
                        tileSize: 256,
                        maxzoom: 14,
                    });
                }
                map.setTerrain({ source: demSourceId, exaggeration: 1.35 });
                map.easeTo({ pitch: 52, duration: 500 });
            } else {
                map.setTerrain(null);
                if (map.getSource(demSourceId)) {
                    map.removeSource(demSourceId);
                }
                if (map.getPitch() > 0) {
                    map.easeTo({ pitch: 0, duration: 400 });
                }
            }
        } catch {
            // 某些無 WebGL 擴充環境忽略地形錯誤
        }
    }, [is3dTerrain, isMapLoaded, styleVersion]);

    // 2. 繪製或更新景點 Marker (支援聚合模式 Cluster 與單點編號模式)
    useEffect(() => {
        const map = mapRef.current;
        if (!map || !isMapLoaded) return;

        // 清除舊 Markers 與舊 Cluster 圖層
        markersRef.current.forEach(m => m.remove());
        markersRef.current = [];
        ['places-clusters', 'places-cluster-count', 'places-unclustered'].forEach((id) => {
            if (map.getLayer(id)) map.removeLayer(id);
        });
        if (map.getSource('places-cluster-src')) map.removeSource('places-cluster-src');

        if (!places || places.length === 0) return;

        map.resize();

        const bounds = new maplibregl.LngLatBounds();
        const validPlaces = applyOverlapMicroOffsets(classifiedValidPlaces);
        validPlaces.forEach((p) => {
            bounds.extend([p.lng, p.lat]);
        });

        let handleClusterClick = null;
        let handleUnclusteredClick = null;
        let handlePointerEnter = null;
        let handlePointerLeave = null;
        if (useCluster && validPlaces.length >= 2) {
            map.addSource('places-cluster-src', {
                type: 'geojson',
                data: {
                    type: 'FeatureCollection',
                    features: validPlaces.map((p) => ({
                        type: 'Feature',
                        geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
                        properties: { id: p.id, name: p.name || '', idx: p._idx },
                    })),
                },
                cluster: true,
                clusterMaxZoom: 14,
                clusterRadius: 48,
            });
            map.addLayer({
                id: 'places-clusters',
                type: 'circle',
                source: 'places-cluster-src',
                filter: ['has', 'point_count'],
                paint: {
                    'circle-color': '#4f46e5',
                    'circle-radius': ['step', ['get', 'point_count'], 18, 10, 24, 30, 30],
                    'circle-stroke-width': 2,
                    'circle-stroke-color': '#ffffff',
                },
            });
            map.addLayer({
                id: 'places-cluster-count',
                type: 'symbol',
                source: 'places-cluster-src',
                filter: ['has', 'point_count'],
                layout: { 'text-field': '{point_count_abbreviated}', 'text-size': 12 },
                paint: { 'text-color': '#ffffff' },
            });
            map.addLayer({
                id: 'places-unclustered',
                type: 'circle',
                source: 'places-cluster-src',
                filter: ['!', ['has', 'point_count']],
                paint: {
                    'circle-color': '#6366f1',
                    'circle-radius': 8,
                    'circle-stroke-width': 2,
                    'circle-stroke-color': '#ffffff',
                },
            });

            // 點擊聚合圓圈自動平滑放大展開該區域所有站點
            handleClusterClick = async (e) => {
                const features = map.queryRenderedFeatures(e.point, { layers: ['places-clusters'] });
                const clusterId = features?.[0]?.properties?.cluster_id;
                const coords = features?.[0]?.geometry?.coordinates;
                const source = map.getSource('places-cluster-src');
                if (clusterId === undefined || !coords || !source?.getClusterExpansionZoom) return;
                try {
                    const zoom = await source.getClusterExpansionZoom(clusterId);
                    map.easeTo({ center: coords, zoom: Math.min(16, (zoom || 12) + 0.5), duration: 450 });
                } catch {
                    map.easeTo({ center: coords, zoom: Math.min(15, map.getZoom() + 2), duration: 450 });
                }
            };
            map.on('click', 'places-clusters', handleClusterClick);

            handleUnclusteredClick = (e) => {
                const hitId = e?.features?.[0]?.properties?.id;
                if (!hitId || !onPlaceClick) return;
                const matched = validPlaces.find((p) => p.id === hitId);
                if (matched) onPlaceClick(matched);
            };
            map.on('click', 'places-unclustered', handleUnclusteredClick);

            handlePointerEnter = () => { map.getCanvas().style.cursor = 'pointer'; };
            handlePointerLeave = () => { map.getCanvas().style.cursor = ''; };
            map.on('mouseenter', 'places-clusters', handlePointerEnter);
            map.on('mouseleave', 'places-clusters', handlePointerLeave);
            map.on('mouseenter', 'places-unclustered', handlePointerEnter);
            map.on('mouseleave', 'places-unclustered', handlePointerLeave);
        } else {
            const projectFn = typeof map.project === 'function'
                ? (lngLat) => map.project(lngLat)
                : null;
            const screenGroups = groupPlacesByScreenProximity(validPlaces, projectFn, 28);

            screenGroups.forEach((group) => {
                if (group.count > 1) {
                    const hasActive = group.places.some((p) => p.id === activePlaceId);
                    const el = document.createElement('div');
                    el.className = 'group cursor-pointer select-none';
                    el.style.zIndex = hasActive ? '45' : '25';
                    el.addEventListener('mouseenter', () => { el.style.zIndex = '55'; });
                    el.addEventListener('mouseleave', () => { el.style.zIndex = hasActive ? '45' : '25'; });

                    const tooltipRows = group.places.slice(0, 6).map((p) => (
                        `<div class="truncate max-w-[210px]">#${p._idx} ${escapeHtml(p.name || '')}</div>`
                    )).join('');
                    const moreLine = group.count > 6
                        ? `<div class="text-slate-300 text-[10px]">… +${group.count - 6}</div>`
                        : '';
                    const overflowBadge = group.count > 4
                        ? `<span class="px-1 rounded-full bg-amber-400 text-slate-950 text-[10px] font-black leading-4">${group.count}</span>`
                        : '';

                    el.innerHTML = `
                        <div class="relative flex items-center justify-center gap-1 min-w-[34px] h-7 px-2 rounded-full shadow-lg font-black text-[11px] whitespace-nowrap transition-transform duration-150 transform group-hover:scale-110 border-2 border-white ${
                            hasActive ? 'bg-rose-500 text-white ring-4 ring-rose-300' : 'bg-indigo-600 text-white'
                        }">
                            <span>${escapeHtml(group.label)}</span>
                            ${overflowBadge}
                            <div class="absolute left-1/2 -translate-x-1/2 bottom-9 hidden group-hover:block bg-slate-900/95 text-white text-[11px] font-semibold px-2.5 py-1.5 rounded-lg shadow-xl whitespace-nowrap z-50 pointer-events-none space-y-0.5 text-left">
                                ${tooltipRows}
                                ${moreLine}
                                <div class="text-[10px] text-amber-300 font-bold pt-0.5 border-t border-white/15">${escapeHtml(t('map.clickToExpandGroup', '點擊放大展開'))}</div>
                            </div>
                        </div>
                    `;

                    el.addEventListener('click', (e) => {
                        e.stopPropagation();
                        const gBounds = new maplibregl.LngLatBounds();
                        let minLat = Infinity;
                        let maxLat = -Infinity;
                        let minLng = Infinity;
                        let maxLng = -Infinity;
                        group.places.forEach((p) => {
                            gBounds.extend([p.lng, p.lat]);
                            minLat = Math.min(minLat, p.lat);
                            maxLat = Math.max(maxLat, p.lat);
                            minLng = Math.min(minLng, p.lng);
                            maxLng = Math.max(maxLng, p.lng);
                        });
                        const spanDeg = Math.hypot(maxLat - minLat, maxLng - minLng);
                        if (spanDeg > 0.0003) {
                            map.fitBounds(gBounds, { padding: 72, maxZoom: 15.5, duration: 550 });
                        } else {
                            const curZ = typeof map.getZoom === 'function' ? map.getZoom() : 14;
                            map.flyTo({ center: [group.lng, group.lat], zoom: Math.max(16.5, curZ + 2), duration: 500 });
                        }
                    });

                    const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
                        .setLngLat([group.lng, group.lat])
                        .addTo(map);
                    markersRef.current.push(marker);
                    return;
                }

                const place = group.places[0];
                const el = document.createElement('div');
                el.className = 'group cursor-pointer select-none';
                el.style.width = '32px';
                el.style.height = '32px';
                el.style.display = 'flex';
                el.style.alignItems = 'center';
                el.style.justifyContent = 'center';

                const isActive = place.id === activePlaceId;
                el.style.zIndex = isActive ? '40' : '10';
                el.addEventListener('mouseenter', () => { el.style.zIndex = '50'; });
                el.addEventListener('mouseleave', () => { el.style.zIndex = isActive ? '40' : '10'; });
                const isHotel = place.isAnchorStart || place.isAnchorEnd || place.category === 'hotel';
                const safePhoto = showPhotoMarkers
                    ? sanitizeImageUrl(place.customPhotoUrl || place.enrichment?.thumbnailUrl || '')
                    : '';

                if (safePhoto) {
                    const wrap = document.createElement('div');
                    wrap.className = `relative flex items-center justify-center w-9 h-9 rounded-full shadow-lg overflow-hidden border-2 transition-transform duration-150 transform group-hover:scale-125 ${
                        isActive ? 'border-rose-500 ring-4 ring-rose-300' : 'border-white bg-indigo-600'
                    }`;
                    const img = document.createElement('img');
                    img.src = safePhoto;
                    img.alt = place.name || '';
                    img.className = 'w-full h-full object-cover';
                    img.onerror = () => {
                        img.remove();
                        const fb = document.createElement('span');
                        fb.className = 'text-white font-black text-xs';
                        fb.textContent = isHotel ? '🏨' : String(place._idx);
                        wrap.appendChild(fb);
                    };
                    wrap.appendChild(img);
                    el.style.width = '38px';
                    el.style.height = '38px';
                    el.appendChild(wrap);
                } else {
                    el.innerHTML = `
                        <div class="relative flex items-center justify-center w-7 h-7 rounded-full shadow-lg font-black text-xs transition-transform duration-150 transform group-hover:scale-125 border-2 border-white ${
                            isActive 
                                ? 'bg-rose-500 text-white ring-4 ring-rose-300' 
                                : isHotel 
                                    ? 'bg-amber-500 text-white' 
                                    : 'bg-indigo-600 text-white'
                        }">
                            <span>${isHotel ? '🏨' : place._idx}</span>
                            <div class="absolute left-1/2 -translate-x-1/2 bottom-8 hidden group-hover:block bg-slate-900/90 text-white text-[11px] font-bold px-2 py-1 rounded shadow-md whitespace-nowrap z-50 pointer-events-none">
                                ${escapeHtml(place.name)}
                            </div>
                        </div>
                    `;
                }

                el.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (onPlaceClick) onPlaceClick(place);
                });

                const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
                    .setLngLat([place.displayLng, place.displayLat])
                    .addTo(map);

                markersRef.current.push(marker);
            });
        }

        // 僅在景點座標集合真正改變時自動 fitBounds（隱藏中則延後至顯示後再執行，避免手機背景預載圖磚流量）
        const fitKey = validPlaces.map((p) => `${p.id}:${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join('|');
        if (fitKey !== lastFitKeyRef.current) {
            lastFitKeyRef.current = fitKey;
            if (validPlaces.length > 1) {
                lastBoundsRef.current = { type: 'bounds', bounds };
            } else if (validPlaces.length === 1) {
                lastBoundsRef.current = { type: 'point', center: [validPlaces[0].lng, validPlaces[0].lat], zoom: 14 };
            } else {
                lastBoundsRef.current = null;
            }
            if (!isVisibleRef.current) {
                pendingFitRef.current = Boolean(lastBoundsRef.current);
            } else if (validPlaces.length > 1) {
                map.fitBounds(bounds, { padding: 60, maxZoom: 15, duration: 600 });
            } else if (validPlaces.length === 1) {
                map.flyTo({ center: [validPlaces[0].lng, validPlaces[0].lat], zoom: 14, duration: 600 });
            }
        }

        return () => {
            if (handleClusterClick) {
                map.off('click', 'places-clusters', handleClusterClick);
            }
            if (handleUnclusteredClick) {
                map.off('click', 'places-unclustered', handleUnclusteredClick);
            }
            if (handlePointerEnter) {
                map.off('mouseenter', 'places-clusters', handlePointerEnter);
                map.off('mouseenter', 'places-unclustered', handlePointerEnter);
            }
            if (handlePointerLeave) {
                map.off('mouseleave', 'places-clusters', handlePointerLeave);
                map.off('mouseleave', 'places-unclustered', handlePointerLeave);
            }
        };
    }, [places, classifiedValidPlaces, activePlaceId, isMapLoaded, styleVersion, zoomBucket, useCluster, showPhotoMarkers, onPlaceClick, t]);

    // 2.05 當隱藏的手機地圖重新顯示時，立即 resize 並補執行先前延後的 fitBounds
    useEffect(() => {
        const map = mapRef.current;
        if (!map || !isMapLoaded || !isVisible) return;
        map.resize();
        if (pendingFitRef.current && lastBoundsRef.current) {
            pendingFitRef.current = false;
            const target = lastBoundsRef.current;
            if (target.type === 'bounds') {
                map.fitBounds(target.bounds, { padding: 60, maxZoom: 15, duration: 0 });
            } else if (target.type === 'point') {
                map.flyTo({ center: target.center, zoom: target.zoom, duration: 0 });
            }
        }
    }, [isVisible, isMapLoaded]);

    // 2.1 點選左側景點卡（activePlaceId 變更）時，若目前視野過遠（如跨區 180km Zoom 7）自動平滑放大聚焦該站
    useEffect(() => {
        const map = mapRef.current;
        if (!map || !isMapLoaded || !activePlaceId || !isVisible) return;
        const target = classifiedValidPlaces.find((p) => p.id === activePlaceId);
        if (!target) return;
        const currentZoom = typeof map.getZoom === 'function' ? map.getZoom() : 14;
        const targetZoom = currentZoom < 13 ? 14 : currentZoom;
        map.flyTo({ center: [target.lng, target.lat], zoom: targetZoom, duration: 500 });
    }, [activePlaceId, isMapLoaded, isVisible, classifiedValidPlaces]);

    // 2.5 繪製 Overpass 探索出的周邊 POI Marker（點擊可直接加入當日行程）
    useEffect(() => {
        const map = mapRef.current;
        if (!map || !isMapLoaded) return;

        poiMarkersRef.current.forEach((m) => m.remove());
        poiMarkersRef.current = [];

        pois.forEach((poi) => {
            if (!isValidCoordPair(poi)) return;
            const el = document.createElement('div');
            el.className = 'cursor-pointer select-none';
            const catMeta = {
                food: { color: 'bg-amber-500', icon: '🍜' },
                restaurant: { color: 'bg-amber-500', icon: '🍽️' },
                cafe: { color: 'bg-orange-500', icon: '☕' },
                convenience: { color: 'bg-emerald-500', icon: '🏪' },
                station: { color: 'bg-sky-600', icon: '🚉' },
                pharmacy: { color: 'bg-teal-600', icon: '💊' },
                toilets: { color: 'bg-slate-600', icon: '🚻' },
            }[poi.category] || { color: 'bg-rose-500', icon: '🏛️' };
            el.innerHTML = `<div class="w-6 h-6 rounded-full ${catMeta.color} text-white text-[11px] flex items-center justify-center shadow-md border-2 border-white hover:scale-125 transition-transform">${catMeta.icon}</div>`;

            const popupEl = document.createElement('div');
            popupEl.className = 'p-1 text-xs space-y-1.5 min-w-[150px]';
            const titleDiv = document.createElement('div');
            titleDiv.className = 'font-bold text-slate-900';
            titleDiv.textContent = poi.name;
            popupEl.appendChild(titleDiv);

            if (poi.openingHours) {
                const hrDiv = document.createElement('div');
                hrDiv.className = 'text-[10px] text-slate-500';
                hrDiv.textContent = `🕒 ${poi.openingHours}`;
                popupEl.appendChild(hrDiv);
            }

            if (onAddPoiToDay) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'w-full px-2 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded text-[11px] font-bold';
                btn.textContent = targetDayLabel ? `＋ 加入 ${targetDayLabel}` : `＋ ${t('map.addToDay', '加入行程')}`;
                btn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    onAddPoiToDay(poi);
                });
                popupEl.appendChild(btn);
            }

            const saveBtn = document.createElement('button');
            saveBtn.type = 'button';
            saveBtn.className = 'w-full px-2 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded text-[11px] font-bold';
            saveBtn.textContent = '📌 存入口袋景點庫';
            saveBtn.addEventListener('click', async (ev) => {
                ev.stopPropagation();
                try {
                    await collectionRepo.save({
                        name: poi.name,
                        listName: '地圖探索收藏',
                        category: poi.category || 'attraction',
                        status: 'want',
                        lat: Number(poi.lat),
                        lng: Number(poi.lng),
                        address: poi.address || '',
                        notes: poi.openingHours ? `營業時間：${poi.openingHours}` : '',
                    });
                    toast.success(`已將「${poi.name}」存入 Collections 口袋景點庫`);
                } catch (err) {
                    toast.error(`收藏失敗：${err?.message || err}`);
                }
            });
            popupEl.appendChild(saveBtn);

            const popup = new maplibregl.Popup({ offset: 14, closeButton: true }).setDOMContent(popupEl);
            const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
                .setLngLat([Number(poi.lng), Number(poi.lat)])
                .setPopup(popup)
                .addTo(map);
            poiMarkersRef.current.push(marker);
        });
    }, [pois, isMapLoaded, styleVersion, onAddPoiToDay, targetDayLabel, t]);

    // 3. 繪製 OSRM 道路轉折路線 (GeoJSON LineString) — styleVersion 變動時自動重建
    useEffect(() => {
        const map = mapRef.current;
        if (!map || !isMapLoaded) return;

        const sourceId = 'route-source';
        const layerId = 'route-layer';

        if (map.getLayer(layerId)) map.removeLayer(layerId);
        if (map.getSource(sourceId)) map.removeSource(sourceId);

        if (routeGeometry && routeGeometry.coordinates && routeGeometry.coordinates.length > 1) {
            map.addSource(sourceId, {
                type: 'geojson',
                data: {
                    type: 'Feature',
                    geometry: routeGeometry
                }
            });

            map.addLayer({
                id: layerId,
                type: 'line',
                source: sourceId,
                layout: {
                    'line-join': 'round',
                    'line-cap': 'round'
                },
                paint: {
                    'line-color': '#4f46e5',
                    'line-width': 4,
                    'line-opacity': 0.85
                }
            });
        }
    }, [routeGeometry, isMapLoaded, styleVersion]);

    // 3.5 繪製 GPX 戶外軌跡線（依坡度百分比自動著色：下坡藍 / 平緩綠 / 中坡橘 / 陡坡紅）
    useEffect(() => {
        const map = mapRef.current;
        if (!map || !isMapLoaded) return;

        const srcId = 'gpx-track-source';
        const layerId = 'gpx-track-layer';
        if (map.getLayer(layerId)) map.removeLayer(layerId);
        if (map.getSource(srcId)) map.removeSource(srcId);

        if (Array.isArray(gpxTrackPoints) && gpxTrackPoints.length > 1) {
            const gradedGeoJson = buildGradedTrackGeoJson(gpxTrackPoints);
            map.addSource(srcId, {
                type: 'geojson',
                data: gradedGeoJson,
            });
            map.addLayer({
                id: layerId,
                type: 'line',
                source: srcId,
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': ['coalesce', ['get', 'gradeColor'], '#10b981'],
                    'line-width': 4,
                    'line-opacity': 0.92,
                },
            });
            const bounds = new maplibregl.LngLatBounds();
            let hasGpxBound = false;
            gpxTrackPoints.forEach((p) => {
                if (isValidCoordPair(p)) {
                    bounds.extend([Number(p.lng), Number(p.lat)]);
                    hasGpxBound = true;
                }
            });
            if (hasGpxBound) {
                map.fitBounds(bounds, { padding: 50, maxZoom: 15, duration: 500 });
            }
        }
    }, [gpxTrackPoints, isMapLoaded, styleVersion]);

    const poiSeqRef = useRef(0);
    // 4. Overpass POI 景點探索引擎
    const handleTogglePOI = async (cat) => {
        const map = mapRef.current;
        if (!map || !isMapLoaded) return;

        if (poiCategory === cat) {
            poiSeqRef.current += 1;
            setPoiCategory(null);
            setPois([]);
            setIsFetchingPoi(false);
            return;
        }
        if (isEffectivelyOffline()) {
            toast.info(t('map.offlinePoiDisabled', '離線模式無法探索附近 POI'));
            return;
        }

        const seq = ++poiSeqRef.current;
        setPoiCategory(cat);
        setIsFetchingPoi(true);

        const center = map.getCenter();
        try {
            let nextPois = [];
            if (['cafe', 'station', 'pharmacy', 'toilets'].includes(cat)) {
                const res = await searchNearbyPlaces({ lat: center.lat, lng: center.lng, radiusMeters: 1500, categoryId: cat });
                nextPois = res.items || [];
            } else {
                const bounds = map.getBounds();
                const bbox = {
                    south: bounds.getSouth(),
                    west: bounds.getWest(),
                    north: bounds.getNorth(),
                    east: bounds.getEast()
                };
                const results = await fetchViewportPOIs(bbox, cat, 25);
                if (results && results.length > 0) {
                    nextPois = results;
                } else {
                    const mappedCat = cat === 'sights' ? 'attraction' : cat === 'food' ? 'restaurant' : cat;
                    const fallback = await searchNearbyPlaces({ lat: center.lat, lng: center.lng, radiusMeters: 1500, categoryId: mappedCat });
                    nextPois = fallback.items || [];
                }
            }
            if (seq !== poiSeqRef.current) return;
            setPois(nextPois);
            if (nextPois.length === 0) {
                toast.info(t('map.poiEmpty', '此範圍內找不到符合的地點'));
            }
        } catch {
            if (seq !== poiSeqRef.current) return;
            setPois([]);
            toast.error(t('map.poiError', '附近地點探索失敗，請稍後再試'));
        }
        if (seq === poiSeqRef.current) setIsFetchingPoi(false);
    };

    const clearSearchMarker = () => {
        if (searchMarkerRef.current) {
            searchMarkerRef.current.remove();
            searchMarkerRef.current = null;
        }
    };

    const handleSelectSearchPlace = (place) => {
        const map = mapRef.current;
        if (!map || !isValidCoordPair(place)) return;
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
            .addTo(map);
        searchMarkerRef.current.togglePopup();
        map.flyTo({ center: [lng, lat], zoom: 15, duration: 800 });
    };

    const handleAddSearchPlaceToDay = (place) => {
        if (!isValidCoordPair(place)) return;
        handleSelectSearchPlace(place);
        if (onAddPoiToDay) {
            onAddPoiToDay({
                name: place.name,
                address: place.address || '',
                lat: Number(place.lat),
                lng: Number(place.lng),
                category: place.category || 'attraction',
            });
        }
    };

    return (
        <div className="relative w-full h-full min-h-[400px]">
            {/* MapLibre DOM 容器 */}
            <div ref={mapContainerRef} className="w-full h-full absolute inset-0" />

            {/* 視角與 POI 探索浮動工具列（桌面單排精簡 + 圖層 Popover；手機預設折疊，最大化地圖可視面積） */}
            <div className="absolute top-3 left-3 right-12 z-10 flex flex-col gap-2 pointer-events-none">
                <div className="pointer-events-auto flex items-center gap-1.5 flex-wrap md:flex-nowrap max-w-full">
                    <MapPlaceSearchBox
                        onSelectPlace={handleSelectSearchPlace}
                        onClear={clearSearchMarker}
                        onActionPlace={onAddPoiToDay ? handleAddSearchPlaceToDay : null}
                        actionLabel={targetDayLabel ? `加入 ${targetDayLabel}` : t('map.addToDay', '加入行程')}
                        biasCenter={(() => {
                            const valid = (places || []).filter((p) => isValidCoordPair(p));
                            if (valid.length > 0) {
                                return {
                                    lat: valid.reduce((s, p) => s + Number(p.lat), 0) / valid.length,
                                    lng: valid.reduce((s, p) => s + Number(p.lng), 0) / valid.length,
                                };
                            }
                            const c = mapRef.current?.getCenter?.();
                            return c ? { lat: c.lat, lng: c.lng } : null;
                        })()}
                        className="flex-1 min-w-0 max-w-xs"
                    />
                    <div className="hidden md:flex items-center gap-1 shrink-0">
                        <button
                            type="button"
                            onClick={() => handleTogglePOI('sights')}
                            className={`px-2 py-1.5 rounded-lg text-[11px] font-bold shadow-md backdrop-blur-md transition flex items-center gap-1 ${
                                poiCategory === 'sights'
                                    ? 'bg-rose-600 text-white'
                                    : 'bg-white/95 dark:bg-slate-900/90 text-slate-700 dark:text-slate-100 hover:bg-white dark:hover:bg-slate-800 border border-gray-200 dark:border-slate-700'
                            }`}
                        >
                            <span>🏛️ 景點</span>
                            {poiCategory === 'sights' && isFetchingPoi && <Loader2 className="w-3 h-3 animate-spin" />}
                        </button>
                        <button
                            type="button"
                            onClick={() => handleTogglePOI('food')}
                            className={`px-2 py-1.5 rounded-lg text-[11px] font-bold shadow-md backdrop-blur-md transition flex items-center gap-1 ${
                                poiCategory === 'food'
                                    ? 'bg-amber-600 text-white'
                                    : 'bg-white/95 dark:bg-slate-900/90 text-slate-700 dark:text-slate-100 hover:bg-white dark:hover:bg-slate-800 border border-gray-200 dark:border-slate-700'
                            }`}
                        >
                            <span>🍜 美食</span>
                            {poiCategory === 'food' && isFetchingPoi && <Loader2 className="w-3 h-3 animate-spin" />}
                        </button>
                        <button
                            type="button"
                            onClick={() => handleTogglePOI('convenience')}
                            className={`px-2 py-1.5 rounded-lg text-[11px] font-bold shadow-md backdrop-blur-md transition flex items-center gap-1 ${
                                poiCategory === 'convenience'
                                    ? 'bg-emerald-600 text-white'
                                    : 'bg-white/95 dark:bg-slate-900/90 text-slate-700 dark:text-slate-100 hover:bg-white dark:hover:bg-slate-800 border border-gray-200 dark:border-slate-700'
                            }`}
                        >
                            <span>🏪 超商</span>
                            {poiCategory === 'convenience' && isFetchingPoi && <Loader2 className="w-3 h-3 animate-spin" />}
                        </button>
                    </div>
                    <button
                        type="button"
                        onClick={() => setShowMobileMapFilters((v) => !v)}
                        aria-expanded={showMobileMapFilters}
                        aria-label={t('map.layersBtn', '圖層與周邊探索')}
                        className={`shrink-0 min-h-[40px] md:min-h-0 px-2.5 py-1.5 rounded-xl md:rounded-lg text-xs md:text-[11px] font-bold shadow-md backdrop-blur-md border flex items-center gap-1.5 transition relative ${
                            showMobileMapFilters || is3dTerrain || useCluster || showPhotoMarkers || isFullTripMode || ['cafe', 'station', 'pharmacy', 'toilets'].includes(poiCategory)
                                ? 'bg-indigo-600 text-white border-indigo-500'
                                : 'bg-white/95 dark:bg-slate-900/90 text-slate-700 dark:text-slate-100 border-gray-200 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800'
                        }`}
                    >
                        <Layers className="w-4 h-4 md:w-3.5 md:h-3.5" />
                        <span className="hidden md:inline">{t('map.layersShort', '圖層')}</span>
                    </button>
                </div>

                {showMobileMapFilters && (
                    <div className="pointer-events-auto max-w-sm bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-slate-200/90 dark:border-slate-700 rounded-2xl shadow-xl p-3 space-y-3 animate-in fade-in zoom-in-95">
                        {/* 地圖底圖樣式 */}
                        <div className="space-y-1.5">
                            <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                {t('map.basemapLabel', '底圖樣式')}
                            </div>
                            <div className="grid grid-cols-2 gap-1.5">
                                {MAP_STYLES.map((s) => (
                                    <button
                                        key={s.id}
                                        type="button"
                                        onClick={() => handleSwitchStyle(s.id)}
                                        className={`px-2 py-1.5 rounded-lg text-[11px] font-bold border transition text-left ${
                                            currentStyleId === s.id
                                                ? 'bg-slate-900 dark:bg-indigo-600 text-white border-slate-900 dark:border-indigo-500 shadow-xs'
                                                : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                                        }`}
                                    >
                                        {s.label}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {/* 周邊探索類別 */}
                        <div className="space-y-1.5">
                            <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                {t('map.nearbyLabel', '周邊探索')}
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                                {[
                                    { id: 'sights', label: '🏛️ 景點', activeCls: 'bg-rose-600 text-white border-rose-500', mobileOnly: true },
                                    { id: 'food', label: '🍜 美食', activeCls: 'bg-amber-600 text-white border-amber-500', mobileOnly: true },
                                    { id: 'convenience', label: '🏪 超商', activeCls: 'bg-emerald-600 text-white border-emerald-500', mobileOnly: true },
                                    { id: 'cafe', label: '☕ 咖啡', activeCls: 'bg-orange-600 text-white border-orange-500' },
                                    { id: 'station', label: '🚉 車站', activeCls: 'bg-sky-600 text-white border-sky-500' },
                                    { id: 'pharmacy', label: '💊 藥妝', activeCls: 'bg-teal-600 text-white border-teal-500' },
                                    { id: 'toilets', label: '🚻 廁所', activeCls: 'bg-slate-700 text-white border-slate-600' },
                                ].map((c) => (
                                    <button
                                        key={c.id}
                                        type="button"
                                        onClick={() => handleTogglePOI(c.id)}
                                        className={`${c.mobileOnly ? 'md:hidden ' : ''}px-2 py-1 rounded-lg text-[11px] font-bold border transition flex items-center gap-1 ${
                                            poiCategory === c.id
                                                ? c.activeCls
                                                : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                                        }`}
                                    >
                                        <span>{c.label}</span>
                                        {poiCategory === c.id && isFetchingPoi && <Loader2 className="w-3 h-3 animate-spin" />}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {/* 顯示模式開關 */}
                        <div className="space-y-1.5">
                            <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                {t('map.displayOptions', '顯示選項')}
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                                <button
                                    type="button"
                                    onClick={() => setIs3dTerrain((v) => !v)}
                                    className={`px-2 py-1 rounded-lg text-[11px] font-bold border transition flex items-center gap-1 ${
                                        is3dTerrain
                                            ? 'bg-emerald-700 text-white border-emerald-600'
                                            : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                                    }`}
                                >
                                    <Mountain className="w-3.5 h-3.5" />
                                    <span>{t('map.terrain3d', '3D 地形')}</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setUseCluster((v) => !v)}
                                    className={`px-2 py-1 rounded-lg text-[11px] font-bold border transition flex items-center gap-1 ${
                                        useCluster
                                            ? 'bg-indigo-600 text-white border-indigo-500'
                                            : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                                    }`}
                                >
                                    <Layers className="w-3.5 h-3.5" />
                                    <span>{t('map.cluster', '聚合標記')}</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setShowPhotoMarkers((v) => !v)}
                                    className={`px-2 py-1 rounded-lg text-[11px] font-bold border transition flex items-center gap-1 ${
                                        showPhotoMarkers
                                            ? 'bg-rose-600 text-white border-rose-500'
                                            : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                                    }`}
                                >
                                    <ImageIcon className="w-3.5 h-3.5" />
                                    <span>縮圖標記</span>
                                </button>
                                {onToggleFullTrip && (
                                    <button
                                        type="button"
                                        onClick={onToggleFullTrip}
                                        className={`px-2 py-1 rounded-lg text-[11px] font-bold border transition flex items-center gap-1 ${
                                            isFullTripMode
                                                ? 'bg-slate-900 dark:bg-indigo-600 text-white border-slate-900 dark:border-indigo-500'
                                                : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                                        }`}
                                    >
                                        <Route className="w-3.5 h-3.5" />
                                        <span>{t('map.fullTrip', '全行程總覽')}</span>
                                    </button>
                                )}
                            </div>
                        </div>
                    </div>
                )}
            </div>

            {/* 尚未選定景點之提示 */}
            {places.length === 0 && (
                <div className="absolute top-16 left-3 z-10 bg-slate-900/80 text-slate-200 text-[11px] font-medium px-3 py-1.5 rounded-lg shadow-md backdrop-blur-sm pointer-events-none flex items-center gap-1.5">
                    <span>💡 目前顯示預設視野，可於左側日程新增景點，或探索周邊點位</span>
                </div>
            )}

            {/* 地圖標記狀態、缺座標預警與跨區縮放提示膠囊 */}
            {places.length > 0 && pois.length === 0 && (
                <div className="absolute bottom-24 lg:bottom-3 left-3 z-10 flex flex-col items-start gap-1.5 max-w-[calc(100%-5rem)]">
                    {showMissingCoords && missingCoordPlaces.length > 0 && (
                        <div className="bg-white/95 dark:bg-slate-900/95 border border-amber-300 dark:border-amber-700 rounded-xl shadow-xl p-2.5 text-[11px] space-y-1 max-w-xs backdrop-blur-md">
                            <div className="font-extrabold text-amber-800 dark:text-amber-200 flex items-center justify-between gap-2">
                                <span>{t('map.missingCoordsHeader', { count: missingCoordPlaces.length })}</span>
                                <button type="button" onClick={() => setShowMissingCoords(false)} aria-label={t('common.close', 'Close')} className="text-slate-400 hover:text-slate-700">&times;</button>
                            </div>
                            <div className="space-y-1 max-h-32 overflow-y-auto">
                                {missingCoordPlaces.map((mp) => (
                                    <button
                                        key={mp.id || mp._idx}
                                        type="button"
                                        onClick={() => {
                                            setShowMissingCoords(false);
                                            if (onMissingPlaceClick) {
                                                onMissingPlaceClick(mp);
                                            } else if (onPlaceClick) {
                                                onPlaceClick(mp);
                                            }
                                        }}
                                        className="w-full text-left px-2 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/50 hover:bg-amber-100 dark:hover:bg-amber-900/60 text-slate-800 dark:text-slate-100 font-semibold truncate transition"
                                    >
                                        #{mp._idx} {mp.name || '未命名站點'}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}
                    <div className="flex flex-wrap items-center gap-1.5">
                        <span className="bg-slate-900/85 text-white text-[11px] font-bold px-2.5 py-1 rounded-lg shadow-md backdrop-blur-md">
                            {t('map.markedCount', { valid: classifiedValidPlaces.length, total: places.length })}
                        </span>
                        {missingCoordPlaces.length > 0 && (
                            <button
                                type="button"
                                onClick={() => setShowMissingCoords((v) => !v)}
                                className="bg-amber-400 hover:bg-amber-300 text-slate-950 text-[11px] font-extrabold px-2.5 py-1 rounded-lg shadow-md transition"
                            >
                                {t('map.missingCoordsBtn', { count: missingCoordPlaces.length })}
                            </button>
                        )}
                        {maxSpanKm > 30 && geoZones.length >= 2 ? (
                            <>
                                <button
                                    type="button"
                                    onClick={() => {
                                        const map = mapRef.current;
                                        if (!map || classifiedValidPlaces.length === 0) return;
                                        setActiveZoneId('all');
                                        const b = new maplibregl.LngLatBounds();
                                        classifiedValidPlaces.forEach((p) => b.extend([p.lng, p.lat]));
                                        map.fitBounds(b, { padding: 60, maxZoom: 15, duration: 550 });
                                    }}
                                    className={`text-[11px] font-bold px-2.5 py-1 rounded-lg shadow-md backdrop-blur-md transition ${
                                        activeZoneId === 'all'
                                            ? 'bg-indigo-600 text-white'
                                            : 'bg-white/95 dark:bg-slate-900/90 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 hover:bg-indigo-50'
                                    }`}
                                >
                                    {t('map.zoneOverview', { km: Math.round(maxSpanKm) })}
                                </button>
                                {geoZones.slice(0, 4).map((zone) => (
                                    <button
                                        key={zone.id}
                                        type="button"
                                        onClick={() => {
                                            const map = mapRef.current;
                                            if (!map) return;
                                            setActiveZoneId(zone.id);
                                            if (zone.count > 1) {
                                                const b = new maplibregl.LngLatBounds();
                                                zone.places.forEach((p) => b.extend([p.lng, p.lat]));
                                                map.fitBounds(b, { padding: 64, maxZoom: 14.5, duration: 550 });
                                            } else {
                                                map.flyTo({ center: [zone.center.lng, zone.center.lat], zoom: 14, duration: 550 });
                                            }
                                        }}
                                        className={`text-[11px] font-bold px-2.5 py-1 rounded-lg shadow-md backdrop-blur-md transition ${
                                            activeZoneId === zone.id
                                                ? 'bg-indigo-600 text-white'
                                                : 'bg-white/95 dark:bg-slate-900/90 text-indigo-700 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-700 hover:bg-indigo-50'
                                        }`}
                                    >
                                        {t('map.zoneFocusBtn', { label: zone.label, count: zone.count })}
                                    </button>
                                ))}
                            </>
                        ) : maxSpanKm > 30 ? (
                            <span className="bg-indigo-600/90 text-white text-[11px] font-bold px-2.5 py-1 rounded-lg shadow-md backdrop-blur-md">
                                {t('map.spanHint', { km: Math.round(maxSpanKm) })}
                            </span>
                        ) : null}
                    </div>
                </div>
            )}

            {/* POI 結果小計提示 */}
            {pois.length > 0 && (
                <div className="absolute bottom-24 lg:bottom-3 left-3 z-10 bg-slate-900/90 text-white text-[11px] font-semibold px-3 py-1.5 rounded-lg shadow-lg backdrop-blur-md flex items-center gap-2">
                    <span>已探索到 {pois.length} 個周邊點位（點擊圖標可加入當日行程）</span>
                    <button onClick={() => { setPois([]); setPoiCategory(null); }} className="text-slate-400 hover:text-white">&times;</button>
                </div>
            )}
        </div>
    );
}
