/**
 * SmartPassFullScreenModal.jsx
 * F04：離線高對比全螢幕「票券 / QR 登機亮屏卡 (Smart Pass Card)」
 * - 強制白底高對比（方便機場安檢／JR 閘門／美術館掃碼）
 * - 自動請求 Screen WakeLock 防休眠，關閉／卸載時確實釋放
 * - 使用 onCloseRef 保護 keydown effect，杜絕 modal 焦點被重綁偷走（AGENTS.md Rule #4）
 */

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, ChevronLeft, ChevronRight, Copy, Check, Sun, Calendar, Clock, Hash, Plane, Ticket } from 'lucide-react';
import { copyToClipboard } from '../../utils/clipboard';
import { formatDateRangeWithWeekday } from '../../utils/dateHelpers';
import { sanitizeSafeHref } from '../../utils/imageSafety';
import { useI18n } from '../../i18n';

export function SmartPassFullScreenModal({
    isOpen,
    onClose,
    reservations = [],
    initialId = null,
}) {
    const { t, lang } = useI18n();
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;

    const [activeIndex, setActiveIndex] = useState(0);
    const [copied, setCopied] = useState(false);
    const [wakeLockActive, setWakeLockActive] = useState(false);
    const touchStartXRef = useRef(null);

    useEffect(() => {
        if (!isOpen) return;
        if (initialId) {
            const foundIdx = reservations.findIndex((r) => r?.id === initialId);
            setActiveIndex(foundIdx >= 0 ? foundIdx : 0);
        } else {
            setActiveIndex(0);
        }
        setCopied(false);
    }, [isOpen, initialId, reservations]);

    useEffect(() => {
        if (!isOpen) return undefined;
        let sentinel = null;
        let cancelled = false;

        const requestWakeLock = async () => {
            try {
                if (typeof navigator !== 'undefined' && navigator.wakeLock?.request) {
                    const lock = await navigator.wakeLock.request('screen');
                    if (cancelled) {
                        await lock.release?.().catch(() => {});
                        return;
                    }
                    sentinel = lock;
                    setWakeLockActive(true);
                    sentinel.addEventListener?.('release', () => {
                        if (!cancelled) setWakeLockActive(false);
                    });
                }
            } catch {
                // 不支援或低電量拒絕時優雅降級
                if (!cancelled) setWakeLockActive(false);
            }
        };
        requestWakeLock();

        const onKeyDown = (e) => {
            if (e.key === 'Escape') {
                onCloseRef.current?.();
            } else if (e.key === 'ArrowRight') {
                setActiveIndex((prev) => (reservations.length > 0 ? (prev + 1) % reservations.length : 0));
            } else if (e.key === 'ArrowLeft') {
                setActiveIndex((prev) => (reservations.length > 0 ? (prev - 1 + reservations.length) % reservations.length : 0));
            }
        };
        window.addEventListener('keydown', onKeyDown);

        return () => {
            cancelled = true;
            window.removeEventListener('keydown', onKeyDown);
            setWakeLockActive(false);
            if (sentinel?.release) {
                sentinel.release().catch(() => {});
            }
        };
    }, [isOpen, reservations.length]);

    if (!isOpen || !Array.isArray(reservations) || reservations.length === 0) return null;

    const safeIdx = Math.min(Math.max(0, activeIndex), reservations.length - 1);
    const pass = reservations[safeIdx];
    const isFlight = pass?.type === 'flight';
    const rawQrUrl = pass?.qrImageUrl || pass?.attachmentPreviewUrl || '';
    const safeQrUrl = rawQrUrl && (rawQrUrl.startsWith('data:image/') || sanitizeSafeHref(rawQrUrl)) ? rawQrUrl : '';

    const handleCopyCode = async () => {
        if (!pass?.confirmationCode) return;
        const ok = await copyToClipboard(pass.confirmationCode, t('reservations.codeLabel', '確認代碼'));
        if (ok) {
            setCopied(true);
            setTimeout(() => setCopied(false), 1800);
        }
    };

    const handleTouchStart = (e) => {
        touchStartXRef.current = e.touches?.[0]?.clientX ?? null;
    };

    const handleTouchEnd = (e) => {
        if (touchStartXRef.current === null || reservations.length <= 1) return;
        const endX = e.changedTouches?.[0]?.clientX ?? touchStartXRef.current;
        const delta = endX - touchStartXRef.current;
        touchStartXRef.current = null;
        if (Math.abs(delta) > 55) {
            if (delta < 0) {
                setActiveIndex((prev) => (prev + 1) % reservations.length);
            } else {
                setActiveIndex((prev) => (prev - 1 + reservations.length) % reservations.length);
            }
        }
    };

    const modal = (
        <div
            className="fixed inset-0 z-[1050] bg-slate-950/90 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6"
            onClick={() => onCloseRef.current?.()}
            role="dialog"
            aria-modal="true"
            aria-label={t('smartPass.dialogAria', '亮屏票券登機卡')}
        >
            <div
                className="force-light bg-white text-slate-950 rounded-3xl w-full max-w-md max-h-[92dvh] overflow-y-auto shadow-2xl border-4 border-emerald-400 p-5 sm:p-6 relative"
                onClick={(e) => e.stopPropagation()}
                onTouchStart={handleTouchStart}
                onTouchEnd={handleTouchEnd}
            >
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
                    <div className="flex items-center gap-2 min-w-0">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-black shrink-0">
                            {isFlight ? <Plane className="w-3.5 h-3.5" /> : <Ticket className="w-3.5 h-3.5" />}
                            <span>{t('smartPass.badge', '亮屏模式')}</span>
                        </span>
                        {wakeLockActive && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-700 bg-amber-100 px-2 py-0.5 rounded-full">
                                <Sun className="w-3 h-3" />
                                <span>{t('smartPass.wakeLockOn', '螢幕常亮')}</span>
                            </span>
                        )}
                    </div>
                    <button
                        type="button"
                        onClick={() => onCloseRef.current?.()}
                        aria-label={t('smartPass.closeAria', '關閉亮屏登機卡')}
                        className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 transition shrink-0"
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                <div className="py-5 space-y-5">
                    <div>
                        <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                            {safeIdx + 1} / {reservations.length}
                        </p>
                        <h2 className="text-2xl font-black text-slate-950 leading-snug break-words mt-1">
                            {pass?.title || t('smartPass.untitled', '未命名票券')}
                        </h2>
                        {pass?.flightDetails?.airline && (
                            <p className="text-xs font-bold text-indigo-700 mt-1">
                                ✈️ {pass.flightDetails.airline} {pass.flightDetails.flightNumber || ''}
                            </p>
                        )}
                    </div>

                    {pass?.confirmationCode && (
                        <div className="bg-slate-50 border-2 border-slate-900 rounded-2xl p-4 text-center space-y-2">
                            <div className="text-[11px] font-bold uppercase tracking-widest text-slate-500 flex items-center justify-center gap-1">
                                <Hash className="w-3.5 h-3.5" />
                                <span>{t('smartPass.pnrLabel', '確認碼 / PNR')}</span>
                            </div>
                            <div className="text-3xl sm:text-4xl font-mono font-black tracking-[0.14em] text-slate-950 select-all break-all">
                                {pass.confirmationCode}
                            </div>
                            <button
                                type="button"
                                onClick={handleCopyCode}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 transition"
                            >
                                {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                                <span>{copied ? t('smartPass.copied', '已複製') : t('smartPass.copyCode', '複製代碼')}</span>
                            </button>
                        </div>
                    )}

                    {safeQrUrl && (
                        <div className="bg-white border-2 border-slate-200 rounded-2xl p-3 flex items-center justify-center">
                            <img
                                src={safeQrUrl}
                                alt={pass?.title || 'QR Code'}
                                className="max-h-64 w-auto object-contain rounded-lg"
                            />
                        </div>
                    )}

                    <div className="grid grid-cols-1 gap-2.5 text-sm bg-slate-50 rounded-2xl p-4 border border-slate-200">
                        {(pass?.startDate || pass?.accommodationDetails?.checkInDate) && (
                            <div className="flex items-center gap-2 text-slate-800 font-semibold">
                                <Calendar className="w-4 h-4 text-indigo-600 shrink-0" />
                                <span>
                                    {formatDateRangeWithWeekday(
                                        pass.startDate || pass.accommodationDetails?.checkInDate,
                                        pass.endDate || pass.accommodationDetails?.checkOutDate,
                                        lang
                                    )}
                                </span>
                            </div>
                        )}
                        {pass?.flightDetails?.departureTime && (
                            <div className="flex items-center gap-2 text-slate-800 font-semibold">
                                <Clock className="w-4 h-4 text-emerald-600 shrink-0" />
                                <span>
                                    {pass.flightDetails.from || ''} {pass.flightDetails.departureTime}
                                    {pass.flightDetails.arrivalTime ? ` → ${pass.flightDetails.to || ''} ${pass.flightDetails.arrivalTime}` : ''}
                                </span>
                            </div>
                        )}
                        {(pass?.flightDetails?.terminal || pass?.flightDetails?.gate || pass?.seat) && (
                            <div className="flex flex-wrap gap-2 pt-1">
                                {pass.flightDetails?.terminal && (
                                    <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-900 text-xs font-bold">
                                        Terminal {pass.flightDetails.terminal}
                                    </span>
                                )}
                                {pass.flightDetails?.gate && (
                                    <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 text-xs font-bold">
                                        Gate {pass.flightDetails.gate}
                                    </span>
                                )}
                                {pass.seat && (
                                    <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 text-xs font-bold">
                                        Seat {pass.seat}
                                    </span>
                                )}
                            </div>
                        )}
                        {pass?.notes && (
                            <p className="text-xs text-slate-600 leading-relaxed pt-1 border-t border-slate-200 whitespace-pre-wrap break-words">
                                {pass.notes}
                            </p>
                        )}
                    </div>
                </div>

                {reservations.length > 1 && (
                    <div className="flex items-center justify-between gap-2 pt-3 border-t border-slate-200">
                        <button
                            type="button"
                            onClick={() => setActiveIndex((prev) => (prev - 1 + reservations.length) % reservations.length)}
                            aria-label={t('smartPass.prevAria', '上一張票券')}
                            className="flex-1 min-h-[42px] px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold inline-flex items-center justify-center gap-1 transition"
                        >
                            <ChevronLeft className="w-4 h-4" />
                            <span>{t('smartPass.prev', '上一張')}</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setActiveIndex((prev) => (prev + 1) % reservations.length)}
                            aria-label={t('smartPass.nextAria', '下一張票券')}
                            className="flex-1 min-h-[42px] px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold inline-flex items-center justify-center gap-1 transition"
                        >
                            <span>{t('smartPass.next', '下一張')}</span>
                            <ChevronRight className="w-4 h-4" />
                        </button>
                    </div>
                )}
            </div>
        </div>
    );

    return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
}

export default SmartPassFullScreenModal;
