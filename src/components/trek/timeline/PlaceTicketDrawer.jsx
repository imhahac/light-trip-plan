/**
 * PlaceTicketDrawer.jsx
 * ⭐2 景點 ↔ 預訂憑證「原地全螢幕高亮驗票抽屜」：
 * - 顯示該站關聯的 reservations 確認編號（超大字一鍵複製）與時間備註
 * - 支援三層離線優先載入綁定憑證（本地 fileRepo → Offline Pack Cache Storage → R2 signedUrl）
 * - 圖片支援「☀️ 白底高對比掃碼模式」；PDF 提供行動端友善開啟／下載大鈕；關閉時嚴格 revokeObjectURL
 */

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
    X,
    Ticket,
    Copy,
    Check,
    Sun,
    FileText,
    ExternalLink,
    WifiOff,
    Loader2,
} from 'lucide-react';
import { toast } from 'sonner';
import { fileRepo } from '../../../services/db';
import {
    readOfflineCachedMediaUrl,
    isSafeInlineMediaMime,
    normalizeMediaMime,
} from '../../../services/offline/offlinePackService';
import { copyToClipboard } from '../../../utils/clipboard';
import { sanitizeSafeHref } from '../../../utils/imageSafety';
import { useI18n } from '../../../i18n';
import { useAccessibleDialog } from '../../common/AccessibleModal';

