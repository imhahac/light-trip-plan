/**
 * PublicTemplateMarketPanel.jsx
 * F19：精選公開路線範本市集（10 大內建亞洲/日本路線 ＋ D1 去個資匿名上架社群市集）
 */

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Globe, Upload, ShieldCheck, Loader2, Trash2, Download, Search } from 'lucide-react';
import { toast } from 'sonner';
import { filterPublicTemplates } from '../../services/trips/publicTemplatesCatalog';
import { sanitizeTripForPublicTemplate } from '../../utils/privacySanitizer';
import { assembleTripDays } from '../../services/trips/tripExportAssembler';
import { placeItemRepo } from '../../services/db';
import { resolveSyncAuthContext } from '../../services/auth/teamAuthService';
import { isEffectivelyOffline } from '../../services/sync/offlineModeService';
import { useI18n } from '../../i18n';

export default function PublicTemplateMarketPanel({
    activeTrip,
    dayPlans = [],
    onApplyTemplateJson,
}) {
    const { t } = useI18n();
    const [region, setRegion] = useState('all');
    const [season, setSeason] = useState('all');
    const [query, setQuery] = useState('');
    const [communityTemplates, setCommunityTemplates] = useState([]);
    const [isLoadingCommunity, setIsLoadingCommunity] = useState(false);

    // 匿名上架狀態
    const [showPublishForm, setShowPublishForm] = useState(false);
    const [pubRegion, setPubRegion] = useState('japan');
    const [pubSeason, setPubSeason] = useState('all');
    const [sanitizedPreview, setSanitizedPreview] = useState(null);
    const [isSubmitting, setIsSubmitting] = useState(false);

    const authCtx = resolveSyncAuthContext();

    const loadCommunity = useCallback(async () => {
        if (!authCtx.endpointUrl || isEffectivelyOffline()) return;
        setIsLoadingCommunity(true);
        try {
            const base = authCtx.endpointUrl.replace(/\/+$/, '');
            const qs = new URLSearchParams();
            if (region !== 'all') qs.set('region', region);
            if (season !== 'all') qs.set('season', season);
            if (query.trim()) qs.set('q', query.trim());
            const headers = {};
            if (authCtx.apiToken) headers.Authorization = `Bearer ${authCtx.apiToken}`;
            const resp = await fetch(`${base}/api/v1/templates?${qs.toString()}`, {
                headers,
                credentials: 'include',
            });
            if (!resp.ok) return;
            const data = await resp.json();
            if (Array.isArray(data?.templates)) {
                setCommunityTemplates(data.templates);
            }
        } catch {
            // 離線或尚未套用 Migration 時優雅降級為顯示內建 10 大範本
        } finally {
            setIsLoadingCommunity(false);
        }
    }, [authCtx.endpointUrl, authCtx.apiToken, region, season, query]);

    const handleCloneCommunity = async (tpl) => {
        onApplyTemplateJson?.(tpl.payload);
        if (!authCtx.endpointUrl || isEffectivelyOffline() || !tpl?.id) return;
        setCommunityTemplates((prev) =>
            prev.map((item) =>
                item.id === tpl.id ? { ...item, cloneCount: (Number(item.cloneCount) || 0) + 1 } : item
            )
        );
        try {
            const base = authCtx.endpointUrl.replace(/\/+$/, '');
            const resp = await fetch(`${base}/api/v1/templates/${encodeURIComponent(tpl.id)}/clone`, {
                method: 'POST',
            });
            if (resp.ok) {
                const data = await resp.json().catch(() => null);
                if (typeof data?.cloneCount === 'number') {
                    setCommunityTemplates((prev) =>
                        prev.map((item) =>
                            item.id === tpl.id ? { ...item, cloneCount: data.cloneCount } : item
                        )
                    );
                }
            }
        } catch {
            // 套用本身已完成，計數遞增失敗不阻斷匯入體驗
        }
    };

    useEffect(() => {
        loadCommunity();
    }, [loadCommunity]);

    const officialTemplates = useMemo(
        () => filterPublicTemplates({ region, season, query }),
        [region, season, query]
    );

    const handlePreparePublish = async () => {
        if (!activeTrip) {
            toast.error(t('templatesMarket.noTrip', '請先選擇一趟要上架的旅程'));
            return;
        }
        try {
            const dbPlaces = await placeItemRepo.getByTrip(activeTrip.id).catch(() => []);
            const assembledDays = assembleTripDays({ trip: activeTrip, dayPlans, places: dbPlaces });
            const clean = sanitizeTripForPublicTemplate({ trip: activeTrip, days: assembledDays });
            setSanitizedPreview(clean);
            setShowPublishForm(true);
        } catch (err) {
            toast.error(err?.message || t('templatesMarket.previewFailed', '建立脫敏預覽失敗'));
        }
    };

    const handlePublish = async () => {
        if (isSubmitting || !sanitizedPreview) return;
        if (!authCtx.endpointUrl || !authCtx.hasAuth) {
            toast.error(t('templatesMarket.authRequired', '請先於「雲端 API 同步」分頁設定端點並登入'));
            return;
        }
        if (isEffectivelyOffline()) {
            toast.error(t('templatesMarket.offline', '離線模式無法上架至雲端市集'));
            return;
        }
        setIsSubmitting(true);
        try {
            const base = authCtx.endpointUrl.replace(/\/+$/, '');
            const headers = { 'Content-Type': 'application/json' };
            if (authCtx.apiToken) headers.Authorization = `Bearer ${authCtx.apiToken}`;
            const resp = await fetch(`${base}/api/v1/templates`, {
                method: 'POST',
                headers,
                credentials: 'include',
                body: JSON.stringify({
                    title: sanitizedPreview.trip.title,
                    region: pubRegion,
                    season: pubSeason,
                    tags: [sanitizedPreview.trip.destination].filter(Boolean),
                    payload: sanitizedPreview,
                }),
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) {
                throw new Error(data?.error || `HTTP ${resp.status}`);
            }
            toast.success(t('templatesMarket.publishedToast', '已去個資匿名上架至範本市集！'));
            setShowPublishForm(false);
            setSanitizedPreview(null);
            await loadCommunity();
        } catch (err) {
            toast.error(err?.message || t('templatesMarket.publishFailed', '上架失敗'));
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleDeleteCommunity = async (id) => {
        if (!authCtx.endpointUrl || isSubmitting) return;
        if (isEffectivelyOffline()) {
            toast.error(t('templatesMarket.offline', '離線模式無法下架範本'));
            return;
        }
        setIsSubmitting(true);
        try {
            const base = authCtx.endpointUrl.replace(/\/+$/, '');
            const headers = {};
            if (authCtx.apiToken) headers.Authorization = `Bearer ${authCtx.apiToken}`;
            const resp = await fetch(`${base}/api/v1/templates/${encodeURIComponent(id)}`, {
                method: 'DELETE',
                headers,
                credentials: 'include',
            });
            if (!resp.ok) {
                const err = await resp.json().catch(() => ({}));
                throw new Error(err?.error || `HTTP ${resp.status}`);
            }
            setCommunityTemplates((prev) => prev.filter((item) => item.id !== id));
            toast.success(t('templatesMarket.removedToast', '已下架範本'));
        } catch (err) {
            toast.error(err?.message || t('templatesMarket.removeFailed', '下架失敗'));
        } finally {
            setIsSubmitting(false);
        }
    };

    const previewStopsCount = sanitizedPreview
        ? sanitizedPreview.days.reduce((sum, d) => sum + (d.places?.length || 0), 0)
        : 0;

    return (
        <div className="space-y-4 text-xs">
            <div className="rounded-2xl border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/30 p-3.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                    <Globe className="w-4 h-4 text-emerald-600 dark:text-emerald-300 shrink-0" />
                    <div>
                        <h4 className="font-black text-slate-900 dark:text-slate-100">
                            {t('templatesMarket.title', '精選公開路線範本市集')}
                        </h4>
                        <p className="text-[11px] text-slate-600 dark:text-slate-300">
                            {t('templatesMarket.subtitle', '10 大內建亞洲/日本路線 ＋ D1 匿名去個資社群範本')}
                        </p>
                    </div>
                </div>
                {activeTrip && (
                    <button
                        type="button"
                        onClick={handlePreparePublish}
                        className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold inline-flex items-center gap-1.5 transition shrink-0"
                    >
                        <Upload className="w-3.5 h-3.5" />
                        <span>{t('templatesMarket.publishBtn', '匿名上架目前行程')}</span>
                    </button>
                )}
            </div>

            {showPublishForm && sanitizedPreview && (
                <div className="rounded-2xl border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                    <div className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300 font-bold">
                        <ShieldCheck className="w-4 h-4" />
                        <span>{t('templatesMarket.privacyBanner', '已自動剝離：成員名單、Email、訂位碼 (PNR)、電話、帳務與私人憑證')}</span>
                    </div>
                    <div className="text-slate-700 dark:text-slate-200">
                        <span className="font-black">{sanitizedPreview.trip.title}</span> · {sanitizedPreview.days.length} {t('templatesMarket.daysUnit', '天')} · {previewStopsCount} {t('templatesMarket.stopsUnit', '站')}
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                        <select
                            value={pubRegion}
                            onChange={(e) => setPubRegion(e.target.value)}
                            aria-label={t('templatesMarket.regionAria', '地區')}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                        >
                            <option value="japan">{t('templatesMarket.regionJapan', '日本')}</option>
                            <option value="korea">{t('templatesMarket.regionKorea', '韓國')}</option>
                            <option value="sea">{t('templatesMarket.regionSea', '東南亞')}</option>
                            <option value="taiwan">{t('templatesMarket.regionTaiwan', '台灣')}</option>
                            <option value="europe">{t('templatesMarket.regionEurope', '歐洲')}</option>
                            <option value="other">{t('templatesMarket.regionOther', '其他')}</option>
                        </select>
                        <select
                            value={pubSeason}
                            onChange={(e) => setPubSeason(e.target.value)}
                            aria-label={t('templatesMarket.seasonAria', '季節')}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                        >
                            <option value="all">{t('templatesMarket.seasonAllLong', '全年適合')}</option>
                            <option value="spring">{t('templatesMarket.seasonSpring', '春')}</option>
                            <option value="summer">{t('templatesMarket.seasonSummer', '夏')}</option>
                            <option value="autumn">{t('templatesMarket.seasonAutumn', '秋')}</option>
                            <option value="winter">{t('templatesMarket.seasonWinter', '冬')}</option>
                        </select>
                    </div>
                    <div className="flex justify-end gap-2">
                        <button
                            type="button"
                            onClick={() => setShowPublishForm(false)}
                            className="px-3 py-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 font-bold"
                        >
                            {t('templatesMarket.cancel', '取消')}
                        </button>
                        <button
                            type="button"
                            disabled={isSubmitting}
                            onClick={handlePublish}
                            className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
                        >
                            {isSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                            <span>{t('templatesMarket.confirmPublish', '確認上架 D1 市集')}</span>
                        </button>
                    </div>
                </div>
            )}

            {/* 篩選列 */}
            <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[160px]">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                        type="text"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder={t('templatesMarket.searchPlaceholder', '搜尋城市、標籤...')}
                        className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                    />
                </div>
                <select
                    value={region}
                    onChange={(e) => setRegion(e.target.value)}
                    aria-label={t('templatesMarket.regionAria', '地區')}
                    className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                >
                    <option value="all">{t('templatesMarket.allRegions', '全部地區')}</option>
                    <option value="japan">{t('templatesMarket.regionJapan', '日本')}</option>
                    <option value="korea">{t('templatesMarket.regionKorea', '韓國')}</option>
                    <option value="sea">{t('templatesMarket.regionSea', '東南亞')}</option>
                    <option value="taiwan">{t('templatesMarket.regionTaiwan', '台灣')}</option>
                    <option value="europe">{t('templatesMarket.regionEurope', '歐洲')}</option>
                    <option value="other">{t('templatesMarket.regionOther', '其他')}</option>
                </select>
                <select
                    value={season}
                    onChange={(e) => setSeason(e.target.value)}
                    aria-label={t('templatesMarket.seasonAria', '季節')}
                    className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                >
                    <option value="all">{t('templatesMarket.allSeasons', '全年')}</option>
                    <option value="spring">{t('templatesMarket.seasonSpring', '春')}</option>
                    <option value="summer">{t('templatesMarket.seasonSummer', '夏')}</option>
                    <option value="autumn">{t('templatesMarket.seasonAutumn', '秋')}</option>
                    <option value="winter">{t('templatesMarket.seasonWinter', '冬')}</option>
                </select>
            </div>

            {/* 社群範本 (D1) */}
            <div className="space-y-2">
                <div className="flex items-center justify-between">
                    <h5 className="font-bold text-slate-700 dark:text-slate-200">
                        {t('templatesMarket.communitySection', '社群公開範本 (D1)')} ({communityTemplates.length})
                    </h5>
                    {isLoadingCommunity && <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-500" />}
                </div>
                {communityTemplates.length === 0 ? (
                    <p className="text-[11px] text-slate-400 dark:text-slate-500 py-2">
                        {t('templatesMarket.communityEmpty', '目前尚無社群上架範本，歡迎成為第一位分享者！')}
                    </p>
                ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {communityTemplates.map((tpl) => (
                            <div
                                key={tpl.id}
                                className="rounded-xl border border-indigo-200 dark:border-indigo-800/70 bg-white dark:bg-slate-800/80 p-3 flex flex-col justify-between gap-2"
                            >
                                <div>
                                    <div className="font-black text-slate-900 dark:text-slate-100">{tpl.title}</div>
                                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                        {tpl.destination || tpl.region} · {tpl.days} {t('templatesMarket.daysUnit', '天')}
                                        {Number(tpl.cloneCount) > 0 && (
                                            <span className="ml-1.5 text-indigo-600 dark:text-indigo-300 font-semibold">
                                                · {t('templatesMarket.cloneCountLabel', { count: tpl.cloneCount })}
                                            </span>
                                        )}
                                    </div>
                                </div>
                                <div className="flex items-center justify-between gap-2">
                                    <button
                                        type="button"
                                        onClick={() => handleCloneCommunity(tpl)}
                                        className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold inline-flex items-center gap-1"
                                    >
                                        <Download className="w-3 h-3" />
                                        <span>{t('templatesMarket.cloneBtn', '套用匯入')}</span>
                                    </button>
                                    {tpl.canDelete === true && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                if (typeof window !== 'undefined' && !window.confirm(t('templatesMarket.confirmRemove', { title: tpl.title }))) return;
                                                handleDeleteCommunity(tpl.id);
                                            }}
                                            aria-label={t('templatesMarket.removeAria', '下架範本')}
                                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400"
                                        >
                                            <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                    )}
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>

            {/* 內建精選 10 大路線 */}
            <div className="space-y-2">
                <h5 className="font-bold text-slate-700 dark:text-slate-200">
                    {t('templatesMarket.officialSection', '官方精選路線（離線可瀏覽）')} ({officialTemplates.length})
                </h5>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {officialTemplates.map((tpl) => (
                        <div
                            key={tpl.id}
                            className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/50 p-3 flex flex-col justify-between gap-2"
                        >
                            <div className="space-y-1">
                                <div className="font-bold text-slate-900 dark:text-slate-100">{tpl.title}</div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                    {tpl.destination} · {tpl.days} {t('templatesMarket.daysUnit', '天')}
                                </div>
                                <div className="flex flex-wrap gap-1 pt-0.5">
                                    {tpl.tags.map((tag) => (
                                        <span key={tag} className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                                            {tag}
                                        </span>
                                    ))}
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => onApplyTemplateJson?.(tpl.payload)}
                                className="self-start px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold inline-flex items-center gap-1 transition"
                            >
                                <Download className="w-3 h-3" />
                                <span>{t('templatesMarket.cloneBtn', '套用匯入')}</span>
                            </button>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
}
