/**
 * MeetingPointModal.jsx
 * F05：一鍵「我在這 / 發送集合點」一次性旅伴釘選對話框
 * - 零背景耗電、零長期隱私追蹤：一次性 GPS 定位或手動輸入經緯度，預設 4 小時過期
 * - 嚴守 WCAG 2.1 AA（Light + dark:）、parseValidCoordPair 嚴格驗證與 isSubmitting 防重複送出
 */

import React, { useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X, MapPin, Navigation, Trash2, Crosshair, Loader2, Clock } from 'lucide-react';
import { toast } from 'sonner';
import { useAccessibleDialog } from '../../common/AccessibleModal';
import { parseValidCoordPair } from '../../../utils/geoUtils';
import {
    createMeetingPoint,
    getActiveMeetingPoints,
    getMeetingPointDirectionsUrl,
} from '../../../utils/meetingPoints';
import { useI18n } from '../../../i18n';

export function MeetingPointModal({
    isOpen,
    onClose,
    trip,
    currentUserLabel = '我',
    readOnly = false,
    onSaveMeetingPoints,
}) {
    const { t } = useI18n();
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;

    const { dialogProps } = useAccessibleDialog({
        isOpen,
        onClose: () => onCloseRef.current?.(),
    });

    const [label, setLabel] = useState('');
    const [note, setNote] = useState('');
    const [lat, setLat] = useState('');
    const [lng, setLng] = useState('');
    const [isLocating, setIsLocating] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);

    if (!isOpen || !trip) return null;

    const activePoints = getActiveMeetingPoints(trip.meetingPoints);

    const handleUseGps = () => {
        if (typeof navigator === 'undefined' || !navigator.geolocation) {
            toast.error(t('meetingPoint.gpsUnsupported', '此裝置不支援定位功能，請手動輸入座標'));
            return;
        }
        setIsLocating(true);
        navigator.geolocation.getCurrentPosition(
            (pos) => {
                setLat(pos.coords.latitude.toFixed(6));
                setLng(pos.coords.longitude.toFixed(6));
                if (!label.trim()) {
                    setLabel(t('meetingPoint.defaultGpsLabel', '我目前的位置'));
                }
                setIsLocating(false);
                toast.success(t('meetingPoint.gpsFilled', '已帶入目前座標'));
            },
            () => {
                setIsLocating(false);
                toast.error(t('meetingPoint.gpsDenied', '無法取得定位權限，請改手動輸入座標'));
            },
            { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
        );
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (isSubmitting) return;
        const coords = parseValidCoordPair(lat, lng);
        if (!coords) {
            toast.error(t('meetingPoint.invalidCoords', '請輸入有效的經緯度座標'));
            return;
        }
        const newPoint = createMeetingPoint({
            label: label.trim() || t('meetingPoint.defaultLabel', '集合點'),
            lat: coords.lat,
            lng: coords.lng,
            note: note.trim(),
            createdBy: currentUserLabel || '我',
        });
        if (!newPoint) {
            toast.error(t('meetingPoint.invalidCoords', '請輸入有效的經緯度座標'));
            return;
        }
        setIsSubmitting(true);
        try {
            const nextList = [newPoint, ...activePoints].slice(0, 20);
            await onSaveMeetingPoints?.(nextList);
            setLabel('');
            setNote('');
            setLat('');
            setLng('');
            toast.success(t('meetingPoint.createdToast', '已發送集合點（4 小時後自動過期）'));
        } catch (err) {
            toast.error(err?.message || t('meetingPoint.saveFailed', '發送集合點失敗'));
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleRemove = async (id) => {
        if (readOnly) return;
        if (isSubmitting) return;
        setIsSubmitting(true);
        try {
            const nextList = activePoints.filter((mp) => mp.id !== id);
            await onSaveMeetingPoints?.(nextList);
            toast.success(t('meetingPoint.removedToast', '已移除集合點'));
        } catch (err) {
            toast.error(err?.message || t('meetingPoint.saveFailed', '更新集合點失敗'));
        } finally {
            setIsSubmitting(false);
        }
    };

    const modal = (
        <div
            className="fixed inset-0 z-[1040] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6"
            onClick={() => onCloseRef.current?.()}
        >
            <div
                {...dialogProps}
                aria-label={t('meetingPoint.dialogAria', '旅伴集合點')}
                className="bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl w-full max-w-lg max-h-[90dvh] overflow-y-auto p-5 space-y-5"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
                    <div className="flex items-center gap-2">
                        <span className="p-2 rounded-xl bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-300">
                            <MapPin className="w-4 h-4" />
                        </span>
                        <div>
                            <h2 className="text-base font-black">{t('meetingPoint.title', '我在這 / 旅伴集合點')}</h2>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                {t('meetingPoint.subtitle', '一次性釘選（4 小時後自動過期），零背景耗電追蹤')}
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={() => onCloseRef.current?.()}
                        aria-label={t('meetingPoint.closeAria', '關閉集合點視窗')}
                        className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition"
                    >
                        <X className="w-4 h-4" />
                    </button>
                </div>

                <form onSubmit={handleSubmit} className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                            {t('meetingPoint.newSectionTitle', '新增集合點')}
                        </span>
                        <button
                            type="button"
                            onClick={handleUseGps}
                            disabled={isLocating}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 text-indigo-700 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-800 text-xs font-bold transition disabled:opacity-50"
                        >
                            {isLocating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Crosshair className="w-3.5 h-3.5" />}
                            <span>{t('meetingPoint.useCurrentGps', '帶入目前 GPS')}</span>
                        </button>
                    </div>

                    <input
                        type="text"
                        value={label}
                        onChange={(e) => setLabel(e.target.value)}
                        placeholder={t('meetingPoint.labelPlaceholder', '例如：澀谷八公像出口前')}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />

                    <div className="grid grid-cols-2 gap-2">
                        <input
                            type="text"
                            inputMode="decimal"
                            value={lat}
                            onChange={(e) => setLat(e.target.value)}
                            placeholder="Lat (35.6590)"
                            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                        <input
                            type="text"
                            inputMode="decimal"
                            value={lng}
                            onChange={(e) => setLng(e.target.value)}
                            placeholder="Lng (139.7006)"
                            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                    </div>

                    <input
                        type="text"
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder={t('meetingPoint.notePlaceholder', '備註（選填，例：在便利商店門口等）')}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />

                    <button
                        type="submit"
                        disabled={isSubmitting}
                        className="w-full py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-sm font-bold transition flex items-center justify-center gap-1.5 disabled:opacity-50"
                    >
                        {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <MapPin className="w-4 h-4" />}
                        <span>{t('meetingPoint.submitBtn', '發送集合點')}</span>
                    </button>
                </form>

                <div className="space-y-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <h3 className="text-xs font-bold text-slate-600 dark:text-slate-300">
                        {t('meetingPoint.activeListTitle', '目前有效集合點')} ({activePoints.length})
                    </h3>
                    {activePoints.length === 0 ? (
                        <p className="text-xs text-slate-400 dark:text-slate-500 py-3 text-center">
                            {t('meetingPoint.empty', '目前沒有進行中的集合點')}
                        </p>
                    ) : (
                        <div className="space-y-2">
                            {activePoints.map((mp) => {
                                const navUrl = getMeetingPointDirectionsUrl(mp);
                                const expTime = new Date(mp.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                                return (
                                    <div
                                        key={mp.id}
                                        className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 p-3 flex items-start justify-between gap-2"
                                    >
                                        <div className="min-w-0">
                                            <div className="font-bold text-sm text-slate-900 dark:text-slate-100 truncate">
                                                📍 {mp.label}
                                            </div>
                                            {mp.note && (
                                                <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 break-words">{mp.note}</p>
                                            )}
                                            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 flex flex-wrap items-center gap-2">
                                                <span>{mp.createdBy}</span>
                                                <span className="inline-flex items-center gap-0.5">
                                                    <Clock className="w-3 h-3" />
                                                    {t('meetingPoint.expiresAt', '有效至')} {expTime}
                                                </span>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-1.5 shrink-0">
                                            {navUrl && (
                                                <a
                                                    href={navUrl}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold inline-flex items-center gap-1 transition"
                                                >
                                                    <Navigation className="w-3.5 h-3.5" />
                                                    <span>{t('meetingPoint.navigate', '導航')}</span>
                                                </a>
                                            )}
                                            <button
                                                type="button"
                                                onClick={() => handleRemove(mp.id)}
                                                aria-label={t('meetingPoint.removeAria', '移除集合點')}
                                                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition"
                                            >
                                                <Trash2 className="w-4 h-4" />
                                            </button>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );

    return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
}

export default MeetingPointModal;
