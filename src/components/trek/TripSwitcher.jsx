/**
 * TripSwitcher.jsx
 * 獨立的旅程切換器元件（僅於 My Trips 工作區內顯示，與 4 大工作台同行整合）：
 * 包含所有旅程分組下拉（規劃中／進行中 vs 已結束／封存）、新增旅程 Modal、編輯旅程 Modal、封存與刪除。
 */

import React, { useState, useMemo, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
    Calendar, Plus, ChevronDown, ChevronRight, Edit2, Archive, ArchiveRestore, Trash2, X,
} from 'lucide-react';
import { useTrek } from '../../contexts/TrekContext';
import { useI18n } from '../../i18n';
import { getTripStatus, isTripArchivedOrEnded } from '../../services/trips/tripStatusService';
import { formatDateRangeWithWeekday } from '../../utils/dateHelpers';

export default function TripSwitcher() {
    const { lang, t } = useI18n();
    const {
        trips,
        activeTrip,
        activeTripId,
        selectTrip,
        createTrip,
        updateTrip,
        deleteTrip,
        toggleArchiveTrip,
        isSharedView,
        isLoading,
    } = useTrek();

    const [isDropdownOpen, setIsDropdownOpen] = useState(false);
    const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
    const [isArchivedExpanded, setIsArchivedExpanded] = useState(true);
    const dropdownRef = useRef(null);

    // Create Trip Form
    const [newTitle, setNewTitle] = useState('');
    const [newStartDate, setNewStartDate] = useState(() => new Date().toISOString().split('T')[0]);
    const [newEndDate, setNewEndDate] = useState(() => {
        const d = new Date();
        d.setDate(d.getDate() + 4);
        return d.toISOString().split('T')[0];
    });
    const [newCurrency, setNewCurrency] = useState('TWD');

    // Edit Trip Form
    const [editingTrip, setEditingTrip] = useState(null);
    const [editTitle, setEditTitle] = useState('');
    const [editStartDate, setEditStartDate] = useState('');
    const [editEndDate, setEditEndDate] = useState('');
    const [editCurrency, setEditCurrency] = useState('TWD');
    const [editStatus, setEditStatus] = useState('planning');

    useEffect(() => {
        if (!isDropdownOpen) return undefined;
        const onClickOutside = (e) => {
            if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
                setIsDropdownOpen(false);
            }
        };
        document.addEventListener('mousedown', onClickOutside);
        return () => document.removeEventListener('mousedown', onClickOutside);
    }, [isDropdownOpen]);

    const { activeTrips, archivedTrips } = useMemo(() => {
        const active = [];
        const archived = [];
        (trips || []).forEach((trip) => {
            if (isTripArchivedOrEnded(trip)) archived.push(trip);
            else active.push(trip);
        });
        return { activeTrips: active, archivedTrips: archived };
    }, [trips]);

    const handleCreateSubmit = async (e) => {
        e.preventDefault();
        if (!newTitle.trim()) return;
        await createTrip({
            title: newTitle.trim(),
            startDate: newStartDate,
            endDate: newEndDate,
            baseCurrency: newCurrency,
        });
        setNewTitle('');
        setIsCreateModalOpen(false);
        setIsDropdownOpen(false);
    };

    const handleOpenEdit = (trip, e) => {
        e.stopPropagation();
        setEditingTrip(trip);
        setEditTitle(trip.title || '');
        setEditStartDate(trip.startDate || '');
        setEditEndDate(trip.endDate || '');
        setEditCurrency(trip.baseCurrency || 'TWD');
        setEditStatus(trip.status || 'planning');
        setIsDropdownOpen(false);
    };

    const handleEditSubmit = async (e) => {
        e.preventDefault();
        if (!editingTrip || !editTitle.trim()) return;
        await updateTrip({
            ...editingTrip,
            title: editTitle.trim(),
            startDate: editStartDate,
            endDate: editEndDate,
            baseCurrency: editCurrency,
            status: editStatus,
        });
        setEditingTrip(null);
    };

    return (
        <div className="relative" ref={dropdownRef}>
            <button
                type="button"
                onClick={() => !isSharedView && setIsDropdownOpen((v) => !v)}
                className="flex items-center gap-2 bg-slate-50 hover:bg-slate-100 border border-slate-200/90 px-3 py-1.5 rounded-xl text-xs sm:text-sm transition-all text-slate-900 shadow-2xs"
            >
                <Calendar className="w-4 h-4 text-indigo-600 shrink-0" />
                <span className="font-extrabold max-w-[140px] sm:max-w-[220px] truncate">
                    {activeTrip ? activeTrip.title : (isLoading ? t('tripSwitcher.loading') : t('tripSwitcher.selectOrCreate'))}
                </span>
                {activeTrip && (
                    <span className="text-[11px] text-slate-500 font-medium hidden xl:inline">
                        ({formatDateRangeWithWeekday(activeTrip.startDate, activeTrip.endDate, lang, true)})
                    </span>
                )}
                {activeTrip && (() => {
                    const st = getTripStatus(activeTrip);
                    if (st === 'ongoing') {
                        return <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold hidden sm:inline">{t('tripSwitcher.ongoing')}</span>;
                    }
                    if (st === 'completed') {
                        return <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200 font-bold hidden sm:inline">{t('tripSwitcher.completed')}</span>;
                    }
                    if (st === 'archived') {
                        return <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 font-bold hidden sm:inline">{t('tripSwitcher.archived')}</span>;
                    }
                    return null;
                })()}
                {!isSharedView && <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
            </button>

            {isDropdownOpen && !isSharedView && (
                <div className="absolute left-0 mt-2 w-80 sm:w-96 bg-white border border-slate-200 rounded-2xl shadow-2xl py-2 z-50 animate-in fade-in zoom-in-95 duration-100">
                    <div className="px-3.5 py-2 border-b border-slate-100 flex items-center justify-between text-xs text-slate-500 font-bold uppercase tracking-wider">
                        <span>{t('tripSwitcher.allTrips', { count: trips.length })}</span>
                        <button
                            type="button"
                            onClick={() => { setIsCreateModalOpen(true); setIsDropdownOpen(false); }}
                            className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold normal-case transition"
                        >
                            <Plus className="w-3.5 h-3.5" /> {t('tripSwitcher.newTrip')}
                        </button>
                    </div>

                    <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                        {/* 規劃與進行中 */}
                        <div className="py-1">
                            <div className="px-3.5 py-1 text-[11px] font-bold text-slate-400">
                                {t('tripSwitcher.activeSection', { count: activeTrips.length })}
                            </div>
                            {activeTrips.length === 0 ? (
                                <div className="px-4 py-3 text-xs text-slate-400 text-center">{t('tripSwitcher.noActive')}</div>
                            ) : (
                                activeTrips.map((trip) => {
                                    const status = getTripStatus(trip);
                                    const isActive = trip.id === activeTripId;
                                    return (
                                        <div
                                            key={trip.id}
                                            className={`px-3.5 py-2 flex items-center justify-between hover:bg-slate-50 cursor-pointer transition ${
                                                isActive ? 'bg-indigo-50/70 text-indigo-900 font-bold border-l-2 border-indigo-600' : 'text-slate-700'
                                            }`}
                                            onClick={() => { selectTrip(trip.id); setIsDropdownOpen(false); }}
                                        >
                                            <div className="truncate pr-2 flex-1">
                                                <div className="text-sm truncate flex items-center gap-1.5">
                                                    <span className="truncate">{trip.title}</span>
                                                    {status === 'ongoing' && (
                                                        <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 shrink-0 font-semibold">
                                                            進行中
                                                        </span>
                                                    )}
                                                </div>
                                                <div className="text-[11px] text-slate-400 mt-0.5">{formatDateRangeWithWeekday(trip.startDate, trip.endDate, lang)}</div>
                                            </div>
                                            <div className="flex items-center gap-0.5 shrink-0">
                                                <button
                                                    type="button"
                                                    onClick={(e) => handleOpenEdit(trip, e)}
                                                    className="text-slate-400 hover:text-indigo-600 p-1.5 rounded-lg hover:bg-indigo-50 transition"
                                                    title="編輯旅程"
                                                >
                                                    <Edit2 className="w-3.5 h-3.5" />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={(e) => { e.stopPropagation(); toggleArchiveTrip(trip.id); }}
                                                    className="text-slate-400 hover:text-amber-600 p-1.5 rounded-lg hover:bg-amber-50 transition"
                                                    title="封存此旅程"
                                                >
                                                    <Archive className="w-3.5 h-3.5" />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        if (confirm(`確定要刪除旅程「${trip.title}」及其所有預訂與日程嗎？此操作無法復原。`)) {
                                                            deleteTrip(trip.id);
                                                        }
                                                    }}
                                                    className="text-slate-400 hover:text-rose-600 p-1.5 rounded-lg hover:bg-rose-50 transition"
                                                    title="刪除旅程"
                                                >
                                                    <Trash2 className="w-3.5 h-3.5" />
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })
                            )}
                        </div>

                        {/* 已結束與封存 */}
                        {archivedTrips.length > 0 && (
                            <div className="pt-1 bg-slate-50/60">
                                <button
                                    type="button"
                                    onClick={(e) => { e.stopPropagation(); setIsArchivedExpanded((v) => !v); }}
                                    className="w-full px-3.5 py-1.5 flex items-center justify-between text-xs text-slate-500 hover:text-slate-800 transition font-bold"
                                >
                                    <span className="flex items-center gap-1.5">
                                        <Archive className="w-3 h-3 text-slate-400" />
                                        <span>{t('tripSwitcher.archivedSection', { count: archivedTrips.length })}</span>
                                    </span>
                                    {isArchivedExpanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                                </button>
                                {isArchivedExpanded && (
                                    <div className="pb-1">
                                        {archivedTrips.map((trip) => {
                                            const status = getTripStatus(trip);
                                            const isActive = trip.id === activeTripId;
                                            return (
                                                <div
                                                    key={trip.id}
                                                    className={`px-3.5 py-2 flex items-center justify-between hover:bg-slate-100/80 cursor-pointer transition ${
                                                        isActive ? 'bg-indigo-50/70 text-indigo-900 font-bold border-l-2 border-indigo-600' : 'text-slate-500 hover:text-slate-800'
                                                    }`}
                                                    onClick={() => { selectTrip(trip.id); setIsDropdownOpen(false); }}
                                                >
                                                    <div className="truncate pr-2 flex-1">
                                                        <div className="text-sm truncate flex items-center gap-1.5">
                                                            <span className="truncate">{trip.title}</span>
                                                            {status === 'completed' && (
                                                                <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-slate-200/70 text-slate-600 shrink-0 font-normal">已結束</span>
                                                            )}
                                                            {status === 'archived' && (
                                                                <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-amber-50 text-amber-700 border border-amber-200 shrink-0 font-normal">已封存</span>
                                                            )}
                                                        </div>
                                                        <div className="text-[11px] text-slate-400 mt-0.5">{formatDateRangeWithWeekday(trip.startDate, trip.endDate, lang)}</div>
                                                    </div>
                                                    <div className="flex items-center gap-0.5 shrink-0">
                                                        <button
                                                            type="button"
                                                            onClick={(e) => handleOpenEdit(trip, e)}
                                                            className="text-slate-400 hover:text-indigo-600 p-1.5 rounded-lg hover:bg-indigo-50 transition"
                                                            title="編輯旅程"
                                                        >
                                                            <Edit2 className="w-3.5 h-3.5" />
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={(e) => { e.stopPropagation(); toggleArchiveTrip(trip.id); }}
                                                            className="text-slate-400 hover:text-emerald-600 p-1.5 rounded-lg hover:bg-emerald-50 transition"
                                                            title="解除封存"
                                                        >
                                                            <ArchiveRestore className="w-3.5 h-3.5" />
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                if (confirm(`確定要刪除旅程「${trip.title}」及其所有預訂與日程嗎？此操作無法復原。`)) {
                                                                    deleteTrip(trip.id);
                                                                }
                                                            }}
                                                            className="text-slate-400 hover:text-rose-600 p-1.5 rounded-lg hover:bg-rose-50 transition"
                                                            title="刪除旅程"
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
                        )}
                    </div>
                </div>
            )}

            {/* Create Trip Modal */}
            {isCreateModalOpen && typeof document !== 'undefined' && document.body && createPortal(
                <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-[60] flex items-center justify-center p-4">
                    <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-6 shadow-2xl text-slate-900 animate-in fade-in zoom-in-95 duration-150">
                        <h3 className="text-lg font-extrabold mb-4 flex items-center gap-2">
                            <Calendar className="w-5 h-5 text-indigo-600" /> 建立新旅程
                        </h3>
                        <form onSubmit={handleCreateSubmit} className="space-y-4">
                            <div>
                                <label className="block text-xs font-bold text-slate-500 mb-1">旅程名稱</label>
                                <input
                                    type="text"
                                    required
                                    placeholder="例如：2026 東京富士山賞櫻"
                                    value={newTitle}
                                    onChange={(e) => setNewTitle(e.target.value)}
                                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-indigo-500"
                                />
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs font-bold text-slate-500 mb-1">出發日期</label>
                                    <input
                                        type="date"
                                        required
                                        value={newStartDate}
                                        onChange={(e) => setNewStartDate(e.target.value)}
                                        className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-indigo-500"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-slate-500 mb-1">回程日期</label>
                                    <input
                                        type="date"
                                        required
                                        value={newEndDate}
                                        onChange={(e) => setNewEndDate(e.target.value)}
                                        className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-indigo-500"
                                    />
                                </div>
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-slate-500 mb-1">結算基準幣別</label>
                                <select
                                    value={newCurrency}
                                    onChange={(e) => setNewCurrency(e.target.value)}
                                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-indigo-500"
                                >
                                    <option value="TWD">TWD - 新台幣 (預設)</option>
                                    <option value="JPY">JPY - 日圓</option>
                                    <option value="USD">USD - 美元</option>
                                    <option value="EUR">EUR - 歐元</option>
                                    <option value="KRW">KRW - 韓元</option>
                                    <option value="THB">THB - 泰銖</option>
                                </select>
                            </div>
                            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                                <button
                                    type="button"
                                    onClick={() => setIsCreateModalOpen(false)}
                                    className="px-4 py-2 rounded-xl text-sm font-bold text-slate-500 hover:bg-slate-100"
                                >
                                    取消
                                </button>
                                <button
                                    type="submit"
                                    className="px-5 py-2 bg-slate-900 hover:bg-indigo-600 rounded-xl text-sm font-bold text-white shadow-sm transition"
                                >
                                    建立旅程
                                </button>
                            </div>
                        </form>
                    </div>
                </div>,
                document.body
            )}

            {/* Edit Trip Modal */}
            {editingTrip && typeof document !== 'undefined' && document.body && createPortal(
                <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-[60] flex items-center justify-center p-4">
                    <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-6 shadow-2xl text-slate-900 animate-in fade-in zoom-in-95 duration-150">
                        <div className="flex items-center justify-between mb-4 border-b border-slate-100 pb-3">
                            <h3 className="font-extrabold text-base flex items-center gap-2">
                                <Edit2 className="w-4 h-4 text-indigo-600" />
                                <span>編輯旅程資訊</span>
                            </h3>
                            <button type="button" onClick={() => setEditingTrip(null)} className="text-slate-400 hover:text-slate-700">
                                <X className="w-5 h-5" />
                            </button>
                        </div>
                        <form onSubmit={handleEditSubmit} className="space-y-4">
                            <div>
                                <label className="block text-xs font-bold text-slate-500 mb-1">旅程名稱</label>
                                <input
                                    type="text"
                                    required
                                    value={editTitle}
                                    onChange={(e) => setEditTitle(e.target.value)}
                                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-indigo-500"
                                />
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs font-bold text-slate-500 mb-1">出發日期</label>
                                    <input
                                        type="date"
                                        required
                                        value={editStartDate}
                                        onChange={(e) => setEditStartDate(e.target.value)}
                                        className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-indigo-500"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-slate-500 mb-1">回程日期</label>
                                    <input
                                        type="date"
                                        required
                                        value={editEndDate}
                                        onChange={(e) => setEditEndDate(e.target.value)}
                                        className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-indigo-500"
                                    />
                                </div>
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-slate-500 mb-1">結算基準幣別</label>
                                <select
                                    value={editCurrency}
                                    onChange={(e) => setEditCurrency(e.target.value)}
                                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-indigo-500"
                                >
                                    <option value="TWD">TWD - 新台幣</option>
                                    <option value="JPY">JPY - 日圓</option>
                                    <option value="USD">USD - 美元</option>
                                    <option value="EUR">EUR - 歐元</option>
                                    <option value="KRW">KRW - 韓元</option>
                                    <option value="THB">THB - 泰銖</option>
                                </select>
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-slate-500 mb-1">旅程狀態</label>
                                <select
                                    value={editStatus}
                                    onChange={(e) => setEditStatus(e.target.value)}
                                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-indigo-500"
                                >
                                    <option value="planning">規劃中 (依行程日期自動運作)</option>
                                    <option value="ongoing">進行中 (手動指定)</option>
                                    <option value="completed">已結束 (行程結束)</option>
                                    <option value="archived">已封存 (封存收納)</option>
                                </select>
                            </div>
                            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                                <button
                                    type="button"
                                    onClick={() => setEditingTrip(null)}
                                    className="px-4 py-2 rounded-xl text-sm font-bold text-slate-500 hover:bg-slate-100"
                                >
                                    取消
                                </button>
                                <button
                                    type="submit"
                                    className="px-5 py-2 bg-slate-900 hover:bg-indigo-600 rounded-xl text-sm font-bold text-white shadow-sm transition"
                                >
                                    儲存修改
                                </button>
                            </div>
                        </form>
                    </div>
                </div>,
                document.body
            )}
        </div>
    );
}
