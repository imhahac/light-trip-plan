/**
 * OfflinePackCard.jsx
 * F3：輕量離線旅遊包（5–30 MB）下載、計程車地址卡檢視、離線憑證開啟與快取清除卡片
 */

import React, { useState, useEffect } from 'react';
import { Download, Trash2, WifiOff, Car, FileText, Loader2, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';
import { placeItemRepo, journalRepo } from '../../services/db';
import { getStoredApiSyncConfig, signMediaBatch } from '../../services/api/ingestApiService';
import { getStoredTeamJwt, getStoredTeamUser, resolveTeamApiBaseUrl } from '../../services/auth/teamAuthService';
import {
    downloadOfflinePack,
    getOfflinePackManifest,
    clearOfflinePack,
    matchCachedOfflineMedia,
    formatBytesReadable,
    isSafeInlineMediaMime,
    normalizeMediaMime,
} from '../../services/offline/offlinePackService';
import { useI18n } from '../../i18n';

export default function OfflinePackCard({ trip, hotels = [], reservations = [] }) {
    const { t } = useI18n();
    const [manifest, setManifest] = useState(null);
    const [isDownloading, setIsDownloading] = useState(false);
    const [progress, setProgress] = useState(null);
    const [showTaxiCards, setShowTaxiCards] = useState(false);

    useEffect(() => {
        setManifest(trip?.id ? getOfflinePackManifest(trip.id) : null);
        setShowTaxiCards(false);
    }, [trip?.id]);

    if (!trip?.id) return null;

    const handleDownload = async () => {
        setIsDownloading(true);
        setProgress({ done: 0, total: 0 });
        try {
            const [places, journals] = await Promise.all([
                placeItemRepo.getByTrip(trip.id).catch(() => []),
                journalRepo.getByTrip(trip.id).catch(() => []),
            ]);

            // 收集憑證／照片 mediaId（含 R2 續簽）
            const mediaCandidates = new Map();
            const collectMedia = (item, fallbackName) => {
                const mid = item?.mediaId || item?.r2MediaId;
                if (mid && !mediaCandidates.has(mid)) {
                    mediaCandidates.set(mid, {
                        id: mid,
                        filename: item?.filename || item?.title || item?.name || fallbackName || mid,
                        signedUrl: item?.signedUrl || item?.url || '',
                    });
                }
                if (Array.isArray(item?.linkedMediaIds)) {
                    item.linkedMediaIds.forEach((lid, idx) => {
                        const cleanId = typeof lid === 'string' ? lid.trim() : '';
                        if (cleanId && !mediaCandidates.has(cleanId)) {
                            mediaCandidates.set(cleanId, {
                                id: cleanId,
                                filename: `${fallbackName || 'media'}_${idx + 1}`,
                                signedUrl: '',
                            });
                        }
                    });
                }
                if (Array.isArray(item?.photos)) {
                    item.photos.forEach((ph, idx) => {
                        const phId = ph?.mediaId || ph?.r2Id;
                        if (phId && !mediaCandidates.has(phId)) {
                            mediaCandidates.set(phId, {
                                id: phId,
                                filename: ph.caption || `photo_${idx + 1}`,
                                signedUrl: ph.url || '',
                            });
                        }
                    });
                }
            };

            (reservations || []).forEach((r) => collectMedia(r, r.title));
            (places || []).forEach((p) => collectMedia(p, p.name));
            (journals || []).forEach((j) => collectMedia(j, j.date));

            const idsToSign = Array.from(mediaCandidates.keys());
            if (idsToSign.length > 0) {
                const cfg = getStoredApiSyncConfig();
                const endpointUrl = resolveTeamApiBaseUrl(cfg?.endpointUrl || '');
                const effectiveToken = (cfg?.apiToken || getStoredTeamJwt() || '').trim();
                const hasTeamSession = Boolean(getStoredTeamUser());
                if (endpointUrl && (effectiveToken || hasTeamSession)) {
                    const signedRes = await signMediaBatch({
                        endpointUrl,
                        apiToken: effectiveToken,
                        ids: idsToSign,
                    }).catch(() => ({ urls: {} }));
                    const urls = signedRes?.urls || {};
                    Object.entries(urls).forEach(([id, info]) => {
                        const url = typeof info === 'string' ? info : info?.signedUrl;
                        if (url && mediaCandidates.has(id)) {
                            mediaCandidates.get(id).signedUrl = url;
                        }
                    });
                }
            }

            const saved = await downloadOfflinePack({
                trip,
                places,
                hotels,
                reservations,
                mediaItems: Array.from(mediaCandidates.values()),
                onProgress: setProgress,
            });
            setManifest(saved);
            toast.success(
                t('offlinePack.downloadSuccess', {
                    cards: saved.taxiCards.length,
                    media: saved.mediaCount,
                    size: formatBytesReadable(saved.totalBytes),
                })
            );
        } catch (err) {
            toast.error(err?.message || '離線包下載失敗');
        } finally {
            setIsDownloading(false);
            setProgress(null);
        }
    };

    const handleClear = async () => {
        await clearOfflinePack(trip.id);
        setManifest(null);
        setShowTaxiCards(false);
        toast.info(t('offlinePack.cleared'));
    };

    const handleOpenCachedMedia = async (entry) => {
        const res = await matchCachedOfflineMedia(entry.mediaId);
        if (!res) {
            toast.warning(t('offlinePack.cacheMiss'));
            return;
        }
        const blob = await res.blob();
        const rawMime = normalizeMediaMime(blob.type || res.headers?.get?.('Content-Type') || entry.mimeType);
        if (isSafeInlineMediaMime(rawMime)) {
            const safeBlob = normalizeMediaMime(blob.type) === rawMime ? blob : new Blob([blob], { type: rawMime });
            const blobUrl = URL.createObjectURL(safeBlob);
            window.open(blobUrl, '_blank', 'noopener,noreferrer');
            setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
            return;
        }
        // 非白名單 MIME（如 HTML/SVG）一律降級為 octet-stream 強制下載，阻斷同源 blob: XSS
        const downloadBlob = new Blob([blob], { type: 'application/octet-stream' });
        const blobUrl = URL.createObjectURL(downloadBlob);
        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = entry.filename || entry.mediaId || 'attachment';
        link.rel = 'noopener noreferrer';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
    };

    return (
        <div className="p-4 rounded-2xl border border-teal-200 dark:border-teal-800/80 bg-teal-50/60 dark:bg-teal-950/35 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-teal-800 dark:text-teal-200 font-bold text-xs">
                    <WifiOff className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                    <span>{t('offlinePack.title')}</span>
                    {manifest && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-teal-100 dark:bg-teal-900/70 text-teal-700 dark:text-teal-200 text-[10px] font-bold">
                            <CheckCircle2 className="w-3 h-3" />
                            <span>{formatBytesReadable(manifest.totalBytes)}</span>
                        </span>
                    )}
                </div>
                {manifest && (
                    <span className="text-[10px] text-teal-700/80 dark:text-teal-300/90 font-mono">
                        {t('offlinePack.summaryStats', {
                            media: manifest.mediaCount,
                            cards: manifest.taxiCards?.length || 0,
                        })}
                    </span>
                )}
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                {t('offlinePack.desc')}
            </p>
            <div className="flex flex-wrap items-center gap-2">
                <button
                    type="button"
                    onClick={handleDownload}
                    disabled={isDownloading}
                    className="flex-1 min-w-[150px] py-2 px-3 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                    {isDownloading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                    <span>
                        {isDownloading && progress?.total > 0
                            ? `${t('offlinePack.downloading')} (${progress.done}/${progress.total})`
                            : manifest
                                ? t('offlinePack.refreshBtn')
                                : t('offlinePack.downloadBtn')}
                    </span>
                </button>
                {manifest && (manifest.taxiCards?.length || 0) > 0 && (
                    <button
                        type="button"
                        onClick={() => setShowTaxiCards((v) => !v)}
                        className="py-2 px-3 bg-white dark:bg-slate-900 hover:bg-teal-50 dark:hover:bg-teal-950/60 text-teal-800 dark:text-teal-200 border border-teal-200 dark:border-teal-800 rounded-xl text-xs font-bold transition flex items-center gap-1.5"
                    >
                        <Car className="w-3.5 h-3.5" />
                        <span>{t('offlinePack.taxiCardsBtn', { count: manifest.taxiCards.length })}</span>
                    </button>
                )}
                {manifest && (
                    <button
                        type="button"
                        onClick={handleClear}
                        title={t('offlinePack.clearBtn')}
                        aria-label={t('offlinePack.clearBtn')}
                        className="p-2 bg-white dark:bg-slate-900 hover:bg-rose-50 dark:hover:bg-rose-950/50 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800 rounded-xl transition"
                    >
                        <Trash2 className="w-3.5 h-3.5" />
                    </button>
                )}
            </div>

            {manifest && manifest.mediaEntries?.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                    {manifest.mediaEntries.map((entry) => (
                        <button
                            key={entry.mediaId}
                            type="button"
                            onClick={() => handleOpenCachedMedia(entry)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-teal-200 dark:border-teal-800 hover:bg-teal-100/60 dark:hover:bg-teal-900/50 text-[11px] font-semibold text-teal-800 dark:text-teal-200 transition"
                        >
                            <FileText className="w-3 h-3" />
                            <span className="truncate max-w-[140px]">{entry.filename}</span>
                        </button>
                    ))}
                </div>
            )}

            {showTaxiCards && manifest?.taxiCards?.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-teal-200/80 dark:border-teal-800/70 max-h-60 overflow-y-auto">
                    {manifest.taxiCards.map((card) => (
                        <div key={card.id} className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-teal-200/80 dark:border-teal-800/70 space-y-1">
                            <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-900 dark:text-slate-100">
                                <span>{card.type === 'hotel' ? '🏨' : '📍'}</span>
                                <span>{card.name}</span>
                            </div>
                            <div className="text-sm font-bold text-teal-900 dark:text-teal-200 select-all leading-snug">
                                {card.address}
                            </div>
                            {card.extra && (
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">{card.extra}</div>
                            )}
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}