export default function PlaceTicketDrawer({
    isOpen,
    onClose,
    place,
    reservations = [],
    mediaFiles = [],
}) {
    const { t } = useI18n();
    const { dialogProps } = useAccessibleDialog({ isOpen, onClose });
    const [copiedCode, setCopiedCode] = useState('');
    const [highContrast, setHighContrast] = useState(true);
    const [resolvedMedia, setResolvedMedia] = useState([]);
    const [isLoadingMedia, setIsLoadingMedia] = useState(false);

    const linkedResIds = Array.isArray(place?.linkedReservationIds) ? place.linkedReservationIds : [];
    const linkedMediaIds = Array.isArray(place?.linkedMediaIds) ? place.linkedMediaIds : [];
    const linkedMediaKey = linkedMediaIds.join(',');

    const matchedReservations = (reservations || []).filter((r) =>
        linkedResIds.includes(String(r.id))
    );

    useEffect(() => {
        if (!isOpen || linkedMediaIds.length === 0) {
            setResolvedMedia([]);
            return undefined;
        }

        let cancelled = false;
        const createdObjectUrls = [];
        setIsLoadingMedia(true);

        (async () => {
            try {
                const localFiles = place?.tripId
                    ? await fileRepo.getByTrip(place.tripId).catch(() => [])
                    : [];
                const localById = new Map();
                localFiles.forEach((f) => {
                    if (f?.id) localById.set(String(f.id), f);
                    if (f?.r2MediaId) localById.set(String(f.r2MediaId), f);
                });
                const remoteById = new Map();
                (mediaFiles || []).forEach((m) => {
                    if (m?.id) remoteById.set(String(m.id), m);
                    if (m?.r2MediaId) remoteById.set(String(m.r2MediaId), m);
                });

                const out = [];
                for (const mid of linkedMediaIds) {
                    const key = String(mid);
                    const localItem = localById.get(key);
                    const remoteItem = remoteById.get(key);
                    const fileName = localItem?.fileName || remoteItem?.fileName || remoteItem?.filename || key;
                    let url = '';
                    let mimeType = localItem?.mimeType || remoteItem?.mimeType || remoteItem?.contentType || '';
                    let source = 'remote';

                    let isInlineSafe = true;
                    // 1. 優先讀取純本地 DataURL / Blob
                    if (localItem?.localDataUrl) {
                        const dataMimeMatch = String(localItem.localDataUrl).match(/^data:([^;,]+)/i);
                        const dataMime = normalizeMediaMime(dataMimeMatch?.[1] || mimeType);
                        isInlineSafe = isSafeInlineMediaMime(dataMime);
                        url = localItem.localDataUrl;
                        mimeType = dataMime || mimeType;
                        source = 'local';
                    } else if (localItem?.blob instanceof Blob) {
                        const rawMime = normalizeMediaMime(localItem.blob.type || mimeType);
                        isInlineSafe = isSafeInlineMediaMime(rawMime);
                        const safeMime = isInlineSafe ? rawMime : 'application/octet-stream';
                        const safeBlob = normalizeMediaMime(localItem.blob.type) === safeMime
                            ? localItem.blob
                            : new Blob([localItem.blob], { type: safeMime });
                        url = URL.createObjectURL(safeBlob);
                        createdObjectUrls.push(url);
                        mimeType = safeMime;
                        source = 'local';
                    } else {
                        // 2. 優先自離線旅遊包 Cache Storage 0ms 秒開
                        const cached = await readOfflineCachedMediaUrl(localItem?.r2MediaId || key);
                        if (cached?.url) {
                            if (cancelled) {
                                // P1-9：非同步等待期間若抽屜已關閉，立即回收新建立的 blob URL 防記憶體洩漏
                                try { URL.revokeObjectURL(cached.url); } catch { /* ignore */ }
                                return;
                            }
                            url = cached.url;
                            createdObjectUrls.push(url);
                            mimeType = cached.mimeType || mimeType;
                            isInlineSafe = cached.isInlineSafe !== false;
                            source = 'offline_pack';
                        } else if (remoteItem?.signedUrl || remoteItem?.r2SignedUrl || localItem?.r2SignedUrl) {
                            // 3. 退回線上 R2 簽名網址
                            url = remoteItem?.signedUrl || remoteItem?.r2SignedUrl || localItem?.r2SignedUrl;
                            source = 'remote';
                        }
                    }

                    const normMime = normalizeMediaMime(mimeType);
                    const isSvg = normMime === 'image/svg+xml' || /\.svg$/i.test(fileName);
                    const isImage = isInlineSafe && !isSvg && (/^image\//i.test(normMime) || /\.(png|jpe?g|webp|gif)$/i.test(fileName));
                    const isPdf = isInlineSafe && (/pdf/i.test(normMime) || /\.pdf$/i.test(fileName));
                    out.push({ id: key, fileName, url, mimeType: normMime, isImage, isPdf, isInlineSafe, source });
                }

                if (!cancelled) {
                    setResolvedMedia(out);
                }
            } finally {
                if (!cancelled) setIsLoadingMedia(false);
            }
        })();

        return () => {
            cancelled = true;
            createdObjectUrls.forEach((u) => {
                try {
                    URL.revokeObjectURL(u);
                } catch {
                    // ignore
                }
            });
        };
    }, [isOpen, place?.id, place?.tripId, linkedMediaKey, mediaFiles]);

    if (!isOpen || !place || typeof document === 'undefined' || !document.body) return null;

    const handleCopy = async (code) => {
        if (!code) return;
        const ok = await copyToClipboard(code).catch(() => false);
        if (ok) {
            setCopiedCode(code);
            toast.success(t('ticketDrawer.copiedCode', { code }));
            setTimeout(() => setCopiedCode(''), 1800);
        }
    };

    return createPortal(
        <div
            className="fixed inset-0 z-[85] bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4"
            onClick={onClose}
        >
            <div
                {...dialogProps}
                aria-label={place.name}
                className={`w-full sm:max-w-lg max-h-[92dvh] rounded-t-3xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden ${
                    highContrast
                        ? 'force-light bg-white text-slate-950'
                        : 'bg-slate-900 text-slate-100 border border-slate-700'
                }`}
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
                <div className={`px-5 py-4 border-b flex items-center justify-between gap-2 ${highContrast ? 'border-slate-200 bg-slate-50' : 'border-slate-800 bg-slate-950/60'}`}>
                    <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
                            <Ticket className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                            <h3 className="text-sm font-black truncate">{place.name}</h3>
                            <p className={`text-[11px] truncate ${highContrast ? 'text-slate-500' : 'text-slate-400'}`}>
                                {t('ticketDrawer.subtitle')}
                            </p>
                        </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                        <button
                            type="button"
                            onClick={() => setHighContrast((v) => !v)}
                            className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 border transition ${
                                highContrast
                                    ? 'bg-amber-50 border-amber-300 text-amber-900'
                                    : 'bg-slate-800 border-slate-700 text-slate-200'
                            }`}
                            title={t('ticketDrawer.highContrastHint')}
                        >
                            <Sun className="w-3.5 h-3.5" />
                            <span>{t('ticketDrawer.highContrastBtn')}</span>
                        </button>
                        <button
                            type="button"
                            onClick={onClose}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 transition"
                            aria-label="Close"
                        >
                            <X className="w-5 h-5" />
                        </button>
                    </div>
                </div>

                {/* Body */}
                <div className="p-5 overflow-y-auto space-y-4 flex-1">
                    {matchedReservations.length === 0 && resolvedMedia.length === 0 && !isLoadingMedia && (
                        <div className="text-center py-8 text-xs text-slate-400">
                            {t('ticketDrawer.empty')}
                        </div>
                    )}

                    {/* 綁定預訂確認號卡片 */}
                    {matchedReservations.map((res) => {
                        const code = res.confirmationCode || res.confirmationNo || res.bookingRef || '';
                        const title = res.title || res.name || res.hotelName || res.airline || '預訂憑證';
                        return (
                            <div
                                key={res.id}
                                className={`p-4 rounded-2xl border space-y-2.5 ${
                                    highContrast
                                        ? 'bg-slate-50 border-slate-200'
                                        : 'bg-slate-800/80 border-slate-700'
                                }`}
                            >
                                <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                        <span className="text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800">
                                            {res.type || 'reservation'}
                                        </span>
                                        <h4 className="text-base font-black mt-1 break-words">{title}</h4>
                                        {(res.date || res.checkIn || res.startTime) && (
                                            <p className="text-xs text-slate-500 mt-0.5">
                                                {res.date || res.checkIn} {res.startTime || res.time || ''}
                                            </p>
                                        )}
                                    </div>
                                </div>

                                {code && (
                                    <button
                                        type="button"
                                        onClick={() => handleCopy(code)}
                                        className="w-full p-3 rounded-xl bg-white border-2 border-indigo-200 hover:border-indigo-400 flex items-center justify-between gap-2 text-left transition"
                                    >
                                        <div className="min-w-0">
                                            <div className="text-[10px] font-bold text-slate-500">{t('ticketDrawer.confirmCodeLabel')}</div>
                                            <div className="font-mono text-xl sm:text-2xl font-black tracking-wider text-slate-950 break-all">
                                                {code}
                                            </div>
                                        </div>
                                        <span className="p-2 rounded-lg bg-indigo-50 text-indigo-700 shrink-0">
                                            {copiedCode === code ? <Check className="w-5 h-5 text-emerald-600" /> : <Copy className="w-5 h-5" />}
                                        </span>
                                    </button>
                                )}

                                {res.notes && (
                                    <p className={`text-xs whitespace-pre-wrap leading-relaxed ${highContrast ? 'text-slate-600' : 'text-slate-300'}`}>
                                        {res.notes}
                                    </p>
                                )}
                            </div>
                        );
                    })}

                    {/* 綁定媒體憑證（QR Code 截圖 / PDF） */}
                    {isLoadingMedia && (
                        <div className="py-6 flex items-center justify-center gap-2 text-xs text-slate-400">
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>{t('ticketDrawer.loadingMedia')}</span>
                        </div>
                    )}

                    {resolvedMedia.map((m) => (
                        <div
                            key={m.id}
                            className={`rounded-2xl border overflow-hidden ${
                                highContrast ? 'bg-white border-slate-200' : 'bg-slate-800 border-slate-700'
                            }`}
                        >
                            <div className="px-3.5 py-2 border-b border-slate-200/70 flex items-center justify-between gap-2 text-xs">
                                <span className="font-bold truncate">{m.fileName}</span>
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 shrink-0">
                                    {m.source === 'offline_pack'
                                        ? t('ticketDrawer.badgeOfflineCached')
                                        : m.source === 'local'
                                            ? t('ticketDrawer.badgeLocal')
                                            : 'R2'}
                                </span>
                            </div>
                            {!m.url ? (
                                <div className="p-6 text-center text-xs text-slate-400 flex flex-col items-center gap-2">
                                    <WifiOff className="w-5 h-5" />
                                    <span>{t('ticketDrawer.mediaUnavailableOffline')}</span>
                                </div>
                            ) : m.isImage ? (
                                <div className="p-3 bg-white flex items-center justify-center">
                                    <img
                                        src={m.url}
                                        alt={m.fileName}
                                        className="max-h-[55dvh] w-auto object-contain rounded-lg"
                                    />
                                </div>
                            ) : (
                                <div className="p-4 flex flex-col sm:flex-row items-center justify-between gap-3">
                                    <div className="flex items-center gap-2.5 text-xs">
                                        <FileText className="w-6 h-6 text-rose-500 shrink-0" />
                                        <span className="font-semibold break-all">{m.fileName}</span>
                                    </div>
                                    {sanitizeSafeHref(m.url) && (
                                        <a
                                            href={sanitizeSafeHref(m.url)}
                                            target={m.isInlineSafe === false ? undefined : '_blank'}
                                            rel="noopener noreferrer"
                                            download={m.isPdf || m.isInlineSafe === false ? m.fileName : undefined}
                                            className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5 shrink-0 transition"
                                        >
                                            <ExternalLink className="w-4 h-4" />
                                            <span>{t('ticketDrawer.openPdfBtn')}</span>
                                        </a>
                                    )}
                                </div>
                            )}
                        </div>
                    ))}
                </div>
            </div>
        </div>,
        document.body
    );
}
