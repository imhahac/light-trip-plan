/**
 * JourneyView.jsx
 * TREK 風格旅途日誌 (Journey)：大片封面 Hero Banner + ALL JOURNEYS 卡片牆 + 沉浸式撰寫工作台
 * - Gallery 模式：頂部 LATEST JOURNEY 封面橫幅 (ENTRIES / PHOTOS / PLACES + Continue writing >) + 全部旅程日誌卡片牆
 * - Studio 模式：按日期撰寫每日遊記、心情標籤、多圖上傳（支援 R2 不可變 r2Id 自動批次續簽 / Base64 離線備援）
 */

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
    BookOpen, Plus, Trash2, Image as ImageIcon, Loader2, Calendar,
    ArrowLeft, ChevronRight, Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';
import { journalRepo, placeItemRepo, expenseRepo } from '../../services/db';
import { generateAutoJournalDraft } from '../../utils/autoJournalBuilder';
import RecapPublishModal from './recap/RecapPublishModal';
import { uploadMediaToR2, signMediaBatch } from '../../services/api/ingestApiService';
import { resolveSyncAuthContext } from '../../services/auth/teamAuthService';
import { recordGlobalDeletion } from '../../services/api/globalSyncService';
import { useTrek } from '../../contexts/TrekContext';
import { getTripStatus } from '../../services/trips/tripStatusService';
import { sanitizeSafeHref } from '../../utils/imageSafety';
import { useI18n } from '../../i18n';
import { useConfirmDialog } from '../common/ConfirmDialog';

const MOODS = [
    { id: 'amazing', labelKey: 'journey.moodAmazing' },
    { id: 'happy', labelKey: 'journey.moodHappy' },
    { id: 'foodie', labelKey: 'journey.moodFoodie' },
    { id: 'tired', labelKey: 'journey.moodTired' },
    { id: 'rainy', labelKey: 'journey.moodRainy' },
];

const COVER_GRADIENTS = [
    'from-slate-900 via-emerald-900 to-teal-800',
    'from-slate-900 via-indigo-900 to-violet-800',
    'from-slate-900 via-amber-900 to-orange-800',
    'from-slate-900 via-sky-900 to-cyan-800',
];

function compressImageToDataUrl(file, maxWidth = 1024, quality = 0.78) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('讀取圖片失敗'));
        reader.onload = () => {
            const img = new Image();
            img.onerror = () => reject(new Error('無效的圖片格式'));
            img.onload = () => {
                const scale = Math.min(1, maxWidth / Math.max(img.width || 1, img.height || 1));
                const canvas = document.createElement('canvas');
                canvas.width = Math.max(1, Math.round(img.width * scale));
                canvas.height = Math.max(1, Math.round(img.height * scale));
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                resolve(canvas.toDataURL('image/jpeg', quality));
            };
            img.src = reader.result;
        };
        reader.readAsDataURL(file);
    });
}

