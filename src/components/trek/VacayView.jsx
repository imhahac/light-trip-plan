/**
 * VacayView.jsx
 * TREK 風格年度 12 個月特休與台灣／日本連假視覺化規劃器
 * - 左側：年度切換、圖例、特休額度進度條 (Days / Used / Left)、請 X 休 Y 連假推薦
 * - 右側：12 個月週一開始互動日曆網格，點擊任意日期直接以底部筆刷塗抹／清除請假
 * - 底部浮動膠囊筆刷列：特休 / 補休彈性 / 半天 / 清除
 */

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
    ChevronLeft, ChevronRight, Sparkles, Rocket, CloudUpload, CloudDownload,
    Loader2, Eraser, Settings2, Calendar, RefreshCw,
} from 'lucide-react';
import { toast } from 'sonner';
import {
    fetchPublicHolidays,
    computeBridgeSuggestions,
    SUPPORTED_HOLIDAY_COUNTRIES,
    getDefaultVacayYear,
    getVacayYearRange,
} from '../../services/vacay/holidayService';
import { vacayLeaveRepo } from '../../services/db';
import { pushGlobalDataToCloud, pullGlobalDataFromCloud, recordGlobalDeletion } from '../../services/api/globalSyncService';
import { useTrek } from '../../contexts/TrekContext';
import { useUIContext } from '../../contexts/UIContext';
import { useI18n } from '../../i18n';
import { STORAGE_KEYS } from '../../constants/storageKeys';

const BRUSHES = [
    { id: 'annual', labelKey: 'vacay.brushAnnual', dot: 'bg-indigo-500', activeBg: 'bg-slate-900 text-white' },
    { id: 'comp', labelKey: 'vacay.brushComp', dot: 'bg-violet-500', activeBg: 'bg-violet-600 text-white' },
    { id: 'half', labelKey: 'vacay.brushHalf', dot: 'bg-amber-500', activeBg: 'bg-amber-500 text-white' },
    { id: 'erase', labelKey: 'vacay.brushErase', dot: 'bg-slate-400', activeBg: 'bg-rose-600 text-white', isErase: true },
];

function pad2(n) {
    return String(n).padStart(2, '0');
}

function getMonthCells(year, monthIndex) {
    const first = new Date(Date.UTC(year, monthIndex, 1));
    const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
    // Monday-first offset (Mon=0 ... Sun=6)
    const startOffset = (first.getUTCDay() + 6) % 7;
    const cells = [];
    for (let i = 0; i < startOffset; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) {
        const dow = (startOffset + d - 1) % 7;
        cells.push({
            day: d,
            dateStr: `${year}-${pad2(monthIndex + 1)}-${pad2(d)}`,
            isWeekend: dow === 5 || dow === 6,
        });
    }
    return cells;
}

function expandLeaveDates(leave) {
    const out = [];
    if (!leave?.startDate) return out;
    const s = new Date(`${leave.startDate}T00:00:00Z`);
    const e = new Date(`${leave.endDate || leave.startDate}T00:00:00Z`);
    if (Number.isNaN(s.getTime())) return out;
    const endMs = Number.isNaN(e.getTime()) || e < s ? s.getTime() : e.getTime();
    for (let t = s.getTime(); t <= endMs; t += 86400000) {
        out.push(new Date(t).toISOString().slice(0, 10));
    }
    return out;
}

