/**
 * EditPlaceModal.jsx
 * 修改景點資訊 Modal（v0.5.0：可捲動暗色、停留時間快選、骨牌順延、營業時間/公休日＋OSM 查詢，純 UI 元件）
 */

import React, { useState } from 'react';
import {
    Edit2,
    Calendar,
    Clock,
    Timer,
    ChevronUp,
    ChevronDown,
    Loader2,
    Search,
    Sparkles,
    Users,
    Ticket,
    MapPin,
} from 'lucide-react';
import { normalizeMembers } from '../../../utils/memberFilter';
import { parseRouteEndpoints } from '../../../services/map/transitousService';
import { useAccessibleDialog } from '../../common/AccessibleModal';
import { useI18n } from '../../../i18n';

function quickKmBetween(lat1, lng1, lat2, lng2) {
    const toRad = (d) => (d * Math.PI) / 180;
    const R = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export default function EditPlaceModal({
    editingPlace,
    onClose,
    onSubmit,
    tripDays = [],
    selectedDayIndex,
    editPlaceDayIndex,
    setEditPlaceDayIndex,
    editPlaceTime,
    setEditPlaceTime,
    editPlaceDurationMin,
    setEditPlaceDurationMin,
    editCascadeFollowing,
    setEditCascadeFollowing,
    editPlaceName,
    setEditPlaceName,
    editPlaceAddress,
    setEditPlaceAddress,
    editPlaceLat = '',
    setEditPlaceLat = null,
    editPlaceLng = '',
    setEditPlaceLng = null,
    isGeocodingEditPlace = false,
    onRegeocodePlace = null,
    isGoogleGeocodingEditPlace = false,
    onGoogleGeocodePlace = null,
    geocodeCandidates = [],
    geocodeQueryUsed = '',
    geocodeTarget = 'destination',
    onApplyGeocodeCandidate = null,
    searchBiasCenter = null,
    showOhSection,
    setShowOhSection,
    editOhIs24h,
    setEditOhIs24h,
    editOhOpen,
    setEditOhOpen,
    editOhClose,
    setEditOhClose,
    editOhClosedDays,
    setEditOhClosedDays,
    editOhRawOsm,
    isFetchingOsmOh,
    onLookupOsmHours,
    googleProxyEnabled = false,
    isFetchingGoogleEnrich = false,
    onLookupGoogleEnrich = null,
    editGoogleRating = null,
    editGoogleRatingCount = null,
    editGoogleEnrichedAt = '',
    editPlaceRating,
    setEditPlaceRating,
    editPlacePhotoUrl,
    setEditPlacePhotoUrl,
    onUploadCustomPhoto,
    availableMembers = [],
    editPlaceMembers = [],
    setEditPlaceMembers,
    availableReservations = [],
    availableMediaFiles = [],
    editLinkedReservationIds = [],
    setEditLinkedReservationIds = null,
    editLinkedMediaIds = [],
    setEditLinkedMediaIds = null,
}) {
    const { t } = useI18n();
    const [newMemberInput, setNewMemberInput] = useState('');
    const [showTicketLinkSection, setShowTicketLinkSection] = useState(false);
    const { dialogProps } = useAccessibleDialog({
        isOpen: Boolean(editingPlace),
        onClose,
    });
    if (!editingPlace) return null;

    const mergedMemberOptions = normalizeMembers([...availableMembers, ...editPlaceMembers]);
    const routeEndpoints = parseRouteEndpoints({ name: editPlaceName, address: editPlaceAddress });

    const handleToggleMember = (name) => {
        if (!setEditPlaceMembers) return;
        setEditPlaceMembers((prev) =>
            prev.includes(name) ? prev.filter((m) => m !== name) : [...prev, name]
        );
    };

    const handleAddCustomMember = () => {
        if (!setEditPlaceMembers) return;
        const parsed = normalizeMembers(newMemberInput);
        if (parsed.length === 0) return;
        setEditPlaceMembers((prev) => normalizeMembers([...prev, ...parsed]));
        setNewMemberInput('');
    };

    return (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[80] flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-contain">
            <div {...dialogProps} aria-label={t('editPlace.title', '修改景點資訊')} className="bg-white dark:bg-slate-900 border-t sm:border border-slate-200 dark:border-slate-700 rounded-t-2xl sm:rounded-2xl max-w-md w-full max-h-[90dvh] sm:max-h-[90vh] flex flex-col shadow-2xl text-slate-800 dark:text-slate-100 animate-in fade-in slide-in-from-bottom-4 sm:zoom-in-95 duration-150">
                <div className="sm:hidden w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-600 mx-auto mt-2.5 shrink-0" />
                <div className="flex items-center justify-between px-5 sm:px-6 pt-3 sm:pt-5 pb-3 border-b border-gray-100 dark:border-slate-800 shrink-0">
                    <h3 className="font-bold text-base flex items-center gap-2">
                        <Edit2 className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                        <span>{t('editPlace.title', '修改景點資訊')}</span>
                    </h3>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label={t('common.close', '關閉')}
                        className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 text-lg leading-none"
                    >
                        &times;
                    </button>
                </div>
                <form onSubmit={onSubmit} className="flex flex-col min-h-0 flex-1">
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

                        {/* v0.5.0 功能 #1：預計停留時間快選 + 骨牌順延選項 */}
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

                        {setEditPlaceLat && setEditPlaceLng && (
                            <div className="border border-slate-200 dark:border-slate-700 rounded-xl p-3 space-y-2 bg-slate-50/60 dark:bg-slate-800/40">
                                <div className="flex items-center justify-between gap-2">
                                    <label className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                                        <MapPin className="w-3.5 h-3.5 text-rose-500" />
                                        <span>地圖座標</span>
                                        {editPlaceLat && editPlaceLng ? (
                                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-bold">已定位</span>
                                        ) : (
                                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-bold">缺少座標</span>
                                        )}
                                    </label>
                                    {typeof onRegeocodePlace === 'function' && (
                                        <button
                                            type="button"
                                            onClick={() => onRegeocodePlace(geocodeTarget)}
                                            disabled={isGeocodingEditPlace || isGoogleGeocodingEditPlace}
                                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-[11px] font-bold transition"
                                        >
                                            {isGeocodingEditPlace ? <Loader2 className="w-3 h-3 animate-spin" /> : <Search className="w-3 h-3" />}
                                            <span>{isGeocodingEditPlace ? '定位中...' : '自動定位搜尋'}</span>
                                        </button>
                                    )}
                                </div>
                                {routeEndpoints && typeof onRegeocodePlace === 'function' && (
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        <button
                                            type="button"
                                            onClick={() => onRegeocodePlace('destination')}
                                            disabled={isGeocodingEditPlace || isGoogleGeocodingEditPlace}
                                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold border transition ${
                                                geocodeTarget === 'destination'
                                                    ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-200 border-indigo-300 dark:border-indigo-700'
                                                    : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-indigo-300'
                                            }`}
                                        >
                                            {t('editPlace.geocodeTargetDest', { name: routeEndpoints.destination })}
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => onRegeocodePlace('origin')}
                                            disabled={isGeocodingEditPlace || isGoogleGeocodingEditPlace}
                                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold border transition ${
                                                geocodeTarget === 'origin'
                                                    ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-200 border-indigo-300 dark:border-indigo-700'
                                                    : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-indigo-300'
                                            }`}
                                        >
                                            {t('editPlace.geocodeTargetOrigin', { name: routeEndpoints.origin })}
                                        </button>
                                    </div>
                                )}
                                <div className="grid grid-cols-2 gap-2">
                                    <div>
                                        <label className="block text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-0.5">緯度 (Lat)</label>
                                        <input
                                            type="text"
                                            inputMode="decimal"
                                            placeholder="例：35.6762"
                                            value={editPlaceLat}
                                            onChange={(e) => setEditPlaceLat(e.target.value)}
                                            className="w-full border border-gray-300 dark:border-slate-700 rounded-lg px-2 py-1 text-xs font-mono bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-0.5">經度 (Lng)</label>
                                        <input
                                            type="text"
                                            inputMode="decimal"
                                            placeholder="例：139.6503"
                                            value={editPlaceLng}
                                            onChange={(e) => setEditPlaceLng(e.target.value)}
                                            className="w-full border border-gray-300 dark:border-slate-700 rounded-lg px-2 py-1 text-xs font-mono bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                                        />
                                    </div>
                                </div>
                                {Array.isArray(geocodeCandidates) && geocodeCandidates.length > 0 && typeof onApplyGeocodeCandidate === 'function' && (
                                    <div className="pt-1.5 border-t border-slate-200/80 dark:border-slate-700/80 space-y-1.5">
                                        <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400 truncate">
                                            {t('editPlace.geocodeCandidatesHint', { query: geocodeQueryUsed })}
                                        </div>
                                        <div className="space-y-1 max-h-44 overflow-y-auto">
                                            {geocodeCandidates.map((cand, cIdx) => {
                                                const distKm = searchBiasCenter && Number.isFinite(Number(cand.lat)) && Number.isFinite(Number(cand.lng))
                                                    ? quickKmBetween(searchBiasCenter.lat, searchBiasCenter.lng, Number(cand.lat), Number(cand.lng))
                                                    : null;
                                                return (
                                                    <button
                                                        key={cand.id || `${cand.lat}_${cand.lng}_${cIdx}`}
                                                        type="button"
                                                        onClick={() => onApplyGeocodeCandidate(cand)}
                                                        className="w-full text-left px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 border border-slate-200 dark:border-slate-700 hover:border-indigo-300 dark:hover:border-indigo-700 transition space-y-0.5"
                                                    >
                                                        <div className="flex items-center justify-between gap-1.5">
                                                            <span className="text-[11px] font-bold text-slate-800 dark:text-slate-100 truncate">
                                                                {cand.categoryIcon || '📍'} {cand.name}
                                                            </span>
                                                            <span className={`text-[9px] font-bold px-1.5 py-0.2 rounded shrink-0 ${
                                                                cand.source === 'google'
                                                                    ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-800'
                                                                    : 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                                                            }`}>
                                                                {cand.source === 'google' ? 'Google' : 'OSM'}
                                                            </span>
                                                        </div>
                                                        {(cand.cleanAddress || cand.address) && (
                                                            <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                                                                {cand.cleanAddress || cand.address}
                                                            </div>
                                                        )}
                                                        <div className="text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500 flex items-center justify-between">
                                                            <span>{Number(cand.lat).toFixed(4)}, {Number(cand.lng).toFixed(4)}</span>
                                                            {distKm !== null && Number.isFinite(distKm) && (
                                                                <span>{distKm < 1 ? `${Math.round(distKm * 1000)} m` : `${distKm.toFixed(1)} km`}</span>
                                                            )}
                                                        </div>
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </div>
                                )}
                                {googleProxyEnabled && typeof onGoogleGeocodePlace === 'function' && (
                                    <div className="flex justify-end pt-0.5">
                                        <button
                                            type="button"
                                            onClick={() => onGoogleGeocodePlace(geocodeTarget)}
                                            disabled={isGeocodingEditPlace || isGoogleGeocodingEditPlace}
                                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 hover:bg-sky-50 dark:hover:bg-sky-950/50 border border-sky-200 dark:border-sky-800 text-sky-700 dark:text-sky-300 text-[10px] font-bold disabled:opacity-50 transition"
                                        >
                                            {isGoogleGeocodingEditPlace ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                                            <span>{t('editPlace.googleGeocodeBtn')}</span>
                                        </button>
                                    </div>
                                )}
                            </div>
                        )}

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
                                        <div className="flex items-center gap-1.5 flex-wrap justify-end">
                                            <button
                                                type="button"
                                                onClick={onLookupOsmHours}
                                                disabled={isFetchingOsmOh}
                                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-sky-50 dark:bg-sky-950/60 hover:bg-sky-100 border border-sky-200 dark:border-sky-800 text-[11px] font-bold text-sky-700 dark:text-sky-300 disabled:opacity-50"
                                            >
                                                {isFetchingOsmOh ? <Loader2 className="w-3 h-3 animate-spin" /> : <Search className="w-3 h-3" />}
                                                <span>自動查 OSM</span>
                                            </button>
                                            {googleProxyEnabled && typeof onLookupGoogleEnrich === 'function' && (
                                                <button
                                                    type="button"
                                                    onClick={onLookupGoogleEnrich}
                                                    disabled={isFetchingGoogleEnrich}
                                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 border border-indigo-200 dark:border-indigo-800 text-[11px] font-bold text-indigo-700 dark:text-indigo-300 disabled:opacity-50"
                                                    title={editGoogleEnrichedAt ? `上次更新：${String(editGoogleEnrichedAt).slice(0, 10)}（點擊重新查詢）` : '按需呼叫 Google Places 補齊營業時間與評分'}
                                                >
                                                    {isFetchingGoogleEnrich ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3 text-amber-500" />}
                                                    <span>{isFetchingGoogleEnrich ? '查詢中...' : 'Google 補營業/評價'}</span>
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                    {Number.isFinite(Number(editGoogleRating)) && Number(editGoogleRating) > 0 && (
                                        <div className="text-[11px] font-semibold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-lg px-2.5 py-1 flex items-center justify-between gap-2">
                                            <span>
                                                Google 評分：★ {Number(editGoogleRating).toFixed(1)}
                                                {Number(editGoogleRatingCount) > 0 ? ` (${Number(editGoogleRatingCount).toLocaleString()} 則評價)` : ''}
                                            </span>
                                            {editGoogleEnrichedAt && (
                                                <span className="text-[10px] opacity-75 font-mono">
                                                    {String(editGoogleEnrichedAt).slice(0, 10)}
                                                </span>
                                            )}
                                        </div>
                                    )}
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

                        {/* 同行成員標籤（未勾選＝全體共同行程） */}
                        {setEditPlaceMembers && (
                            <div className="border border-slate-200 dark:border-slate-700 rounded-xl p-3 space-y-2 bg-slate-50/60 dark:bg-slate-800/40">
                                <div className="flex items-center justify-between gap-2">
                                    <label className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                                        <Users className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                                        <span>同行成員標籤</span>
                                    </label>
                                    <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                                        {editPlaceMembers.length === 0 ? '未勾選＝全體共同行程' : `已指派 ${editPlaceMembers.length} 人`}
                                    </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <button
                                        type="button"
                                        onClick={() => setEditPlaceMembers([])}
                                        className={`px-2.5 py-1 rounded-full text-[11px] font-bold border transition ${
                                            editPlaceMembers.length === 0
                                                ? 'bg-indigo-600 text-white border-indigo-600'
                                                : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-indigo-400'
                                        }`}
                                    >
                                        全體
                                    </button>
                                    {mergedMemberOptions.map((member) => {
                                        const selected = editPlaceMembers.includes(member);
                                        return (
                                            <button
                                                key={member}
                                                type="button"
                                                onClick={() => handleToggleMember(member)}
                                                className={`px-2.5 py-1 rounded-full text-[11px] font-bold border transition ${
                                                    selected
                                                        ? 'bg-violet-600 text-white border-violet-600 shadow-xs'
                                                        : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-violet-400'
                                                }`}
                                            >
                                                {member}
                                            </button>
                                        );
                                    })}
                                </div>
                                <div className="flex items-center gap-1.5">
                                    <input
                                        type="text"
                                        value={newMemberInput}
                                        onChange={(e) => setNewMemberInput(e.target.value)}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter') {
                                                e.preventDefault();
                                                handleAddCustomMember();
                                            }
                                        }}
                                        placeholder="快速新增成員（例：小明、小美）"
                                        className="flex-1 border border-gray-300 dark:border-slate-700 rounded-lg px-2.5 py-1 text-xs bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                                    />
                                    <button
                                        type="button"
                                        onClick={handleAddCustomMember}
                                        disabled={!newMemberInput.trim()}
                                        className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-[11px] font-bold shrink-0"
                                    >
                                        + 加入
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* ⭐2：景點 ↔ 預訂憑證與票券附件關聯 */}
                        {(availableReservations.length > 0 || availableMediaFiles.length > 0) && (setEditLinkedReservationIds || setEditLinkedMediaIds) && (
                            <div className="border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden">
                                <button
                                    type="button"
                                    onClick={() => setShowTicketLinkSection((v) => !v)}
                                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800/70 flex items-center justify-between text-xs font-bold text-slate-700 dark:text-slate-200"
                                >
                                    <span className="flex items-center gap-1.5">
                                        <Ticket className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                        <span>關聯預訂憑證與票券附件</span>
                                        {(editLinkedReservationIds.length + editLinkedMediaIds.length) > 0 && (
                                            <span className="px-1.5 py-0.2 rounded-full bg-emerald-100 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-200 text-[10px]">
                                                {editLinkedReservationIds.length + editLinkedMediaIds.length}
                                            </span>
                                        )}
                                    </span>
                                    {showTicketLinkSection ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                                </button>
                                {showTicketLinkSection && (
                                    <div className="p-3 space-y-2.5 bg-white dark:bg-slate-900 max-h-48 overflow-y-auto">
                                        {availableReservations.length > 0 && setEditLinkedReservationIds && (
                                            <div className="space-y-1">
                                                <div className="text-[10px] font-bold text-slate-400 uppercase">預訂項目</div>
                                                {availableReservations.slice(0, 15).map((r) => {
                                                    const idStr = String(r.id);
                                                    const checked = editLinkedReservationIds.includes(idStr);
                                                    return (
                                                        <label key={idStr} className="flex items-center gap-2 text-xs cursor-pointer py-0.5">
                                                            <input
                                                                type="checkbox"
                                                                checked={checked}
                                                                onChange={() => setEditLinkedReservationIds((prev) =>
                                                                    prev.includes(idStr) ? prev.filter((x) => x !== idStr) : [...prev, idStr]
                                                                )}
                                                                className="rounded border-slate-300 text-indigo-600"
                                                            />
                                                            <span className="truncate font-semibold">{r.title || r.name || r.hotelName || r.airline || idStr}</span>
                                                            {(r.confirmationCode || r.confirmationNo) && (
                                                                <span className="font-mono text-[10px] text-slate-400 shrink-0">
                                                                    #{r.confirmationCode || r.confirmationNo}
                                                                </span>
                                                            )}
                                                        </label>
                                                    );
                                                })}
                                            </div>
                                        )}
                                        {availableMediaFiles.length > 0 && setEditLinkedMediaIds && (
                                            <div className="space-y-1 pt-1 border-t border-slate-100 dark:border-slate-800">
                                                <div className="text-[10px] font-bold text-slate-400 uppercase">票券圖片 / PDF 附件</div>
                                                {availableMediaFiles.slice(0, 15).map((m) => {
                                                    const idStr = String(m.r2MediaId || m.id);
                                                    const checked = editLinkedMediaIds.includes(idStr);
                                                    return (
                                                        <label key={idStr} className="flex items-center gap-2 text-xs cursor-pointer py-0.5">
                                                            <input
                                                                type="checkbox"
                                                                checked={checked}
                                                                onChange={() => setEditLinkedMediaIds((prev) =>
                                                                    prev.includes(idStr) ? prev.filter((x) => x !== idStr) : [...prev, idStr]
                                                                )}
                                                                className="rounded border-slate-300 text-emerald-600"
                                                            />
                                                            <span className="truncate">{m.fileName || m.filename || idStr}</span>
                                                        </label>
                                                    );
                                                })}
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        )}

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
                                    <input type="file" accept="image/*" className="hidden" onChange={onUploadCustomPhoto} />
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
                    <div className="flex justify-end gap-2 px-5 sm:px-6 py-3.5 pb-safe border-t border-gray-100 dark:border-slate-800 shrink-0 bg-white dark:bg-slate-900">
                        <button
                            type="button"
                            onClick={onClose}
                            className="min-h-[44px] sm:min-h-0 px-4 py-2 text-xs font-bold text-slate-500 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition"
                        >
                            取消
                        </button>
                        <button
                            type="submit"
                            className="min-h-[44px] sm:min-h-0 px-5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-xl shadow-sm transition"
                        >
                            儲存修改
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
