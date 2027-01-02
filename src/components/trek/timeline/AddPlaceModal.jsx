/**
 * AddPlaceModal.jsx
 * 新增景點搜尋 Modal（Photon + OSM Nominatim 雙源搜尋 / 口袋景點庫 / 手動自訂 / 深色模式 / 連續加入）
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
    MapPin,
    Calendar,
    Search,
    Loader2,
    X,
    Check,
    Bookmark,
    PenLine,
    Clock,
    WifiOff,
    History,
    Navigation,
    Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';
import { isEffectivelyOffline } from '../../../services/sync/offlineModeService';
import {
    checkGoogleMapsProxyAvailable,
    searchPlacesWithGoogle,
} from '../../../services/map/googleMapsProxyService';

import { STORAGE_KEYS } from '../../../constants/storageKeys';

const RECENT_SEARCH_KEY = STORAGE_KEYS.RECENT_PLACE_SEARCHES;
const MAX_RECENT_SEARCHES = 6;

function loadRecentSearches() {
    try {
        const raw = window.localStorage.getItem(RECENT_SEARCH_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed.filter((s) => typeof s === 'string').slice(0, MAX_RECENT_SEARCHES) : [];
    } catch {
        return [];
    }
}

function saveRecentSearch(term) {
    const q = String(term || '').trim();
    if (!q || q.length < 2 || /^https?:\/\//i.test(q)) return loadRecentSearches();
    try {
        const prev = loadRecentSearches().filter((s) => s !== q);
        const next = [q, ...prev].slice(0, MAX_RECENT_SEARCHES);
        window.localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(next));
        return next;
    } catch {
        return [];
    }
}

export default function AddPlaceModal({
    isOpen,
    onClose,
    tripDays = [],
    targetDayIndex,
    onTargetDayChange,
    searchQuery,
    onSearchQueryChange,
    isSearching,
    searchResults = [],
    onSearchSubmit,
    onAutoSearch = null,
    onSelectResult,
    collections = [],
    onAddManualPlace = null,
    biasLat = null,
    biasLng = null,
}) {
    const [activeTab, setActiveTab] = useState('search'); // 'search' | 'collections' | 'manual'
    const [addedKeys, setAddedKeys] = useState(() => new Set());
    const [highlightIdx, setHighlightIdx] = useState(-1);
    const [hasSearched, setHasSearched] = useState(false);
    const [recentSearches, setRecentSearches] = useState([]);
    const [collectionFilter, setCollectionFilter] = useState('');
    const [googleProxyReady, setGoogleProxyReady] = useState(false);
    const [isGoogleSearching, setIsGoogleSearching] = useState(false);
    const [googleResults, setGoogleResults] = useState([]);

    // 手動自訂表單
    const [manualName, setManualName] = useState('');
    const [manualTime, setManualTime] = useState('');
    const [manualAddress, setManualAddress] = useState('');
    const [manualNotes, setManualNotes] = useState('');

    const inputRef = useRef(null);
    const offline = isEffectivelyOffline();

    // 開啟時重設局部狀態並載入最近搜尋與 Google 代理可用狀態
    useEffect(() => {
        if (!isOpen) return undefined;
        setAddedKeys(new Set());
        setHighlightIdx(-1);
        setHasSearched(false);
        setRecentSearches(loadRecentSearches());
        setCollectionFilter('');
        setGoogleResults([]);
        let cancelled = false;
        checkGoogleMapsProxyAvailable()
            .then((ok) => {
                if (!cancelled) setGoogleProxyReady(Boolean(ok));
            })
            .catch(() => {
                if (!cancelled) setGoogleProxyReady(false);
            });
        return () => {
            cancelled = true;
        };
    }, [isOpen]);

    const [isManualSubmitting, setIsManualSubmitting] = useState(false);
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;

    // 全域 Esc 關閉
    useEffect(() => {
        if (!isOpen) return undefined;
        const onKeyDown = (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                onCloseRef.current?.();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [isOpen]);

    // 350ms 自動防抖搜尋（輸入 >= 2 字觸發）
    useEffect(() => {
        if (!isOpen || activeTab !== 'search' || !onAutoSearch) return undefined;
        const q = String(searchQuery || '').trim();
        if (q.length < 2) {
            setHasSearched(false);
            return undefined;
        }
        const timer = setTimeout(() => {
            setHasSearched(true);
            onAutoSearch(q);
        }, 350);
        return () => clearTimeout(timer);
    }, [isOpen, activeTab, searchQuery, onAutoSearch]);

    // 結果更新時重設鍵盤高亮索引；關鍵字變動時清除前次 Google 搜尋結果
    useEffect(() => {
        setHighlightIdx(-1);
    }, [searchResults, googleResults]);

    useEffect(() => {
        setGoogleResults([]);
    }, [searchQuery]);

    const handleGoogleSearch = async () => {
        const q = String(searchQuery || '').trim();
        if (q.length < 2 || isGoogleSearching) return;
        setIsGoogleSearching(true);
        setHasSearched(true);
        try {
            const { places, quota } = await searchPlacesWithGoogle({
                query: q,
                biasLat,
                biasLng,
            });
            setGoogleResults(places);
            setRecentSearches(saveRecentSearch(q));
            if (places.length === 0) {
                toast.info(`Google 精準搜尋未找到「${q}」的結果`);
            } else {
                const quotaNote = quota ? `（本月 ${quota.monthUsed}/${quota.monthLimit}）` : '';
                toast.success(`Google 精準搜尋找到 ${places.length} 筆結果${quotaNote}`);
            }
        } catch (err) {
            toast.error(err?.message || 'Google 精準搜尋失敗');
        } finally {
            setIsGoogleSearching(false);
        }
    };

    const displayedResults = googleResults.length > 0 ? googleResults : searchResults;

    const filteredCollections = useMemo(() => {
        const q = collectionFilter.trim().toLowerCase();
        if (!q) return collections;
        return collections.filter((c) =>
            [c.name, c.address, c.city, c.category, c.notes]
                .filter(Boolean)
                .some((v) => String(v).toLowerCase().includes(q))
        );
    }, [collections, collectionFilter]);

    if (!isOpen) return null;

    const getItemKey = (id) => `${targetDayIndex}:${id}`;

    const handlePickPlace = async (item) => {
        if (!item) return;
        const key = getItemKey(item.id || item.name);
        if (addedKeys.has(key)) return;
        setAddedKeys((prev) => new Set(prev).add(key));
        if (searchQuery?.trim()) {
            setRecentSearches(saveRecentSearch(searchQuery));
        }
        try {
            await onSelectResult?.(item);
        } catch {
            setAddedKeys((prev) => {
                const next = new Set(prev);
                next.delete(key);
                return next;
            });
        }
    };

    const handleFormSubmit = (e) => {
        e.preventDefault();
        const q = String(searchQuery || '').trim();
        if (!q) return;
        setHasSearched(true);
        setRecentSearches(saveRecentSearch(q));
        if (highlightIdx >= 0 && displayedResults[highlightIdx]) {
            handlePickPlace(displayedResults[highlightIdx]);
            return;
        }
        onSearchSubmit?.(e);
    };

    const handleSearchKeyDown = (e) => {
        if (displayedResults.length === 0) return;
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            setHighlightIdx((prev) => (prev + 1) % displayedResults.length);
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setHighlightIdx((prev) => (prev <= 0 ? displayedResults.length - 1 : prev - 1));
        }
    };

    const handleManualSubmit = async (e) => {
        e.preventDefault();
        if (isManualSubmitting) return;
        const cleanName = manualName.trim();
        if (!cleanName) return;
        setIsManualSubmitting(true);
        try {
            await onAddManualPlace?.({
                name: cleanName,
                startTime: manualTime.trim() || null,
                address: manualAddress.trim() || '',
                notes: manualNotes.trim() || '',
            });
            setManualName('');
            setManualTime('');
            setManualAddress('');
        } finally {
            setIsManualSubmitting(false);
        }
        setManualNotes('');
    };

    const addedCount = addedKeys.size;

    return (
        <div
            className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[80] flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-contain"
            onClick={(e) => {
                if (e.target === e.currentTarget) onClose?.();
            }}
        >
            <div className="bg-white dark:bg-slate-900 border-t sm:border border-slate-200 dark:border-slate-700/80 rounded-t-2xl sm:rounded-2xl max-w-lg w-full p-4 sm:p-6 pb-safe shadow-2xl text-slate-800 dark:text-slate-100 animate-in fade-in slide-in-from-bottom-4 sm:zoom-in-95 duration-150 flex flex-col max-h-[90dvh] sm:max-h-[88vh]">
                <div className="sm:hidden w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-600 mx-auto mb-2 shrink-0" />
                {/* 標題列 */}
                <div className="flex items-center justify-between mb-3">
                    <h3 className="font-black text-base flex items-center gap-2 text-slate-900 dark:text-white">
                        <MapPin className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                        <span>加入景點</span>
                        {addedCount > 0 && (
                            <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                                已加入 {addedCount} 站
                            </span>
                        )}
                    </h3>
                    <button
                        type="button"
                        aria-label="關閉視窗"
                        onClick={onClose}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                    >
                        <X className="w-4 h-4" />
                    </button>
                </div>

                {/* 目標日程選擇 */}
                {tripDays.length > 0 && (
                    <div className="flex items-center gap-2 mb-3 bg-indigo-50/70 dark:bg-indigo-950/40 p-2.5 rounded-xl border border-indigo-100 dark:border-indigo-900/60 text-xs">
                        <Calendar className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                        <span className="font-bold text-slate-700 dark:text-slate-200 shrink-0">
                            加入至日程：
                        </span>
                        <select
                            aria-label="加入至日程"
                            value={targetDayIndex}
                            onChange={(e) => onTargetDayChange(Number(e.target.value))}
                            className="flex-1 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1 text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
                        >
                            {tripDays.map((d, dIdx) => (
                                <option key={d.date} value={dIdx}>
                                    Day {d.dayIndex} ({d.date})
                                </option>
                            ))}
                        </select>
                    </div>
                )}

                {/* 三大入口分頁 */}
                <div className="grid grid-cols-3 gap-1 p-1 mb-3 bg-slate-100 dark:bg-slate-800 rounded-xl text-xs font-bold">
                    <button
                        type="button"
                        onClick={() => setActiveTab('search')}
                        className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg transition ${
                            activeTab === 'search'
                                ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-300 shadow-xs'
                                : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                        }`}
                    >
                        <Search className="w-3.5 h-3.5" />
                        <span>搜尋地點</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setActiveTab('collections')}
                        className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg transition ${
                            activeTab === 'collections'
                                ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-300 shadow-xs'
                                : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                        }`}
                    >
                        <Bookmark className="w-3.5 h-3.5" />
                        <span>口袋庫</span>
                        {collections.length > 0 && (
                            <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-indigo-100 dark:bg-indigo-900/70 text-indigo-700 dark:text-indigo-300">
                                {collections.length}
                            </span>
                        )}
                    </button>
                    <button
                        type="button"
                        onClick={() => setActiveTab('manual')}
                        className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg transition ${
                            activeTab === 'manual'
                                ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-300 shadow-xs'
                                : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                        }`}
                    >
                        <PenLine className="w-3.5 h-3.5" />
                        <span>手動自訂</span>
                    </button>
                </div>

                {/* 分頁 1：雙引擎智慧搜尋 */}
                {activeTab === 'search' && (
                    <div className="flex flex-col min-h-0 flex-1">
                        {offline && (
                            <div className="mb-3 px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
                                <WifiOff className="w-4 h-4 shrink-0" />
                                <span>目前為離線狀態，可切換「口袋庫」或「手動自訂」直接加入景點。</span>
                            </div>
                        )}

                        <form onSubmit={handleFormSubmit} className="flex gap-2 mb-3">
                            <div className="relative flex-1">
                                <input
                                    ref={inputRef}
                                    type="text"
                                    placeholder="輸入地名、車站、座標或貼上 Google Maps 連結..."
                                    value={searchQuery}
                                    onChange={(e) => onSearchQueryChange(e.target.value)}
                                    onKeyDown={handleSearchKeyDown}
                                    className="w-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white placeholder:text-slate-400 rounded-xl pl-3 pr-8 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
                                    autoFocus
                                />
                                {searchQuery && (
                                    <button
                                        type="button"
                                        aria-label="清除輸入"
                                        onClick={() => {
                                            onSearchQueryChange('');
                                            setHasSearched(false);
                                            inputRef.current?.focus();
                                        }}
                                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                                    >
                                        <X className="w-3.5 h-3.5" />
                                    </button>
                                )}
                            </div>
                            <button
                                type="submit"
                                disabled={isSearching}
                                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white rounded-xl text-sm font-bold transition flex items-center gap-1.5 shrink-0"
                            >
                                {isSearching ? (
                                    <Loader2 className="w-4 h-4 animate-spin" />
                                ) : (
                                    <Search className="w-4 h-4" />
                                )}
                                <span>搜尋</span>
                            </button>
                        </form>

                        {/* 最近搜尋快選晶片 */}
                        {!searchQuery?.trim() && recentSearches.length > 0 && (
                            <div className="mb-3 flex flex-wrap items-center gap-1.5">
                                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                                    <History className="w-3 h-3" /> 最近：
                                </span>
                                {recentSearches.map((term) => (
                                    <button
                                        key={term}
                                        type="button"
                                        onClick={() => {
                                            onSearchQueryChange(term);
                                            setHasSearched(true);
                                            onAutoSearch?.(term);
                                        }}
                                        className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 text-slate-600 dark:text-slate-300 hover:text-indigo-700 dark:hover:text-indigo-300 border border-slate-200/80 dark:border-slate-700 transition"
                                    >
                                        {term}
                                    </button>
                                ))}
                            </div>
                        )}

                        <div className="flex-1 overflow-y-auto space-y-2 pr-0.5 min-h-[180px] max-h-72">
                            {isSearching && searchResults.length === 0 && (
                                <div className="py-10 flex flex-col items-center justify-center gap-2 text-xs text-slate-400">
                                    <Loader2 className="w-5 h-5 animate-spin text-indigo-500" />
                                    <span>正在跨語搜尋 Photon & OpenStreetMap 地標...</span>
                                </div>
                            )}

                            {!isSearching && searchResults.length === 0 && !hasSearched && (
                                <div className="text-xs text-slate-400 dark:text-slate-500 text-center py-8 space-y-1.5">
                                    <p>輸入景點、車站或餐廳名稱（例：東京車站、淺草寺、台北車站）</p>
                                    <p className="text-[11px] opacity-80">
                                        亦支援直接貼上經緯度（35.6812, 139.7671）或 Google Maps 網址
                                    </p>
                                </div>
                            )}

                            {!isSearching && !isGoogleSearching && displayedResults.length === 0 && hasSearched && (
                                <div className="text-center py-7 space-y-2.5 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-dashed border-slate-200 dark:border-slate-700 px-4">
                                    <p className="text-xs font-bold text-slate-600 dark:text-slate-300">
                                        找不到「{searchQuery}」的精準地標
                                    </p>
                                    <p className="text-[11px] text-slate-400">
                                        若是新開幕店家或小巷餐廳，可嘗試按需 Google 精準搜尋或手動自訂名稱
                                    </p>
                                    <div className="flex flex-wrap items-center justify-center gap-2">
                                        {googleProxyReady && !offline && String(searchQuery || '').trim().length >= 2 && (
                                            <button
                                                type="button"
                                                onClick={handleGoogleSearch}
                                                disabled={isGoogleSearching}
                                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/50 hover:bg-amber-100 dark:hover:bg-amber-900/60 text-amber-700 dark:text-amber-200 border border-amber-200 dark:border-amber-800 text-xs font-bold transition"
                                            >
                                                <Sparkles className="w-3.5 h-3.5" />
                                                <span>用 Google 精準搜尋（按需）</span>
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setManualName(searchQuery.trim());
                                                setActiveTab('manual');
                                            }}
                                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition"
                                        >
                                            <PenLine className="w-3.5 h-3.5" />
                                            以「{searchQuery.trim()}」手動建立
                                        </button>
                                    </div>
                                </div>
                            )}

                            {displayedResults.map((res, idx) => {
                                const isAdded = addedKeys.has(getItemKey(res.id || res.name));
                                const isHighlighted = idx === highlightIdx;
                                const isGoogleItem = Boolean(res.googlePlaceId || res.source === 'google_places');
                                return (
                                    <div
                                        key={res.id || res.googlePlaceId || `${res.name}-${idx}`}
                                        onClick={() => handlePickPlace(res)}
                                        className={`p-3 rounded-xl border cursor-pointer transition flex items-center justify-between gap-3 ${
                                            isAdded
                                                ? 'border-emerald-300 dark:border-emerald-700 bg-emerald-50/50 dark:bg-emerald-950/30'
                                                : isHighlighted
                                                  ? 'border-indigo-500 bg-indigo-50/60 dark:bg-indigo-950/50'
                                                  : 'border-slate-200 dark:border-slate-700/80 hover:border-indigo-400 dark:hover:border-indigo-500 hover:bg-indigo-50/30 dark:hover:bg-slate-800/80'
                                        }`}
                                    >
                                        <div className="min-w-0 flex-1">
                                            <div className="flex items-center gap-1.5 flex-wrap">
                                                <span className="text-sm shrink-0">
                                                    {res.categoryIcon || '📍'}
                                                </span>
                                                <span className="font-bold text-sm text-slate-900 dark:text-white truncate">
                                                    {res.name}
                                                </span>
                                                {isGoogleItem && (
                                                    <span className="text-[10px] font-extrabold px-1.5 py-0.5 rounded-md bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-700 shrink-0">
                                                        Google
                                                    </span>
                                                )}
                                                {res.categoryLabel && (
                                                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200/80 dark:border-slate-700 shrink-0">
                                                        {res.categoryLabel}
                                                    </span>
                                                )}
                                                {typeof res.distanceKm === 'number' && (
                                                    <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 shrink-0">
                                                        <Navigation className="w-2.5 h-2.5" />
                                                        {res.distanceKm} km
                                                    </span>
                                                )}
                                            </div>
                                            <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                                {res.cleanAddress || res.address}
                                            </div>
                                        </div>

                                        <button
                                            type="button"
                                            disabled={isAdded}
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                handlePickPlace(res);
                                            }}
                                            className={`px-3 py-1.5 text-xs font-bold rounded-lg shrink-0 inline-flex items-center gap-1 transition ${
                                                isAdded
                                                    ? 'bg-emerald-600 text-white cursor-default'
                                                    : 'bg-indigo-600 hover:bg-indigo-500 text-white'
                                            }`}
                                        >
                                            {isAdded ? (
                                                <>
                                                    <Check className="w-3.5 h-3.5" />
                                                    <span>已加入</span>
                                                </>
                                            ) : (
                                                <span>加入</span>
                                            )}
                                        </button>
                                    </div>
                                );
                            })}

                            {/* 結果底部按需 Google 精準搜尋觸發列 */}
                            {googleProxyReady && !offline && displayedResults.length > 0 && googleResults.length === 0 && String(searchQuery || '').trim().length >= 2 && (
                                <div className="pt-1.5">
                                    <button
                                        type="button"
                                        onClick={handleGoogleSearch}
                                        disabled={isGoogleSearching}
                                        className="w-full py-2 px-3 rounded-xl border border-dashed border-amber-300 dark:border-amber-700 bg-amber-50/70 dark:bg-amber-950/30 hover:bg-amber-100/80 dark:hover:bg-amber-900/40 text-amber-800 dark:text-amber-200 text-xs font-bold inline-flex items-center justify-center gap-1.5 transition disabled:opacity-60"
                                    >
                                        {isGoogleSearching ? (
                                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                        ) : (
                                            <Sparkles className="w-3.5 h-3.5" />
                                        )}
                                        <span>{isGoogleSearching ? 'Google 精準搜尋中...' : '找不到想要的？用 Google 精準搜尋（按需）'}</span>
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {/* 分頁 2：從口袋景點庫挑選 */}
                {activeTab === 'collections' && (
                    <div className="flex flex-col min-h-0 flex-1">
                        <input
                            type="text"
                            value={collectionFilter}
                            onChange={(e) => setCollectionFilter(e.target.value)}
                            placeholder="篩選口袋景點庫（名稱、城市、分類）..."
                            className="w-full mb-3 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white placeholder:text-slate-400 rounded-xl px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
                        />
                        <div className="flex-1 overflow-y-auto space-y-2 min-h-[180px] max-h-72">
                            {filteredCollections.length === 0 ? (
                                <p className="text-xs text-slate-400 text-center py-10">
                                    {collections.length === 0
                                        ? '口袋景點庫目前為空，可先於地圖或 Collections 收藏想去的景點'
                                        : '找不到符合條件的口袋景點'}
                                </p>
                            ) : (
                                filteredCollections.map((item) => {
                                    const isAdded = addedKeys.has(getItemKey(item.id || item.name));
                                    return (
                                        <div
                                            key={item.id}
                                            onClick={() => handlePickPlace(item)}
                                            className={`p-3 rounded-xl border cursor-pointer transition flex items-center justify-between gap-3 ${
                                                isAdded
                                                    ? 'border-emerald-300 dark:border-emerald-700 bg-emerald-50/50 dark:bg-emerald-950/30'
                                                    : 'border-slate-200 dark:border-slate-700/80 hover:border-indigo-400 dark:hover:border-indigo-500 hover:bg-indigo-50/30 dark:hover:bg-slate-800/80'
                                            }`}
                                        >
                                            <div className="min-w-0 flex-1">
                                                <div className="font-bold text-sm text-slate-900 dark:text-white truncate">
                                                    📌 {item.name}
                                                </div>
                                                {(item.address || item.city) && (
                                                    <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                                        {item.address || item.city}
                                                    </div>
                                                )}
                                            </div>
                                            <button
                                                type="button"
                                                disabled={isAdded}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    handlePickPlace(item);
                                                }}
                                                className={`px-3 py-1.5 text-xs font-bold rounded-lg shrink-0 inline-flex items-center gap-1 transition ${
                                                    isAdded
                                                        ? 'bg-emerald-600 text-white cursor-default'
                                                        : 'bg-indigo-600 hover:bg-indigo-500 text-white'
                                                }`}
                                            >
                                                {isAdded ? (
                                                    <>
                                                        <Check className="w-3.5 h-3.5" />
                                                        <span>已加入</span>
                                                    </>
                                                ) : (
                                                    <span>加入</span>
                                                )}
                                            </button>
                                        </div>
                                    );
                                })
                            )}
                        </div>
                    </div>
                )}

                {/* 分頁 3：手動自訂景點 */}
                {activeTab === 'manual' && (
                    <form onSubmit={handleManualSubmit} className="space-y-3">
                        <div>
                            <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                                景點／餐廳名稱 *
                            </label>
                            <input
                                type="text"
                                required
                                value={manualName}
                                onChange={(e) => setManualName(e.target.value)}
                                placeholder="例如：銀座秘密拉麵小店"
                                className="w-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
                                autoFocus
                            />
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1 flex items-center gap-1">
                                    <Clock className="w-3 h-3" /> 預計時間（選填）
                                </label>
                                <input
                                    type="time"
                                    value={manualTime}
                                    onChange={(e) => setManualTime(e.target.value)}
                                    className="w-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                                    地址／位置（選填）
                                </label>
                                <input
                                    type="text"
                                    value={manualAddress}
                                    onChange={(e) => setManualAddress(e.target.value)}
                                    placeholder="例如：東京都中央區銀座..."
                                    className="w-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
                                />
                            </div>
                        </div>
                        <div>
                            <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                                備註（選填）
                            </label>
                            <input
                                type="text"
                                value={manualNotes}
                                onChange={(e) => setManualNotes(e.target.value)}
                                placeholder="預約代碼、必點招牌或注意事項..."
                                className="w-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
                            />
                        </div>
                        <button
                            type="submit"
                            className="w-full min-h-[44px] py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-bold shadow-sm transition"
                        >
                            + 手動加入至行程
                        </button>
                    </form>
                )}

                {/* 底部完成列 */}
                <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs shrink-0">
                    <span className="text-slate-400 dark:text-slate-500">
                        提示：可連續加入多站，按 Esc 隨時關閉
                    </span>
                    <button
                        type="button"
                        onClick={onClose}
                        className="min-h-[40px] sm:min-h-0 px-4 sm:px-3.5 py-2 sm:py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold transition"
                    >
                        完成
                    </button>
                </div>
            </div>
        </div>
    );
}