export default function VacayView() {
    const { createTrip } = useTrek();
    const { setActiveTab } = useUIContext();
    const { t, lang } = useI18n();
    const monthNames = useMemo(() => t('vacay.months').split(','), [t]);
    const weekdays = useMemo(() => t('vacay.weekdays').split(','), [t]);

    const currentYear = useMemo(() => getDefaultVacayYear(), []);
    const { minYear, maxYear, quickYears } = useMemo(() => getVacayYearRange(currentYear), [currentYear]);
    const [year, setYear] = useState(currentYear);
    const [country, setCountry] = useState('TW');
    const [holidays, setHolidays] = useState([]);
    const [loadingHolidays, setLoadingHolidays] = useState(false);
    const [leaves, setLeaves] = useState([]);
    const [brush, setBrush] = useState('annual');
    const [isSyncing, setIsSyncing] = useState(false);
    const [showQuotaEdit, setShowQuotaEdit] = useState(false);

    const [annualQuota, setAnnualQuota] = useState(() => {
        try { return Number(window.localStorage.getItem(STORAGE_KEYS.VACAY_QUOTA) || 14); } catch { return 14; }
    });
    const [carryOver, setCarryOver] = useState(() => {
        try { return Number(window.localStorage.getItem(STORAGE_KEYS.VACAY_CARRY) || 0); } catch { return 0; }
    });

    const loadLeaves = useCallback(async () => {
        const all = await vacayLeaveRepo.getByYear(year).catch(() => []);
        setLeaves((all || []).sort((a, b) => String(a.startDate || '').localeCompare(String(b.startDate || ''))));
    }, [year]);

    useEffect(() => {
        loadLeaves();
        setLoadingHolidays(true);
        fetchPublicHolidays(year, country)
            .then(setHolidays)
            .finally(() => setLoadingHolidays(false));
    }, [year, country, loadLeaves]);

    const holidayMap = useMemo(() => {
        const map = new Map();
        (holidays || []).forEach((h) => {
            if (!h?.date) return;
            const label = lang === 'en'
                ? (h.name || h.localName || t('vacay.legendHoliday'))
                : (h.localName || h.name || t('vacay.legendHoliday'));
            map.set(h.date, label);
        });
        return map;
    }, [holidays, lang, t]);

    const handleRefreshHolidays = async () => {
        setLoadingHolidays(true);
        try {
            const list = await fetchPublicHolidays(year, country, { forceRefresh: true });
            setHolidays(list);
            toast.success(t('vacay.holidaysRefreshed', { year, count: list.length }));
        } finally {
            setLoadingHolidays(false);
        }
    };

    const leaveByDate = useMemo(() => {
        const map = new Map();
        leaves.forEach((lv) => {
            const type = lv.halfDay && lv.halfDay !== 'none'
                ? 'half'
                : (lv.leaveType === 'comp' ? 'comp' : 'annual');
            expandLeaveDates(lv).forEach((d) => {
                map.set(d, { leave: lv, type });
            });
        });
        return map;
    }, [leaves]);

    const suggestions = useMemo(() => computeBridgeSuggestions(year, holidays), [year, holidays]);
    const totalAvailable = annualQuota + carryOver;
    const totalUsed = useMemo(() => leaves.reduce((s, l) => s + (Number(l.daysUsed) || 0), 0), [leaves]);
    const remainingDays = Math.max(0, Math.round((totalAvailable - totalUsed) * 10) / 10);
    const usedRatio = totalAvailable > 0 ? Math.min(100, Math.round((totalUsed / totalAvailable) * 100)) : 0;

    const updateQuota = (val) => {
        const n = Math.max(0, Number(val) || 0);
        setAnnualQuota(n);
        try { window.localStorage.setItem(STORAGE_KEYS.VACAY_QUOTA, String(n)); } catch { /* ignore */ }
    };
    const updateCarry = (val) => {
        const n = Math.max(0, Number(val) || 0);
        setCarryOver(n);
        try { window.localStorage.setItem(STORAGE_KEYS.VACAY_CARRY, String(n)); } catch { /* ignore */ }
    };

    const handleDayClick = async (dateStr) => {
        const existing = leaveByDate.get(dateStr);
        if (brush === 'erase' || (existing && existing.type === brush && existing.leave.startDate === existing.leave.endDate)) {
            if (existing?.leave?.id) {
                await vacayLeaveRepo.delete(existing.leave.id);
                recordGlobalDeletion('vacayLeaves', existing.leave.id);
                await loadLeaves();
            }
            return;
        }
        // 若該日屬於既有多日假單，避免重複疊加扣雙倍天數，提示使用者先清除
        if (existing?.leave?.id && existing.leave.startDate !== existing.leave.endDate) {
            toast.info('此日已包含於多日請假紀錄中，若需修改請先切換「清除」筆刷移除原假單');
            return;
        }
        // 若該日已有單日假單且換筆刷，先刪舊再寫新
        if (existing?.leave?.id && existing.leave.startDate === existing.leave.endDate) {
            await vacayLeaveRepo.delete(existing.leave.id);
            recordGlobalDeletion('vacayLeaves', existing.leave.id);
        }
        const labelMap = { annual: '特休', comp: '補休/彈性', half: '半天特休' };
        await vacayLeaveRepo.save({
            year,
            title: `${labelMap[brush] || '特休'} (${dateStr})`,
            startDate: dateStr,
            endDate: dateStr,
            daysUsed: brush === 'half' ? 0.5 : 1,
            halfDay: brush === 'half' ? 'am' : 'none',
            leaveType: brush,
            linkedTripId: null,
        });
        await loadLeaves();
    };

    const handleCreateTripFromBridge = async (sug) => {
        try {
            const newTrip = await createTrip?.({
                title: `${year} ${sug.holidayName} 連假旅行`,
                startDate: sug.startDate,
                endDate: sug.endDate,
                baseCurrency: 'TWD',
                budget: 50000,
            });
            if (sug.leaveNeeded > 0) {
                for (const d of sug.leaveDates) {
                    if (!leaveByDate.has(d)) {
                        await vacayLeaveRepo.save({
                            year,
                            title: `${sug.holidayName} 拼假`,
                            startDate: d,
                            endDate: d,
                            daysUsed: 1,
                            halfDay: 'none',
                            leaveType: 'annual',
                            linkedTripId: newTrip?.id || null,
                        });
                    }
                }
                await loadLeaves();
            }
            toast.success(`🚀 已建立「${year} ${sug.holidayName} 連假旅行」(${sug.startDate} ~ ${sug.endDate})`);
            setActiveTab?.('planner');
        } catch (err) {
            toast.error(`建立旅程失敗：${err.message}`);
        }
    };

    const handleSyncGlobal = async (dir) => {
        setIsSyncing(true);
        try {
            if (dir === 'push') {
                await pushGlobalDataToCloud('merge');
                toast.success('已將特休紀錄同步至雲端 _global');
            } else {
                const res = await pullGlobalDataFromCloud();
                await loadLeaves();
                toast.success(`已從 _global 拉取 ${res.counts.vacayLeaves} 筆特休紀錄`);
            }
        } catch (err) {
            toast.error(err.message);
        } finally {
            setIsSyncing(false);
        }
    };

    return (
        <div className="relative pb-20">
            <div className="flex flex-col lg:flex-row gap-5 items-start">
                {/* ── Left Sidebar (TREK style cards) ─────────────────────── */}
                <aside className="w-full lg:w-72 shrink-0 space-y-4">
                    {/* YEAR Card */}
                    <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-4 space-y-3">
                        <div className="text-[10px] font-extrabold uppercase tracking-widest text-slate-400">{t('vacay.yearHeading')}</div>
                        <div className="flex items-center justify-between">
                            <button
                                type="button"
                                disabled={year <= minYear}
                                onClick={() => setYear((y) => Math.max(minYear, y - 1))}
                                className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-indigo-50 hover:text-indigo-700 hover:border-indigo-300 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 disabled:cursor-not-allowed transition"
                                aria-label={t('vacay.prevYear')}
                            >
                                <ChevronLeft className="w-4 h-4" strokeWidth={2.5} />
                            </button>
                            <span className="text-xl font-black tracking-tight text-slate-900">{year}</span>
                            <button
                                type="button"
                                disabled={year >= maxYear}
                                onClick={() => setYear((y) => Math.min(maxYear, y + 1))}
                                className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-indigo-50 hover:text-indigo-700 hover:border-indigo-300 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 disabled:cursor-not-allowed transition"
                                aria-label={t('vacay.nextYear')}
                            >
                                <ChevronRight className="w-4 h-4" strokeWidth={2.5} />
                            </button>
                        </div>
                        <div className="flex items-center gap-1.5">
                            {quickYears.map((y) => (
                                <button
                                    key={y}
                                    type="button"
                                    onClick={() => setYear(y)}
                                    className={`flex-1 py-1.5 rounded-xl text-xs font-bold transition ${
                                        year === y
                                            ? 'bg-slate-900 text-white shadow-xs'
                                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                                    }`}
                                >
                                    {y}
                                </button>
                            ))}
                        </div>
                        <div className="pt-1 flex items-center gap-1.5">
                            <select
                                value={country}
                                onChange={(e) => setCountry(e.target.value)}
                                className="flex-1 px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-700"
                            >
                                {SUPPORTED_HOLIDAY_COUNTRIES.map((c) => (
                                    <option key={c.code} value={c.code}>{t(c.labelKey, c.label)}</option>
                                ))}
                            </select>
                            <button
                                type="button"
                                onClick={handleRefreshHolidays}
                                disabled={loadingHolidays}
                                aria-label={t('vacay.refreshHolidaysHint')}
                                title={t('vacay.refreshHolidaysHint')}
                                className="p-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600 transition disabled:opacity-50"
                            >
                                <RefreshCw className={`w-3.5 h-3.5 ${loadingHolidays ? 'animate-spin' : ''}`} />
                            </button>
                        </div>
                    </div>

                    {/* ENTITLEMENT Card */}
                    <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-4 space-y-3">
                        <div className="flex items-center justify-between">
                            <span className="text-[10px] font-extrabold uppercase tracking-widest text-slate-400">
                                {t('vacay.entitlement', { year })}
                            </span>
                            <button
                                type="button"
                                onClick={() => setShowQuotaEdit((v) => !v)}
                                className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 flex items-center gap-1"
                            >
                                <Settings2 className="w-3 h-3" />
                                <span>{showQuotaEdit ? t('vacay.done') : t('vacay.editQuota')}</span>
                            </button>
                        </div>

                        <div className="p-3 rounded-xl bg-slate-50/90 border border-slate-100 space-y-2.5">
                            <div className="flex items-center justify-between text-xs">
                                <span className="font-bold text-slate-800 flex items-center gap-1.5">
                                    <span className="w-2 h-2 rounded-full bg-indigo-500" />
                                    {t('vacay.myAnnual')}
                                </span>
                                <span className="font-mono font-bold text-slate-500">
                                    {totalUsed} / {totalAvailable}
                                </span>
                            </div>
                            <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                                <div
                                    className="h-full bg-indigo-500 rounded-full transition-all duration-300"
                                    style={{ width: `${usedRatio}%` }}
                                />
                            </div>
                            <div className="grid grid-cols-3 gap-2 pt-1">
                                <div className="bg-white rounded-lg p-2 border border-slate-100">
                                    <div className="text-[10px] text-slate-400 font-semibold">{t('vacay.days')}</div>
                                    <div className="text-base font-black text-slate-900">{totalAvailable}</div>
                                </div>
                                <div className="bg-white rounded-lg p-2 border border-slate-100">
                                    <div className="text-[10px] text-slate-400 font-semibold">{t('vacay.used')}</div>
                                    <div className="text-base font-black text-indigo-600">{totalUsed}</div>
                                </div>
                                <div className="bg-white rounded-lg p-2 border border-slate-100">
                                    <div className="text-[10px] text-slate-400 font-semibold">{t('vacay.left')}</div>
                                    <div className="text-base font-black text-amber-500">{remainingDays}</div>
                                </div>
                            </div>
                        </div>

                        {showQuotaEdit && (
                            <div className="grid grid-cols-2 gap-2 text-xs pt-1">
                                <label className="space-y-1">
                                    <span className="text-[10px] font-bold text-slate-500">{t('vacay.annualQuota')}</span>
                                    <input
                                        type="number"
                                        min="0"
                                        step="0.5"
                                        value={annualQuota}
                                        onChange={(e) => updateQuota(e.target.value)}
                                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 font-bold"
                                    />
                                </label>
                                <label className="space-y-1">
                                    <span className="text-[10px] font-bold text-slate-500">{t('vacay.carryOver')}</span>
                                    <input
                                        type="number"
                                        min="0"
                                        step="0.5"
                                        value={carryOver}
                                        onChange={(e) => updateCarry(e.target.value)}
                                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 font-bold"
                                    />
                                </label>
                            </div>
                        )}
                    </div>

                    {/* LEGEND Card */}
                    <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-4 space-y-2.5">
                        <div className="text-[10px] font-extrabold uppercase tracking-widest text-slate-400">{t('vacay.legendHeading')}</div>
                        <div className="grid grid-cols-2 gap-2 text-[11px] font-semibold text-slate-600">
                            <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded bg-rose-100 border border-rose-200" />{t('vacay.legendHoliday')}</span>
                            <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded bg-slate-100 border border-slate-200" />{t('vacay.legendWeekend')}</span>
                            <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-full bg-indigo-500" />{t('vacay.legendAnnual')}</span>
                            <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-full bg-violet-500" />{t('vacay.legendComp')}</span>
                            <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-full bg-amber-500" />{t('vacay.legendHalf')}</span>
                        </div>
                    </div>

                    {/* Smart Bridge Suggestions */}
                    <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-4 space-y-2.5">
                        <div className="flex items-center justify-between">
                            <span className="text-[10px] font-extrabold uppercase tracking-widest text-emerald-600 flex items-center gap-1">
                                <Sparkles className="w-3 h-3" /> {t('vacay.bridgeHeading')}
                            </span>
                            {loadingHolidays && <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400" />}
                        </div>
                        {suggestions.length === 0 ? (
                            <p className="text-[11px] text-slate-400 py-2">{t('vacay.bridgeEmpty')}</p>
                        ) : (
                            <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                                {suggestions.slice(0, 6).map((sug) => (
                                    <div key={sug.id || `${sug.startDate}_${sug.endDate}`} className="p-2.5 rounded-xl bg-slate-50 border border-slate-100 space-y-1.5">
                                        <div className="flex items-center justify-between gap-1">
                                            <span className="text-xs font-extrabold text-slate-800 truncate">{sug.holidayName}</span>
                                            <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold shrink-0">
                                                {t('vacay.bridgeRatio', { leave: sug.leaveNeeded, total: sug.totalDays ?? sug.totalDaysOff ?? 0 })}
                                            </span>
                                        </div>
                                        <div className="flex items-center justify-between text-[10px] text-slate-500">
                                            <span>{sug.startDate.slice(5)} ~ {sug.endDate.slice(5)}</span>
                                            <button
                                                type="button"
                                                onClick={() => handleCreateTripFromBridge(sug)}
                                                className="px-2 py-0.5 rounded-md bg-slate-900 hover:bg-indigo-600 text-white font-bold flex items-center gap-1 transition"
                                            >
                                                <Rocket className="w-2.5 h-2.5" />
                                                <span>{t('vacay.planTrip')}</span>
                                            </button>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Cloud Sync Card */}
                    <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-3 flex items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-slate-500 flex items-center gap-1">
                            <Calendar className="w-3.5 h-3.5 text-indigo-500" />
                            {t('vacay.cloudGlobal')}
                        </span>
                        <div className="flex items-center gap-1.5">
                            <button
                                type="button"
                                disabled={isSyncing}
                                onClick={() => handleSyncGlobal('pull')}
                                className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-indigo-50 text-indigo-700 text-[11px] font-bold flex items-center gap-1"
                            >
                                {isSyncing ? <Loader2 className="w-3 h-3 animate-spin" /> : <CloudDownload className="w-3 h-3" />}
                                <span>{t('vacay.pull')}</span>
                            </button>
                            <button
                                type="button"
                                disabled={isSyncing}
                                onClick={() => handleSyncGlobal('push')}
                                className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-emerald-50 text-emerald-700 text-[11px] font-bold flex items-center gap-1"
                            >
                                <CloudUpload className="w-3 h-3" />
                                <span>{t('vacay.push')}</span>
                            </button>
                        </div>
                    </div>
                </aside>

                {/* ── Right 12-Month Calendar Grid ─────────────────────────── */}
                <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 w-full">
                    {monthNames.map((monthTitle, mIdx) => {
                        const cells = getMonthCells(year, mIdx);
                        return (
                            <div
                                key={monthTitle}
                                className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-4 hover:shadow-sm transition"
                            >
                                <div className="text-sm font-extrabold text-slate-900 mb-3 tracking-tight">
                                    {monthTitle}
                                </div>
                                <div className="grid grid-cols-7 gap-1 text-center mb-1.5">
                                    {weekdays.map((w) => (
                                        <span key={w} className="text-[10px] font-bold text-slate-400">
                                            {w}
                                        </span>
                                    ))}
                                </div>
                                <div className="grid grid-cols-7 gap-1 text-center">
                                    {cells.map((cell, idx) => {
                                        if (!cell) return <span key={`empty-${idx}`} className="h-7" />;
                                        const holidayName = holidayMap.get(cell.dateStr);
                                        const lvInfo = leaveByDate.get(cell.dateStr);
                                        let style = 'text-slate-700 hover:bg-slate-100';
                                        if (lvInfo?.type === 'annual') {
                                            style = 'bg-indigo-500 text-white font-extrabold shadow-xs hover:bg-indigo-600';
                                        } else if (lvInfo?.type === 'comp') {
                                            style = 'bg-violet-500 text-white font-extrabold shadow-xs hover:bg-violet-600';
                                        } else if (lvInfo?.type === 'half') {
                                            style = 'bg-amber-500 text-white font-extrabold shadow-xs hover:bg-amber-600';
                                        } else if (holidayName) {
                                            style = 'bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-300 font-bold hover:bg-rose-100 dark:hover:bg-rose-900/60';
                                        } else if (cell.isWeekend) {
                                            style = 'bg-slate-100/80 dark:bg-slate-800/80 text-slate-400 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-700';
                                        }
                                        return (
                                            <button
                                                key={cell.dateStr}
                                                type="button"
                                                onClick={() => handleDayClick(cell.dateStr)}
                                                title={
                                                    lvInfo
                                                        ? `${lvInfo.leave.title} (點擊切換/移除)`
                                                        : holidayName
                                                            ? `${cell.dateStr} · ${holidayName}`
                                                            : `${cell.dateStr} (點擊排休)`
                                                }
                                                className={`h-7 w-7 mx-auto rounded-full text-[11px] font-semibold flex items-center justify-center transition ${style}`}
                                            >
                                                {cell.day}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        );
                    })}
                </div>
            </div>

            {/* ── Floating Bottom Pill Brush Toolbar (TREK signature) ──────── */}
            <div className="sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] md:bottom-4 mt-6 mx-auto w-fit max-w-full z-20">
                <div className="bg-white/95 backdrop-blur-md border border-slate-200/90 shadow-xl rounded-full px-2.5 py-1.5 flex items-center gap-1 overflow-x-auto">
                    {BRUSHES.map((b) => {
                        const active = brush === b.id;
                        return (
                            <button
                                key={b.id}
                                type="button"
                                onClick={() => setBrush(b.id)}
                                className={`px-3.5 py-1.5 rounded-full text-xs font-bold flex items-center gap-1.5 transition shrink-0 ${
                                    active
                                        ? b.activeBg
                                        : 'text-slate-600 hover:bg-slate-100'
                                }`}
                            >
                                {b.isErase ? (
                                    <Eraser className="w-3.5 h-3.5" />
                                ) : (
                                    <span className={`w-2.5 h-2.5 rounded-full ${active ? 'bg-white' : b.dot}`} />
                                )}
                                <span>{t(b.labelKey)}</span>
                            </button>
                        );
                    })}
                </div>
            </div>
        </div>
    );
}
