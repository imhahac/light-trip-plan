/**
 * RecapPublishModal.jsx
 * ⭐4 互動式旅途回顧（?recap=）白名單發佈與管理視窗：
 * - 嚴格顯式白名單制（預設全不勾選，由擁有者明確挑選公開日誌與照片）
 * - 一鍵產生可隨時撤銷的 ?recap=<token> 公開連結
 * - 支援純前端 9:16 限動分享圖卡 PNG 一鍵匯出（免後端費用）
 */

import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Sparkles, X, Copy, Trash2, Download, ShieldCheck, Loader2, Check } from 'lucide-react';
import { toast } from 'sonner';
import { resolveSyncAuthContext } from '../../../services/auth/teamAuthService';
import { downloadRecapStoryPoster } from '../../../services/export/recapPosterService';
import { copyToClipboard } from '../../../utils/clipboard';
import { STORAGE_KEYS } from '../../../constants/storageKeys';
import { useAccessibleDialog } from '../../common/AccessibleModal';
import { useI18n } from '../../../i18n';

export default function RecapPublishModal({
    isOpen,
    onClose,
    trip,
    entries = [],
    places = [],
    signedUrls = {},
}) {
    const i18n = useI18n?.() || null;
    const t = i18n?.t || ((_, fb) => (typeof fb === 'string' ? fb : _));
    const [selectedJournalIds, setSelectedJournalIds] = useState([]);
    const [selectedMediaIds, setSelectedMediaIds] = useState([]);
    const [showFlightMap, setShowFlightMap] = useState(true);
    const [showPlaceTimeline, setShowPlaceTimeline] = useState(true);
    const [isPublishing, setIsPublishing] = useState(false);
    const [isRevoking, setIsRevoking] = useState(false);
    const [isExportingPoster, setIsExportingPoster] = useState(false);
    const [publishedToken, setPublishedToken] = useState('');

    const { dialogProps } = useAccessibleDialog({ isOpen, onClose });
    const syncChannel = String(trip?.syncChannel || '').trim();
    const tokenStorageKey = syncChannel ? `${STORAGE_KEYS.RECAP_TOKEN_PREFIX}${syncChannel}` : '';

    useEffect(() => {
        if (!isOpen || !tokenStorageKey || typeof window === 'undefined') return;
        let cancelled = false;
        try {
            const saved = window.localStorage.getItem(tokenStorageKey) || '';
            setPublishedToken(saved);
        } catch {
            // ignore
        }
        const { endpointUrl, apiToken, hasAuth } = resolveSyncAuthContext();
        if (syncChannel && endpointUrl && hasAuth) {
            const base = endpointUrl.replace(/\/+$/, '');
            fetch(`${base}/api/v1/trips/${encodeURIComponent(syncChannel)}/recap`, {
                method: 'GET',
                credentials: 'include',
                headers: apiToken ? { Authorization: `Bearer ${apiToken}` } : {},
            })
                .then((r) => (r.ok ? r.json() : null))
                .then((data) => {
                    if (cancelled || !data?.token) return;
                    setPublishedToken(data.token);
                    try { window.localStorage.setItem(tokenStorageKey, data.token); } catch { /* ignore */ }
                })
                .catch(() => {});
        }
        return () => { cancelled = true; };
    }, [isOpen, tokenStorageKey, syncChannel]);

    if (!isOpen || !trip || typeof document === 'undefined' || !document.body) return null;

    const allPhotos = [];
    entries.forEach((e) => {
        (e.photos || []).forEach((p) => {
            if (p?.r2Id) {
                allPhotos.push({
                    r2Id: String(p.r2Id),
                    url: signedUrls[p.r2Id] || p.dataUrl || '',
                    entryTitle: e.title || e.date,
                });
            }
        });
    });

    const recapUrl = publishedToken
        ? `${window.location.origin}${window.location.pathname}?recap=${encodeURIComponent(publishedToken)}`
        : '';

    const handlePublish = async () => {
        const { endpointUrl, apiToken, hasAuth } = resolveSyncAuthContext();
        if (!syncChannel || !endpointUrl || !hasAuth) {
            toast.error('請先將此旅程綁定雲端頻道並登入擁有者帳號');
            return;
        }
        setIsPublishing(true);
        try {
            const base = endpointUrl.replace(/\/+$/, '');
            const res = await fetch(`${base}/api/v1/trips/${encodeURIComponent(syncChannel)}/recap`, {
                method: 'POST',
                credentials: 'include',
                headers: {
                    'Content-Type': 'application/json',
                    ...(apiToken ? { Authorization: `Bearer ${apiToken}` } : {}),
                },
                body: JSON.stringify({
                    title: trip.title || '旅途回顧',
                    allowedJournalIds: selectedJournalIds,
                    allowedMediaIds: selectedMediaIds,
                    showFlightMap,
                    showPlaceTimeline,
                    replacePrevious: true,
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
            setPublishedToken(data.token);
            if (tokenStorageKey && typeof window !== 'undefined') {
                try { window.localStorage.setItem(tokenStorageKey, data.token); } catch { /* ignore */ }
            }
            const fullUrl = `${window.location.origin}${window.location.pathname}?recap=${encodeURIComponent(data.token)}`;
            await copyToClipboard(fullUrl).catch(() => {});
            toast.success('✨ 已建立白名單旅途回顧連結並複製至剪貼簿！');
        } catch (err) {
            toast.error(err?.message || '發佈旅途回顧失敗');
        } finally {
            setIsPublishing(false);
        }
    };

    const handleRevoke = async () => {
        if (!publishedToken || !syncChannel) return;
        const { endpointUrl, apiToken } = resolveSyncAuthContext();
        if (!endpointUrl) {
            toast.error('尚未設定 Worker 端點網址，無法撤銷公開連結');
            return;
        }
        setIsRevoking(true);
        try {
            const base = endpointUrl.replace(/\/+$/, '');
            const res = await fetch(
                `${base}/api/v1/trips/${encodeURIComponent(syncChannel)}/recap/${encodeURIComponent(publishedToken)}`,
                {
                    method: 'DELETE',
                    credentials: 'include',
                    headers: apiToken ? { Authorization: `Bearer ${apiToken}` } : {},
                }
            );
            if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                throw new Error(data.error || `HTTP ${res.status}`);
            }
            setPublishedToken('');
            if (tokenStorageKey && typeof window !== 'undefined') {
                try { window.localStorage.removeItem(tokenStorageKey); } catch { /* ignore */ }
            }
            toast.success('已即時撤銷此公開回顧連結（外部開啟將回傳 410 已失效）');
        } catch (err) {
            toast.error(err?.message || '撤銷失敗');
        } finally {
            setIsRevoking(false);
        }
    };

    const handleDownloadPoster = async () => {
        setIsExportingPoster(true);
        try {
            const firstPhoto = allPhotos.find((p) => selectedMediaIds.includes(p.r2Id)) || allPhotos[0];
            await downloadRecapStoryPoster({
                title: trip.title || '旅途回顧',
                dateRange: trip.startDate && trip.endDate ? `${trip.startDate} ~ ${trip.endDate}` : (trip.startDate || ''),
                stats: {
                    daysCount: trip.startDate && trip.endDate
                        ? Math.max(1, Math.round((new Date(trip.endDate) - new Date(trip.startDate)) / 86400000) + 1)
                        : entries.length || 1,
                    placesCount: places.length,
                    photosCount: selectedMediaIds.length || allPhotos.length,
                },
                highlights: places.slice(0, 5).map((p) => p.name),
                coverPhotoUrl: firstPhoto?.url || '',
            });
            toast.success('🎨 已匯出 9:16 限動分享海報 PNG！');
        } catch (err) {
            toast.error(err?.message || '匯出海報失敗');
        } finally {
            setIsExportingPoster(false);
        }
    };

    return createPortal(
        <div
            className="fixed inset-0 z-[85] bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={onClose}
        >
            <div
                {...dialogProps}
                aria-label={t('recapModal.title', '互動式旅途回顧與 9:16 限動海報')}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl max-w-lg w-full max-h-[88dvh] flex flex-col shadow-2xl overflow-hidden text-slate-900 dark:text-slate-100"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <h3 className="text-base font-black flex items-center gap-2">
                        <Sparkles className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                        <span>{t('recapModal.title', '互動式旅途回顧與 9:16 限動海報')}</span>
                    </h3>
                    <button type="button" onClick={onClose} aria-label={t('common.close', '關閉')} className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition">
                        <X className="w-5 h-5" />
                    </button>
                </div>

                <div className="p-5 overflow-y-auto space-y-4 flex-1 text-xs">
                    <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 flex items-start gap-2 text-emerald-900 dark:text-emerald-200">
                        <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                        <span>
                            <strong>嚴格白名單隱私保護：</strong>僅勾選的遊記與照片會公開顯示並動態續簽防破圖；所有機票確認號、護照 PDF、帳務費用與成員 Email 皆由後端強制剝離。
                        </span>
                    </div>

                    {/* 顯示選項 */}
                    <div className="flex flex-wrap gap-3">
                        <label className="inline-flex items-center gap-1.5 font-bold cursor-pointer">
                            <input type="checkbox" checked={showFlightMap} onChange={(e) => setShowFlightMap(e.target.checked)} className="rounded" />
                            <span>顯示飛行航線圖（僅機場代碼）</span>
                        </label>
                        <label className="inline-flex items-center gap-1.5 font-bold cursor-pointer">
                            <input type="checkbox" checked={showPlaceTimeline} onChange={(e) => setShowPlaceTimeline(e.target.checked)} className="rounded" />
                            <span>顯示公開景點足跡</span>
                        </label>
                    </div>

                    {/* 勾選公開遊記 */}
                    <div className="space-y-1.5">
                        <div className="font-extrabold text-slate-600 dark:text-slate-300">
                            選擇要公開的遊記（已選 {selectedJournalIds.length} / {entries.length}）
                        </div>
                        {entries.length === 0 ? (
                            <p className="text-slate-400">此旅程尚無遊記，可先撰寫或直接匯出 9:16 限動海報。</p>
                        ) : (
                            <div className="max-h-32 overflow-y-auto space-y-1 border border-slate-200 dark:border-slate-700 rounded-xl p-2">
                                {entries.map((entry) => {
                                    const checked = selectedJournalIds.includes(entry.id);
                                    return (
                                        <label key={entry.id} className="flex items-center gap-2 py-1 px-1.5 rounded hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer">
                                            <input
                                                type="checkbox"
                                                checked={checked}
                                                onChange={() => setSelectedJournalIds((prev) =>
                                                    prev.includes(entry.id) ? prev.filter((x) => x !== entry.id) : [...prev, entry.id]
                                                )}
                                                className="rounded"
                                            />
                                            <span className="font-mono text-[10px] text-slate-400">{entry.date}</span>
                                            <span className="font-bold truncate">{entry.title || '未命名遊記'}</span>
                                        </label>
                                    );
                                })}
                            </div>
                        )}
                    </div>

                    {/* 勾選公開照片（僅 R2 圖片） */}
                    {allPhotos.length > 0 && (
                        <div className="space-y-1.5">
                            <div className="font-extrabold text-slate-600 dark:text-slate-300">
                                選擇要公開的精選照片（已選 {selectedMediaIds.length} / {allPhotos.length}）
                            </div>
                            <div className="grid grid-cols-4 gap-2 max-h-36 overflow-y-auto">
                                {allPhotos.map((ph) => {
                                    const checked = selectedMediaIds.includes(ph.r2Id);
                                    return (
                                        <button
                                            key={ph.r2Id}
                                            type="button"
                                            onClick={() => setSelectedMediaIds((prev) =>
                                                prev.includes(ph.r2Id) ? prev.filter((x) => x !== ph.r2Id) : [...prev, ph.r2Id]
                                            )}
                                            className={`relative aspect-square rounded-lg overflow-hidden border-2 transition ${
                                                checked ? 'border-indigo-600 ring-2 ring-indigo-400/50' : 'border-slate-200 dark:border-slate-700 opacity-70'
                                            }`}
                                        >
                                            {ph.url ? <img src={ph.url} alt="" className="w-full h-full object-cover" /> : <div className="w-full h-full bg-slate-200" />}
                                            {checked && (
                                                <span className="absolute top-1 right-1 w-5 h-5 rounded-full bg-indigo-600 text-white flex items-center justify-center">
                                                    <Check className="w-3 h-3" />
                                                </span>
                                            )}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* 已產生連結區 */}
                    {recapUrl && (
                        <div className="p-3 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 space-y-2">
                            <div className="font-bold text-indigo-800 dark:text-indigo-200">{t('recapModal.activeLinkTitle', '公開回顧連結已啟用：')}</div>
                            <div className="font-mono text-[11px] bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 p-2 rounded-lg border border-indigo-200 dark:border-indigo-800 break-all">
                                {recapUrl}
                            </div>
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => copyToClipboard(recapUrl, t('recapModal.activeLinkLabel', '公開回顧連結'))}
                                    className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold inline-flex items-center gap-1"
                                >
                                    <Copy className="w-3.5 h-3.5" /> {t('recapModal.copyBtn', '複製連結')}
                                </button>
                                <button
                                    type="button"
                                    disabled={isRevoking}
                                    onClick={handleRevoke}
                                    className="px-3 py-1.5 rounded-lg bg-rose-100 dark:bg-rose-950/70 hover:bg-rose-200 dark:hover:bg-rose-900/70 text-rose-800 dark:text-rose-200 font-bold inline-flex items-center gap-1"
                                >
                                    <Trash2 className="w-3.5 h-3.5" /> {isRevoking ? t('recapModal.revoking', '撤銷中...') : t('recapModal.revokeBtn', '立即撤銷連結')}
                                </button>
                            </div>
                        </div>
                    )}
                </div>

                <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                    <button
                        type="button"
                        disabled={isExportingPoster}
                        onClick={handleDownloadPoster}
                        className="px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-xs font-extrabold inline-flex items-center gap-1.5 transition"
                    >
                        {isExportingPoster ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                        <span>{t('recapModal.exportPosterBtn', '匯出 9:16 限動海報')}</span>
                    </button>
                    <button
                        type="button"
                        disabled={isPublishing || !syncChannel}
                        onClick={handlePublish}
                        className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white text-xs font-extrabold inline-flex items-center gap-1.5 transition"
                    >
                        {isPublishing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                        <span>{syncChannel ? t('recapModal.publishBtn', '產生公開回顧連結') : t('recapModal.bindChannelFirst', '需先綁定雲端頻道')}</span>
                    </button>
                </div>
            </div>
        </div>,
        document.body
    );
}
