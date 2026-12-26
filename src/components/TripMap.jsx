import React, { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import maplibregl from '../utils/maplibreInit';
import { AIRPORT_COORDINATES, geocodeAddress, isValidCoordPair, parseValidCoordPair } from '../utils/geoUtils';
import { getOSRMRoute } from '../services/map/routeService';
import { logger } from '../utils/logger';
import { MAP } from '../constants/config';
import { HotelForMapPropType, TripForMapPropType } from '../types/propTypes';
import MapPlaceSearchBox from './trek/MapPlaceSearchBox';
import { MAP_STYLES } from './trek/MapLibreView';
import { useI18n } from '../i18n';

const DEFAULT_MAP_STYLE = MAP_STYLES[0].style;
const FLIGHT_SOURCE_ID = 'tripmap-flights-src';
const FLIGHT_LAYER_ID = 'tripmap-flights-layer';
const DAY_ROUTE_SOURCE_ID = 'tripmap-day-route-src';
const DAY_ROUTE_LAYER_ID = 'tripmap-day-route-layer';

function escapeHtml(text) {
    return String(text || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * 產生平滑大圓航線弧線座標點 ([lng, lat][])
 */
function buildArcCoordinates(from, to, steps = 28) {
    const coords = [];
    const lat1 = Number(from.lat);
    const lng1 = Number(from.lng);
    const lat2 = Number(to.lat);
    const lng2 = Number(to.lng);
    let dLng = lng2 - lng1;
    if (dLng > 180) dLng -= 360;
    if (dLng < -180) dLng += 360;
    const dist = Math.hypot(lat2 - lat1, dLng);
    const arcLift = Math.min(12, dist * 0.14);

    for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const lng = lng1 + dLng * t;
        const lat = lat1 + (lat2 - lat1) * t + Math.sin(Math.PI * t) * arcLift;
        coords.push([lng, Math.max(-85, Math.min(85, lat))]);
    }
    return coords;
}

function createDotMarkerEl(color, emoji) {
    const el = document.createElement('div');
    el.style.width = '26px';
    el.style.height = '26px';
    el.style.borderRadius = '9999px';
    el.style.background = color;
    el.style.border = '2px solid #ffffff';
    el.style.boxShadow = '0 2px 6px rgba(15,23,42,0.35)';
    el.style.display = 'flex';
    el.style.alignItems = 'center';
    el.style.justifyContent = 'center';
    el.style.fontSize = '12px';
    el.style.cursor = 'pointer';
    el.textContent = emoji;
    return el;
}

export default function TripMap({ itinerary, hotels, onClearSelectedTrip, selectedTripId, selectedHotelId }) {
    const { t } = useI18n();
    const mapRef = useRef(null);
    const mapInstanceRef = useRef(null);
    const [mapReady, setMapReady] = useState(false);
    const [error, setError] = useState(null);
    const [isLoading, setIsLoading] = useState(true);
    const markersRef = useRef([]);
    const searchMarkerRef = useRef(null);
    const [selectedDay, setSelectedDay] = useState(null);
    const [travelMode, setTravelMode] = useState('TRANSIT');
    const [travelTimeInfo, setTravelTimeInfo] = useState(null);
    const [customCoords, setCustomCoords] = useState({});

    // 動態解析 itinerary 中未知的機場座標（免 Key Nominatim 回退）
    useEffect(() => {
        let cancelled = false;
        const scanAndResolveAirports = async () => {
            const neededCodes = new Set();
            itinerary.forEach((trip) => {
                trip.segments?.forEach((seg) => {
                    if (seg.from) neededCodes.add(seg.from.split(' ')[0].toUpperCase());
                    if (seg.to) neededCodes.add(seg.to.split(' ')[0].toUpperCase());
                });
            });

            const newCoords = {};
            let hasNew = false;

            for (const code of neededCodes) {
                if (cancelled) return;
                if (!AIRPORT_COORDINATES[code] && !customCoords[code]) {
                    try {
                        const coords = await geocodeAddress(`${code} International Airport`);
                        if (coords?.lat && coords?.lng) {
                            newCoords[code] = { lat: coords.lat, lng: coords.lng };
                            hasNew = true;
                        }
                    } catch {
                        // 靜默略過無法解析之機場代碼
                    }
                }
            }

            if (hasNew && !cancelled) {
                setCustomCoords((prev) => ({ ...prev, ...newCoords }));
            }
        };

        scanAndResolveAirports();
        return () => { cancelled = true; };
    }, [itinerary]);

    // 切換行程時重置 selectedDay
    useEffect(() => {
        setSelectedDay(null);
        setTravelTimeInfo(null);
    }, [selectedTripId]);

    // 初始化免 Key MapLibre GL 向量地圖（複用 MapLibreView 內嵌圖資樣式，零外部 style JSON / glyph 阻塞）
    useEffect(() => {
        if (!mapRef.current) return undefined;
        let isMounted = true;
        let map = null;
        let readyHandled = false;
        const markReady = () => {
            if (!isMounted || readyHandled) return;
            readyHandled = true;
            setMapReady(true);
            setIsLoading(false);
            if (mapInstanceRef.current) {
                mapInstanceRef.current.resize();
                setTimeout(() => { if (mapInstanceRef.current) mapInstanceRef.current.resize(); }, 150);
            }
        };

        const fallbackTimer = setTimeout(markReady, 4000);
        let resizeObserver = null;

        try {
            map = new maplibregl.Map({
                container: mapRef.current,
                style: DEFAULT_MAP_STYLE,
                center: [MAP.DEFAULT_CENTER.lng, MAP.DEFAULT_CENTER.lat],
                zoom: MAP.DEFAULT_ZOOM,
                attributionControl: true,
            });
            map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
            mapInstanceRef.current = map;

            map.once('style.load', markReady);
            map.once('load', markReady);
            map.on('error', (e) => {
                logger.warn('TripMap MapLibre error:', e?.error || e);
            });

            if (typeof ResizeObserver !== 'undefined') {
                resizeObserver = new ResizeObserver(() => {
                    if (mapInstanceRef.current) {
                        mapInstanceRef.current.resize();
                    }
                });
                resizeObserver.observe(mapRef.current);
            }
        } catch (e) {
            logger.error('TripMap init error:', e);
            if (isMounted) {
                setError('向量地圖初始化失敗，請檢查瀏覽器 WebGL 支援或網路連線。');
                setIsLoading(false);
            }
        }

        return () => {
            isMounted = false;
            clearTimeout(fallbackTimer);
            if (resizeObserver) resizeObserver.disconnect();
            markersRef.current.forEach((m) => m.remove());
            markersRef.current = [];
            if (searchMarkerRef.current) {
                searchMarkerRef.current.remove();
                searchMarkerRef.current = null;
            }
            if (map) {
                map.remove();
            }
            mapInstanceRef.current = null;
            setMapReady(false);
        };
    }, []);

    // 更新航線、機場、飯店、活動標記與當日路線
    useEffect(() => {
        const map = mapInstanceRef.current;
        if (!map || !mapReady) return undefined;
        let cancelled = false;

        // 清除舊標記與圖層
        markersRef.current.forEach((m) => m.remove());
        markersRef.current = [];
        setTravelTimeInfo(null);

        if (map.getLayer(FLIGHT_LAYER_ID)) map.removeLayer(FLIGHT_LAYER_ID);
        if (map.getSource(FLIGHT_SOURCE_ID)) map.removeSource(FLIGHT_SOURCE_ID);
        if (map.getLayer(DAY_ROUTE_LAYER_ID)) map.removeLayer(DAY_ROUTE_LAYER_ID);
        if (map.getSource(DAY_ROUTE_SOURCE_ID)) map.removeSource(DAY_ROUTE_SOURCE_ID);

        const bounds = new maplibregl.LngLatBounds();
        let hasPoints = false;
        const processedAirports = new Set();
        const flightFeatures = [];

        const targetTrip = selectedTripId && itinerary.length > 0 ? itinerary[0] : null;

        const getPointsForDay = () => {
            if (selectedDay === null) {
                return { displayHotels: hotels, displayActivities: itinerary.flatMap((tr) => tr.matchedActivities || []) };
            }
            if (!targetTrip || !targetTrip.tripStartAt) return { displayHotels: [], displayActivities: [] };

            const targetDate = new Date(targetTrip.tripStartAt.getTime());
            targetDate.setDate(targetDate.getDate() + (selectedDay - 1));
            targetDate.setHours(0, 0, 0, 0);
            const targetTime = targetDate.getTime();

            const displayHotels = hotels.filter((h) => {
                const cin = new Date(h.checkIn).setHours(0, 0, 0, 0);
                const cout = new Date(h.checkOut).setHours(0, 0, 0, 0);
                return cin <= targetTime && cout > targetTime;
            });

            const displayActivities = itinerary.flatMap((tr) => tr.matchedActivities || []).filter((a) => {
                const sDate = new Date(a.startDate).setHours(0, 0, 0, 0);
                const eDate = a.endDate ? new Date(a.endDate).setHours(0, 0, 0, 0) : sDate;
                return sDate <= targetTime && eDate >= targetTime;
            });

            return { displayHotels, displayActivities };
        };

        const { displayHotels, displayActivities } = getPointsForDay();

        // 1. 機場與飛行航線（全部天數時顯示）
        if (selectedDay === null) {
            itinerary.forEach((trip) => {
                trip.segments?.forEach((seg) => {
                    const fromCode = (seg.from || '').split(' ')[0].toUpperCase();
                    const toCode = (seg.to || '').split(' ')[0].toUpperCase();
                    const fromCoords = AIRPORT_COORDINATES[fromCode] || customCoords[fromCode];
                    const toCoords = AIRPORT_COORDINATES[toCode] || customCoords[toCode];

                    [{ code: fromCode, coords: fromCoords }, { code: toCode, coords: toCoords }].forEach((pt) => {
                        if (pt.code && pt.coords && !processedAirports.has(pt.code)) {
                            processedAirports.add(pt.code);
                            const popup = new maplibregl.Popup({ offset: 18 }).setHTML(
                                `<div style="padding:4px;font-family:sans-serif;"><strong style="color:#1d4ed8;">✈️ ${escapeHtml(pt.code)}</strong></div>`
                            );
                            const marker = new maplibregl.Marker({ element: createDotMarkerEl('#2563eb', '✈️') })
                                .setLngLat([pt.coords.lng, pt.coords.lat])
                                .setPopup(popup)
                                .addTo(map);
                            markersRef.current.push(marker);
                            bounds.extend([pt.coords.lng, pt.coords.lat]);
                            hasPoints = true;
                        }
                    });

                    if (fromCoords && toCoords) {
                        flightFeatures.push({
                            type: 'Feature',
                            geometry: {
                                type: 'LineString',
                                coordinates: buildArcCoordinates(fromCoords, toCoords),
                            },
                            properties: { from: fromCode, to: toCode },
                        });
                    }
                });
            });
        }

        if (flightFeatures.length > 0) {
            map.addSource(FLIGHT_SOURCE_ID, {
                type: 'geojson',
                data: { type: 'FeatureCollection', features: flightFeatures },
            });
            map.addLayer({
                id: FLIGHT_LAYER_ID,
                type: 'line',
                source: FLIGHT_SOURCE_ID,
                paint: {
                    'line-color': '#4F46E5',
                    'line-width': 2.5,
                    'line-opacity': 0.7,
                    'line-dasharray': [2, 1.5],
                },
            });
        }

        // 2. 飯店標記
        displayHotels.forEach((hotel) => {
            const hCoords = parseValidCoordPair(hotel?.lat, hotel?.lng);
            if (hCoords) {
                const popup = new maplibregl.Popup({ offset: 18 }).setHTML(
                    `<div style="padding:4px;max-width:220px;font-family:sans-serif;"><strong style="color:#dc2626;">🏨 ${escapeHtml(hotel.name)}</strong><div style="font-size:12px;margin-top:4px;color:#4b5563;">${escapeHtml(hotel.address)}</div></div>`
                );
                const marker = new maplibregl.Marker({ element: createDotMarkerEl('#dc2626', '🏨') })
                    .setLngLat([hCoords.lng, hCoords.lat])
                    .setPopup(popup)
                    .addTo(map);
                markersRef.current.push(marker);
                bounds.extend([hCoords.lng, hCoords.lat]);
                hasPoints = true;
            }
        });

        // 3. 活動標記
        displayActivities.forEach((act) => {
            const aCoords = parseValidCoordPair(act?.lat, act?.lng);
            if (aCoords) {
                const popup = new maplibregl.Popup({ offset: 18 }).setHTML(
                    `<div style="padding:4px;max-width:220px;font-family:sans-serif;"><strong style="color:#ea580c;">🎫 ${escapeHtml(act.title)}</strong><div style="font-size:12px;margin-top:4px;color:#4b5563;">${escapeHtml(act.location)}</div></div>`
                );
                const marker = new maplibregl.Marker({ element: createDotMarkerEl('#ea580c', '🎫') })
                    .setLngLat([aCoords.lng, aCoords.lat])
                    .setPopup(popup)
                    .addTo(map);
                markersRef.current.push(marker);
                bounds.extend([aCoords.lng, aCoords.lat]);
                hasPoints = true;
            }
        });

        // 4. 當日免費 OSRM 路線繪製（免 Google Directions Key）
        if (selectedDay !== null) {
            const hotelLoc = displayHotels.length > 0 ? parseValidCoordPair(displayHotels[0]?.lat, displayHotels[0]?.lng) : null;
            const actLocs = displayActivities
                .map((a) => parseValidCoordPair(a?.lat, a?.lng))
                .filter(Boolean);
            const routeStops = hotelLoc && actLocs.length > 0
                ? [hotelLoc, ...actLocs, hotelLoc]
                : actLocs;

            if (routeStops.length >= 2) {
                const mode = travelMode === 'DRIVING' ? 'driving' : 'walking';
                getOSRMRoute(routeStops, mode).then((res) => {
                    if (cancelled || !mapInstanceRef.current || !res) return;
                    const m = mapInstanceRef.current;
                    if (Array.isArray(res.geometry?.coordinates) && res.geometry.coordinates.length >= 2) {
                        if (m.getLayer(DAY_ROUTE_LAYER_ID)) m.removeLayer(DAY_ROUTE_LAYER_ID);
                        if (m.getSource(DAY_ROUTE_SOURCE_ID)) m.removeSource(DAY_ROUTE_SOURCE_ID);
                        m.addSource(DAY_ROUTE_SOURCE_ID, {
                            type: 'geojson',
                            data: { type: 'Feature', geometry: res.geometry, properties: {} },
                        });
                        m.addLayer({
                            id: DAY_ROUTE_LAYER_ID,
                            type: 'line',
                            source: DAY_ROUTE_SOURCE_ID,
                            paint: {
                                'line-color': travelMode === 'TRANSIT' ? '#0ea5e9' : '#8b5cf6',
                                'line-width': 4,
                                'line-opacity': 0.85,
                            },
                        });
                    }
                    if (res.durationMinutes > 0) {
                        const hrs = Math.floor(res.durationMinutes / 60);
                        const mins = res.durationMinutes % 60;
                        setTravelTimeInfo(hrs > 0 ? `${hrs} 小時 ${mins} 分鐘 (${res.distanceKm} km)` : `${mins} 分鐘 (${res.distanceKm} km)`);
                    }
                }).catch(() => {
                    if (!cancelled) setTravelTimeInfo('無法計算路線');
                });
            }
        }

        // 調整視野
        if (hasPoints) {
            if (selectedHotelId) {
                const targetHotel = hotels.find((h) => h.id === selectedHotelId);
                const thCoords = targetHotel ? parseValidCoordPair(targetHotel.lat, targetHotel.lng) : null;
                if (thCoords) {
                    map.flyTo({ center: [thCoords.lng, thCoords.lat], zoom: MAP.HOTEL_FOCUS_ZOOM, duration: 500 });
                    return () => { cancelled = true; };
                }
            }
            map.fitBounds(bounds, { padding: 56, maxZoom: MAP.MAX_SINGLE_POINT_ZOOM, duration: 500 });
        }

        return () => { cancelled = true; };
    }, [mapReady, itinerary, hotels, selectedDay, travelMode, selectedTripId, selectedHotelId, customCoords]);

    const targetTrip = selectedTripId && itinerary.length > 0 ? itinerary[0] : null;

    const clearSearchMarker = () => {
        if (searchMarkerRef.current) {
            searchMarkerRef.current.remove();
            searchMarkerRef.current = null;
        }
    };

    const handleSelectSearchPlace = (place) => {
        const map = mapInstanceRef.current;
        if (!map || !isValidCoordPair(place)) return;
        const { lat, lng } = parseValidCoordPair(place.lat, place.lng);
        clearSearchMarker();
        const popup = new maplibregl.Popup({ offset: 18 }).setHTML(
            `<div style="font-size:12px;max-width:220px;"><strong>${escapeHtml(place.name)}</strong><div style="color:#64748b;margin-top:2px;">${escapeHtml(place.address)}</div></div>`
        );
        const marker = new maplibregl.Marker({ color: '#4f46e5' })
            .setLngLat([lng, lat])
            .setPopup(popup)
            .addTo(map);
        marker.togglePopup();
        searchMarkerRef.current = marker;
        map.flyTo({ center: [lng, lat], zoom: 14, duration: 500 });
    };

    return (
        <div className="flex flex-col h-full space-y-4">
            <div className="flex items-center justify-between px-2">
                <h2 className="text-lg font-extrabold text-slate-800 flex items-center">
                    <span className="mr-2">🗺️</span>
                    {selectedTripId ? t('tripMap.singleTitle') : t('tripMap.allTitle')}
                </h2>
                <div className="flex space-x-3 text-xs font-bold text-slate-500">
                    <span className="flex items-center"><span className="w-3 h-3 bg-blue-500 rounded-full mr-1"></span> {t('tripMap.legendAirport')}</span>
                    <span className="flex items-center"><span className="w-3 h-3 bg-red-500 rounded-full mr-1"></span> {t('tripMap.legendHotel')}</span>
                    <span className="flex items-center"><span className="w-3 h-3 bg-orange-500 rounded-full mr-1"></span> {t('tripMap.legendActivity')}</span>
                </div>
            </div>

            {/* 控制面板：Day Picker 與交通方式切換 */}
            {targetTrip && targetTrip.tripDays > 0 && (
                <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-center justify-between bg-slate-50 p-2.5 rounded-lg border border-slate-200">
                    <div className="flex flex-wrap gap-2 items-center">
                        <button
                            onClick={() => setSelectedDay(null)}
                            className={`px-3 py-1.5 text-xs font-bold rounded-md transition-colors ${selectedDay === null ? 'bg-indigo-600 text-white' : 'bg-white text-slate-600 hover:bg-indigo-50 border border-slate-200'}`}
                        >
                            {t('tripMap.allDays')}
                        </button>
                        {Array.from({ length: targetTrip.tripDays }).map((_, i) => (
                            <button
                                key={i}
                                onClick={() => setSelectedDay(i + 1)}
                                className={`px-3 py-1.5 text-xs font-bold rounded-md transition-colors ${selectedDay === i + 1 ? 'bg-indigo-600 text-white' : 'bg-white text-slate-600 hover:bg-indigo-50 border border-slate-200'}`}
                            >
                                Day {i + 1}
                            </button>
                        ))}
                    </div>

                    <div className="flex items-center gap-2">
                        {selectedDay !== null && (
                            <div className="flex bg-white rounded-md border border-slate-200 p-0.5 overflow-hidden">
                                <button onClick={() => setTravelMode('TRANSIT')} className={`px-2 py-1 text-xs font-bold rounded-sm ${travelMode === 'TRANSIT' ? 'bg-slate-800 text-white' : 'text-slate-500 hover:bg-slate-100'}`}>{t('tripMap.transit')}</button>
                                <button onClick={() => setTravelMode('DRIVING')} className={`px-2 py-1 text-xs font-bold rounded-sm ${travelMode === 'DRIVING' ? 'bg-slate-800 text-white' : 'text-slate-500 hover:bg-slate-100'}`}>{t('tripMap.driving')}</button>
                            </div>
                        )}
                        <button
                            onClick={onClearSelectedTrip}
                            className="px-3 py-1.5 bg-slate-200 text-slate-700 text-xs font-bold rounded-md hover:bg-slate-300 transition-colors"
                        >
                            {t('tripMap.showAllTrips')}
                        </button>
                    </div>
                </div>
            )}
            {selectedDay !== null && travelTimeInfo && (
                <div className="bg-indigo-50 border border-indigo-100 text-indigo-800 text-xs font-bold px-3 py-2 rounded-lg flex items-center shadow-sm">
                    {t('tripMap.estTravelTime')}<span className="font-mono ml-1 bg-white px-2 py-0.5 rounded text-indigo-600 border border-indigo-200">{travelTimeInfo}</span>
                </div>
            )}

            <div className="w-full h-[62dvh] min-h-[340px] sm:h-[500px] bg-slate-100 rounded-2xl overflow-hidden shadow-inner border border-slate-200 relative">
                {!error && (
                    <div className="absolute top-3 left-3 right-3 sm:left-auto z-20 sm:w-72">
                        <MapPlaceSearchBox
                            onSelectPlace={handleSelectSearchPlace}
                            onClear={clearSearchMarker}
                            className="w-full"
                        />
                    </div>
                )}
                {isLoading && <div className="absolute inset-0 flex items-center justify-center bg-slate-50/80 z-10"><div className="animate-spin rounded-full h-10 w-10 border-b-2 border-indigo-600"></div></div>}
                {error && <div className="absolute inset-0 flex items-center justify-center bg-slate-50 z-10 p-6 text-center"><div className="text-red-500 font-bold bg-red-50 p-4 rounded-xl border border-red-100">⚠️ {error}</div></div>}
                <div ref={mapRef} className="w-full h-full" />
            </div>
        </div>
    );
}
TripMap.propTypes = {
    itinerary:           PropTypes.arrayOf(TripForMapPropType).isRequired,
    hotels:              PropTypes.arrayOf(HotelForMapPropType).isRequired,
    onClearSelectedTrip: PropTypes.func,
    selectedTripId:      PropTypes.string,
    selectedHotelId:     PropTypes.string,
};

TripMap.defaultProps = {
    onClearSelectedTrip: undefined,
    selectedTripId:      null,
    selectedHotelId:     null,
};
