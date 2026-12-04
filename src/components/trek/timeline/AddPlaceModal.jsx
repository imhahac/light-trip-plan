/**
 * AddPlaceModal.jsx
 * 新增景點搜尋 Modal（OSM Nominatim 搜尋 + 指定目標日程，純 UI 元件）
 */

import React from 'react';
import { MapPin, Calendar, Search, Loader2 } from 'lucide-react';

export default function AddPlaceModal({
    isOpen,
    onClose,
    tripDays = [],
    targetDayIndex,
    onTargetDayChange,
    searchQuery,
    onSearchQueryChange,
    isSearching,
    searchResults = [],
    onSearchSubmit,
    onSelectResult,
}) {
    if (!isOpen) return null;

    return (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl text-slate-800 animate-in fade-in zoom-in-95 duration-150">
                <div className="flex items-center justify-between mb-3">
                    <h3 className="font-bold text-base flex items-center gap-2">
                        <MapPin className="w-5 h-5 text-indigo-600" /> 加入景點
                    </h3>
                    <button onClick={onClose} className="text-slate-400 hover:text-slate-600">&times;</button>
                </div>

                {tripDays.length > 0 && (
                    <div className="flex items-center gap-2 mb-3 bg-indigo-50/60 p-2.5 rounded-xl border border-indigo-100 text-xs">
                        <Calendar className="w-4 h-4 text-indigo-600 shrink-0" />
                        <span className="font-bold text-slate-700 shrink-0">加入至日程：</span>
                        <select
                            value={targetDayIndex}
                            onChange={(e) => onTargetDayChange(Number(e.target.value))}
                            className="flex-1 bg-white border border-gray-300 rounded-lg px-2.5 py-1 text-xs font-bold text-slate-700 focus:outline-none focus:border-indigo-500"
                        >
                            {tripDays.map((d, dIdx) => (
                                <option key={d.date} value={dIdx}>
                                    Day {d.dayIndex} ({d.date})
                                </option>
                            ))}
                        </select>
                    </div>
                )}

                <form onSubmit={onSearchSubmit} className="flex gap-2 mb-4">
                    <input
                        type="text"
                        placeholder="輸入景點、餐廳或地名 (例如: 東京鐵塔, 淺草寺)"
                        value={searchQuery}
                        onChange={(e) => onSearchQueryChange(e.target.value)}
                        className="flex-1 border border-gray-300 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-indigo-500"
                        autoFocus
                    />
                    <button
                        type="submit"
                        disabled={isSearching}
                        className="px-4 py-2 bg-indigo-600 text-white rounded-xl text-sm font-bold hover:bg-indigo-500 transition flex items-center gap-1"
                    >
                        {isSearching ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                        <span>搜尋</span>
                    </button>
                </form>

                <div className="max-h-72 overflow-y-auto space-y-2">
                    {searchResults.length === 0 && !isSearching && (
                        <p className="text-xs text-slate-400 text-center py-6">請輸入關鍵字搜尋 OpenStreetMap 開放圖資</p>
                    )}
                    {searchResults.map((res) => (
                        <div
                            key={res.id}
                            onClick={() => onSelectResult(res)}
                            className="p-3 rounded-xl border border-gray-200 hover:border-indigo-500 hover:bg-indigo-50/30 cursor-pointer transition flex items-center justify-between gap-3"
                        >
                            <div className="truncate">
                                <div className="font-bold text-sm text-slate-800">{res.name}</div>
                                <div className="text-xs text-slate-400 truncate">{res.address}</div>
                            </div>
                            <button className="px-3 py-1 bg-indigo-600 text-white text-xs font-bold rounded-lg shrink-0">
                                加入
                            </button>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
}
