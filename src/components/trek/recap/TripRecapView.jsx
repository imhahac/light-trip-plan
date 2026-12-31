/**
 * TripRecapView.jsx
 * ⭐4 公開互動式旅途回顧頁（?recap=<token>）：
 * - 免登入唯讀檢視經後端嚴格清洗的旅程里程碑、景點足跡與動態續簽照片牆
 * - 支援一鍵下載 9:16 限動分享海報 PNG
 */

import React, { useEffect, useState } from 'react';
import { Sparkles, MapPin, Calendar, Camera, Plane, Download, ArrowLeft, Loader2, AlertCircle } from 'lucide-react';
import { toast } from 'sonner';
import { resolveTeamApiBaseUrl } from '../../../services/auth/teamAuthService';
import { downloadRecapStoryPoster } from '../../../services/export/recapPosterService';

export default function TripRecapView({ token, onExit }) {
    const [recap, setRecap] = useState(null);
    const [error, setError] = useState('');
    const [isLoading, setIsLoading] = useState(true);
    const [isExporting, setIsExporting] = useState(false);
    const [isReelPlaying, setIsReelPlaying] = useState(false);
    const [reelIndex, setReelIndex] = useState(0);
    const [reelSpeed, setReelSpeed] = useState(1);

    const reelPlaces = Array.isArray(recap?.places) ? recap.places : [];
    useEffect(() => {
        if (!isReelPlaying || reelPlaces.length === 0) return undefined;
        const ms = reelSpeed === 2 ? 1200 : 2400;
        const timer = setInterval(() => {
            setReelIndex((prev) => {
                if (prev + 1 >= reelPlaces.length) {
                    setIsReelPlaying(false);
                    return prev;
                }
                return prev + 1;
            });
        }, ms);
        return () => clearInterval(timer);
    }, [isReelPlaying, reelPlaces.length, reelSpeed]);

    useEffect(() => {
        if (!token) return undefined;
        let cancelled = false;
        setIsLoading(true);
        setError('');
        const base = resolveTeamApiBaseUrl();
        if (!base) {
            setError('尚未設定雲端端點，無法讀取公開回顧頁');
            setIsLoading(false);
            return undefined;
        }
        fetch(`${base.replace(/\/+$/, '')}/api/v1/recap/${encodeURIComponent(token)}`)
            .then(async (res) => {
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
                if (!cancelled) setRecap(data.recap || null);
            })
            .catch((err) => {
                if (!cancelled) setError(err?.message || '讀取旅途回顧失敗');
            })
            .finally(() => {
                if (!cancelled) setIsLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [token]);

    const handleDownloadPoster = async () => {
        if (!recap) return;
        setIsExporting(true);
        try {
            await downloadRecapStoryPoster({
                title: recap.title,
                dateRange: recap.startDate && recap.endDate ? `${recap.startDate} ~ ${recap.endDate}` : recap.startDate,
                stats: recap.stats || {},
                highlights: (recap.places || []).slice(0, 5).map((p) => p.name),
                coverPhotoUrl: recap.galleryPhotos?.[0]?.url || '',
            });
            toast.success('🎨 已匯出 9:16 限動分享海報 PNG！');
        } catch (err) {
            toast.error(err?.message || '匯出海報失敗');
        } finally {
            setIsExporting(false);
        }
    };

    if (isLoading) {
        return (
            <div className="min-h-screen bg-slate-950 text-white flex flex-col items-center justify-center gap-3 p-6">
                <Loader2 className="w-8 h-8 animate-spin text-indigo-400" />
                <p className="text-sm text-slate-300">正在載入互動式旅途回顧...</p>
            </div>
        );
    }

    if (error || !recap) {
        return (
            <div className="min-h-screen bg-slate-950 text-white flex flex-col items-center justify-center gap-4 p-6 text-center">
                <AlertCircle className="w-10 h-10 text-rose-400" />
                <h2 className="text-lg font-black">{error || '無法載入旅途回顧'}</h2>
                <button
                    type="button"
                    onClick={onExit}
                    className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-bold inline-flex items-center gap-1.5"
                >
                    <ArrowLeft className="w-4 h-4" /> 返回 Light Trip Plan
                </button>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-gradient-to-b from-slate-950 via-indigo-950/90 to-slate-950 text-slate-100 pb-16">
            {/* Hero Banner */}
            <header className="max-w-4xl mx-auto px-4 pt-6 pb-8 space-y-5">
                <div className="flex items-center justify-between gap-2">
                    <button
                        type="button"
                        onClick={onExit}
                        className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold inline-flex items-center gap-1.5 transition"
                    >
                        <ArrowLeft className="w-3.5 h-3.5" /> 返回主頁
                    </button>
                    <button
                        type="button"
                        disabled={isExporting}
                        onClick={handleDownloadPoster}
                        className="px-3.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-extrabold inline-flex items-center gap-1.5 transition"
                    >
                        <Download className="w-3.5 h-3.5" /> {isExporting ? '匯出中...' : '下載 9:16 限動海報'}
                    </button>
                </div>

                <div className="space-y-2">
                    <div className="inline-flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider px-2.5 py-1 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-400/30">
                        <Sparkles className="w-3.5 h-3.5" /> Travel Recap
                    </div>
                    <h1 className="text-3xl sm:text-5xl font-black text-white tracking-tight">{recap.title}</h1>
                    {(recap.startDate || recap.endDate) && (
                        <p className="text-sm text-slate-300 flex items-center gap-1.5">
                            <Calendar className="w-4 h-4 text-indigo-400" />
                            <span>{recap.startDate}{recap.endDate ? ` ~ ${recap.endDate}` : ''}</span>
                        </p>
                    )}
                </div>

                {/* 統計里程碑 */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {[
                        { icon: Calendar, label: '旅程天數', val: recap.stats?.daysCount || 0 },
                        { icon: MapPin, label: '造訪景點', val: recap.stats?.placesCount || 0 },
                        { icon: Camera, label: '精選照片', val: recap.stats?.photosCount || 0 },
                        { icon: Plane, label: '飛行航段', val: recap.stats?.flightsCount || 0 },
                    ].map(({ icon: Icon, label, val }) => (
                        <div key={label} className="p-3.5 rounded-2xl bg-white/5 border border-white/10">
                            <Icon className="w-4 h-4 text-emerald-400 mb-1.5" />
                            <div className="text-2xl font-black text-white font-mono">{val}</div>
                            <div className="text-[11px] text-slate-400">{label}</div>
                        </div>
                    ))}
                </div>

                {/* 航線摘要 */}
                {recap.showFlightMap && recap.flightRoutes?.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                        {recap.flightRoutes.map((r, i) => (
                            <span key={i} className="px-3 py-1 rounded-full bg-sky-500/15 border border-sky-400/30 text-sky-200 text-xs font-mono font-bold">
                                ✈️ {r.from} ➔ {r.to}
                            </span>
                        ))}
                    </div>
                )}
            </header>

            <main className="max-w-4xl mx-auto px-4 space-y-8">
                {/* 精選照片牆 */}
                {recap.galleryPhotos?.length > 0 && (
                    <section className="space-y-3">
                        <h2 className="text-sm font-extrabold uppercase tracking-wider text-indigo-300">精選旅途影像</h2>
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                            {recap.galleryPhotos.map((ph) => (
                                <div key={ph.id} className="aspect-[4/3] rounded-2xl overflow-hidden bg-slate-900 border border-white/10">
                                    <img src={ph.url} alt="" className="w-full h-full object-cover" loading="lazy" />
                                </div>
                            ))}
                        </div>
                    </section>
                )}

                {/* 公開遊記 */}
                {recap.journals?.length > 0 && (
                    <section className="space-y-3">
                        <h2 className="text-sm font-extrabold uppercase tracking-wider text-indigo-300">旅途遊記</h2>
                        <div className="space-y-4">
                            {recap.journals.map((j) => (
                                <article key={j.id} className="p-5 rounded-2xl bg-white/5 border border-white/10 space-y-2.5">
                                    <div className="flex items-center justify-between gap-2">
                                        <h3 className="text-base font-black text-white">{j.title || j.date}</h3>
                                        <span className="text-xs font-mono text-slate-400">{j.date}</span>
                                    </div>
                                    {j.bodyMarkdown && (
                                        <p className="text-sm text-slate-200 whitespace-pre-wrap leading-relaxed">{j.bodyMarkdown}</p>
                                    )}
                                </article>
                            ))}
                        </div>
                    </section>
                )}

                {/* 公開景點足跡 */}
                {recap.showPlaceTimeline && recap.places?.length > 0 && (
                    <section className="space-y-3">
                        <h2 className="text-sm font-extrabold uppercase tracking-wider text-indigo-300">行程足跡</h2>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            {recap.places.map((p, idx) => (
                                <div key={p.id || idx} className="p-3 rounded-xl bg-white/5 border border-white/10 flex items-start gap-2.5">
                                    <span className="px-2 py-0.5 rounded-lg bg-indigo-500/20 text-indigo-300 font-mono text-[11px] font-bold shrink-0">
                                        D{p.dayIndex + 1}
                                    </span>
                                    <div className="min-w-0">
                                        <div className="text-sm font-bold text-white truncate">{p.name}</div>
                                        {p.notes && <div className="text-xs text-slate-400 truncate mt-0.5">{p.notes}</div>}
                                    </div>
                                </div>
                            ))}
                        </div>
                        {reelPlaces.length > 0 && (
                            <div className="mb-4 rounded-xl border border-indigo-500/40 bg-indigo-950/50 p-3 flex flex-wrap items-center justify-between gap-2">
                                <div className="min-w-0">
                                    <div className="text-[11px] font-bold text-indigo-300">
                                        🎬 {isReelPlaying ? '動態足跡播放中' : '旅程飛躍回顧'} ({Math.min(reelIndex + 1, reelPlaces.length)} / {reelPlaces.length})
                                    </div>
                                    <div className="text-sm font-black text-white truncate">
                                        D{(reelPlaces[reelIndex]?.dayIndex ?? 0) + 1} · {reelPlaces[reelIndex]?.name}
                                    </div>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                    <button
                                        type="button"
                                        onClick={() => setReelSpeed((s) => (s === 1 ? 2 : 1))}
                                        className="px-2 py-1 rounded-lg bg-slate-800 text-slate-200 text-[11px] font-mono font-bold"
                                    >
                                        {reelSpeed}x
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            if (!isReelPlaying && reelIndex >= reelPlaces.length - 1) setReelIndex(0);
                                            setIsReelPlaying((p) => !p);
                                        }}
                                        className="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold"
                                    >
                                        {isReelPlaying ? '暫停' : '播放'}
                                    </button>
                                </div>
                            </div>
                        )}
                    </section>
                )}
            </main>
        </div>
    );
}