export default function JourneyView() {
    const { trips = [], activeTrip, selectTrip, isSharedView, dataVersion = 0 } = useTrek();
    const { t } = useI18n();

    const [mode, setMode] = useState('gallery'); // gallery | studio
    const [selectedTripId, setSelectedTripId] = useState(activeTrip?.id || null);
    const [allEntries, setAllEntries] = useState([]);
    const [placeCountByTrip, setPlaceCountByTrip] = useState({});
    const [signedUrls, setSignedUrls] = useState({});
    const [showComposer, setShowComposer] = useState(false);
    const [isUploading, setIsUploading] = useState(false);
    const [isRecapModalOpen, setIsRecapModalOpen] = useState(false);
    const [allPlacesList, setAllPlacesList] = useState([]);

    const studioTrip = useMemo(
        () => trips.find((t) => t.id === selectedTripId) || activeTrip || trips[0] || null,
        [trips, selectedTripId, activeTrip]
    );

    const defaultDate = studioTrip?.startDate || new Date().toISOString().slice(0, 10);
    const { confirm: requestConfirm, ConfirmDialogElement } = useConfirmDialog();
    const [draft, setDraft] = useState({
        date: defaultDate,
        title: '',
        mood: 'amazing',
        bodyMarkdown: '',
        photos: [],
    });

    const loadAllData = useCallback(async () => {
        const [entriesList, placesList] = await Promise.all([
            journalRepo.getAll().catch(() => []),
            placeItemRepo.getAll().catch(() => []),
        ]);
        const sorted = (entriesList || []).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
        setAllEntries(sorted);

        const pCounts = {};
        (placesList || []).forEach((p) => {
            if (p?.tripId) pCounts[p.tripId] = (pCounts[p.tripId] || 0) + 1;
        });
        setPlaceCountByTrip(pCounts);
        setAllPlacesList(placesList || []);

        // 收集所有 r2Id 並透過 /api/v1/media/sign-batch 批次續簽 24h URL
        const r2Ids = [];
        sorted.forEach((e) => {
            (e.photos || []).forEach((p) => {
                if (p?.r2Id) r2Ids.push(p.r2Id);
            });
        });
        if (r2Ids.length > 0) {
            const authCtx = resolveSyncAuthContext();
            if (authCtx?.endpointUrl && authCtx?.hasAuth) {
                const res = await signMediaBatch({
                    endpointUrl: authCtx.endpointUrl,
                    apiToken: authCtx.apiToken,
                    ids: r2Ids,
                }).catch(() => null);
                if (res?.urls) {
                    const map = {};
                    Object.entries(res.urls).forEach(([id, info]) => {
                        if (info?.signedUrl) map[id] = info.signedUrl;
                    });
                    setSignedUrls(map);
                }
            }
        }
    }, []);

    useEffect(() => {
        loadAllData();
    }, [loadAllData, dataVersion]);

    useEffect(() => {
        setDraft((prev) => ({ ...prev, date: studioTrip?.startDate || new Date().toISOString().slice(0, 10) }));
    }, [studioTrip?.id, studioTrip?.startDate]);

    const resolvePhotoSrc = useCallback((photo) => {
        if (!photo) return '';
        if (photo.r2Id && signedUrls[photo.r2Id]) return signedUrls[photo.r2Id];
        return photo.dataUrl || photo.url || '';
    }, [signedUrls]);

    const journeySummaries = useMemo(() => {
        return trips.map((trip, idx) => {
            const tEntries = allEntries.filter((e) => e.tripId === trip.id);
            const photos = tEntries.flatMap((e) => e.photos || []);
            const coverPhoto = photos.length > 0 ? resolvePhotoSrc(photos[0]) : '';
            const status = getTripStatus(trip);
            return {
                trip,
                entries: tEntries,
                entryCount: tEntries.length,
                photoCount: photos.length,
                placeCount: placeCountByTrip[trip.id] || 0,
                coverPhoto,
                gradient: COVER_GRADIENTS[idx % COVER_GRADIENTS.length],
                status,
                year: String(trip.startDate || '').slice(0, 4) || new Date().getFullYear(),
            };
        });
    }, [trips, allEntries, placeCountByTrip, resolvePhotoSrc]);

    const featured = useMemo(() => {
        if (journeySummaries.length === 0) return null;
        return journeySummaries.find((j) => j.trip.id === activeTrip?.id) || journeySummaries[0];
    }, [journeySummaries, activeTrip?.id]);

    const studioEntries = useMemo(
        () => allEntries.filter((e) => e.tripId === studioTrip?.id),
        [allEntries, studioTrip?.id]
    );

    const openJourney = (tripId, openComposer = false) => {
        setSelectedTripId(tripId);
        selectTrip?.(tripId);
        setMode('studio');
        setShowComposer(openComposer);
    };

    const handlePhotoUpload = async (e) => {
        const files = Array.from(e.target.files || []).slice(0, 4);
        if (files.length === 0) return;
        setIsUploading(true);
        const authCtx = resolveSyncAuthContext();
        const uploaded = [];
        try {
            for (const file of files) {
                if (authCtx?.endpointUrl && authCtx?.hasAuth) {
                    try {
                        const r2Res = await uploadMediaToR2({
                            endpointUrl: authCtx.endpointUrl,
                            apiToken: authCtx.apiToken,
                            channel: studioTrip?.syncChannel || authCtx.cfg?.channel || 'default',
                            file,
                        });
                        if (r2Res?.id) {
                            uploaded.push({ id: `ph_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`, r2Id: r2Res.id, caption: file.name });
                            if (r2Res.signedUrl) {
                                setSignedUrls((prev) => ({ ...prev, [r2Res.id]: r2Res.signedUrl }));
                            }
                            continue;
                        }
                    } catch {
                        // 自動降級為離線 Base64
                    }
                }
                const dataUrl = await compressImageToDataUrl(file);
                uploaded.push({ id: `ph_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`, dataUrl, caption: file.name });
            }
            setDraft((prev) => ({ ...prev, photos: [...prev.photos, ...uploaded] }));
            toast.success(`已附加 ${uploaded.length} 張旅途照片`);
        } catch (err) {
            toast.error(`照片處理失敗：${err.message}`);
        } finally {
            setIsUploading(false);
            e.target.value = '';
        }
    };

    const handleSaveEntry = async (e) => {
        e.preventDefault();
        if (!studioTrip?.id) return;
        if (!draft.title.trim() && !draft.bodyMarkdown.trim()) {
            toast.error('請輸入日誌標題或心得內容');
            return;
        }
        await journalRepo.save({
            tripId: studioTrip.id,
            date: draft.date || defaultDate,
            title: draft.title.trim() || `${draft.date} 旅途札記`,
            mood: draft.mood,
            bodyMarkdown: draft.bodyMarkdown.trim(),
            photos: draft.photos,
        });
        toast.success('📔 已儲存旅途日誌！');
        setDraft({ date: defaultDate, title: '', mood: 'amazing', bodyMarkdown: '', photos: [] });
        setShowComposer(false);
        await loadAllData();
    };

    const handleDeleteEntry = async (id) => {
        const ok = await requestConfirm({
            message: '確定要刪除這篇旅途日誌嗎？',
            danger: true,
        });
        if (!ok) return;
        await journalRepo.delete(id);
        recordGlobalDeletion('journalEntries', id);
        toast.success('已刪除日誌');
        await loadAllData();
    };

    if (trips.length === 0) {
        return (
            <div className="bg-white rounded-3xl border border-dashed border-slate-200 py-20 text-center space-y-2">
                <BookOpen className="w-10 h-10 text-slate-300 mx-auto" />
                <p className="text-sm font-bold text-slate-500">{t('journey.noTrips')}</p>
            </div>
        );
    }

    // ── MODE 1: TREK GALLERY (Hero Banner + All Journeys Cards) ───────────────
    if (mode === 'gallery') {
        return (
            <div className="space-y-8">
                {/* LATEST JOURNEY Hero Banner */}
                {featured && (
                    <div className={`relative rounded-3xl overflow-hidden min-h-[260px] flex flex-col justify-end p-6 sm:p-8 shadow-lg bg-gradient-to-br ${featured.gradient}`}>
                        {featured.coverPhoto && (
                            <img
                                src={featured.coverPhoto}
                                alt={featured.trip.title}
                                className="absolute inset-0 w-full h-full object-cover"
                            />
                        )}
                        <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/40 to-black/15" />

                        <div className="relative z-10 flex flex-col md:flex-row md:items-end justify-between gap-6">
                            <div className="space-y-3 max-w-2xl">
                                <div className="text-[10px] font-extrabold uppercase tracking-[0.22em] text-white/75">
                                    {t('journey.latestEyebrow')}
                                </div>
                                <h1 className="text-3xl sm:text-4xl font-black text-white tracking-tight leading-tight">
                                    {featured.trip.title}
                                </h1>
                                <p className="text-xs sm:text-sm text-white/80 font-medium">
                                    {featured.trip.startDate && featured.trip.endDate
                                        ? `${featured.trip.startDate} ~ ${featured.trip.endDate}`
                                        : t('journey.defaultSubtitle')}
                                </p>

                                {/* Frosted Glass Stat Pill */}
                                <div className="inline-flex items-center gap-6 px-5 py-3 rounded-2xl bg-white/15 backdrop-blur-md border border-white/20 text-white">
                                    <div>
                                        <div className="text-lg font-black leading-none">{featured.entryCount}</div>
                                        <div className="text-[9px] font-extrabold uppercase tracking-wider text-white/70 mt-1">ENTRIES</div>
                                    </div>
                                    <div>
                                        <div className="text-lg font-black leading-none">{featured.photoCount}</div>
                                        <div className="text-[9px] font-extrabold uppercase tracking-wider text-white/70 mt-1">PHOTOS</div>
                                    </div>
                                    <div>
                                        <div className="text-lg font-black leading-none">{featured.placeCount}</div>
                                        <div className="text-[9px] font-extrabold uppercase tracking-wider text-white/70 mt-1">PLACES</div>
                                    </div>
                                </div>
                            </div>

                            <button
                                type="button"
                                onClick={() => openJourney(featured.trip.id, false)}
                                className="self-start md:self-end px-5 py-3 rounded-full bg-white hover:bg-slate-100 text-slate-900 font-extrabold text-xs sm:text-sm shadow-xl flex items-center gap-1.5 transition shrink-0"
                            >
                                <span>Continue writing</span>
                                <ChevronRight className="w-4 h-4" />
                            </button>
                        </div>
                    </div>
                )}

                {/* ALL JOURNEYS Grid */}
                <div className="space-y-3">
                    <div className="text-[11px] font-extrabold uppercase tracking-[0.18em] text-slate-400">
                        ALL JOURNEYS ({journeySummaries.length})
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                        {journeySummaries.map((item) => (
                            <div
                                key={item.trip.id}
                                onClick={() => openJourney(item.trip.id, false)}
                                className="group rounded-2xl overflow-hidden bg-white border border-slate-200/80 shadow-xs hover:shadow-lg transition cursor-pointer flex flex-col"
                            >
                                <div className={`relative h-44 bg-gradient-to-br ${item.gradient} p-4 flex flex-col justify-between overflow-hidden`}>
                                    {item.coverPhoto && (
                                        <img
                                            src={item.coverPhoto}
                                            alt={item.trip.title}
                                            className="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition duration-500"
                                        />
                                    )}
                                    <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/25 to-black/10" />

                                    <div className="relative z-10 flex items-center justify-between">
                                        <span className="px-2.5 py-0.5 rounded-full bg-white/20 backdrop-blur-md text-white text-[10px] font-bold flex items-center gap-1">
                                            <Calendar className="w-3 h-3" />
                                            {item.year}
                                        </span>
                                        <span className="px-2.5 py-0.5 rounded-full bg-slate-900/70 backdrop-blur-md text-white text-[10px] font-extrabold uppercase tracking-wider">
                                            {item.status === 'completed' ? 'COMPLETED' : item.status === 'ongoing' ? 'ONGOING' : 'PLANNING'}
                                        </span>
                                    </div>

                                    <div className="relative z-10">
                                        <h3 className="text-lg font-black text-white leading-snug line-clamp-2">
                                            {item.trip.title}
                                        </h3>
                                        <p className="text-[11px] text-white/75 mt-0.5 truncate">
                                            {item.trip.startDate || ''} {item.trip.endDate ? `→ ${item.trip.endDate}` : ''}
                                        </p>
                                    </div>
                                </div>

                                <div className="px-4 py-3 bg-white flex items-center gap-6">
                                    <div>
                                        <div className="text-sm font-black text-slate-900">{item.entryCount}</div>
                                        <div className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400">ENTRIES</div>
                                    </div>
                                    <div>
                                        <div className="text-sm font-black text-slate-900">{item.photoCount}</div>
                                        <div className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400">PHOTOS</div>
                                    </div>
                                    <div>
                                        <div className="text-sm font-black text-slate-900">{item.placeCount}</div>
                                        <div className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400">PLACES</div>
                                    </div>
                                </div>
                            </div>
                        ))}

                        {/* Create / Write New Entry Card (TREK dashed CTA) */}
                        {!isSharedView && featured && (
                            <button
                                type="button"
                                onClick={() => openJourney(featured.trip.id, true)}
                                className="min-h-[240px] rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50/70 hover:bg-slate-100/80 hover:border-indigo-400 transition flex flex-col items-center justify-center p-6 text-center gap-2.5"
                            >
                                <div className="w-11 h-11 rounded-full bg-slate-900 text-white flex items-center justify-center shadow-md">
                                    <Plus className="w-5 h-5" />
                                </div>
                                <div className="text-sm font-extrabold text-slate-800">{t('journey.writeNewTitle')}</div>
                                <div className="text-[11px] text-slate-400 max-w-[200px]">
                                    {t('journey.writeNewDesc')}
                                </div>
                            </button>
                        )}
                    </div>
                </div>
            </div>
        );
    }

    // ── MODE 2: WRITING STUDIO (Single Trip Timeline & Composer) ──────────────
    return (
        <div className="space-y-5 max-w-4xl mx-auto">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                    <button
                        type="button"
                        onClick={() => setMode('gallery')}
                        className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold flex items-center gap-1.5 transition"
                    >
                        <ArrowLeft className="w-3.5 h-3.5" />
                        <span>{t('journey.backToAll')}</span>
                    </button>
                    <div>
                        <h2 className="text-lg font-extrabold text-slate-900 flex items-center gap-2">
                            <BookOpen className="w-5 h-5 text-indigo-600" />
                            <span>{studioTrip?.title}</span>
                        </h2>
                        <p className="text-xs text-slate-500">
                            {t('journey.studioSubtitle', { count: studioEntries.length })}
                        </p>
                    </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    {!isSharedView && studioTrip && (
                        <button
                            type="button"
                            onClick={() => setIsRecapModalOpen(true)}
                            className="px-3.5 py-2 rounded-full bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white text-xs font-extrabold inline-flex items-center gap-1.5 shadow-sm transition"
                        >
                            <Sparkles className="w-3.5 h-3.5 text-amber-200" />
                            <span>{t('journey.openRecapBtn')}</span>
                        </button>
                    )}
                    {!isSharedView && (
                        <button
                            type="button"
                            onClick={() => setShowComposer((v) => !v)}
                            className="px-4 py-2 rounded-full bg-slate-900 hover:bg-indigo-600 text-white text-xs font-bold flex items-center gap-1.5 shadow-sm transition"
                        >
                            <Plus className="w-4 h-4" />
                            <span>{showComposer ? t('journey.hideEditor') : t('journey.newEntry')}</span>
                        </button>
                    )}
                </div>
            </div>

            <RecapPublishModal
                isOpen={isRecapModalOpen}
                onClose={() => setIsRecapModalOpen(false)}
                trip={studioTrip}
                entries={studioEntries}
                places={allPlacesList.filter((p) => p?.tripId === studioTrip?.id)}
                signedUrls={signedUrls}
            />

            {showComposer && !isSharedView && (
                <form onSubmit={handleSaveEntry} className="p-5 rounded-2xl bg-white border border-indigo-200 shadow-sm space-y-3 text-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <label className="space-y-1">
                            <span className="font-bold text-slate-600">{t('journey.dateLabel')}</span>
                            <input
                                type="date"
                                value={draft.date}
                                onChange={(e) => setDraft((p) => ({ ...p, date: e.target.value }))}
                                className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white font-bold"
                            />
                        </label>
                        <label className="sm:col-span-2 space-y-1">
                            <span className="font-bold text-slate-600">{t('journey.titleLabel')}</span>
                            <input
                                type="text"
                                placeholder={t('journey.titlePlaceholder')}
                                value={draft.title}
                                onChange={(e) => setDraft((p) => ({ ...p, title: e.target.value }))}
                                className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white font-bold"
                            />
                        </label>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-bold text-slate-600 mr-1">{t('journey.moodLabel')}</span>
                        {MOODS.map((m) => (
                            <button
                                key={m.id}
                                type="button"
                                onClick={() => setDraft((p) => ({ ...p, mood: m.id }))}
                                className={`px-3 py-1 rounded-full border font-bold transition ${
                                    draft.mood === m.id
                                        ? 'bg-slate-900 text-white border-slate-900'
                                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                                }`}
                            >
                                {t(m.labelKey)}
                            </button>
                        ))}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold text-slate-600 dark:text-slate-300">{t('journey.autoDraftHint', '可一鍵整理今日足跡與花費摘要為草稿（不會覆蓋既有文字）')}</span>
                        <button
                            type="button"
                            onClick={async () => {
                                if (!studioTrip) return;
                                const tripPlaces = allPlacesList.filter((p) => p?.tripId === studioTrip.id);
                                const expenses = await expenseRepo.getByTrip(studioTrip.id).catch(() => []);
                                const startMs = Date.parse(`${String(studioTrip.startDate || '').slice(0, 10)}T00:00:00Z`);
                                const draftMs = Date.parse(`${String(draft.date || '').slice(0, 10)}T00:00:00Z`);
                                const dayIndex = Number.isFinite(startMs) && Number.isFinite(draftMs)
                                    ? Math.max(0, Math.round((draftMs - startMs) / 86400000))
                                    : 0;
                                const generated = generateAutoJournalDraft({
                                    trip: studioTrip,
                                    places: tripPlaces,
                                    expenses: Array.isArray(expenses) ? expenses : [],
                                    dayIndex,
                                    date: draft.date,
                                });
                                setDraft((prev) => ({
                                    ...prev,
                                    title: prev.title.trim() ? prev.title : generated.title,
                                    bodyMarkdown: prev.bodyMarkdown.trim()
                                        ? `${prev.bodyMarkdown.trim()}\n\n---\n\n${generated.content}`
                                        : generated.content,
                                }));
                                toast.success(t('journey.autoDraftToast', '已生成今日遊記草稿！'));
                            }}
                            className="px-3 py-1.5 rounded-full bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 text-indigo-700 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-800 font-bold inline-flex items-center gap-1.5 transition shrink-0"
                        >
                            <Sparkles className="w-3.5 h-3.5" />
                            <span>{t('journey.autoDraftBtn', '一鍵生成遊記草稿')}</span>
                        </button>
                    </div>

                    <textarea
                        rows={4}
                        placeholder={t('journey.bodyPlaceholder')}
                        value={draft.bodyMarkdown}
                        onChange={(e) => setDraft((p) => ({ ...p, bodyMarkdown: e.target.value }))}
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-xs leading-relaxed"
                    />

                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="px-3.5 py-2 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 font-bold cursor-pointer hover:bg-slate-100 flex items-center gap-1.5">
                            {isUploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ImageIcon className="w-3.5 h-3.5 text-indigo-600" />}
                            <span>{t('journey.attachPhotos')}</span>
                            <input type="file" accept="image/*" multiple onChange={handlePhotoUpload} className="hidden" disabled={isUploading} />
                        </label>

                        <button
                            type="submit"
                            disabled={isUploading}
                            className="px-5 py-2 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold transition"
                        >
                            {t('journey.saveEntry')}
                        </button>
                    </div>

                    {draft.photos.length > 0 && (
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                            {draft.photos.map((ph) => (
                                <div key={ph.id} className="relative rounded-xl overflow-hidden border border-slate-200 aspect-video bg-slate-100">
                                    <img src={resolvePhotoSrc(ph)} alt={ph.caption || 'photo'} className="w-full h-full object-cover" />
                                    <button
                                        type="button"
                                        onClick={() => setDraft((p) => ({ ...p, photos: p.photos.filter((x) => x.id !== ph.id) }))}
                                        aria-label={t('common.delete', '移除照片')}
                                        className="absolute top-1 right-1 p-1 rounded-full bg-black/60 text-white hover:bg-rose-600"
                                    >
                                        <Trash2 className="w-3 h-3" />
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}
                </form>
            )}

            {studioEntries.length === 0 ? (
                <div className="py-16 text-center rounded-2xl border border-dashed border-slate-200 bg-slate-50/60 space-y-2">
                    <BookOpen className="w-9 h-9 text-slate-300 mx-auto" />
                    <p className="text-sm font-bold text-slate-600">{t('journey.emptyTitle')}</p>
                    <p className="text-xs text-slate-400">{t('journey.emptyDesc')}</p>
                </div>
            ) : (
                <div className="space-y-4">
                    {studioEntries.map((entry) => {
                        const moodObj = MOODS.find((m) => m.id === entry.mood) || MOODS[0];
                        return (
                            <article key={entry.id} className="p-5 rounded-2xl bg-white border border-slate-200/80 shadow-xs space-y-3">
                                <div className="flex items-start justify-between gap-3">
                                    <div>
                                        <div className="flex items-center gap-2 text-[11px] font-bold text-slate-400">
                                            <span className="flex items-center gap-1"><Calendar className="w-3 h-3" /> {entry.date}</span>
                                            <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">{t(moodObj.labelKey)}</span>
                                        </div>
                                        <h3 className="text-base font-extrabold text-slate-900 mt-1">{entry.title}</h3>
                                    </div>
                                    {!isSharedView && (
                                        <button
                                            type="button"
                                            onClick={() => handleDeleteEntry(entry.id)}
                                            aria-label={t('common.delete', '刪除日誌')}
                                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                                            title="刪除日誌"
                                        >
                                            <Trash2 className="w-4 h-4" />
                                        </button>
                                    )}
                                </div>

                                {entry.bodyMarkdown && (
                                    <p className="text-sm text-slate-700 whitespace-pre-wrap leading-relaxed">{entry.bodyMarkdown}</p>
                                )}

                                {Array.isArray(entry.photos) && entry.photos.length > 0 && (
                                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-1">
                                        {entry.photos.map((ph) => {
                                            const src = sanitizeSafeHref(resolvePhotoSrc(ph));
                                            if (!src) return null;
                                            return (
                                                <a
                                                    key={ph.id}
                                                    href={src}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="block rounded-xl overflow-hidden border border-slate-200 aspect-video bg-slate-100 hover:opacity-95 transition"
                                                >
                                                    <img src={src} alt={ph.caption || 'journal'} className="w-full h-full object-cover" loading="lazy" />
                                                </a>
                                            );
                                        })}
                                    </div>
                                )}
                            </article>
                        );
                    })}
                </div>
            )}
            {ConfirmDialogElement}
        </div>
    );
}
