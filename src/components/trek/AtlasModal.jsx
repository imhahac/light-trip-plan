/**
 * AtlasModal.jsx
 * T3-1：🗺️ Atlas 世界足跡地圖與跨旅程統計儀表板
 * - 彙算總飛行里程（公里／繞地球圈數）、造訪國家與機場、總出國天數、最常搭航空
 * - 支援手動新增已造訪國家或願望清單 (Bucket List)，獨立同步至 `_global`
 */

import React, { useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { X, Globe, Plane, CalendarDays, Award, Plus, Trash2, CloudUpload, CloudDownload, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import {
    computeAtlasStats,
    countryCodeToFlag,
    getCountryDisplayName,
    COUNTRY_LABELS,
} from '../../services/atlas/atlasStatsService';
import { atlasBucketRepo } from '../../services/db';
import { pushGlobalDataToCloud, pullGlobalDataFromCloud } from '../../services/api/globalSyncService';
import { useTrek } from '../../contexts/TrekContext';
import { useTicketDataContext, useHotelDataContext } from '../../contexts/DataContext';

export default function AtlasModal({ isOpen, onClose }) {
    const { trips = [] } = useTrek();
    const { tickets = [] } = useTicketDataContext();
    const { rawHotels = [] } = useHotelDataContext();

    const [stats, setStats] = useState(null);
    const [selectedCC, setSelectedCC] = useState('IS');
    const [selectedStatus, setSelectedStatus] = useState('bucket');
    const [isSyncing, setIsSyncing] = useState(false);

    const refreshStats = useCallback(async () => {
        const manualBucket = await atlasBucketRepo.getAll().catch(() => []);
        const computed = await computeAtlasStats({ trips, tickets, hotels: rawHotels, manualBucket });
        setStats(computed);
    }, [trips, tickets, rawHotels]);

    useEffect(() => {
        if (isOpen) refreshStats();
    }, [isOpen, refreshStats]);

    const handleAddCountry = async (e) => {
        e.preventDefault();
        await atlasBucketRepo.save({ countryCode: selectedCC, name: getCountryDisplayName(selectedCC), status: selectedStatus });
        toast.success(`已將 ${countryCodeToFlag(selectedCC)} ${getCountryDisplayName(selectedCC)} 加入${selectedStatus === 'visited' ? '已造訪' : '願望清單'}`);
        await refreshStats();
    };

    const handleRemoveCountry = async (cc) => {
        await atlasBucketRepo.delete(cc);
        await refreshStats();
    };

    const handleSyncGlobal = async (dir) => {
        setIsSyncing(true);
        try {
            if (dir === 'push') {
                await pushGlobalDataToCloud('merge');
                toast.success('已同步世界足跡至雲端 _global');
            } else {
                const res = await pullGlobalDataFromCloud();
                await refreshStats();
                toast.success(`已從 _global 拉取 ${res.counts.atlasBucket} 筆足跡紀錄`);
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
                className="w-full max-w-2xl max-h-[88vh] bg-white rounded-2xl shadow-2xl flex flex-col overflow-hidden"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
                <div className="px-5 py-4 bg-gradient-to-r from-slate-900 to-sky-950 text-white flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                        <Globe className="w-5 h-5 text-sky-400" />
                        <div>
                            <h2 className="text-base font-extrabold">🗺️ Atlas 世界足跡與跨旅程統計</h2>
                            <p className="text-[11px] text-slate-300">自動從 7,917 離線機場庫計算飛行里程與造訪國家</p>
                        </div>
                    </div>
                    <button type="button" onClick={onClose} className="p-1.5 rounded-lg hover:bg-white/10">
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {/* Body */}
                <div className="flex-1 overflow-y-auto p-5 space-y-5">
                    {!stats ? (
                        <div className="py-12 text-center text-xs text-slate-400">正在彙算跨旅程足跡統計...</div>
                    ) : (
                        <>
                            {/* KPI Grid */}
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                                <div className="p-3 rounded-xl bg-sky-50 border border-sky-200">
                                    <div className="text-[11px] text-sky-700 font-bold flex items-center gap-1"><Plane className="w-3.5 h-3.5" /> 總飛行里程</div>
                                    <div className="text-lg font-black text-sky-950 mt-1">{stats.totalFlightKm.toLocaleString()} km</div>
                                    <div className="text-[10px] text-sky-600">約繞地球 {stats.earthLaps} 圈 · {stats.totalSegments} 航段</div>
                                </div>
                                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                                    <div className="text-[11px] text-emerald-700 font-bold flex items-center gap-1"><Globe className="w-3.5 h-3.5" /> 造訪國家</div>
                                    <div className="text-lg font-black text-emerald-950 mt-1">{stats.visitedCountries.length} 國</div>
                                    <div className="text-[10px] text-emerald-600">{stats.visitedAirports.length} 座機場足跡</div>
                                </div>
                                <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200">
                                    <div className="text-[11px] text-indigo-700 font-bold flex items-center gap-1"><CalendarDays className="w-3.5 h-3.5" /> 累積旅程</div>
                                    <div className="text-lg font-black text-indigo-950 mt-1">{stats.totalTripDays} 天</div>
                                    <div className="text-[10px] text-indigo-600">共 {stats.totalTrips} 趟旅程</div>
                                </div>
                                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200">
                                    <div className="text-[11px] text-amber-700 font-bold flex items-center gap-1"><Award className="w-3.5 h-3.5" /> 最常搭航空</div>
                                    <div className="text-sm font-black text-amber-950 mt-1 truncate">{stats.topAirline}</div>
                                    <div className="text-[10px] text-amber-700">機酒累計 NT$ {stats.totalSpendTWD.toLocaleString()}</div>
                                </div>
                            </div>

                            {/* Add Country / Sync Bar */}
                            <form onSubmit={handleAddCountry} className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                                <div className="flex flex-wrap items-center gap-2">
                                    <select
                                        value={selectedCC}
                                        onChange={(e) => setSelectedCC(e.target.value)}
                                        className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold"
                                    >
                                        {Object.entries(COUNTRY_LABELS).map(([cc, name]) => (
                                            <option key={cc} value={cc}>{countryCodeToFlag(cc)} {name} ({cc})</option>
                                        ))}
                                    </select>
                                    <select
                                        value={selectedStatus}
                                        onChange={(e) => setSelectedStatus(e.target.value)}
                                        className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold"
                                    >
                                        <option value="bucket">⭐ 願望清單</option>
                                        <option value="visited">✅ 已造訪</option>
                                    </select>
                                    <button type="submit" className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white font-bold flex items-center gap-1">
                                        <Plus className="w-3.5 h-3.5" />
                                        <span>加入</span>
                                    </button>
                                </div>
                                <div className="flex items-center gap-1">
                                    <button type="button" disabled={isSyncing} onClick={() => handleSyncGlobal('pull')} className="px-2 py-1 rounded bg-white border border-slate-200 text-indigo-700 font-bold flex items-center gap-1">
                                        {isSyncing ? <Loader2 className="w-3 h-3 animate-spin" /> : <CloudDownload className="w-3 h-3" />}
                                        <span>拉取</span>
                                    </button>
                                    <button type="button" disabled={isSyncing} onClick={() => handleSyncGlobal('push')} className="px-2 py-1 rounded bg-white border border-slate-200 text-emerald-700 font-bold flex items-center gap-1">
                                        <CloudUpload className="w-3 h-3" />
                                        <span>推送 `_global`</span>
                                    </button>
                                </div>
                            </form>

                            {/* Visited Countries */}
                            <div className="space-y-2">
                                <h3 className="text-xs font-extrabold text-emerald-800">✅ 已造訪國家 ({stats.visitedCountries.length})</h3>
                                <div className="flex flex-wrap gap-1.5">
                                    {stats.visitedCountries.length === 0 ? (
                                        <span className="text-xs text-slate-400">尚無紀錄，可匯入機票或從上方手動標記。</span>
                                    ) : (
                                        stats.visitedCountries.map((cc) => (
                                            <span key={cc} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-900">
                                                <span>{countryCodeToFlag(cc)} {getCountryDisplayName(cc)}</span>
                                                <button type="button" onClick={() => handleRemoveCountry(cc)} className="text-emerald-500 hover:text-rose-600" title="移除手動標記">
                                                    <Trash2 className="w-3 h-3" />
                                                </button>
                                            </span>
                                        ))
                                    )}
                                </div>
                            </div>

                            {/* Bucket List */}
                            <div className="space-y-2">
                                <h3 className="text-xs font-extrabold text-amber-800">⭐ 夢想願望清單 ({stats.bucketCountries.length})</h3>
                                <div className="flex flex-wrap gap-1.5">
                                    {stats.bucketCountries.length === 0 ? (
                                        <span className="text-xs text-slate-400">尚無願望清單國家，從上方挑選下一個目的地！</span>
                                    ) : (
                                        stats.bucketCountries.map((cc) => (
                                            <span key={cc} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-xs font-bold text-amber-900">
                                                <span>{countryCodeToFlag(cc)} {getCountryDisplayName(cc)}</span>
                                                <button type="button" onClick={() => handleRemoveCountry(cc)} className="text-amber-500 hover:text-rose-600" title="移除">
                                                    <Trash2 className="w-3 h-3" />
                                                </button>
                                            </span>
                                        ))
                                    )}
                                </div>
                            </div>
                        </>
                    )}
                </div>
            </div>
        </div>,
        document.body
    );
}
