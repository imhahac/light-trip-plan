/**
 * MapPlaceSearchBox.jsx
 * 共用免 Key 真實地點搜尋浮動元件（串接 Photon + OSM Nominatim 雙源融合 searchPlaces）
 * 支援：輸入 2 字自動防抖搜尋（AbortController 防競態）+ 地理加權 + 分類／距離顯示 + Dark Mode
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Search, Loader2, X, Plus, Navigation, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { searchPlaces } from '../../services/places/placeSearchService';
import { checkGoogleMapsProxyAvailable, searchPlacesWithGoogle } from '../../services/map/googleMapsProxyService';
import { useI18n } from '../../i18n';

export default function MapPlaceSearchBox({
    onSelectPlace,
    onActionPlace = null,
    onClear = null,
    actionLabel = null,
    placeholder = null,
    biasCenter = null,
    className = 'w-full sm:w-72',
}) {
    const { lang, t } = useI18n();
    const [query, setQuery] = useState('');
    const [results, setResults] = useState([]);
    const [isSearching, setIsSearching] = useState(false);
    const [isGoogleSearching, setIsGoogleSearching] = useState(false);
    const [googleProxyEnabled, setGoogleProxyEnabled] = useState(false);
    const [isOpen, setIsOpen] = useState(false);
    const boxRef = useRef(null);
    const abortRef = useRef(null);
    const biasCenterRef = useRef(biasCenter);
    biasCenterRef.current = biasCenter;

    const runSearch = useCallback(async (rawQ) => {
        const q = String(rawQ || '').trim();
        if (!q) {
            abortRef.current?.abort();
            setResults([]);
            setIsOpen(false);
            return;
        }
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;

        setIsSearching(true);
        setIsOpen(true);
        try {
            const center = biasCenterRef.current;
            const list = await searchPlaces(q, {
                biasLat: center?.lat,
                biasLng: center?.lng,
                signal: controller.signal,
            });
            if (!controller.signal.aborted) {
                setResults(Array.isArray(list) ? list : []);
            }
        } catch {
            if (!controller.signal.aborted) {
                setResults([]);
            }
        } finally {
            if (!controller.signal.aborted) {
                setIsSearching(false);
            }
        }
    }, []);

    useEffect(() => {
        const q = query.trim();
        if (q.length < 2) {
            abortRef.current?.abort();
            setResults([]);
            setIsOpen(false);
            return undefined;
        }
        const timer = setTimeout(() => {
            runSearch(q);
        }, 350);
        return () => clearTimeout(timer);
    }, [query, runSearch]);

    useEffect(() => {
        return () => abortRef.current?.abort();
    }, []);

    useEffect(() => {
        if (!isOpen) return undefined;
        let cancelled = false;
        const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
        const isPublicSharePage = Boolean(params && (params.has('view') || params.has('live')));
        if (!isPublicSharePage) {
            checkGoogleMapsProxyAvailable().then((ok) => {
                if (!cancelled) setGoogleProxyEnabled(Boolean(ok));
            });
        } else {
            setGoogleProxyEnabled(false);
        }
        const onPointerDown = (e) => {
            if (boxRef.current && !boxRef.current.contains(e.target)) {
                setIsOpen(false);
            }
        };
        document.addEventListener('mousedown', onPointerDown);
        return () => {
            cancelled = true;
            document.removeEventListener('mousedown', onPointerDown);
        };
    }, [isOpen]);

    const handleGoogleSearch = async () => {
        const q = query.trim();
        if (q.length < 2 || isGoogleSearching) return;
        setIsGoogleSearching(true);
        try {
            const center = biasCenterRef.current;
            const res = await searchPlacesWithGoogle({
                query: q,
                biasLat: center?.lat,
                biasLng: center?.lng,
                lang,
                maxResultCount: 5,
            });
            if (res.places.length === 0) {
                toast.info(t('mapsProxy.googleNoResults'));
            } else {
                setResults(res.places);
                toast.success(t('mapsProxy.googleSearchFound', { count: res.places.length }));
            }
        } catch (err) {
            toast.error(err.message || t('mapsProxy.googleSearchFailed'));
        } finally {
            setIsGoogleSearching(false);
        }
    };

    return (
        <div ref={boxRef} className={`relative ${className}`}>
            <form
                onSubmit={(e) => {
                    e.preventDefault();
                    runSearch(query);
                }}
                className="relative"
            >
                {isSearching ? (
                    <Loader2 className="w-3.5 h-3.5 text-indigo-500 animate-spin absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                ) : (
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                )}
                <input
                    type="text"
                    value={query}
                    onFocus={() => {
                        if (results.length > 0) setIsOpen(true);
                    }}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={placeholder || t('collections.mapSearchPlaceholder')}
                    className="w-full pl-8 pr-8 py-2 rounded-xl bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shadow-md border border-slate-200/90 dark:border-slate-700 text-xs font-medium text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                />
                {query && (
                    <button
                        type="button"
                        onClick={() => {
                            abortRef.current?.abort();
                            setQuery('');
                            setResults([]);
                            setIsOpen(false);
                            onClear?.();
                        }}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                    >
                        <X className="w-3.5 h-3.5" />
                    </button>
                )}
            </form>

            {isOpen && (
                <div className="mt-1.5 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl rounded-xl shadow-xl border border-slate-200/90 dark:border-slate-700 max-h-64 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                    {isSearching ? (
                        <div className="px-3 py-3 text-xs text-slate-400 flex items-center gap-2">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>{t('collections.mapSearching')}</span>
                        </div>
                    ) : results.length === 0 ? (
                        <div className="px-3 py-3 text-xs text-slate-400 text-center">
                            {t('collections.mapNoResults')}
                        </div>
                    ) : (
                        results.map((place) => (
                            <div
                                key={place.id}
                                className="px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800/80 flex items-start justify-between gap-2 text-xs"
                            >
                                <button
                                    type="button"
                                    onClick={() => {
                                        onSelectPlace?.(place);
                                        setIsOpen(false);
                                    }}
                                    className="flex-1 text-left min-w-0"
                                >
                                    <div className="flex items-center gap-1 flex-wrap">
                                        <span className="shrink-0">{place.categoryIcon || '📍'}</span>
                                        <span className="font-bold text-slate-800 dark:text-slate-100 truncate">
                                            {place.name}
                                        </span>
                                        {place.source === 'google' && (
                                            <span className="text-[9px] font-bold px-1 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 shrink-0">
                                                Google
                                            </span>
                                        )}
                                        {place.categoryLabel && (
                                            <span className="text-[9px] font-bold px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 shrink-0">
                                                {place.categoryLabel}
                                            </span>
                                        )}
                                        {typeof place.distanceKm === 'number' && (
                                            <span className="inline-flex items-center gap-0.5 text-[9px] font-semibold text-indigo-600 dark:text-indigo-400 shrink-0">
                                                <Navigation className="w-2.5 h-2.5" />
                                                {place.distanceKm}km
                                            </span>
                                        )}
                                    </div>
                                    <div className="text-[10px] text-slate-400 truncate mt-0.5">
                                        {place.cleanAddress || place.address}
                                    </div>
                                </button>
                                {onActionPlace && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            onActionPlace(place);
                                            setIsOpen(false);
                                        }}
                                        className="px-2 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-bold flex items-center gap-0.5 shrink-0"
                                    >
                                        <Plus className="w-3 h-3" />
                                        <span>{actionLabel || t('collections.mapSaveSpot')}</span>
                                    </button>
                                )}
                            </div>
                        ))
                    )}
                    {googleProxyEnabled && query.trim().length >= 2 && (
                        <div className="p-2 bg-slate-50/90 dark:bg-slate-800/70">
                            <button
                                type="button"
                                disabled={isGoogleSearching}
                                onClick={handleGoogleSearch}
                                className="w-full py-1.5 px-2.5 rounded-lg bg-white dark:bg-slate-900 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 text-[11px] font-bold text-indigo-700 dark:text-indigo-300 flex items-center justify-center gap-1.5 transition disabled:opacity-50"
                            >
                                {isGoogleSearching ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3 text-amber-500" />}
                                <span>{isGoogleSearching ? t('mapsProxy.googleSearching') : t('mapsProxy.googleSearchBtn')}</span>
                            </button>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
