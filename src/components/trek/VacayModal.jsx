/**
 * VacayModal.jsx
 * T2-2：Vacay 特休請假與台灣／日本連假規劃器
 * - 內建台灣 2025–2027 行政院國定假日表 + Nager.Date 日本／多國假日
 * - 管理年度特休額度＋遞延天數、登記請假（全天／半天）、自動推薦「請 X 休 Y」連假並一鍵建立旅程
 */

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { X, Calendar, Plus, Trash2, Sparkles, Rocket, CloudUpload, CloudDownload, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import {
    fetchPublicHolidays,
    computeBridgeSuggestions,
    SUPPORTED_HOLIDAY_COUNTRIES,
} from '../../services/vacay/holidayService';
import { vacayLeaveRepo } from '../../services/db';
import { pushGlobalDataToCloud, pullGlobalDataFromCloud } from '../../services/api/globalSyncService';
import { useTrek } from '../../contexts/TrekContext';

export default function VacayModal({ isOpen, onClose }) {
    const { createTrip } = useTrek();
    const [year, setYear] = useState(2026);
    const [country, setCountry] = useState('TW');
    const [holidays, setHolidays] = useState([]);
    const [loadingHolidays, setLoadingHolidays] = useState(false);
    const [leaves, setLeaves] = useState([]);
    const [isSyncing, setIsSyncing] = useState(false);

    const [annualQuota, setAnnualQuota] = useState(() => {
        try { return Number(window.localStorage.getItem('ltp_vacay_quota') || 14); } catch { return 14; }
    });
    const [carryOver, setCarryOver] = useState(() => {
        try { return Number(window.localStorage.getItem('ltp_vacay_carry') || 0); } catch { return 0; }
    });

    const [draft, setDraft] = useState({
        title: '',
        startDate: `${year}-12-24`,
        endDate: `${year}-12-25`,
        daysUsed: 2,
        halfDay: 'none',
    });

    const loadLeaves = useCallback(async () => {
        const all = await vacayLeaveRepo.getByYear(year).catch(() => []);
        setLeaves((all || []).sort((a, b) => String(a.startDate || '').localeCompare(String(b.startDate || ''))));
    }, [year]);

    useEffect(() => {
        if (!isOpen) return;
        loadLeaves();
        setLoadingHolidays(true);
        fetchPublicHolidays(year, country)
            .then(setHolidays)
            .finally(() => setLoadingHolidays(false));
    }, [isOpen, year, country, loadLeaves]);

    const suggestions = useMemo(() => computeBridgeSuggestions(year, holidays), [year, holidays]);
    const totalAvailable = annualQuota + carryOver;
    const totalUsed = useMemo(() => leaves.reduce((s, l) => s + (Number(l.daysUsed) || 0), 0), [leaves]);
    const remainingDays = Math.max(0, Math.round((totalAvailable - totalUsed) * 10) / 10);

    const updateQuota = (val) => {
        const n = Math.max(0, Number(val) || 0);
        setAnnualQuota(n);
        try { window.localStorage.setItem('ltp_vacay_quota', String(n)); } catch { /* ignore */ }
    };
    const updateCarry = (val) => {
        const n = Math.max(0, Number(val) || 0);
        setCarryOver(n);
        try { window.localStorage.setItem('ltp_vacay_carry', String(n)); } catch { /* ignore */ }
    };

    const handleAddLeave = async (e) => {
        e.preventDefault();
        if (!draft.title.trim() || !draft.startDate) {
            toast.error('請填入請假名稱與起始日期');
            return;
        }
        await vacayLeaveRepo.save({
            year,
            title: draft.title.trim(),
            startDate: draft.startDate,
            endDate: draft.endDate || draft.startDate,
            daysUsed: draft.halfDay !== 'none' ? 0.5 : Math.max(0.5, Number(draft.daysUsed) || 1),
            halfDay: draft.halfDay,
            linkedTripId: null,
        });
        toast.success(`已登記請假「${draft.title.trim()}」`);
        setDraft((p) => ({ ...p, title: '' }));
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
                await vacayLeaveRepo.save({
                    year,
                    title: `${sug.holidayName} 拼假 (${sug.leaveDates.join(', ')})`,
                    startDate: sug.leaveDates[0],
                    endDate: sug.leaveDates[sug.leaveDates.length - 1],
                    daysUsed: sug.leaveNeeded,
                    halfDay: 'none',
                    linkedTripId: newTrip?.id || null,
                });
                await loadLeaves();
            }
            toast.success(`🚀 已建立「${year} ${sug.holidayName} 連假旅行」(${sug.startDate} ~ ${sug.endDate})`);
            onClose?.();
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

    if (!isOpen || typeof document === 'undefined' || !document.body) return null;

    return createPortal(
        <div className="fixed inset-0 z-[85] bg-black/50 backdrop-blur-xs flex items-center justify-center p-4" onClick={onClose}>
            <div
                className="w-full max-w-3xl max-h-[88vh] bg-white rounded-2xl shadow-2xl flex flex-col overflow-hidden"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
                <div className="px-5 py-4 bg-gradient-to-r from-slate-900 to-emerald-950 text-white flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                        <Calendar className="w-5 h-5 text-emerald-400" />
                        <div>
                            <h2 className="text-base font-extrabold">🗓️ Vacay 特休假與連假規劃器</h2>
                            <p className="text-[11px] text-slate-300">台灣 2025–2027 離線假日表 ＋ 日本／多國假日 · 一鍵請 X 休 Y 轉建旅程</p>
                        </div>
                    </div>
                    <button type="button" onClick={onClose} className="p-1.5 rounded-lg hover:bg-white/10">
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {/* Controls & Quota Summary */}
                <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                        <select
                            value={year}
                            onChange={(e) => setYear(Number(e.target.value))}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold"
                        >
                            {[2025, 2026, 2027].map((y) => <option key={y} value={y}>{y} 年</option>)}
                        </select>
                        <select
                            value={country}
                            onChange={(e) => setCountry(e.target.value)}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold"
                        >
                            {SUPPORTED_HOLIDAY_COUNTRIES.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
                        </select>
                        <div className="flex items-center gap-1.5 bg-white border border-slate-200 rounded-lg px-2.5 py-1">
                            <span className="text-slate-500">年度特休</span>
                            <input
                                type="number"
                                min="0"
                                step="0.5"
                                value={annualQuota}
                                onChange={(e) => updateQuota(e.target.value)}
                                className="w-12 text-center font-extrabold text-indigo-700 border-b border-slate-300 focus:outline-none"
                            />
                            <span className="text-slate-400">+ 遞延</span>
                            <input
                                type="number"
                                min="0"
                                step="0.5"
                                value={carryOver}
                                onChange={(e) => updateCarry(e.target.value)}
                                className="w-10 text-center font-extrabold text-emerald-700 border-b border-slate-300 focus:outline-none"
                            />
                            <span className="ml-1 font-extrabold text-slate-800">
                                剩餘 <span className="text-emerald-600">{remainingDays}</span> / {totalAvailable} 天
                            </span>
                        </div>
                    </div>
                    <div className="flex items-center gap-1">
                        <button
                            type="button"
                            disabled={isSyncing}
                            onClick={() => handleSyncGlobal('pull')}
                            className="px-2 py-1 rounded bg-white border border-slate-200 text-indigo-700 font-bold flex items-center gap-1"
                        >
                            {isSyncing ? <Loader2 className="w-3 h-3 animate-spin" /> : <CloudDownload className="w-3 h-3" />}
                            <span>拉取</span>
                        </button>
                        <button
                            type="button"
                            disabled={isSyncing}
                            onClick={() => handleSyncGlobal('push')}
                            className="px-2 py-1 rounded bg-white border border-slate-200 text-emerald-700 font-bold flex items-center gap-1"
                        >
                            <CloudUpload className="w-3 h-3" />
                            <span>推送 `_global`</span>
                        </button>
                    </div>
                </div>

                {/* Body */}
                <div className="flex-1 overflow-y-auto p-5 grid grid-cols-1 md:grid-cols-2 gap-5">
                    {/* Left: Smart Bridge Suggestions */}
                    <div className="space-y-3">
                        <h3 className="text-xs font-extrabold text-slate-700 flex items-center gap-1.5">
                            <Sparkles className="w-4 h-4 text-amber-500" />
                            <span>{year} 年黃金連假拼假建議 ({country})</span>
                        </h3>
                        {loadingHolidays ? (
                            <div className="py-8 text-center text-xs text-slate-400">載入國定假日中...</div>
                        ) : suggestions.length === 0 ? (
                            <div className="py-8 text-center text-xs text-slate-400">該年份／國家暫無可用連假建議</div>
                        ) : (
                            <div className="space-y-2">
                                {suggestions.map((sug) => (
                                    <div key={sug.id} className="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-1.5">
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="font-extrabold text-sm text-slate-900">{sug.holidayName}</span>
                                            <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-extrabold">
                                                {sug.leaveNeeded === 0 ? `免請假連休 ${sug.totalDays} 天` : `請 ${sug.leaveNeeded} 休 ${sug.totalDays}`}
                                            </span>
                                        </div>
                                        <div className="text-[11px] text-slate-600">
                                            📅 {sug.startDate} ~ {sug.endDate}
                                            {sug.leaveDates.length > 0 && (
                                                <span className="ml-1.5 text-amber-700 font-semibold">（請假：{sug.leaveDates.map((d) => d.slice(5)).join('、')}）</span>
                                            )}
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => handleCreateTripFromBridge(sug)}
                                            className="w-full py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold flex items-center justify-center gap-1 transition"
                                        >
                                            <Rocket className="w-3.5 h-3.5" />
                                            <span>用這段連假建立新旅程</span>
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Right: Personal Leave Log */}
                    <div className="space-y-3">
                        <h3 className="text-xs font-extrabold text-slate-700">📝 {year} 年已登記請假 ({totalUsed} 天)</h3>
                        <form onSubmit={handleAddLeave} className="p-3 rounded-xl border border-indigo-200 bg-indigo-50/40 space-y-2 text-xs">
                            <input
                                type="text"
                                required
                                placeholder="請假用途（如 東京聖誕跨年特休）"
                                value={draft.title}
                                onChange={(e) => setDraft((p) => ({ ...p, title: e.target.value }))}
                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
                            />
                            <div className="grid grid-cols-2 gap-2">
                                <input
                                    type="date"
                                    value={draft.startDate}
                                    onChange={(e) => setDraft((p) => ({ ...p, startDate: e.target.value }))}
                                    className="px-2 py-1.5 rounded-lg border border-slate-300 bg-white"
                                />
                                <input
                                    type="date"
                                    value={draft.endDate}
                                    onChange={(e) => setDraft((p) => ({ ...p, endDate: e.target.value }))}
                                    className="px-2 py-1.5 rounded-lg border border-slate-300 bg-white"
                                />
                            </div>
                            <div className="flex items-center gap-2">
                                <select
                                    value={draft.halfDay}
                                    onChange={(e) => setDraft((p) => ({ ...p, halfDay: e.target.value }))}
                                    className="px-2 py-1.5 rounded-lg border border-slate-300 bg-white font-bold"
                                >
                                    <option value="none">全天假</option>
                                    <option value="am">上午半天 (0.5)</option>
                                    <option value="pm">下午半天 (0.5)</option>
                                </select>
                                {draft.halfDay === 'none' && (
                                    <input
                                        type="number"
                                        min="0.5"
                                        step="0.5"
                                        value={draft.daysUsed}
                                        onChange={(e) => setDraft((p) => ({ ...p, daysUsed: Number(e.target.value) }))}
                                        className="w-16 px-2 py-1.5 rounded-lg border border-slate-300 bg-white text-center font-bold"
                                    />
                                )}
                                <button type="submit" className="ml-auto px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold flex items-center gap-1">
                                    <Plus className="w-3.5 h-3.5" />
                                    <span>登記</span>
                                </button>
                            </div>
                        </form>

                        <div className="space-y-2">
                            {leaves.length === 0 ? (
                                <p className="text-xs text-slate-400 text-center py-6">尚無 {year} 年請假紀錄</p>
                            ) : (
                                leaves.map((lv) => (
                                    <div key={lv.id} className="p-2.5 rounded-xl border border-slate-200 bg-white flex items-center justify-between gap-2 text-xs">
                                        <div>
                                            <div className="font-bold text-slate-800">{lv.title}</div>
                                            <div className="text-[11px] text-slate-500">
                                                {lv.startDate}{lv.endDate && lv.endDate !== lv.startDate ? ` ~ ${lv.endDate}` : ''} · <strong className="text-indigo-700">{lv.daysUsed} 天</strong>
                                            </div>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={async () => { await vacayLeaveRepo.delete(lv.id); await loadLeaves(); }}
                                            className="p-1 text-slate-400 hover:text-rose-600"
                                        >
                                            <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>
                </div>
            </div>
        </div>,
        document.body
    );
}
