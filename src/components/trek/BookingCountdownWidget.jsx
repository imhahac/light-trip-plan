/**
 * BookingCountdownWidget.jsx
 * F06：行前「搶票／預約開搶倒數引擎」
 * - 內建 JR 新幹線（-30d 10:00 JST）、餐廳（-30d）、熱門博物館（-14d 10:00 JST）預設規則
 * - 顯示倒數狀態（opened / imminent / upcoming）與安全外部連結（sanitizeSafeHref）
 */

import React, { useState, useMemo, useEffect } from 'react';
import { AlarmClock, ExternalLink, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import {
    BOOKING_PRESET_RULES,
    computeBookingOpensAt,
    getBookingCountdownInfo,
} from '../../utils/bookingCountdown';
import { sanitizeSafeHref } from '../../utils/imageSafety';
import { useI18n } from '../../i18n';

export function BookingCountdownWidget({
    activeTrip,
    todos = [],
    readOnly = false,
    onAddBookingTodo,
    onDeleteTodo,
}) {
    const { t } = useI18n();
    const [showForm, setShowForm] = useState(false);
    const [title, setTitle] = useState('');
    const [targetDate, setTargetDate] = useState(String(activeTrip?.startDate || '').slice(0, 10));
    useEffect(() => {
        setTargetDate(String(activeTrip?.startDate || '').slice(0, 10));
    }, [activeTrip?.id, activeTrip?.startDate]);
    const [presetId, setPresetId] = useState('jr_shinkansen');
    const [bookingUrl, setBookingUrl] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [nowMs, setNowMs] = useState(() => Date.now());

    useEffect(() => {
        const timer = setInterval(() => setNowMs(Date.now()), 60_000);
        return () => clearInterval(timer);
    }, []);

    const countdownItems = useMemo(() => {
        return (Array.isArray(todos) ? todos : [])
            .filter((item) => item && !item.completed && item.bookingOpensAt)
            .map((item) => ({
                ...item,
                info: getBookingCountdownInfo(item.bookingOpensAt, nowMs),
            }))
            .filter((item) => item.info.isValid)
            .sort((a, b) => Date.parse(a.bookingOpensAt) - Date.parse(b.bookingOpensAt));
    }, [todos, nowMs]);

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (isSubmitting) return;
        const rule = BOOKING_PRESET_RULES.find((r) => r.id === presetId) || BOOKING_PRESET_RULES[0];
        const opensAt = computeBookingOpensAt(targetDate, rule);
        if (!opensAt) {
            toast.error(t('bookingCountdown.invalidDate', '請選擇有效的目標搭乘／造訪日期'));
            return;
        }
        const safeUrl = bookingUrl.trim() ? sanitizeSafeHref(bookingUrl.trim()) : '';
        if (bookingUrl.trim() && !safeUrl) {
            toast.error(t('bookingCountdown.invalidUrl', '僅允許有效的 https:// 或 http:// 網址'));
            return;
        }
        setIsSubmitting(true);
        try {
            await onAddBookingTodo?.({
                title: title.trim() || rule.defaultTitle,
                bookingOpensAt: opensAt,
                bookingRule: rule.id,
                bookingUrl: safeUrl,
                dueDate: opensAt.slice(0, 10),
                priority: 'high',
            });
            setTitle('');
            setBookingUrl('');
            setShowForm(false);
            toast.success(t('bookingCountdown.addedToast', '已新增搶票開搶倒數提醒'));
        } catch (err) {
            toast.error(err?.message || t('bookingCountdown.addFailed', '新增失敗'));
        } finally {
            setIsSubmitting(false);
        }
    };

    return (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-amber-200/80 dark:border-amber-800/60 p-3.5 shadow-xs space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                    <span className="p-1.5 rounded-lg bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300 shrink-0">
                        <AlarmClock className="w-4 h-4" />
                    </span>
                    <div>
                        <h3 className="text-xs font-black text-slate-900 dark:text-slate-100">
                            {t('bookingCountdown.title', '搶票／預約開搶倒數')}
                        </h3>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {t('bookingCountdown.subtitle', '精準換算 JST 開賣時間（支援 JR 新幹線 -30 天 10:00 JST）')}
                        </p>
                    </div>
                </div>
                <button
                    type="button"
                    onClick={() => { if (!readOnly) setShowForm((v) => !v); }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black transition shrink-0"
                >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{t('bookingCountdown.addBtn', '新增開搶倒數')}</span>
                </button>
            </div>

            {showForm && (
                <form onSubmit={handleSubmit} className="rounded-xl bg-amber-50/60 dark:bg-slate-800/80 border border-amber-200 dark:border-slate-700 p-3 space-y-2.5">
                    <div className="flex flex-wrap gap-1.5">
                        {BOOKING_PRESET_RULES.map((rule) => (
                            <button
                                key={rule.id}
                                type="button"
                                onClick={() => setPresetId(rule.id)}
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition ${
                                    presetId === rule.id
                                        ? 'bg-amber-500 text-slate-950 border-amber-500'
                                        : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
                                }`}
                            >
                                {t(rule.labelKey, rule.defaultTitle)}
                            </button>
                        ))}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                            type="text"
                            value={title}
                            onChange={(e) => setTitle(e.target.value)}
                            placeholder={t('bookingCountdown.titlePlaceholder', '例：去程上越新幹線劃位')}
                            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:ring-2 focus:ring-amber-500"
                        />
                        <input
                            type="date"
                            value={targetDate}
                            onChange={(e) => setTargetDate(e.target.value)}
                            aria-label={t('bookingCountdown.targetDateAria', '目標搭乘或造訪日期')}
                            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:ring-2 focus:ring-amber-500"
                        />
                    </div>
                    <input
                        type="url"
                        value={bookingUrl}
                        onChange={(e) => setBookingUrl(e.target.value)}
                        placeholder={t('bookingCountdown.urlPlaceholder', 'https://...（預約網址，選填）')}
                        className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:ring-2 focus:ring-amber-500"
                    />
                    <div className="flex justify-end gap-2">
                        <button
                            type="button"
                            onClick={() => setShowForm(false)}
                            className="px-3 py-1.5 rounded-lg text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700 transition"
                        >
                            {t('bookingCountdown.cancel', '取消')}
                        </button>
                        <button
                            type="submit"
                            disabled={isSubmitting}
                            className="px-3.5 py-1.5 rounded-lg bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-black transition disabled:opacity-50"
                        >
                            {t('bookingCountdown.save', '建立倒數')}
                        </button>
                    </div>
                </form>
            )}

            {countdownItems.length === 0 ? (
                <p className="text-[11px] text-slate-400 dark:text-slate-500">
                    {t('bookingCountdown.empty', '尚未設定開搶倒數提醒')}
                </p>
            ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {countdownItems.map((item) => {
                        const { status, days, hours } = item.info;
                        const safeLink = item.bookingUrl ? sanitizeSafeHref(item.bookingUrl) : '';
                        const openLocal = new Date(item.bookingOpensAt).toLocaleString([], {
                            month: '2-digit',
                            day: '2-digit',
                            hour: '2-digit',
                            minute: '2-digit',
                        });
                        const badgeClass = status === 'opened'
                            ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200'
                            : status === 'imminent'
                                ? 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-200 animate-pulse'
                                : 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-200';
                        const badgeLabel = status === 'opened'
                            ? t('bookingCountdown.statusOpened', '已開搶')
                            : status === 'imminent'
                                ? `${hours}h ${t('bookingCountdown.statusImminent', '內開搶')}`
                                : `${days}d ${hours}h`;
                        return (
                            <div
                                key={item.id}
                                className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/60 p-2.5 flex items-center justify-between gap-2"
                            >
                                <div className="min-w-0">
                                    <div className="flex items-center gap-1.5">
                                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-black shrink-0 ${badgeClass}`}>
                                            {badgeLabel}
                                        </span>
                                        <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                                            {item.title}
                                        </span>
                                    </div>
                                    <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                                        {t('bookingCountdown.opensAt', '開搶')}：{openLocal}
                                    </div>
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                    {safeLink && (
                                        <a
                                            href={safeLink}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            aria-label={t('bookingCountdown.openUrlAria', '開啟預約網頁')}
                                            className="p-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-indigo-600 dark:text-indigo-300 hover:bg-indigo-50 transition"
                                        >
                                            <ExternalLink className="w-3.5 h-3.5" />
                                        </a>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => onDeleteTodo?.(item.id)}
                                        aria-label={t('bookingCountdown.deleteAria', '刪除倒數')}
                                        className="min-w-[36px] min-h-[36px] sm:min-w-0 sm:min-h-0 p-1.5 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 transition"
                                    >
                                        <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
}

export default BookingCountdownWidget;
