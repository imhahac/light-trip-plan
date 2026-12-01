/**
 * CollectionsDrawer.jsx
 * T1-3：跨旅程口袋景點庫 (Collections)
 * - 獨立於單一旅程之外收藏餐廳、咖啡廳、景點，支援自訂清單、狀態 (想去/已去)、1–5★ 評分
 * - 支援一鍵「➕ 加入目前旅程 Day N」與獨立 `_global` 雲端頻道雙向同步
 */

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
    X, Plus, Search, Star, MapPin, Trash2, CheckCircle2, Circle,
    CloudUpload, CloudDownload, Loader2, Bookmark, ArrowRightCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { collectionRepo, placeItemRepo } from '../../services/db';
import { pushGlobalDataToCloud, pullGlobalDataFromCloud } from '../../services/api/globalSyncService';
import { getStoredApiSyncConfig } from '../../services/api/ingestApiService';
import { useTrek } from '../../contexts/TrekContext';

export default function CollectionsDrawer({ isOpen, onClose }) {
    const { activeTrip, dayPlans = [], refreshTrips } = useTrek();
    const [items, setItems] = useState([]);
    const [search, setSearch] = useState('');
    const [selectedList, setSelectedList] = useState('ALL');
    const [statusFilter, setStatusFilter] = useState('all'); // all | want | visited
    const [showAddForm, setShowAddForm] = useState(false);
    const [isSyncingGlobal, setIsSyncingGlobal] = useState(false);
    const [targetDayId, setTargetDayId] = useState('');

    const [draft, setDraft] = useState({
        name: '',
        listName: '日本口袋名單',
        category: 'restaurant',
        address: '',
        lat: '',
        lng: '',
        rating: 5,
        notes: '',
    });

    const loadItems = useCallback(async () => {
        try {
            const list = await collectionRepo.getAll();
            setItems((list || []).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)));
        } catch {
            setItems([]);
        }
    }, []);

    useEffect(() => {
        if (isOpen) {
            loadItems();
            if (dayPlans.length > 0 && !targetDayId) {
                setTargetDayId(dayPlans[0].id);
            }
        }
    }, [isOpen, loadItems, dayPlans, targetDayId]);

    useEffect(() => {
        if (!isOpen) return undefined;
        const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [isOpen, onClose]);

    const listNames = useMemo(() => {
        const set = new Set(items.map((i) => i.listName || '預設清單'));
        return Array.from(set).sort();
    }, [items]);

    const filtered = useMemo(() => {
        const q = search.trim().toLowerCase();
        return items.filter((it) => {
            if (selectedList !== 'ALL' && (it.listName || '預設清單') !== selectedList) return false;
            if (statusFilter !== 'all' && (it.status || 'want') !== statusFilter) return false;
            if (!q) return true;
            return (
                String(it.name || '').toLowerCase().includes(q) ||
                String(it.address || '').toLowerCase().includes(q) ||
                String(it.notes || '').toLowerCase().includes(q) ||
                String(it.listName || '').toLowerCase().includes(q)
            );
        });
    }, [items, search, selectedList, statusFilter]);

    const handleAdd = async (e) => {
        e.preventDefault();
        if (!draft.name.trim()) {
            toast.error('請輸入景點或餐廳名稱');
            return;
        }
        // 自動從貼上的 Google Maps 網址解析 @lat,lng
        let latNum = draft.lat !== '' ? Number(draft.lat) : null;
        let lngNum = draft.lng !== '' ? Number(draft.lng) : null;
        const coordMatch = String(draft.address || '').match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
        if ((!Number.isFinite(latNum) || !Number.isFinite(lngNum)) && coordMatch) {
            latNum = Number(coordMatch[1]);
            lngNum = Number(coordMatch[2]);
        }

        await collectionRepo.save({
            name: draft.name.trim(),
            listName: draft.listName.trim() || '預設清單',
            category: draft.category || 'attraction',
            status: 'want',
            rating: Number(draft.rating) || 0,
            address: draft.address.trim(),
            notes: draft.notes.trim(),
            ...(Number.isFinite(latNum) ? { lat: latNum } : {}),
            ...(Number.isFinite(lngNum) ? { lng: lngNum } : {}),
        });
        toast.success(`已收藏「${draft.name.trim()}」`);
        setDraft({ name: '', listName: draft.listName, category: 'restaurant', address: '', lat: '', lng: '', rating: 5, notes: '' });
        setShowAddForm(false);
        await loadItems();
    };

    const handleToggleStatus = async (item) => {
        const nextStatus = item.status === 'visited' ? 'want' : 'visited';
        await collectionRepo.save({ ...item, status: nextStatus });
        await loadItems();
    };

    const handleDelete = async (item) => {
        await collectionRepo.delete(item.id);
        toast.success(`已移除「${item.name}」`);
        await loadItems();
    };

    const handleAddToActiveTrip = async (item) => {
        if (!activeTrip || dayPlans.length === 0) {
            toast.error('目前尚無可加入的旅程日程');
            return;
        }
        const day = dayPlans.find((d) => d.id === targetDayId) || dayPlans[0];
        const existing = await placeItemRepo.getByDayPlan(day.id).catch(() => []);
        await placeItemRepo.save({
            id: `place_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            tripId: activeTrip.id,
            dayPlanId: day.id,
            name: item.name,
            address: item.address || '',
            lat: Number.isFinite(Number(item.lat)) ? Number(item.lat) : undefined,
            lng: Number.isFinite(Number(item.lng)) ? Number(item.lng) : undefined,
            category: item.category || 'attraction',
            rating: item.rating || 0,
            notes: item.notes || '',
            orderIndex: existing.length,
            isLocked: false,
        });
        await refreshTrips?.(activeTrip.id);
        toast.success(`已將「${item.name}」加入 Day ${day.dayIndex + 1}`);
    };

    const handleSyncGlobal = async (direction) => {
        const cfg = getStoredApiSyncConfig();
        if (!cfg?.endpointUrl || !cfg?.apiToken) {
            toast.error('請先於「匯入匯出 → API 寫入接口」設定雲端同步金鑰');
            return;
        }
        setIsSyncingGlobal(true);
        try {
            if (direction === 'push') {
                const res = await pushGlobalDataToCloud('merge');
                toast.success(`已同步口袋景點庫至雲端 _global (v${res.revision || 1})`);
            } else {
                const res = await pullGlobalDataFromCloud();
                await loadItems();
                toast.success(`已從 _global 拉取 ${res.counts.collections} 筆口袋景點`);
            }
        } catch (err) {
            toast.error(`_global 同步失敗：${err.message}`);
        } finally {
            setIsSyncingGlobal(false);
        }
    };

    if (!isOpen || typeof document === 'undefined' || !document.body) return null;

    return createPortal(
        <div
            className="fixed inset-0 z-[85] bg-black/50 backdrop-blur-xs flex justify-end"
            onClick={onClose}
        >
            <div
                className="w-full max-w-lg bg-white h-full shadow-2xl flex flex-col overflow-hidden animate-in slide-in-from-right duration-150"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
                <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                        <Bookmark className="w-5 h-5 text-amber-400" />
                        <div>
                            <h2 className="text-base font-extrabold leading-tight">📌 Collections 口袋景點庫</h2>
                            <p className="text-[11px] text-slate-400">跨旅程收藏餐廳／景點 · 獨立同步至 `_global` 頻道</p>
                        </div>
                    </div>
                    <button type="button" onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-300">
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {/* Toolbar */}
                <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 space-y-2.5">
                    <div className="flex items-center gap-2">
                        <div className="relative flex-1">
                            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                            <input
                                type="text"
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                                placeholder="搜尋收藏名稱、地址或備註..."
                                className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                        </div>
                        <button
                            type="button"
                            onClick={() => setShowAddForm((v) => !v)}
                            className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1 shrink-0"
                        >
                            <Plus className="w-3.5 h-3.5" />
                            <span>新增收藏</span>
                        </button>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1">
                            <button
                                type="button"
                                onClick={() => setSelectedList('ALL')}
                                className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                                    selectedList === 'ALL' ? 'bg-slate-800 text-white' : 'bg-white border border-slate-200 text-slate-600'
                                }`}
                            >
                                全部 ({items.length})
                            </button>
                            {listNames.map((ln) => (
                                <button
                                    key={ln}
                                    type="button"
                                    onClick={() => setSelectedList(ln)}
                                    className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                                        selectedList === ln ? 'bg-indigo-600 text-white' : 'bg-white border border-slate-200 text-slate-600'
                                    }`}
                                >
                                    {ln}
                                </button>
                            ))}
                        </div>
                        <div className="flex items-center gap-1">
                            {[
                                { id: 'all', label: '全部' },
                                { id: 'want', label: '想去' },
                                { id: 'visited', label: '已去' },
                            ].map((st) => (
                                <button
                                    key={st.id}
                                    type="button"
                                    onClick={() => setStatusFilter(st.id)}
                                    className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                                        statusFilter === st.id ? 'bg-emerald-600 text-white' : 'bg-white border border-slate-200 text-slate-600'
                                    }`}
                                >
                                    {st.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    {/* 加入目標日程選擇 + _global 同步 */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200/80 text-[11px]">
                        {activeTrip && dayPlans.length > 0 ? (
                            <label className="flex items-center gap-1.5 text-slate-600 font-semibold">
                                <span>加入目標：</span>
                                <select
                                    value={targetDayId || dayPlans[0]?.id || ''}
                                    onChange={(e) => setTargetDayId(e.target.value)}
                                    className="px-2 py-1 rounded border border-slate-300 bg-white text-xs font-bold text-slate-800"
                                >
                                    {dayPlans.map((d) => (
                                        <option key={d.id} value={d.id}>
                                            Day {d.dayIndex + 1} {d.date ? `(${d.date.slice(5)})` : ''}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        ) : (
                            <span className="text-slate-400">尚未選擇作用中旅程</span>
                        )}
                        <div className="flex items-center gap-1">
                            <button
                                type="button"
                                disabled={isSyncingGlobal}
                                onClick={() => handleSyncGlobal('pull')}
                                title="從雲端 _global 拉取口袋名單"
                                className="px-2 py-1 rounded bg-white hover:bg-indigo-50 border border-slate-200 text-indigo-700 font-bold flex items-center gap-1 disabled:opacity-50"
                            >
                                {isSyncingGlobal ? <Loader2 className="w-3 h-3 animate-spin" /> : <CloudDownload className="w-3 h-3" />}
                                <span>拉取</span>
                            </button>
                            <button
                                type="button"
                                disabled={isSyncingGlobal}
                                onClick={() => handleSyncGlobal('push')}
                                title="將口袋名單推送至雲端 _global"
                                className="px-2 py-1 rounded bg-white hover:bg-emerald-50 border border-slate-200 text-emerald-700 font-bold flex items-center gap-1 disabled:opacity-50"
                            >
                                {isSyncingGlobal ? <Loader2 className="w-3 h-3 animate-spin" /> : <CloudUpload className="w-3 h-3" />}
                                <span>推送 `_global`</span>
                            </button>
                        </div>
                    </div>
                </div>

                {/* Add Form */}
                {showAddForm && (
                    <form onSubmit={handleAdd} className="p-4 bg-indigo-50/60 border-b border-indigo-200 space-y-2 text-xs">
                        <div className="grid grid-cols-2 gap-2">
                            <input
                                type="text"
                                required
                                placeholder="景點 / 餐廳名稱 *"
                                value={draft.name}
                                onChange={(e) => setDraft((p) => ({ ...p, name: e.target.value }))}
                                className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
                            />
                            <input
                                type="text"
                                placeholder="清單名稱（如 東京必吃）"
                                value={draft.listName}
                                onChange={(e) => setDraft((p) => ({ ...p, listName: e.target.value }))}
                                className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
                            />
                        </div>
                        <input
                            type="text"
                            placeholder="地址或直接貼上含 @lat,lng 的 Google Maps 連結"
                            value={draft.address}
                            onChange={(e) => setDraft((p) => ({ ...p, address: e.target.value }))}
                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
                        />
                        <div className="grid grid-cols-3 gap-2">
                            <input
                                type="text"
                                placeholder="備註 / 必點菜色"
                                value={draft.notes}
                                onChange={(e) => setDraft((p) => ({ ...p, notes: e.target.value }))}
                                className="col-span-2 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
                            />
                            <select
                                value={draft.rating}
                                onChange={(e) => setDraft((p) => ({ ...p, rating: Number(e.target.value) }))}
                                className="px-2 py-1.5 rounded-lg border border-slate-300 bg-white font-bold"
                            >
                                {[5, 4, 3, 2, 1].map((n) => (
                                    <option key={n} value={n}>{'★'.repeat(n)} ({n})</option>
                                ))}
                            </select>
                        </div>
                        <div className="flex justify-end gap-2">
                            <button type="button" onClick={() => setShowAddForm(false)} className="px-3 py-1 rounded-lg bg-white border border-slate-300 text-slate-600 font-bold">
                                取消
                            </button>
                            <button type="submit" className="px-3 py-1 rounded-lg bg-indigo-600 text-white font-bold">
                                儲存收藏
                            </button>
                        </div>
                    </form>
                )}

                {/* List */}
                <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
                    {filtered.length === 0 ? (
                        <div className="text-center py-12 text-slate-400 space-y-2">
                            <Bookmark className="w-8 h-8 mx-auto opacity-40" />
                            <p className="text-sm font-bold text-slate-500">尚無符合條件的口袋景點</p>
                            <p className="text-xs">可點上方「新增收藏」，或在地圖探索周邊 POI 時一鍵「📌 存入口袋景點庫」。</p>
                        </div>
                    ) : (
                        filtered.map((item) => (
                            <div
                                key={item.id}
                                className="p-3 rounded-xl border border-slate-200 bg-white hover:border-indigo-300 transition shadow-2xs space-y-2"
                            >
                                <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                        <div className="flex items-center gap-1.5 flex-wrap">
                                            <button
                                                type="button"
                                                onClick={() => handleToggleStatus(item)}
                                                title={item.status === 'visited' ? '標記為想去' : '標記為已去'}
                                                className="text-emerald-600 hover:scale-110 transition"
                                            >
                                                {item.status === 'visited'
                                                    ? <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                                                    : <Circle className="w-4 h-4 text-slate-300" />}
                                            </button>
                                            <span className={`font-extrabold text-sm ${item.status === 'visited' ? 'line-through text-slate-400' : 'text-slate-900'}`}>
                                                {item.name}
                                            </span>
                                            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-bold">
                                                {item.listName || '預設清單'}
                                            </span>
                                            {item.rating > 0 && (
                                                <span className="inline-flex items-center text-[10px] font-bold text-amber-500">
                                                    <Star className="w-3 h-3 fill-amber-400 mr-0.5" />
                                                    {item.rating}
                                                </span>
                                            )}
                                        </div>
                                        {item.address && (
                                            <div className="text-[11px] text-slate-500 mt-1 flex items-center gap-1 truncate">
                                                <MapPin className="w-3 h-3 shrink-0 text-slate-400" />
                                                <span className="truncate">{item.address}</span>
                                            </div>
                                        )}
                                        {item.notes && (
                                            <p className="text-[11px] text-slate-600 mt-1 bg-slate-50 px-2 py-1 rounded">{item.notes}</p>
                                        )}
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => handleDelete(item)}
                                        title="刪除收藏"
                                        className="p-1 text-slate-400 hover:text-rose-600 rounded shrink-0"
                                    >
                                        <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                </div>
                                {activeTrip && dayPlans.length > 0 && (
                                    <div className="flex justify-end pt-1 border-t border-slate-100">
                                        <button
                                            type="button"
                                            onClick={() => handleAddToActiveTrip(item)}
                                            className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] font-bold flex items-center gap-1 transition"
                                        >
                                            <ArrowRightCircle className="w-3.5 h-3.5" />
                                            <span>加入目前旅程</span>
                                        </button>
                                    </div>
                                )}
                            </div>
                        ))
                    )}
                </div>
            </div>
        </div>,
        document.body
    );
}
