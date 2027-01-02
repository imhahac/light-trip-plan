/**
 * AiPlaceExtractorPanel.jsx
 * v0.5.0 功能 #3：貼文章／公開網址「AI 批次抽景點」共用面板
 * - 內嵌於 ExportImportModal（景點匯入分頁）與 CollectionsView（口袋庫）
 * - 支援純文字與公開 URL 雙模式、Nominatim 限速進度條與中途取消、未定位項目保留 (UX-03)
 */

import React, { useState, useRef } from 'react';
import { Sparkles, Link2, FileText, Loader2, MapPin, Bookmark, Calendar, X, Check, Image as ImageIcon } from 'lucide-react';
import { toast } from 'sonner';
import { extractPlacesWithAI, geocodeExtractedPlaces, parseItineraryWithAI } from '../../services/import/aiPlaceExtractService';
import { compressPlacePhoto } from '../../utils/imageSafety';
import { parseMultiDayTextItinerary } from '../../utils/textItineraryParser';
import { resolveSyncAuthContext } from '../../services/auth/teamAuthService';
import { isEffectivelyOffline } from '../../services/sync/offlineModeService';
import { useI18n } from '../../i18n';

export default function AiPlaceExtractorPanel({
    channel = '',
    tripDays = [],
    onSaveToCollections = null,
    onImportToDay = null,
    defaultListName = 'AI 文章口袋名單',
}) {
    const { t } = useI18n();
    const [inputMode, setInputMode] = useState('text'); // 'text' | 'url' | 'images' | 'multiDay'
    const [multiDayText, setMultiDayText] = useState('');
    const [multiDayPreview, setMultiDayPreview] = useState(null);
    const [isParsingAiMultiDay, setIsParsingAiMultiDay] = useState(false);
    const [articleText, setArticleText] = useState('');
    const [articleUrl, setArticleUrl] = useState('');
    const [screenshotImages, setScreenshotImages] = useState([]); // Array<string> compressed Data URLs (max 3)
    const [isCompressingImg, setIsCompressingImg] = useState(false);
    const [isExtracting, setIsExtracting] = useState(false);
    const [geocodeProgress, setGeocodeProgress] = useState(null); // { done, total }
    const [extractedPlaces, setExtractedPlaces] = useState([]);
    const [targetDayIndex, setTargetDayIndex] = useState(0);
    const [targetListName, setTargetListName] = useState(defaultListName);
    const [isSaving, setIsSaving] = useState(false);
    const abortRef = useRef(null);

    const handleCancel = () => {
        if (abortRef.current) {
            abortRef.current.abort();
            abortRef.current = null;
        }
        setIsExtracting(false);
        setGeocodeProgress(null);
        toast.info('已取消 AI 景點萃取／定位');
    };

    const handleAddImageFiles = async (fileList) => {
        const files = Array.from(fileList || []).filter((f) => f && f.type && f.type.startsWith('image/'));
        if (files.length === 0) return;
        const remain = 3 - screenshotImages.length;
        if (remain <= 0) {
            toast.warning('單次最多 3 張截圖，請先辨識或移除現有圖片');
            return;
        }
        setIsCompressingImg(true);
        try {
            const compressed = [];
            for (const f of files.slice(0, remain)) {
                const dataUrl = await compressPlacePhoto(f, 1024, 0.72);
                compressed.push(dataUrl);
            }
            setScreenshotImages((prev) => [...prev, ...compressed].slice(0, 3));
        } catch (err) {
            toast.error(err?.message || '壓縮截圖失敗');
        } finally {
            setIsCompressingImg(false);
        }
    };

    const handleExtract = async () => {
        const textVal = inputMode === 'text' ? articleText.trim() : '';
        const urlVal = inputMode === 'url' ? articleUrl.trim() : '';
        const imgVals = inputMode === 'images' ? screenshotImages : [];
        if (!textVal && !urlVal && imgVals.length === 0) {
            toast.error(
                inputMode === 'images'
                    ? '請先上傳或貼上至少 1 張截圖（最多 3 張）'
                    : inputMode === 'text'
                        ? '請先貼上旅遊文章或筆記文字'
                        : '請輸入公開網頁網址 (https://...)'
            );
            return;
        }

        const controller = new AbortController();
        abortRef.current = controller;
        setIsExtracting(true);
        setExtractedPlaces([]);
        setGeocodeProgress(null);

        try {
            const { places, fetchedTitle } = await extractPlacesWithAI({
                text: textVal,
                url: urlVal,
                images: imgVals,
                channel,
                signal: controller.signal,
            });
            if (places.length === 0) {
                toast.info('AI 未在內容中偵測到具體景點名稱，請試著提供更明確的地名或段落');
                return;
            }
            if (fetchedTitle && !targetListName) {
                setTargetListName(fetchedTitle.slice(0, 30));
            }
            setGeocodeProgress({ done: 0, total: places.length });
            const enriched = await geocodeExtractedPlaces(places, {
                signal: controller.signal,
                onProgress: (done, total, item) => {
                    setGeocodeProgress({ done, total });
                    setExtractedPlaces((prev) => [...prev, item]);
                },
            });
            if (!controller.signal.aborted) {
                setExtractedPlaces(enriched);
                const geoOk = enriched.filter((p) => p.geocoded).length;
                toast.success(`✨ 已抽出 ${enriched.length} 個景點（其中 ${geoOk} 個已自動定位座標）`);
            }
        } catch (err) {
            if (err?.name !== 'AbortError') {
                toast.error(err?.message || 'AI 批次抽景點失敗');
            }
        } finally {
            abortRef.current = null;
            setIsExtracting(false);
            setGeocodeProgress(null);
        }
    };

    const selectedPlaces = extractedPlaces.filter((p) => p.selected);

    const toggleSelect = (id) => {
        setExtractedPlaces((prev) => prev.map((p) => (p.id === id ? { ...p, selected: !p.selected } : p)));
    };

    const toggleAll = (checked) => {
        setExtractedPlaces((prev) => prev.map((p) => ({ ...p, selected: checked })));
    };

    const handleSaveCollections = async () => {
        if (!onSaveToCollections || selectedPlaces.length === 0) return;
        setIsSaving(true);
        try {
            await onSaveToCollections(selectedPlaces, targetListName.trim() || defaultListName);
            setExtractedPlaces([]);
            setArticleText('');
            setArticleUrl('');
        } finally {
            setIsSaving(false);
        }
    };

    const handleSaveDay = async () => {
        if (!onImportToDay || selectedPlaces.length === 0) return;
        setIsSaving(true);
        try {
            await onImportToDay(selectedPlaces, targetDayIndex);
            setExtractedPlaces([]);
            setArticleText('');
            setArticleUrl('');
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <div className="space-y-3 bg-gradient-to-br from-violet-50/70 via-indigo-50/40 to-white dark:from-slate-800/80 dark:via-slate-900 dark:to-slate-900 border border-violet-200/80 dark:border-violet-800/60 rounded-2xl p-4">
            <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 text-xs font-black text-violet-800 dark:text-violet-300">
                    <Sparkles className="w-4 h-4 text-violet-600 dark:text-violet-400" />
                    <span>{t('aiExtract.title', 'AI 從文章／網址批次抽景點')}</span>
                </div>
                <div className="inline-flex rounded-lg bg-white dark:bg-slate-800 border border-violet-200 dark:border-slate-700 p-0.5 text-[11px] font-bold">
                    <button
                        type="button"
                        onClick={() => setInputMode('text')}
                        className={`px-2.5 py-1 rounded-md flex items-center gap-1 transition ${
                            inputMode === 'text' ? 'bg-violet-600 text-white' : 'text-slate-600 dark:text-slate-300'
                        }`}
                    >
                        <FileText className="w-3 h-3" />
                        <span>{t('aiExtract.modeText')}</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setInputMode('url')}
                        className={`px-2.5 py-1 rounded-md flex items-center gap-1 transition ${
                            inputMode === 'url' ? 'bg-violet-600 text-white' : 'text-slate-600 dark:text-slate-300'
                        }`}
                    >
                        <Link2 className="w-3 h-3" />
                        <span>{t('aiExtract.modeUrl')}</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setInputMode('images')}
                        className={`px-2.5 py-1 rounded-md flex items-center gap-1 transition ${
                            inputMode === 'images' ? 'bg-violet-600 text-white' : 'text-slate-600 dark:text-slate-300'
                        }`}
                    >
                        <ImageIcon className="w-3 h-3" />
                        <span>{t('aiExtract.modeImages')}</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setInputMode('multiDay')}
                        className={`px-2.5 py-1 rounded-md flex items-center gap-1 transition ${
                            inputMode === 'multiDay' ? 'bg-violet-600 text-white' : 'text-slate-600 dark:text-slate-300'
                        }`}
                    >
                        <Calendar className="w-3 h-3" />
                        <span>{t('aiExtract.modeMultiDay', '多日拆日')}</span>
                    </button>
                </div>
            </div>

            {inputMode === 'multiDay' ? (
                <div className="space-y-2.5">
                    <textarea
                        rows={5}
                        value={multiDayText}
                        onChange={(e) => setMultiDayText(e.target.value)}
                        placeholder={t('aiExtract.multiDayPlaceholder', '直接貼上 ChatGPT / Gemini / 部落格完整多日行程（例：\nDay 1 東京抵達\n09:30 淺草寺（停留 60 分鐘）\n12:00 一蘭拉麵\nDay 2 箱根一日遊\n08:30 小田急浪漫特快）')}
                        className="w-full border border-violet-200 dark:border-slate-700 rounded-xl p-2.5 text-xs bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-violet-500 resize-y"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                        <button
                            type="button"
                            onClick={() => {
                                const res = parseMultiDayTextItinerary(multiDayText);
                                if (res.totalPlaces === 0) {
                                    toast.info(t('aiExtract.multiDayEmpty', '未偵測到有效行程條目，請確認每行有 Day 1 或時間格式'));
                                    setMultiDayPreview(null);
                                    return;
                                }
                                setMultiDayPreview(res);
                                toast.success(t('aiExtract.multiDayParsedToast', { days: res.days.length, stops: res.totalPlaces }));
                            }}
                            className="px-3 py-1.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-bold transition inline-flex items-center gap-1"
                        >
                            <Sparkles className="w-3.5 h-3.5" />
                            <span>{t('aiExtract.multiDayParseBtn', '一鍵離線拆日')}</span>
                        </button>
                        <button
                            type="button"
                            disabled={isParsingAiMultiDay}
                            onClick={async () => {
                                if (isParsingAiMultiDay) return;
                                if (isEffectivelyOffline()) {
                                    toast.info(t('aiExtract.multiDayAiOffline', '目前為離線模式，請使用「一鍵離線拆日」'));
                                    return;
                                }
                                const authCtx = resolveSyncAuthContext();
                                if (!authCtx?.endpointUrl || !authCtx?.hasAuth) {
                                    toast.info(t('aiExtract.multiDayAiAuthRequired', '請先登入團隊帳號或設定同步端點，或直接使用「一鍵離線拆日」'));
                                    return;
                                }
                                if (multiDayText.trim().length < 10) {
                                    toast.info(t('aiExtract.multiDayEmpty', '未偵測到有效行程條目，請確認每行有 Day 1 或時間格式'));
                                    return;
                                }
                                setIsParsingAiMultiDay(true);
                                try {
                                    const res = await parseItineraryWithAI({ text: multiDayText });
                                    if (res.totalPlaces === 0) {
                                        toast.info(t('aiExtract.multiDayEmpty', '未偵測到有效行程條目，請確認每行有 Day 1 或時間格式'));
                                        setMultiDayPreview(null);
                                        return;
                                    }
                                    setMultiDayPreview(res);
                                    toast.success(t('aiExtract.multiDayParsedToast', { days: res.days.length, stops: res.totalPlaces }));
                                } catch (err) {
                                    toast.warning(err?.message || t('aiExtract.multiDayAiFallback', 'AI 拆日失敗，可改用「一鍵離線拆日」'));
                                } finally {
                                    setIsParsingAiMultiDay(false);
                                }
                            }}
                            className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition inline-flex items-center gap-1 disabled:opacity-50"
                        >
                            {isParsingAiMultiDay ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                            <span>{t('aiExtract.multiDayAiParseBtn', 'AI 雲端智慧拆日')}</span>
                        </button>
                        {multiDayPreview && multiDayPreview.totalPlaces > 0 && onImportToDay && (
                            <>
                                {tripDays.length > 0 && (
                                    <select
                                        value={targetDayIndex}
                                        onChange={(e) => setTargetDayIndex(Number(e.target.value) || 0)}
                                        aria-label={t('aiExtract.startDayAria', '選擇起始匯入天數')}
                                        className="px-2 py-1.5 rounded-lg border border-violet-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200"
                                    >
                                        {tripDays.map((d, i) => (
                                            <option key={d.id || i} value={i}>
                                                {t('aiExtract.startDayOption', { day: i + 1 })}
                                            </option>
                                        ))}
                                    </select>
                                )}
                                <button
                                    type="button"
                                    disabled={isSaving}
                                    onClick={async () => {
                                        if (isSaving) return;
                                        setIsSaving(true);
                                        try {
                                            const maxIdx = Math.max(0, tripDays.length - 1);
                                            let clamped = false;
                                            for (const d of multiDayPreview.days) {
                                                const desired = targetDayIndex + d.dayIndex;
                                                const safeDay = tripDays.length > 0 ? Math.min(maxIdx, desired) : desired;
                                                if (tripDays.length > 0 && desired > maxIdx) clamped = true;
                                                await onImportToDay(d.places, safeDay);
                                            }
                                            if (clamped) {
                                                toast.warning(t('aiExtract.clampedWarning', '部分天數超過旅程長度，已自動收斂至最後一天'));
                                            }
                                            setMultiDayPreview(null);
                                        } finally {
                                            setIsSaving(false);
                                        }
                                    }}
                                    className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition inline-flex items-center gap-1 disabled:opacity-50"
                                >
                                    <Check className="w-3.5 h-3.5" />
                                    <span>{t('aiExtract.multiDayImportFirst', '匯入全部天數站點')} ({multiDayPreview.days.length} 天)</span>
                                </button>
                            </>
                        )}
                    </div>
                    {multiDayPreview && multiDayPreview.days.length > 0 && (
                        <div className="rounded-xl bg-white dark:bg-slate-800/80 border border-violet-200 dark:border-slate-700 p-2.5 max-h-48 overflow-y-auto space-y-2 text-xs">
                            {multiDayPreview.days.map((d) => (
                                <div key={d.dayIndex} className="space-y-1">
                                    <div className="font-black text-violet-700 dark:text-violet-300">
                                        Day {d.dayIndex + 1} {d.theme ? `· ${d.theme}` : ''} ({d.places.length})
                                    </div>
                                    <ul className="pl-3 space-y-0.5 text-slate-700 dark:text-slate-200">
                                        {d.places.map((p) => (
                                            <li key={p.id} className="truncate">
                                                {p.time ? <span className="font-mono text-indigo-600 dark:text-indigo-300 mr-1.5">{p.time}</span> : null}
                                                {p.name}
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            ) : inputMode === 'text' ? (
                <textarea
                    rows={4}
                    value={articleText}
                    onChange={(e) => setArticleText(e.target.value)}
                    placeholder={t('aiExtract.textPlaceholder')}
                    className="w-full border border-violet-200 dark:border-slate-700 rounded-xl p-2.5 text-xs bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-violet-500 resize-y"
                />
            ) : inputMode === 'url' ? (
                <div className="space-y-1.5">
                    <input
                        type="url"
                        value={articleUrl}
                        onChange={(e) => setArticleUrl(e.target.value)}
                        placeholder="https://example.com/tokyo-travel-guide"
                        className="w-full border border-violet-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-mono bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-violet-500"
                    />
                    <p className="text-[10px] text-slate-500 dark:text-slate-400">
                        {t('aiExtract.urlHint')}
                    </p>
                </div>
            ) : (
                <div
                    onPaste={(e) => {
                        const items = Array.from(e.clipboardData?.items || []);
                        const imgFiles = items.filter((it) => it.type.startsWith('image/')).map((it) => it.getAsFile()).filter(Boolean);
                        if (imgFiles.length > 0) {
                            e.preventDefault();
                            handleAddImageFiles(imgFiles);
                        }
                    }}
                    className="space-y-2 border-2 border-dashed border-violet-200 dark:border-slate-700 rounded-xl p-3 bg-white/80 dark:bg-slate-800/60"
                >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                        <span>{t('aiExtract.imagesHint')}</span>
                        <label className="px-2.5 py-1 rounded-lg bg-violet-600 hover:bg-violet-500 text-white font-bold cursor-pointer inline-flex items-center gap-1 shrink-0">
                            {isCompressingImg ? <Loader2 className="w-3 h-3 animate-spin" /> : <ImageIcon className="w-3 h-3" />}
                            <span>{t('aiExtract.selectImagesBtn')} ({screenshotImages.length}/3)</span>
                            <input
                                type="file"
                                accept="image/*"
                                multiple
                                className="hidden"
                                onChange={(e) => {
                                    handleAddImageFiles(e.target.files);
                                    e.target.value = '';
                                }}
                            />
                        </label>
                    </div>
                    {screenshotImages.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                            {screenshotImages.map((src, idx) => (
                                <div key={idx} className="relative w-20 h-20 rounded-lg overflow-hidden border border-violet-200 dark:border-slate-700">
                                    <img src={src} alt={`screenshot-${idx + 1}`} className="w-full h-full object-cover" />
                                    <button
                                        type="button"
                                        onClick={() => setScreenshotImages((prev) => prev.filter((_, i) => i !== idx))}
                                        className="absolute top-0.5 right-0.5 p-0.5 rounded-full bg-black/70 text-white hover:bg-rose-600"
                                        aria-label="Remove screenshot"
                                    >
                                        <X className="w-3 h-3" />
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {inputMode !== 'multiDay' && (
            <div className="flex items-center gap-2">
                <button
                    type="button"
                    onClick={handleExtract}
                    disabled={
                        isExtracting
                        || isCompressingImg
                        || (inputMode === 'text' ? !articleText.trim() : inputMode === 'url' ? !articleUrl.trim() : screenshotImages.length === 0)
                    }
                    className="flex-1 py-2 px-3 bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm transition"
                >
                    {isExtracting ? (
                        <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>
                                {geocodeProgress
                                    ? t('aiExtract.geocodingProgress', { done: geocodeProgress.done, total: geocodeProgress.total })
                                    : t('aiExtract.extracting')}
                            </span>
                        </>
                    ) : (
                        <>
                            <Sparkles className="w-3.5 h-3.5" />
                            <span>{t('aiExtract.startBtn')}</span>
                        </>
                    )}
                </button>
                {isExtracting && (
                    <button
                        type="button"
                        onClick={handleCancel}
                        className="px-3 py-2 bg-rose-50 dark:bg-rose-950/50 hover:bg-rose-100 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 rounded-xl text-xs font-bold flex items-center gap-1"
                    >
                        <X className="w-3.5 h-3.5" />
                        <span>{t('aiExtract.cancelBtn')}</span>
                    </button>
                )}
            </div>
            )}

            {extractedPlaces.length > 0 && (
                <div className="pt-2 border-t border-violet-200/70 dark:border-slate-700 space-y-2.5">
                    <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-slate-800 dark:text-slate-100">
                            {t('aiExtract.extractedSummary', { total: extractedPlaces.length, selected: selectedPlaces.length })}
                        </span>
                        <div className="flex items-center gap-2 text-[11px] font-bold">
                            <button type="button" onClick={() => toggleAll(true)} className="text-indigo-600 dark:text-indigo-400 hover:underline">{t('aiExtract.selectAll')}</button>
                            <button type="button" onClick={() => toggleAll(false)} className="text-slate-500 hover:underline">{t('aiExtract.deselectAll')}</button>
                        </div>
                    </div>

                    <div className="max-h-52 overflow-y-auto space-y-1.5 pr-1">
                        {extractedPlaces.map((p) => (
                            <label
                                key={p.id}
                                className={`flex items-start gap-2 p-2 rounded-xl border text-xs cursor-pointer transition ${
                                    p.selected
                                        ? 'bg-white dark:bg-slate-800 border-violet-300 dark:border-violet-700'
                                        : 'bg-slate-50/60 dark:bg-slate-900 border-slate-200 dark:border-slate-800 opacity-60'
                                }`}
                            >
                                <input
                                    type="checkbox"
                                    checked={p.selected}
                                    onChange={() => toggleSelect(p.id)}
                                    className="mt-0.5 rounded border-violet-400 text-violet-600"
                                />
                                <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                        <span className="font-bold text-slate-800 dark:text-slate-100">{p.name}</span>
                                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-violet-50 dark:bg-violet-950/60 text-violet-700 dark:text-violet-300 font-semibold">
                                            {p.category} · ⏱️{p.durationMin}{t('aiExtract.minUnit')}
                                        </span>
                                        {p.geocoded ? (
                                            <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-mono flex items-center gap-0.5">
                                                <MapPin className="w-2.5 h-2.5" />
                                                {p.lat.toFixed(3)}, {p.lng.toFixed(3)}
                                            </span>
                                        ) : (
                                            <span className="text-[10px] text-amber-600 dark:text-amber-400 font-semibold">
                                                {t('aiExtract.notGeocoded')}
                                            </span>
                                        )}
                                    </div>
                                    {p.notes && <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{p.notes}</p>}
                                </div>
                            </label>
                        ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                        {onSaveToCollections && (
                            <div className="flex items-center gap-1.5 flex-1 min-w-[200px]">
                                <input
                                    type="text"
                                    value={targetListName}
                                    onChange={(e) => setTargetListName(e.target.value)}
                                    placeholder={t('aiExtract.listNamePlaceholder')}
                                    className="w-32 px-2 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                                />
                                <button
                                    type="button"
                                    onClick={handleSaveCollections}
                                    disabled={isSaving || selectedPlaces.length === 0}
                                    className="flex-1 py-1.5 px-2.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1"
                                >
                                    <Bookmark className="w-3.5 h-3.5" />
                                    <span>{t('aiExtract.saveToCollectionsBtn', { count: selectedPlaces.length })}</span>
                                </button>
                            </div>
                        )}
                        {onImportToDay && tripDays.length > 0 && (
                            <div className="flex items-center gap-1.5 flex-1 min-w-[200px]">
                                <select
                                    value={targetDayIndex}
                                    onChange={(e) => setTargetDayIndex(Number(e.target.value))}
                                    className="px-2 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-bold text-slate-800 dark:text-slate-100"
                                >
                                    {tripDays.map((td, idx) => (
                                        <option key={idx} value={idx}>
                                            Day {idx + 1} {td.date ? `(${td.date})` : ''}
                                        </option>
                                    ))}
                                </select>
                                <button
                                    type="button"
                                    onClick={handleSaveDay}
                                    disabled={isSaving || selectedPlaces.length === 0}
                                    className="flex-1 py-1.5 px-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1"
                                >
                                    {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                                    <Calendar className="w-3.5 h-3.5" />
                                    <span>{t('aiExtract.importToDayBtn', { day: targetDayIndex + 1 })}</span>
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}
