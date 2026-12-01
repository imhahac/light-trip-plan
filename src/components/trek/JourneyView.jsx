/**
 * JourneyView.jsx
 * T3-2：📔 Journey 旅途日誌與照片牆
 * - 按日期撰寫每日遊記、選擇心情、附加多張實拍照片
 * - 偵測雲端 R2 可用時自動上傳並永久保存不可變 r2Id，開啟日誌時透過 POST /api/v1/media/sign-batch
 *   批次刷新 24h 簽名 URL（永不破圖）；未設定 R2 時自動壓縮為 Base64 離線保存
 */

import React, { useState, useEffect, useCallback } from 'react';
import { BookOpen, Plus, Trash2, Image as ImageIcon, Loader2, Calendar } from 'lucide-react';
import { toast } from 'sonner';
import { journalRepo } from '../../services/db';
import { getStoredApiSyncConfig, uploadMediaToR2, signMediaBatch } from '../../services/api/ingestApiService';
import { useTrek } from '../../contexts/TrekContext';

const MOODS = [
    { id: 'amazing', label: '🤩 超棒' },
    { id: 'happy', label: '😊 愉快' },
    { id: 'foodie', label: '😋 美食滿足' },
    { id: 'tired', label: '🥱 充實微累' },
    { id: 'rainy', label: '🌧️ 雨天備案' },
];

function compressImageToDataUrl(file, maxWidth = 1024, quality = 0.78) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('讀取圖片失敗'));
        reader.onload = () => {
            const img = new Image();
            img.onerror = () => reject(new Error('無效的圖片格式'));
            img.onload = () => {
                const scale = Math.min(1, maxWidth / Math.max(img.width || 1, img.height || 1));
                const canvas = document.createElement('canvas');
                canvas.width = Math.max(1, Math.round(img.width * scale));
                canvas.height = Math.max(1, Math.round(img.height * scale));
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                resolve(canvas.toDataURL('image/jpeg', quality));
            };
            img.src = reader.result;
        };
        reader.readAsDataURL(file);
    });
}

