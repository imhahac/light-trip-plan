/**
 * ElevationProfileChart.jsx
 * Light Tours GPX 海拔剖面圖與「計畫 vs 實錄 GPX」對比元件
 */
import React, { useState, useRef } from 'react';
import {
    ResponsiveContainer,
    AreaChart,
    Area,
    XAxis,
    YAxis,
    Tooltip,
    CartesianGrid,
} from 'recharts';
import { Mountain, Upload, X, ArrowUpRight, ArrowDownRight, Clock, Route, BookmarkPlus, Compass, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { parseGpxTrack, compareGpxTracks } from '../../services/import/geoImportService';
import { findCorridorPOIs } from '../../services/places/placeSearchService';
import { useI18n } from '../../i18n';

export default function ElevationProfileChart({ plannedTrack, onClearPlanned, onSaveTour = null, onAddCorridorPoi = null }) {
    const { t } = useI18n();
    const [recordedTrack, setRecordedTrack] = useState(null);
    const [corridorPois, setCorridorPois] = useState([]);
    const [isSearchingCorridor, setIsSearchingCorridor] = useState(false);
    const fileInputRef = useRef(null);

    if (!plannedTrack || !plannedTrack.sampledPoints || plannedTrack.sampledPoints.length === 0) {
        return null;
    }

    const diff = recordedTrack ? compareGpxTracks(plannedTrack, recordedTrack) : null;

    const handleSearchCorridor = async (cat) => {
        setIsSearchingCorridor(true);
        try {
            const res = await findCorridorPOIs(plannedTrack.points || plannedTrack.sampledPoints, cat, 500);
            if (!res.ok) {
                if (res.reason === 'bbox_too_large') {
                    toast.warning(t('gpx.corridorTooLarge', '軌跡範圍過大（>150km），請載入單日路段軌跡再查詢沿途補給'));
                } else if (res.reason === 'offline') {
                    toast.info(t('gpx.corridorOffline', '目前為離線模式，無法查詢沿途補給點'));
                }
                setCorridorPois([]);
                return;
            }
            setCorridorPois(res.items || []);
            if (res.items.length === 0) {
                toast.info(t('gpx.corridorEmpty', '沿途 500 公尺內未找到相符補給點'));
            }
        } finally {
            setIsSearchingCorridor(false);
        }
    };

    const handleUploadRecorded = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
            const text = await file.text();
            const parsed = parseGpxTrack(text);
            if (!parsed.points.length) {
                toast.error('實錄 GPX 檔案中找不到軌跡點 (<trkpt>)');
                return;
            }
            setRecordedTrack(parsed);
            toast.success(`已掛載實錄 GPX：${parsed.name || file.name}`);
        } catch (err) {
            toast.error(`解析實錄 GPX 失敗：${err.message}`);
        } finally {
            e.target.value = '';
        }
    };

    const chartData = plannedTrack.sampledPoints
        .filter((p) => p.ele !== null)
        .map((p) => ({
            distKm: p.distKm,
            ele: Math.round(p.ele),
        }));

    return (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl p-3 shadow-sm space-y-2.5 text-slate-800 dark:text-slate-100">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-800 dark:text-slate-100">
                    <Mountain className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    <span>{t('gpx.elevationTitle', 'GPX 海拔剖面與軌跡分析')}</span>
                    {plannedTrack.name && (
                        <span className="text-slate-500 dark:text-slate-400 font-medium truncate max-w-[160px]">· {plannedTrack.name}</span>
                    )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                    {onSaveTour && (
                        <button
                            type="button"
                            onClick={() => onSaveTour(plannedTrack)}
                            className="px-2 py-1 rounded-md text-[11px] font-bold bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 border border-indigo-200 dark:border-indigo-800 flex items-center gap-1"
                        >
                            <BookmarkPlus className="w-3 h-3" />
                            <span>{t('gpx.saveTour', '存軌跡庫')}</span>
                        </button>
                    )}
                    <input
                        ref={fileInputRef}
                        type="file"
                        accept=".gpx"
                        className="hidden"
                        onChange={handleUploadRecorded}
                    />
                    <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="px-2 py-1 rounded-md text-[11px] font-bold bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 border border-emerald-200 dark:border-emerald-800 flex items-center gap-1"
                    >
                        <Upload className="w-3 h-3" />
                        <span>{t('gpx.compareRecorded', '掛載實錄 GPX 對比')}</span>
                    </button>
                    {onClearPlanned && (
                        <button
                            type="button"
                            onClick={onClearPlanned}
                            aria-label={t('gpx.closeChart', '關閉剖面圖')}
                            className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded"
                            title={t('gpx.closeChart', '關閉剖面圖')}
                        >
                            <X className="w-3.5 h-3.5" />
                        </button>
                    )}
                </div>
            </div>

            {/* 核心數據指標列 */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                <div className="bg-slate-50 dark:bg-slate-800/70 rounded-lg px-2.5 py-1.5 border border-slate-100 dark:border-slate-700">
                    <div className="text-slate-500 dark:text-slate-400 flex items-center gap-1"><Route className="w-3 h-3" />{t('gpx.distance', '總距離')}</div>
                    <div className="font-black text-slate-900 dark:text-white text-sm">{plannedTrack.totalDistanceKm} km</div>
                </div>
                <div className="bg-emerald-50/70 dark:bg-emerald-950/40 rounded-lg px-2.5 py-1.5 border border-emerald-100 dark:border-emerald-800/70">
                    <div className="text-emerald-700 dark:text-emerald-300 flex items-center gap-1"><ArrowUpRight className="w-3 h-3" />{t('gpx.ascent', '總爬升')}</div>
                    <div className="font-black text-emerald-900 dark:text-emerald-200 text-sm">+{plannedTrack.totalAscentM} m</div>
                </div>
                <div className="bg-amber-50/70 dark:bg-amber-950/40 rounded-lg px-2.5 py-1.5 border border-amber-100 dark:border-amber-800/70">
                    <div className="text-amber-700 dark:text-amber-300 flex items-center gap-1"><ArrowDownRight className="w-3 h-3" />{t('gpx.descent', '總下降')}</div>
                    <div className="font-black text-amber-900 dark:text-amber-200 text-sm">-{plannedTrack.totalDescentM} m</div>
                </div>
                <div className="bg-indigo-50/70 dark:bg-indigo-950/40 rounded-lg px-2.5 py-1.5 border border-indigo-100 dark:border-indigo-800/70">
                    <div className="text-indigo-700 dark:text-indigo-300 flex items-center gap-1"><Clock className="w-3 h-3" />{t('gpx.duration', '耗時 / 海拔範圍')}</div>
                    <div className="font-black text-indigo-900 dark:text-indigo-200 text-xs mt-0.5">
                        {plannedTrack.durationMin != null ? `${plannedTrack.durationMin} ${t('gpx.minUnit', '分')}` : '--'}
                        {plannedTrack.maxEleM != null ? ` (${plannedTrack.minEleM}~${plannedTrack.maxEleM}m)` : ''}
                    </div>
                </div>
            </div>

            {/* 計畫 vs 實錄差異徽章 */}
            {diff && recordedTrack && (
                <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-900 dark:bg-slate-800 text-white rounded-lg px-3 py-2 text-[11px]">
                    <div className="font-bold">
                        {t('gpx.recordedDiffLabel', '實錄對比')} ({recordedTrack.name || 'Recorded GPX'}):
                        <span className="ml-2 text-emerald-300">
                            {t('gpx.distance', '距離')} {diff.distanceDeltaKm >= 0 ? '+' : ''}{diff.distanceDeltaKm} km
                        </span>
                        <span className="ml-2 text-amber-300">
                            {t('gpx.ascent', '爬升')} {diff.ascentDeltaM >= 0 ? '+' : ''}{diff.ascentDeltaM} m
                        </span>
                        {diff.durationDeltaMin != null && (
                            <span className="ml-2 text-sky-300">
                                {t('gpx.durationShort', '耗時')} {diff.durationDeltaMin >= 0 ? '+' : ''}{diff.durationDeltaMin} {t('gpx.minUnit', '分')}
                            </span>
                        )}
                    </div>
                    <button
                        type="button"
                        onClick={() => setRecordedTrack(null)}
                        aria-label={t('gpx.clearRecorded', '移除實錄軌跡')}
                        className="text-slate-400 hover:text-white"
                    >
                        <X className="w-3.5 h-3.5" />
                    </button>
                </div>
            )}

            {/* 海拔折線面積圖 */}
            {chartData.length > 1 ? (
                <div className="h-36 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={chartData} margin={{ top: 6, right: 8, left: -16, bottom: 0 }}>
                            <defs>
                                <linearGradient id="eleFill" x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="5%" stopColor="#10b981" stopOpacity={0.45} />
                                    <stop offset="95%" stopColor="#10b981" stopOpacity={0.05} />
                                </linearGradient>
                            </defs>
                            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                            <XAxis dataKey="distKm" tick={{ fontSize: 10 }} unit="km" />
                            <YAxis tick={{ fontSize: 10 }} unit="m" domain={['auto', 'auto']} />
                            <Tooltip
                                formatter={(val) => [`${val} m`, '海拔']}
                                labelFormatter={(label) => `里程 ${label} km`}
                            />
                            <Area
                                type="monotone"
                                dataKey="ele"
                                stroke="#059669"
                                strokeWidth={2}
                                fillOpacity={1}
                                fill="url(#eleFill)"
                            />
                        </AreaChart>
                    </ResponsiveContainer>
                </div>
            ) : (
                <div className="text-[11px] text-slate-500 dark:text-slate-400 text-center py-2">
                    {t('gpx.noElevation', '此 GPX 軌跡未包含海拔 (<ele>) 數據，僅顯示距離統計。')}
                </div>
            )}

            {/* 沿途 500m 補給點走廊查詢 (Along the Way) */}
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                    <span className="font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1">
                        <Compass className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span>{t('gpx.corridorTitle', '沿途 500m 補給探索：')}</span>
                    </span>
                    <div className="flex items-center gap-1">
                        {[
                            { key: 'convenience', label: t('gpx.catConvenience', '🏪 超商') },
                            { key: 'toilets', label: t('gpx.catToilets', '🚻 廁所') },
                            { key: 'sights', label: t('gpx.catSights', '🏛️ 觀景台') },
                        ].map((c) => (
                            <button
                                key={c.key}
                                type="button"
                                disabled={isSearchingCorridor}
                                onClick={() => handleSearchCorridor(c.key)}
                                className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 hover:bg-emerald-50 dark:hover:bg-emerald-950/60 text-slate-700 dark:text-slate-200 hover:text-emerald-700 dark:hover:text-emerald-300 border border-slate-200 dark:border-slate-700 font-bold disabled:opacity-50"
                            >
                                {c.label}
                            </button>
                        ))}
                        {isSearchingCorridor && <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600 dark:text-emerald-400" />}
                    </div>
                </div>
                {corridorPois.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                        {corridorPois.map((poi) => (
                            <div key={poi.id} className="flex items-center gap-1.5 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-[11px]">
                                <span className="font-bold text-slate-800 dark:text-slate-100">{poi.name}</span>
                                <span className="text-emerald-700 dark:text-emerald-300 font-mono text-[10px]">+{poi.detourMeters}m</span>
                                {onAddCorridorPoi && (
                                    <button
                                        type="button"
                                        onClick={() => onAddCorridorPoi(poi)}
                                        className="px-1.5 py-0.5 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-bold"
                                    >
                                        {t('gpx.addPoi', '＋加入')}
                                    </button>
                                )}
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}
