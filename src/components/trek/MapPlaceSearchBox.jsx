/**
 * MapPlaceSearchBox.jsx
 * 共用免 Key 真實地點搜尋浮動元件（串接 OSM Nominatim searchPlaces）
 * 支援：輸入 2 字自動防抖搜尋 + Enter 即時搜尋 + 點擊飛行定位 + 可選快捷按鈕（如「+ 加入行程」或「+ 收藏」）
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Search, Loader2, X, Plus } from 'lucide-react';
import { searchPlaces } from '../../services/places/placeSearchService';
import { useI18n } from '../../i18n';

export default function MapPlaceSearchBox({
    onSelectPlace,
    onActionPlace = null,
    onClear = null,
    actionLabel = null,
    placeholder = null,
    className = 'w-full sm:w-72',
}) {
    const { t } = useI18n();
    const [query, setQuery] = useState('');
    const [results, setResults] = useState([]);
    const [isSearching, setIsSearching] = useState(false);
    const [isOpen, setIsOpen] = useState(false);
    const boxRef = useRef(null);

    const runSearch = useCallback(async (rawQ) => {
        const q = String(rawQ || '').trim();
        if (!q) {
            setResults([]);
            setIsOpen(false);
            return;
        }
        setIsSearching(true);
        setIsOpen(true);
        try {
            const list = await searchPlaces(q);
            setResults(Array.isArray(list) ? list : []);
        } catch {
            setResults([]);
        } finally {
            setIsSearching(false);
        }
    }, []);

    useEffect(() => {
        const q = query.trim();
        if (q.length < 2) {
            setResults([]);
            setIsOpen(false);
            return undefined;
        }
        const timer = setTimeout(() => {
            runSearch(q);
        }, 450);
        return () => clearTimeout(timer);
    }, [query, runSearch]);

    useEffect(() => {
        if (!isOpen) return undefined;
        const onPointerDown = (e) => {
            if (boxRef.current && !boxRef.current.contains(e.target)) {
                setIsOpen(false);
            }
        };
        document.addEventListener('mousedown', onPointerDown);
        return () => document.removeEventListener('mousedown', onPointerDown);
    }, [isOpen]);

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
                    className="w-full pl-8 pr-8 py-2 rounded-xl bg-white/95 backdrop-blur-md shadow-md border border-slate-200/90 text-xs font-medium text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                />
                {query && (
                    <button
                        type="button"
                        onClick={() => {
                            setQuery('');
                            setResults([]);
                            setIsOpen(false);
                            onClear?.();
                        }}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                    >
                        <X className="w-3.5 h-3.5" />
                    </button>
                )}
            </form>

            {isOpen && (
                <div className="mt-1.5 bg-white/95 backdrop-blur-xl rounded-xl shadow-xl border border-slate-200/90 max-h-64 overflow-y-auto divide-y divide-slate-100">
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
                                className="px-3 py-2 hover:bg-slate-50 flex items-start justify-between gap-2 text-xs"
                            >
                                <button
                                    type="button"
                                    onClick={() => {
                                        onSelectPlace?.(place);
                                        setIsOpen(false);
                                    }}
                                    className="flex-1 text-left min-w-0"
                                >
                                    <div className="font-bold text-slate-800 truncate">{place.name}</div>
                                    <div className="text-[10px] text-slate-400 truncate mt-0.5">{place.address}</div>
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
                </div>
            )}
        </div>
    );
}