export default function JourneyView() {
    const { activeTrip, dayPlans = [], isSharedView } = useTrek();
    const [entries, setEntries] = useState([]);
    const [signedUrls, setSignedUrls] = useState({});
    const [showComposer, setShowComposer] = useState(false);
    const [isUploading, setIsUploading] = useState(false);

    const defaultDate = activeTrip?.startDate || new Date().toISOString().slice(0, 10);
    const [draft, setDraft] = useState({
        date: defaultDate,
        title: '',
        mood: 'amazing',
        bodyMarkdown: '',
        photos: [],
    });

    const loadEntries = useCallback(async () => {
        if (!activeTrip?.id) {
            setEntries([]);
            return;
        }
        const list = await journalRepo.getByTrip(activeTrip.id).catch(() => []);
        const sorted = (list || []).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
        setEntries(sorted);

        // 收集所有 r2Id 並透過 /api/v1/media/sign-batch 一次續簽 24h URL，避免隔天破圖
        const r2Ids = [];
        sorted.forEach((e) => {
            (e.photos || []).forEach((p) => {
                if (p?.r2Id) r2Ids.push(p.r2Id);
            });
        });
        if (r2Ids.length > 0) {
            const cfg = getStoredApiSyncConfig();
            if (cfg?.endpointUrl && cfg?.apiToken) {
                const res = await signMediaBatch({
                    endpointUrl: cfg.endpointUrl,
                    apiToken: cfg.apiToken,
                    ids: r2Ids,
                });
                if (res?.urls) {
                    const map = {};
                    Object.entries(res.urls).forEach(([id, info]) => {
                        if (info?.signedUrl) map[id] = info.signedUrl;
                    });
                    setSignedUrls(map);
                }
            }
        }
    }, [activeTrip?.id]);

    useEffect(() => {
        loadEntries();
    }, [loadEntries]);

    const handlePhotoUpload = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setIsUploading(true);
        try {
            const cfg = getStoredApiSyncConfig();
            let photoObj = null;
            if (cfg?.endpointUrl && cfg?.apiToken) {
                try {
                    const uploaded = await uploadMediaToR2({
                        endpointUrl: cfg.endpointUrl,
                        apiToken: cfg.apiToken,
                        channel: cfg.channel || 'default',
                        file,
                    });
                    if (uploaded?.id) {
                        photoObj = {
                            id: `ph_${Date.now()}`,
                            r2Id: uploaded.id,
                            url: uploaded.signedUrl || '',
                            caption: file.name.replace(/\.[^.]+$/, ''),
                        };
                        if (uploaded.signedUrl) {
                            setSignedUrls((prev) => ({ ...prev, [uploaded.id]: uploaded.signedUrl }));
                        }
                        toast.success('☁️ 照片已上傳至 Cloudflare R2（24h 自動續簽）');
                    }
                } catch {
                    // R2 未綁定或離線時無縫回退本機壓縮 Base64
                }
            }
            if (!photoObj) {
                const dataUrl = await compressImageToDataUrl(file);
                photoObj = {
                    id: `ph_${Date.now()}`,
                    url: dataUrl,
                    caption: file.name.replace(/\.[^.]+$/, ''),
                };
                toast.success('已離線壓縮並附加照片');
            }
            setDraft((prev) => ({ ...prev, photos: [...prev.photos, photoObj] }));
        } catch (err) {
            toast.error(`附加照片失敗：${err.message}`);
        } finally {
            setIsUploading(false);
            e.target.value = '';
        }
    };

    const handleSaveEntry = async (e) => {
        e.preventDefault();
        if (!activeTrip?.id) {
            toast.error('請先選擇或建立一趟旅程');
            return;
        }
        if (!draft.title.trim() && !draft.bodyMarkdown.trim()) {
            toast.error('請輸入日誌標題或遊記內容');
            return;
        }
        await journalRepo.save({
            tripId: activeTrip.id,
            date: draft.date || defaultDate,
            title: draft.title.trim() || `${draft.date} 旅途紀錄`,
            mood: draft.mood,
            bodyMarkdown: draft.bodyMarkdown.trim(),
            photos: draft.photos,
        });
        toast.success('📔 已儲存旅途日誌！');
        setDraft({ date: defaultDate, title: '', mood: 'amazing', bodyMarkdown: '', photos: [] });
        setShowComposer(false);
        await loadEntries();
    };

    const handleDelete = async (id) => {
        await journalRepo.delete(id);
        toast.success('已刪除日誌');
        await loadEntries();
    };

    if (!activeTrip) {
        return (
            <div className="py-16 text-center text-slate-400 space-y-2">
                <BookOpen className="w-10 h-10 mx-auto opacity-40" />
                <p className="text-sm font-bold text-slate-500">請先選擇一趟旅程以撰寫旅途日誌</p>
            </div>
        );
    }

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
                <div>
                    <h2 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                        <BookOpen className="w-5 h-5 text-indigo-600" />
                        <span>📔 {activeTrip.title} — 旅途日誌與照片牆</span>
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                        記錄每日心情、遊記與 R2 雲端實拍照片，並可於「匯入匯出 → A4 PDF 手冊」一鍵印出回憶錄。
                    </p>
                </div>
                {!isSharedView && (
                    <button
                        type="button"
                        onClick={() => setShowComposer((v) => !v)}
                        className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-sm"
                    >
                        <Plus className="w-4 h-4" />
                        <span>寫一篇新日誌</span>
                    </button>
                )}
            </div>

            {showComposer && !isSharedView && (
                <form onSubmit={handleSaveEntry} className="p-4 rounded-2xl border border-indigo-200 bg-indigo-50/40 space-y-3 text-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <label className="flex items-center gap-1.5 bg-white border border-slate-300 rounded-lg px-2.5 py-1.5">
                            <Calendar className="w-3.5 h-3.5 text-slate-400" />
                            <input
                                type="date"
                                value={draft.date}
                                onChange={(e) => setDraft((p) => ({ ...p, date: e.target.value }))}
                                className="flex-1 focus:outline-none font-bold"
                            />
                        </label>
                        <input
                            type="text"
                            placeholder="今日日誌標題（例：淺草雷門與晴空塔夜景）"
                            value={draft.title}
                            onChange={(e) => setDraft((p) => ({ ...p, title: e.target.value }))}
                            className="sm:col-span-2 px-3 py-1.5 rounded-lg border border-slate-300 bg-white font-bold"
                        />
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                        {MOODS.map((m) => (
                            <button
                                key={m.id}
                                type="button"
                                onClick={() => setDraft((p) => ({ ...p, mood: m.id }))}
                                className={`px-2.5 py-1 rounded-full font-bold transition ${
                                    draft.mood === m.id
                                        ? 'bg-indigo-600 text-white'
                                        : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                                }`}
                            >
                                {m.label}
                            </button>
                        ))}
                        {dayPlans.length > 0 && (
                            <span className="ml-auto text-[11px] text-slate-500">
                                旅程共 {dayPlans.length} 天
                            </span>
                        )}
                    </div>

                    <textarea
                        rows={4}
                        placeholder="寫下今天的故事、美食心得、交通筆記..."
                        value={draft.bodyMarkdown}
                        onChange={(e) => setDraft((p) => ({ ...p, bodyMarkdown: e.target.value }))}
                        className="w-full p-3 rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />

                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 font-bold cursor-pointer">
                            {isUploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ImageIcon className="w-3.5 h-3.5 text-emerald-600" />}
                            <span>{isUploading ? '上傳中...' : '附加實拍照片 (自動走 R2 / 離線壓縮)'}</span>
                            <input type="file" accept="image/*" className="hidden" disabled={isUploading} onChange={handlePhotoUpload} />
                        </label>
                        <div className="flex items-center gap-2">
                            <button type="button" onClick={() => setShowComposer(false)} className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-600 font-bold">
                                取消
                            </button>
                            <button type="submit" className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold">
                                儲存日誌
                            </button>
                        </div>
                    </div>

                    {draft.photos.length > 0 && (
                        <div className="flex flex-wrap gap-2 pt-2">
                            {draft.photos.map((ph) => (
                                <img
                                    key={ph.id}
                                    src={(ph.r2Id && signedUrls[ph.r2Id]) || ph.url}
                                    alt={ph.caption || 'photo'}
                                    className="w-20 h-20 object-cover rounded-lg border border-slate-200"
                                />
                            ))}
                        </div>
                    )}
                </form>
            )}

            {entries.length === 0 ? (
                <div className="py-12 text-center text-slate-400 border-2 border-dashed border-slate-200 rounded-2xl space-y-2">
                    <BookOpen className="w-8 h-8 mx-auto opacity-40" />
                    <p className="text-sm font-bold text-slate-500">這趟旅程還沒有日誌紀錄</p>
                    <p className="text-xs">點擊右上角「寫一篇新日誌」，開始記錄旅途故事與照片吧！</p>
                </div>
            ) : (
                <div className="space-y-4">
                    {entries.map((entry) => {
                        const moodObj = MOODS.find((m) => m.id === entry.mood) || MOODS[0];
                        return (
                            <article key={entry.id} className="p-4 rounded-2xl border border-slate-200 bg-white shadow-2xs space-y-3">
                                <div className="flex items-start justify-between gap-2">
                                    <div>
                                        <div className="flex items-center gap-2 flex-wrap">
                                            <span className="px-2 py-0.5 rounded-full bg-slate-900 text-white text-[11px] font-mono font-bold">
                                                {entry.date}
                                            </span>
                                            <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 text-[11px] font-bold">
                                                {moodObj.label}
                                            </span>
                                        </div>
                                        <h3 className="text-base font-extrabold text-slate-900 mt-1.5">{entry.title}</h3>
                                    </div>
                                    {!isSharedView && (
                                        <button
                                            type="button"
                                            onClick={() => handleDelete(entry.id)}
                                            className="p-1.5 text-slate-400 hover:text-rose-600 rounded-lg"
                                            title="刪除日誌"
                                        >
                                            <Trash2 className="w-4 h-4" />
                                        </button>
                                    )}
                                </div>
                                {entry.bodyMarkdown && (
                                    <p className="text-sm text-slate-700 whitespace-pre-wrap leading-relaxed">{entry.bodyMarkdown}</p>
                                )}
                                {Array.isArray(entry.photos) && entry.photos.length > 0 && (
                                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                                        {entry.photos.map((ph) => {
                                            const src = (ph.r2Id && signedUrls[ph.r2Id]) || ph.url;
                                            if (!src) return null;
                                            return (
                                                <a key={ph.id} href={src} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-xl border border-slate-200">
                                                    <img src={src} alt={ph.caption || 'trip photo'} className="w-full h-32 object-cover hover:scale-105 transition" />
                                                </a>
                                            );
                                        })}
                                    </div>
                                )}
                            </article>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
