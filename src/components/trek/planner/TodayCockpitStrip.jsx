/**
 * TodayCockpitStrip.jsx
 * F02：旅程進行中可折疊「今日戰情膠囊 (Today Strip)」
 * - 嚴守手機底部 5 Tab 絕不膨脹：僅於旅程進行中（含出發前 24h）或存在有效集合點時自動顯示
 * - 聚合：下一站＋一鍵智慧導航、今日航班、每日消費節奏（F03）、集合點（F05）
 */

import React, { useMemo } from 'react';
import { ChevronDown, ChevronUp, Compass, Plane, Wallet, MapPin } from 'lucide-react';
import { computeDailyBudgetPace, isCancelledItem } from '@shared';
import { getPlaceNavigationContext } from '../../../services/map/navigationLinks';
import { getActiveMeetingPoints } from '../../../utils/meetingPoints';
import { parseTimeToMinutes } from '../../../utils/dateHelpers';
import { useLocalStorage } from '../../../hooks/useLocalStorage';
import { STORAGE_KEYS } from '../../../constants/storageKeys';
import { useI18n } from '../../../i18n';

function getTodayIsoLocal() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

export function TodayCockpitStrip({
    trip,
    todayPlaces = [],
    reservations = [],
    totalSpent = 0,
    readOnly = false,
    onJumpToCosts,
    onJumpToReservations,
    onOpenMeetingPoint,
}) {
    const { t } = useI18n();
    const [collapsed, setCollapsed] = useLocalStorage(STORAGE_KEYS.TODAY_COCKPIT_COLLAPSED, false);

    const todayIso = getTodayIsoLocal();
    const startIso = String(trip?.startDate || '').slice(0, 10);
    const endIso = String(trip?.endDate || startIso).slice(0, 10);

    const activeMeetingPoints = useMemo(
        () => getActiveMeetingPoints(trip?.meetingPoints),
        [trip?.meetingPoints]
    );

    const shouldShow = useMemo(() => {
        if (activeMeetingPoints.length > 0) return true;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(startIso) || !/^\d{4}-\d{2}-\d{2}$/.test(endIso)) return false;
        const startMs = Date.parse(`${startIso}T00:00:00Z`);
        const endMs = Date.parse(`${endIso}T23:59:59Z`);
        const todayMs = Date.parse(`${todayIso}T12:00:00Z`);
        return Number.isFinite(startMs) && Number.isFinite(endMs) && todayMs >= startMs - 86400000 && todayMs <= endMs;
    }, [activeMeetingPoints.length, startIso, endIso, todayIso]);

    const nextStop = useMemo(() => {
        const list = (Array.isArray(todayPlaces) ? todayPlaces : []).filter((p) => !isCancelledItem(p));
        if (list.length === 0) return null;
        const now = new Date();
        const nowMin = now.getHours() * 60 + now.getMinutes();
        const upcoming = list.find((p) => {
            const m = parseTimeToMinutes(p.time);
            return m !== null && m >= nowMin - 15;
        });
        return upcoming || list[0];
    }, [todayPlaces]);

    const todayFlight = useMemo(() => {
        const list = Array.isArray(reservations) ? reservations : [];
        return list.find((r) => {
            if (!r || r.type !== 'flight' || isCancelledItem(r)) return false;
            const d = String(r.startDate || r.flightDetails?.departureTime || '').slice(0, 10);
            return d === todayIso;
        }) || null;
    }, [reservations, todayIso]);

    const dailyPace = useMemo(() => {
        return computeDailyBudgetPace({
            totalSpent,
            budget: Number(trip?.budget) || 0,
            startDate: startIso,
            endDate: endIso,
            baseCurrency: trip?.baseCurrency || 'TWD',
            today: todayIso,
        });
    }, [totalSpent, trip?.budget, trip?.baseCurrency, startIso, endIso, todayIso]);

    if (!trip || !shouldShow) return null;

    const nextStopIdx = nextStop ? todayPlaces.findIndex((p) => p?.id === nextStop.id) : -1;
    let prevStop = null;
    for (let i = nextStopIdx - 1; i >= 0; i -= 1) {
        if (todayPlaces[i] && !isCancelledItem(todayPlaces[i])) {
            prevStop = todayPlaces[i];
            break;
        }
    }
    const nextStopNavUrl = nextStop
        ? (getPlaceNavigationContext(nextStop, { prevPlace: prevStop })?.links?.[0]?.url || '')
        : '';
    const latestMp = activeMeetingPoints[0] || null;
    const paceColor = dailyPace.paceStatus === 'over_budget'
        ? 'text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800'
        : dailyPace.paceStatus === 'caution'
            ? 'text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800'
            : 'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800';

    return (
        <section
            aria-label={t('todayCockpit.ariaLabel', '今日戰情膠囊')}
            className="rounded-2xl border border-indigo-200/80 dark:border-indigo-800/70 bg-gradient-to-r from-indigo-50/90 via-white to-sky-50/90 dark:from-slate-900 dark:via-slate-900 dark:to-indigo-950/40 p-3 shadow-xs"
        >
            <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                    <span className="inline-flex h-2 w-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                    <span className="text-xs font-black text-indigo-900 dark:text-indigo-200 truncate">
                        {t('todayCockpit.title', '今日戰情膠囊')}
                    </span>
                    <span className="text-[10px] font-mono font-bold text-slate-500 dark:text-slate-400 shrink-0">
                        {todayIso}
                    </span>
                </div>
                <button
                    type="button"
                    onClick={() => setCollapsed((v) => !v)}
                    aria-label={collapsed ? t('todayCockpit.expandAria', '展開今日戰情膠囊') : t('todayCockpit.collapseAria', '收合今日戰情膠囊')}
                    className="p-1 rounded-lg text-slate-500 dark:text-slate-400 hover:bg-indigo-100/70 dark:hover:bg-slate-800 transition"
                >
                    {collapsed ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
                </button>
            </div>

            {!collapsed && (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 mt-2.5">
                    {/* 1. 下一站導航 */}
                    {nextStop && nextStopNavUrl ? (
                        <a
                            href={nextStopNavUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="rounded-xl border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-800/80 p-2.5 hover:border-indigo-400 transition min-w-0"
                        >
                            <div className="flex items-center gap-1 text-[10px] font-bold text-indigo-600 dark:text-indigo-300">
                                <Compass className="w-3.5 h-3.5 shrink-0" />
                                <span>{t('todayCockpit.nextStop', '下一站導航')}</span>
                            </div>
                            <p className="text-xs font-black text-slate-900 dark:text-slate-100 truncate mt-0.5">
                                {nextStop.time ? `${nextStop.time} ` : ''}{nextStop.name}
                            </p>
                        </a>
                    ) : (
                        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white/80 dark:bg-slate-800/50 p-2.5 min-w-0">
                            <div className="flex items-center gap-1 text-[10px] font-bold text-slate-500 dark:text-slate-400">
                                <Compass className="w-3.5 h-3.5 shrink-0" />
                                <span>{t('todayCockpit.nextStop', '下一站導航')}</span>
                            </div>
                            <p className="text-xs font-semibold text-slate-400 dark:text-slate-500 truncate mt-0.5">
                                {t('todayCockpit.noNextStop', '尚無待訪站點')}
                            </p>
                        </div>
                    )}

                    {/* 2. 今日航班 */}
                    <button
                        type="button"
                        onClick={() => onJumpToReservations?.()}
                        className="text-left rounded-xl border border-sky-200 dark:border-sky-800 bg-white dark:bg-slate-800/80 p-2.5 hover:border-sky-400 transition min-w-0"
                    >
                        <div className="flex items-center gap-1 text-[10px] font-bold text-sky-600 dark:text-sky-300">
                            <Plane className="w-3.5 h-3.5 shrink-0" />
                            <span>{t('todayCockpit.flightToday', '今日航班')}</span>
                        </div>
                        <p className="text-xs font-black text-slate-900 dark:text-slate-100 truncate mt-0.5">
                            {todayFlight
                                ? (todayFlight.flightDetails?.flightNumber || todayFlight.title)
                                : t('todayCockpit.noFlight', '今日無航班')}
                        </p>
                    </button>

                    {/* 3. 日均預算額度 */}
                    <button
                        type="button"
                        onClick={() => onJumpToCosts?.()}
                        className={`text-left rounded-xl border p-2.5 transition min-w-0 ${paceColor}`}
                    >
                        <div className="flex items-center gap-1 text-[10px] font-bold">
                            <Wallet className="w-3.5 h-3.5 shrink-0" />
                            <span>{t('todayCockpit.dailyAllowance', '日均可用額度')}</span>
                        </div>
                        <p className="text-xs font-black truncate mt-0.5 tabular-nums">
                            {dailyPace.budget > 0
                                ? `${dailyPace.baseCurrency} ${Math.round(dailyPace.safeDailyAllowance).toLocaleString()}`
                                : t('todayCockpit.budgetUnset', '未設預算')}
                        </p>
                    </button>

                    {/* 4. 旅伴集合點 */}
                    <button
                        type="button"
                        disabled={readOnly && !latestMp}
                        onClick={() => onOpenMeetingPoint?.()}
                        className="text-left rounded-xl border border-rose-200 dark:border-rose-800 bg-white dark:bg-slate-800/80 p-2.5 hover:border-rose-400 transition min-w-0 disabled:opacity-60 disabled:cursor-default"
                    >
                        <div className="flex items-center gap-1 text-[10px] font-bold text-rose-600 dark:text-rose-300">
                            <MapPin className="w-3.5 h-3.5 shrink-0" />
                            <span>{t('todayCockpit.meetingPoint', '旅伴集合點')}</span>
                        </div>
                        <p className="text-xs font-black text-slate-900 dark:text-slate-100 truncate mt-0.5">
                            {latestMp
                                ? `${latestMp.label}`
                                : t('todayCockpit.sendLocation', '發送我在這')}
                        </p>
                    </button>
                </div>
            )}
        </section>
    );
}

export default TodayCockpitStrip;
