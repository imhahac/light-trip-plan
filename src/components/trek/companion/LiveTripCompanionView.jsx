/**
 * LiveTripCompanionView.jsx
 * ⭐1「旅途進行中 · 今日隨身卡片模式」（Live Trip Day Companion Mode）：
 * - 三張超大單手拇指友善卡片：
 *   1. NOW / NEXT 倒數與行動卡（導航 / 指指通大字卡 / 一鍵亮出綁定憑證）
 *   2. 即時天氣＋穿衣建議＋營業狀態燈號（公休或降雨時一鍵切換 Plan B）
 *   3. 3 秒快記花費（自動帶入站名、當地幣別、分類，直接落盤 expenseRepo 並刷新）
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
    Compass,
    Navigation,
    Ticket,
    Car,
    ChevronLeft,
    ChevronRight,
    Clock,
    Wallet,
    CloudSun,
    X,
    Check,
    Shuffle,
    ShieldAlert,
    FastForward,
} from 'lucide-react';
import { toast } from 'sonner';
import { freezeExchangeRate } from '../../../services/costs/currencyService';
import { splitEqual } from '../../../services/costs/splitCalculator';
import { applyIntraDayDelayShift } from '../../../services/trips/delayDominoService';
import { parseValidCoordPair } from '../../../utils/geoUtils';
import { normalizeMembers } from '../../../utils/memberFilter';
import OfflineEmergencyCardModal from './OfflineEmergencyCardModal';
import { expenseRepo, placeItemRepo } from '../../../services/db';
import { getDayWeather } from '../../../services/weather/weatherService';
import { evaluateOpeningHours } from '../../../services/places/openingHoursService';
import { swapPlaceWithAlternative } from '../../../utils/placeAlternatives';
import {
    resolveCompanionStops,
    inferQuickExpenseDefaults,
    inferDestinationTimeZone,
    getClockInTimeZone,
} from '../../../services/trips/companionModeService';
import { TaxiCardModal } from '../TaxiCardModal';
import PlaceTicketDrawer from '../timeline/PlaceTicketDrawer';
import { useI18n } from '../../../i18n';

export default function LiveTripCompanionView({
    activeTrip,
    dayDate = '',
    dayIndex = 0,
    places = [],
    reservations = [],
    mediaFiles = [],
    isOngoing = false,
    onExit,
    onPlacesMutated = null,
}) {
    const { t } = useI18n();
    const destTimeZone = useMemo(() => inferDestinationTimeZone(activeTrip), [activeTrip]);
    const [clockTick, setClockTick] = useState(0);
    useEffect(() => {
        const timer = setInterval(() => setClockTick((v) => v + 1), 30000);
        return () => clearInterval(timer);
    }, []);
    const localClock = useMemo(() => getClockInTimeZone(''), [clockTick]);
    const destClock = useMemo(() => getClockInTimeZone(destTimeZone), [destTimeZone, clockTick]);
    const showDualClock = Boolean(destTimeZone && destClock.hhmm !== localClock.hhmm);
    const initial = useMemo(() => resolveCompanionStops(places, null, destTimeZone), [places, destTimeZone]);
    const [activeIdx, setActiveIdx] = useState(initial.currentIndex);
    const [weather, setWeather] = useState(null);
    const [showTaxiModal, setShowTaxiModal] = useState(false);
    const [showTicketDrawer, setShowTicketDrawer] = useState(false);
    const [showEmergencyModal, setShowEmergencyModal] = useState(false);
    const [isShiftingDelay, setIsShiftingDelay] = useState(false);

    // 3 秒快記花費表單狀態
    const currentPlace = places[activeIdx] || places[0] || null;
    const nextPlace = places[activeIdx + 1] || null;

    const expenseDefaults = useMemo(
        () => inferQuickExpenseDefaults(currentPlace, activeTrip),
        [currentPlace, activeTrip]
    );
    const [expTitle, setExpTitle] = useState(expenseDefaults.title);
    const [expAmount, setExpAmount] = useState('');
    const [expCurrency, setExpCurrency] = useState(expenseDefaults.currency);
    const [expCategory, setExpCategory] = useState(expenseDefaults.category);
    const [quickSplitScope, setQuickSplitScope] = useState('self');
    const [isSavingExp, setIsSavingExp] = useState(false);

    const tripMembers = useMemo(() => normalizeMembers(activeTrip?.members), [activeTrip?.members]);
    const canSplitAll = tripMembers.length > 1;

    useEffect(() => {
        setExpTitle(expenseDefaults.title);
        setExpCurrency(expenseDefaults.currency);
        setExpCategory(expenseDefaults.category);
    }, [expenseDefaults.title, expenseDefaults.currency, expenseDefaults.category]);

    const prevDayKeyRef = useRef(`${activeTrip?.id || ''}:${dayDate}`);
    const prevPlacesLenRef = useRef(places.length);
    useEffect(() => {
        const dayKey = `${activeTrip?.id || ''}:${dayDate}`;
        if (dayKey !== prevDayKeyRef.current || (prevPlacesLenRef.current === 0 && places.length > 0)) {
            setActiveIdx(initial.currentIndex);
        } else if (activeIdx >= places.length && places.length > 0) {
            setActiveIdx(0);
        }
        prevDayKeyRef.current = dayKey;
        prevPlacesLenRef.current = places.length;
    }, [activeTrip?.id, dayDate, places.length, activeIdx, initial.currentIndex]);

    useEffect(() => {
        const coords = parseValidCoordPair(currentPlace?.lat, currentPlace?.lng);
        if (!dayDate || !coords) {
            setWeather(null);
            return undefined;
        }
        let cancelled = false;
        getDayWeather(coords.lat, coords.lng, dayDate)
            .then((w) => {
                if (!cancelled) setWeather(w || null);
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [currentPlace?.lat, currentPlace?.lng, dayDate]);

    const openingStatus = useMemo(() => {
        if (!currentPlace?.openingHours || !dayDate) return null;
        try {
            const evalRes = evaluateOpeningHours(currentPlace, dayDate);
            if (!evalRes) {
                return { tone: 'open', text: t('companion.openNowBadge') };
            }
            if (evalRes.status === 'CLOSED_TODAY' || evalRes.status === 'OUTSIDE_HOURS') {
                return { tone: 'closed', text: evalRes.detail || evalRes.status };
            }
            return { tone: 'warn', text: evalRes.detail || evalRes.status };
        } catch {
            return null;
        }
    }, [currentPlace, dayDate, t]);

    const linkedCount =
        (Array.isArray(currentPlace?.linkedReservationIds) ? currentPlace.linkedReservationIds.length : 0) +
        (Array.isArray(currentPlace?.linkedMediaIds) ? currentPlace.linkedMediaIds.length : 0);

    const navUrl = useMemo(() => {
        if (!currentPlace) return '';
        const hasLat = currentPlace.lat !== '' && currentPlace.lat !== null && currentPlace.lat !== undefined;
        const hasLng = currentPlace.lng !== '' && currentPlace.lng !== null && currentPlace.lng !== undefined;
        const lat = Number(currentPlace.lat);
        const lng = Number(currentPlace.lng);
        const isValidCoord = hasLat && hasLng
            && Number.isFinite(lat) && Number.isFinite(lng)
            && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
            && !(lat === 0 && lng === 0);
        return isValidCoord
            ? `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`
            : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(currentPlace.name || '')}`;
    }, [currentPlace]);

    const handleQuickExpenseSubmit = async (e) => {
        e.preventDefault();
        const amt = Number(expAmount);
        if (!activeTrip?.id || !Number.isFinite(amt) || amt <= 0) {
            toast.error(t('companion.invalidAmount'));
            return;
        }
        setIsSavingExp(true);
        try {
            const baseCurrency = activeTrip.baseCurrency || 'TWD';
            const frozen = await freezeExchangeRate(amt, expCurrency, baseCurrency);
            const DECIMAL_CURRENCIES = new Set(['USD', 'EUR', 'GBP', 'SGD', 'AUD', 'CAD', 'HKD', 'CNY', 'THB']);
            const scale = DECIMAL_CURRENCIES.has(baseCurrency) ? 100 : 1;
            const scaledTotal = Math.round(frozen.baseAmount * scale);
            const isSplitAll = quickSplitScope === 'all' && tripMembers.length > 1;
            const participants = isSplitAll ? tripMembers : ['我'];
            const payer = isSplitAll && tripMembers.includes('我') ? '我' : (participants[0] || '我');
            const rawShares = splitEqual(scaledTotal, participants);
            const shares = {};
            Object.entries(rawShares).forEach(([p, val]) => {
                shares[p] = scale === 1 ? val : val / scale;
            });
            const normalizedCategory = expCategory === 'tickets'
                ? 'ticket'
                : (expCategory === 'accommodation' ? 'lodging' : expCategory);
            await expenseRepo.save({
                id: `exp_quick_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                tripId: activeTrip.id,
                title: expTitle.trim() || currentPlace?.name || '旅途快記',
                amount: amt,
                currency: expCurrency,
                baseCurrency,
                baseAmount: frozen.baseAmount,
                rateToTripBase: frozen.rateToTripBase ?? frozen.frozenRate,
                frozenRate: frozen.frozenRate ?? frozen.rateToTripBase,
                rateSource: frozen.rateSource || 'live',
                frozenAt: frozen.frozenAt,
                category: normalizedCategory,
                date: dayDate || activeTrip.startDate || new Date().toISOString().slice(0, 10),
                paidBy: payer,
                payer,
                participants,
                splitAmong: participants,
                splitType: isSplitAll ? 'equal' : 'personal',
                splitMode: isSplitAll ? 'equal' : 'personal',
                shares,
                paymentMethod: 'cash',
                notes: '隨身模式快記',
                createdAt: Date.now(),
            });
            setExpAmount('');
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('treklite:expense-updated', { detail: { tripId: activeTrip.id } }));
            }
            toast.success(t('companion.expenseSaved', { amount: `${expCurrency} ${amt}` }));
        } catch (err) {
            toast.error(err?.message || '記帳失敗');
        } finally {
            setIsSavingExp(false);
        }
    };

    const handleDelayShift = async (delayMinutes) => {
        if (!currentPlace || isShiftingDelay) return;
        setIsShiftingDelay(true);
        try {
            const { updatedPlaces, changedIds, lockedCollisions, closingWarnings } = applyIntraDayDelayShift(
                places,
                activeIdx,
                delayMinutes,
                dayDate
            );
            if (changedIds.length === 0) {
                toast.info('後續站點尚未設定時間，無需順延');
                return;
            }
            const toSave = updatedPlaces.filter((p) => changedIds.includes(p.id));
            if (typeof placeItemRepo.saveBatch === 'function') {
                await placeItemRepo.saveBatch(toSave);
            } else {
                for (const item of toSave) await placeItemRepo.save(item);
            }
            onPlacesMutated?.();
            const warnParts = [];
            if (lockedCollisions.length > 0) {
                warnParts.push(`⚠️ 撞到 ${lockedCollisions.length} 個鎖定預約（${lockedCollisions[0].placeName}）`);
            }
            if (closingWarnings.length > 0) {
                warnParts.push(`⚠️ ${closingWarnings.length} 站可能超過打烊時間（${closingWarnings[0].placeName}）`);
            }
            if (warnParts.length > 0) {
                toast.warning(`已順延 ${changedIds.length} 站 (+${delayMinutes}分)`, {
                    description: warnParts.join('；'),
                    duration: 8000,
                });
            } else {
                toast.success(`已將本站與後續共 ${changedIds.length} 站順延 +${delayMinutes} 分鐘`);
            }
        } catch (err) {
            toast.error(err?.message || '順延行程失敗');
        } finally {
            setIsShiftingDelay(false);
        }
    };

    const handleSwapPlanB = async (altId) => {
        if (!currentPlace) return;
        const swapped = swapPlaceWithAlternative(currentPlace, altId);
        await placeItemRepo.save(swapped);
        onPlacesMutated?.();
        toast.success(t('companion.swappedPlanB', { name: swapped.name }));
    };

    return (
        <div className="space-y-3.5 pb-24 md:pb-6 animate-in fade-in duration-150">
            {/* 頂部隨身模式橫幅 */}
            <div className="bg-gradient-to-r from-indigo-600 via-violet-600 to-indigo-700 text-white rounded-2xl p-3.5 shadow-md flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                    <Compass className="w-5 h-5 text-amber-300 shrink-0" />
                    <div className="min-w-0">
                        <div className="text-sm font-black truncate flex items-center gap-1.5">
                            <span>{t('companion.title')}</span>
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-white/20">
                                {isOngoing ? t('companion.liveBadge') : t('companion.previewBadge')}
                            </span>
                        </div>
                        <div className="text-[11px] text-indigo-100 truncate flex flex-wrap items-center gap-1.5">
                            <span>Day {dayIndex + 1} · {dayDate} · {places.length} {t('companion.stopsUnit')}</span>
                            {showDualClock && (
                                <span
                                    data-testid="companion-dual-clock"
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/15 text-[10px] font-mono font-bold text-white"
                                >
                                    🕒 {destClock.hhmm} ({destTimeZone.split('/').pop()}) · {localClock.hhmm}
                                </span>
                            )}
                        </div>
                    </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                    <button
                        type="button"
                        onClick={() => setShowEmergencyModal(true)}
                        className="px-2.5 py-1.5 rounded-xl bg-rose-500/90 hover:bg-rose-500 text-white text-xs font-extrabold inline-flex items-center gap-1 shrink-0 transition shadow-xs"
                        title="開啟離線緊急救援與旅平險小卡"
                    >
                        <ShieldAlert className="w-3.5 h-3.5" />
                        <span>SOS</span>
                    </button>
                    <button
                        type="button"
                        onClick={onExit}
                        className="px-3 py-1.5 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold inline-flex items-center gap-1 shrink-0 transition"
                    >
                        <X className="w-3.5 h-3.5" />
                        <span>{t('companion.exitBtn')}</span>
                    </button>
                </div>
            </div>

            {!currentPlace ? (
                <div className="bg-white dark:bg-slate-900 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center text-sm text-slate-500">
                    {t('companion.noStopsToday')}
                </div>
            ) : (
                <>
                    {/* Card 1: NOW / NEXT 倒數與三大行動按鈕 */}
                    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-sm p-4 space-y-3.5">
                        <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-extrabold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300">
                                NOW · #{activeIdx + 1} / {places.length}
                            </span>
                            <div className="flex items-center gap-1.5">
                                <button
                                    type="button"
                                    disabled={activeIdx <= 0}
                                    onClick={() => setActiveIdx((i) => Math.max(0, i - 1))}
                                    className="p-1.5 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 active:scale-95 dark:border-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-200 dark:hover:bg-indigo-900 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-300 dark:disabled:bg-slate-800 dark:disabled:text-slate-500 dark:disabled:border-slate-700 disabled:cursor-not-allowed shadow-2xs transition"
                                    aria-label="Previous stop"
                                >
                                    <ChevronLeft className="w-4 h-4" strokeWidth={2.5} />
                                </button>
                                <button
                                    type="button"
                                    disabled={activeIdx >= places.length - 1}
                                    onClick={() => setActiveIdx((i) => Math.min(places.length - 1, i + 1))}
                                    className="p-1.5 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 active:scale-95 dark:border-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-200 dark:hover:bg-indigo-900 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-300 dark:disabled:bg-slate-800 dark:disabled:text-slate-500 dark:disabled:border-slate-700 disabled:cursor-not-allowed shadow-2xs transition"
                                    aria-label="Next stop"
                                >
                                    <ChevronRight className="w-4 h-4" strokeWidth={2.5} />
                                </button>
                            </div>
                        </div>

                        <div>
                            <h2 className="text-xl font-black text-slate-900 dark:text-white leading-snug">
                                {currentPlace.name}
                            </h2>
                            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                                {(currentPlace.time || currentPlace.startTime) && (
                                    <span className="inline-flex items-center gap-1 font-mono font-bold text-indigo-600 dark:text-indigo-400">
                                        <Clock className="w-3.5 h-3.5" />
                                        {currentPlace.time || currentPlace.startTime}
                                    </span>
                                )}
                                {currentPlace.legTransitSummary?.durationMin > 0 && (
                                    <span className="px-2 py-0.5 rounded-full bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 font-bold">
                                        🚆 {currentPlace.legTransitSummary.durationMin}m
                                        {currentPlace.legTransitSummary.fareText ? ` · ${currentPlace.legTransitSummary.fareText}` : ''}
                                    </span>
                                )}
                            </div>
                            {currentPlace.address && (
                                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 break-words">
                                    {currentPlace.address}
                                </p>
                            )}
                        </div>

                        {/* 三大拇指行動鈕 */}
                        <div className="grid grid-cols-3 gap-2">
                            <a
                                href={navUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="py-3 px-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold flex flex-col items-center justify-center gap-1 shadow-xs transition"
                            >
                                <Navigation className="w-5 h-5" />
                                <span>{t('companion.navBtn')}</span>
                            </a>
                            <button
                                type="button"
                                onClick={() => setShowTaxiModal(true)}
                                className="py-3 px-2 rounded-xl bg-amber-400 hover:bg-amber-500 text-slate-950 text-xs font-extrabold flex flex-col items-center justify-center gap-1 shadow-xs transition"
                            >
                                <Car className="w-5 h-5" />
                                <span>{t('companion.taxiBtn')}</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => setShowTicketDrawer(true)}
                                className={`py-3 px-2 rounded-xl text-xs font-extrabold flex flex-col items-center justify-center gap-1 border transition ${
                                    linkedCount > 0
                                        ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600 shadow-xs'
                                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                                }`}
                            >
                                <Ticket className="w-5 h-5" />
                                <span>{linkedCount > 0 ? t('companion.ticketCountBtn', { count: linkedCount }) : t('companion.ticketBtn')}</span>
                            </button>
                        </div>

                        {/* TR-04：班機／交通延誤一鍵順延列 */}
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 inline-flex items-center gap-1">
                                <FastForward className="w-3.5 h-3.5 text-amber-500" />
                                行程延誤順延：
                            </span>
                            <div className="flex items-center gap-1.5">
                                {[30, 60, 120].map((mins) => (
                                    <button
                                        key={mins}
                                        type="button"
                                        disabled={isShiftingDelay}
                                        onClick={() => handleDelayShift(mins)}
                                        className="px-2.5 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-800 text-[11px] font-extrabold transition active:scale-95 disabled:opacity-50"
                                    >
                                        +{mins >= 60 ? `${mins / 60}h` : `${mins}m`}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {/* NEXT 下一站預告 */}
                        {nextPlace && (
                            <button
                                type="button"
                                onClick={() => setActiveIdx((i) => Math.min(places.length - 1, i + 1))}
                                className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2 text-left hover:border-indigo-300 transition"
                            >
                                <div className="min-w-0">
                                    <div className="text-[10px] font-extrabold text-slate-400 uppercase">NEXT</div>
                                    <div className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                                        {nextPlace.time || nextPlace.startTime ? `${nextPlace.time || nextPlace.startTime} · ` : ''}
                                        {nextPlace.name}
                                    </div>
                                </div>
                                <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                            </button>
                        )}
                    </div>

                    {/* Card 2: 即時天氣＋營業狀態燈號＋Plan B 快切 */}
                    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-sm p-4 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-extrabold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                                <CloudSun className="w-4 h-4 text-sky-500" />
                                <span>{t('companion.statusCardTitle')}</span>
                            </span>
                            {openingStatus && (
                                <span
                                    className={`text-[11px] font-extrabold px-2.5 py-0.5 rounded-full ${
                                        openingStatus.tone === 'closed'
                                            ? 'bg-rose-100 text-rose-800'
                                            : openingStatus.tone === 'warn'
                                                ? 'bg-amber-100 text-amber-800'
                                                : 'bg-emerald-100 text-emerald-800'
                                    }`}
                                >
                                    {openingStatus.text}
                                </span>
                            )}
                        </div>

                        {weather ? (
                            <div className="flex items-center justify-between text-xs bg-sky-50/70 dark:bg-sky-950/30 rounded-xl px-3 py-2 text-slate-700 dark:text-slate-200">
                                <span className="font-bold">
                                    {weather.icon || '🌤️'} {weather.tempMin}°C ~ {weather.tempMax}°C
                                </span>
                                <span>
                                    {t('companion.rainChance', { pct: weather.rainProb ?? weather.precipProb ?? 0 })}
                                </span>
                            </div>
                        ) : (
                            <p className="text-xs text-slate-400">{t('companion.weatherHint')}</p>
                        )}

                        {Array.isArray(currentPlace.alternatives) && currentPlace.alternatives.length > 0 && (
                            <div className="pt-1 space-y-1.5">
                                <div className="text-[11px] font-bold text-slate-500 flex items-center gap-1">
                                    <Shuffle className="w-3.5 h-3.5 text-violet-500" />
                                    <span>{t('companion.planBTitle')}</span>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                    {currentPlace.alternatives.map((alt) => (
                                        <button
                                            key={alt.id}
                                            type="button"
                                            onClick={() => handleSwapPlanB(alt.id)}
                                            className="px-2.5 py-1.5 rounded-lg bg-violet-50 hover:bg-violet-100 dark:bg-violet-950/50 text-violet-800 dark:text-violet-200 border border-violet-200 dark:border-violet-800 text-xs font-bold transition"
                                        >
                                            ↪ {alt.name}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Card 3: 3 秒快記花費 */}
                    <form
                        onSubmit={handleQuickExpenseSubmit}
                        className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-sm p-4 space-y-3"
                    >
                        <div className="text-xs font-extrabold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                            <Wallet className="w-4 h-4 text-emerald-500" />
                            <span>{t('companion.quickExpenseTitle')}</span>
                        </div>
                        <div className="grid grid-cols-12 gap-2">
                            <input
                                type="text"
                                value={expTitle}
                                onChange={(e) => setExpTitle(e.target.value)}
                                placeholder={t('companion.expenseItemPlaceholder')}
                                className="col-span-12 sm:col-span-6 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm"
                            />
                            <select
                                value={expCurrency}
                                onChange={(e) => setExpCurrency(e.target.value)}
                                className="col-span-4 sm:col-span-2 px-2 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold"
                            >
                                {['JPY', 'TWD', 'USD', 'KRW', 'THB', 'EUR', 'HKD', 'SGD'].map((c) => (
                                    <option key={c} value={c}>{c}</option>
                                ))}
                            </select>
                            <input
                                type="number"
                                inputMode="decimal"
                                min="0"
                                step="any"
                                value={expAmount}
                                onChange={(e) => setExpAmount(e.target.value)}
                                placeholder={t('companion.amountPlaceholder')}
                                className="col-span-8 sm:col-span-4 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm font-mono font-bold"
                            />
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 flex-wrap">
                                <select
                                    value={expCategory}
                                    onChange={(e) => setExpCategory(e.target.value)}
                                    aria-label={t('companion.quickExpenseTitle')}
                                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100"
                                >
                                    <option value="food">{t('companion.catFood')}</option>
                                    <option value="transport">{t('companion.catTransport')}</option>
                                    <option value="shopping">{t('companion.catShopping')}</option>
                                    <option value="ticket">{t('companion.catTicket')}</option>
                                    <option value="lodging">{t('companion.catLodging')}</option>
                                    <option value="other">{t('companion.catOther')}</option>
                                </select>
                                {canSplitAll && (
                                    <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-100 dark:bg-slate-800 text-[11px] font-bold">
                                        <button
                                            type="button"
                                            onClick={() => setQuickSplitScope('self')}
                                            className={`px-2 py-1 rounded-md transition ${quickSplitScope === 'self' ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs' : 'text-slate-500 dark:text-slate-400'}`}
                                        >
                                            {t('companion.splitSelf')}
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setQuickSplitScope('all')}
                                            className={`px-2 py-1 rounded-md transition ${quickSplitScope === 'all' ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-500 dark:text-slate-400'}`}
                                        >
                                            {t('companion.splitAll')}
                                        </button>
                                    </div>
                                )}
                            </div>
                            <button
                                type="submit"
                                disabled={isSavingExp || !expAmount}
                                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-extrabold inline-flex items-center gap-1.5 transition"
                            >
                                <Check className="w-4 h-4" />
                                <span>{t('companion.saveExpenseBtn')}</span>
                            </button>
                        </div>
                    </form>
                </>
            )}

            {showTaxiModal && currentPlace && (
                <TaxiCardModal
                    isOpen={showTaxiModal}
                    onClose={() => setShowTaxiModal(false)}
                    hotelName={currentPlace.name}
                    address={currentPlace.address || currentPlace.name}
                    confirmationNo=""
                    trip={activeTrip}
                />
            )}

            <PlaceTicketDrawer
                isOpen={showTicketDrawer}
                onClose={() => setShowTicketDrawer(false)}
                place={currentPlace}
                reservations={reservations}
                mediaFiles={mediaFiles}
            />

            <OfflineEmergencyCardModal
                isOpen={showEmergencyModal}
                onClose={() => setShowEmergencyModal(false)}
                activeTrip={activeTrip}
            />
        </div>
    );
}
