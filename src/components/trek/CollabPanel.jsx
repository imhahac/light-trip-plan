/**
 * CollabPanel.jsx
 * Lightweight Async Companion Collaboration (Serverless / IndexedDB + manual Worker sync).
 * Features 4 independent switches: Notes, Shared Links, Polls, and What's Next.
 * Intentionally avoids background polling to protect Cloudflare KV free tier limits.
 */
import React, { useState, useEffect, useCallback } from 'react';
import { StickyNote, Link as LinkIcon, BarChart2, ListTodo, Plus, Trash2, ThumbsUp, RefreshCw, Activity } from 'lucide-react';
import { toast } from 'sonner';
import { collabItemRepo } from '../../services/db';
import { getTripActivityFeed, recordTripActivity } from '../../services/sync/activityFeedService';
import { createStableId } from '../../utils/id';
import { sanitizeSafeHref } from '../../utils/imageSafety';
import { useTrek } from '../../contexts/TrekContext';
import { useI18n } from '../../i18n';

const KINDS = [
    { key: 'note', labelKey: 'collab.kindNote', icon: StickyNote },
    { key: 'link', labelKey: 'collab.kindLink', icon: LinkIcon },
    { key: 'poll', labelKey: 'collab.kindPoll', icon: BarChart2 },
    { key: 'next', labelKey: 'collab.kindNext', icon: ListTodo },
];

export default function CollabPanel({ tripId, onManualSync = null }) {
    const { dataVersion = 0 } = useTrek();
    const { t } = useI18n();
    const [items, setItems] = useState([]);
    const [enabledKinds, setEnabledKinds] = useState({ note: true, link: true, poll: true, next: true });
    const [activeKind, setActiveKind] = useState('note');
    const [title, setTitle] = useState('');
    const [detail, setDetail] = useState('');
    const [isSyncing, setIsSyncing] = useState(false);
    const [activityFeed, setActivityFeed] = useState(() => getTripActivityFeed(tripId));
    const [showFeed, setShowFeed] = useState(false);

    useEffect(() => {
        setActivityFeed(getTripActivityFeed(tripId));
        if (typeof window === 'undefined' || !tripId) return undefined;
        const onRemoteSync = (e) => {
            if (e?.detail?.tripId && String(e.detail.tripId) !== String(tripId)) return;
            const actor = e?.detail?.actor || '旅伴';
            const count = Number(e?.detail?.count) || 1;
            const updated = recordTripActivity({
                tripId,
                actor,
                action: 'sync',
                summary: `${actor} 同步了 ${count} 筆行程變更`,
            });
            setActivityFeed(updated);
        };
        window.addEventListener('treklite:remote-sync-applied', onRemoteSync);
        return () => window.removeEventListener('treklite:remote-sync-applied', onRemoteSync);
    }, [tripId]);

    const loadItems = useCallback(async () => {
        if (!tripId) {
            setItems([]);
            return;
        }
        const list = await collabItemRepo.getByTrip(tripId);
        list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        setItems(list);
    }, [tripId]);

    useEffect(() => {
        loadItems();
    }, [loadItems, dataVersion]);

    const handleAdd = async (e) => {
        e.preventDefault();
        if (!tripId || !title.trim()) return;
        const entry = {
            id: createStableId('collab_'),
            tripId,
            kind: activeKind,
            title: title.trim(),
            detail: detail.trim(),
            votes: activeKind === 'poll' ? 1 : 0,
            done: false,
            createdAt: Date.now(),
        };
        await collabItemRepo.save(entry);
        setActivityFeed(recordTripActivity({
            tripId,
            actor: '我',
            action: 'add',
            storeName: 'collabItems',
            summary: `新增共筆「${entry.title}」`,
        }));
        setTitle('');
        setDetail('');
        await loadItems();
        toast.success(t('collab.addedToast'));
    };

    const handleVote = async (item) => {
        const updated = { ...item, votes: (item.votes || 0) + 1 };
        await collabItemRepo.save(updated);
        await loadItems();
    };

    const handleToggleDone = async (item) => {
        const updated = { ...item, done: !item.done };
        await collabItemRepo.save(updated);
        await loadItems();
    };

    const handleDelete = async (id) => {
        await collabItemRepo.delete(id);
        await loadItems();
    };

    const handleSyncClick = async () => {
        if (!onManualSync) return;
        setIsSyncing(true);
        try {
            await onManualSync();
            await loadItems();
        } finally {
            setIsSyncing(false);
        }
    };

    const visibleItems = items.filter((i) => enabledKinds[i.kind] && i.kind === activeKind);

    return (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl p-4 shadow-sm space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                    {KINDS.map((k) => {
                        const Icon = k.icon;
                        const isOn = enabledKinds[k.key];
                        return (
                            <button
                                key={k.key}
                                type="button"
                                onClick={() => setActiveKind(k.key)}
                                className={`px-2.5 py-1 rounded-lg text-xs font-bold flex items-center gap-1 transition ${
                                    activeKind === k.key
                                        ? 'bg-indigo-600 text-white'
                                        : isOn
                                            ? 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700'
                                            : 'bg-slate-50 dark:bg-slate-800/50 text-slate-400 dark:text-slate-500 line-through'
                                }`}
                            >
                                <Icon className="w-3.5 h-3.5" />
                                <span>{t(k.labelKey)}</span>
                            </button>
                        );
                    })}
                </div>
                <div className="flex items-center gap-2">
                    <label className="text-[11px] text-slate-600 dark:text-slate-300 flex items-center gap-1 cursor-pointer">
                        <input
                            type="checkbox"
                            checked={Boolean(enabledKinds[activeKind])}
                            onChange={(e) => setEnabledKinds((prev) => ({ ...prev, [activeKind]: e.target.checked }))}
                            className="rounded text-indigo-600 dark:bg-slate-800 dark:border-slate-600"
                        />
                        <span>{t('collab.enableTab')}</span>
                    </label>
                    {onManualSync && (
                        <button
                            type="button"
                            onClick={handleSyncClick}
                            disabled={isSyncing}
                            className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-bold flex items-center gap-1"
                        >
                            <RefreshCw className={`w-3 h-3 ${isSyncing ? 'animate-spin' : ''}`} />
                            <span>{t('collab.manualSync')}</span>
                        </button>
                    )}
                </div>
            </div>

            {enabledKinds[activeKind] ? (
                <>
                    <form onSubmit={handleAdd} className="flex flex-wrap gap-2">
                        <input
                            type="text"
                            required
                            value={title}
                            onChange={(e) => setTitle(e.target.value)}
                            placeholder={
                                activeKind === 'link'
                                    ? t('collab.placeholderLinkTitle')
                                    : activeKind === 'poll'
                                        ? t('collab.placeholderPollTitle')
                                        : activeKind === 'next'
                                            ? t('collab.placeholderNextTitle')
                                            : t('collab.placeholderNoteTitle')
                            }
                            className="flex-1 min-w-[160px] bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-1.5 text-xs focus:outline-none focus:border-indigo-500"
                        />
                        <input
                            type="text"
                            value={detail}
                            onChange={(e) => setDetail(e.target.value)}
                            placeholder={activeKind === 'link' ? 'https://...' : t('collab.placeholderDetail')}
                            className="flex-1 min-w-[160px] bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-1.5 text-xs focus:outline-none focus:border-indigo-500"
                        />
                        <button
                            type="submit"
                            className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold flex items-center gap-1"
                        >
                            <Plus className="w-3.5 h-3.5" /> {t('collab.addBtn')}
                        </button>
                    </form>

                    <div className="space-y-1.5">
                        {visibleItems.length === 0 ? (
                            <p className="text-xs text-slate-500 dark:text-slate-400 text-center py-4">{t('collab.emptyList')}</p>
                        ) : (
                            visibleItems.map((item) => {
                                const safeLink = item.kind === 'link' ? sanitizeSafeHref(item.detail) : '';
                                return (
                                    <div key={item.id} className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700 text-xs">
                                        <div className="min-w-0 flex-1">
                                            <div className={`font-bold ${item.done ? 'line-through text-slate-400 dark:text-slate-500' : 'text-slate-800 dark:text-slate-100'}`}>
                                                {item.title}
                                            </div>
                                            {item.detail && (
                                                safeLink ? (
                                                    <a href={safeLink} target="_blank" rel="noopener noreferrer" className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline break-all">
                                                        {item.detail}
                                                    </a>
                                                ) : (
                                                    <div className="text-[11px] text-slate-600 dark:text-slate-300">{item.detail}</div>
                                                )
                                            )}
                                        </div>
                                        <div className="flex items-center gap-1.5 shrink-0">
                                            {item.kind === 'poll' && (
                                                <button
                                                    type="button"
                                                    onClick={() => handleVote(item)}
                                                    className="px-2 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-500/30 font-bold flex items-center gap-1"
                                                >
                                                    <ThumbsUp className="w-3 h-3" /> {item.votes || 0}
                                                </button>
                                            )}
                                            {item.kind === 'next' && (
                                                <button
                                                    type="button"
                                                    onClick={() => handleToggleDone(item)}
                                                    className="px-2 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-500/30 font-bold"
                                                >
                                                    {item.done ? t('collab.reopen') : t('collab.done')}
                                                </button>
                                            )}
                                            <button
                                                type="button"
                                                onClick={() => handleDelete(item.id)}
                                                aria-label={t('collab.deleteBtn')}
                                                className="p-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 hover:border-rose-300 dark:hover:border-rose-500/50 transition"
                                            >
                                                <Trash2 className="w-3.5 h-3.5" />
                                            </button>
                                        </div>
                                    </div>
                                );
                            })
                        )}
                    </div>
                </>
            ) : (
                <p className="text-xs text-slate-500 dark:text-slate-400 text-center py-4">{t('collab.tabDisabled')}</p>
            )}

            {/* PO-03：協作變更動態牆（Activity Feed） */}
            <div className="pt-2.5 border-t border-slate-200/80 dark:border-slate-700/80">
                <button
                    type="button"
                    onClick={() => setShowFeed((v) => !v)}
                    className="w-full flex items-center justify-between text-xs font-extrabold text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 transition py-1"
                >
                    <span className="inline-flex items-center gap-1.5">
                        <Activity className="w-3.5 h-3.5 text-indigo-500" />
                        <span>⚡ 協作變更動態 ({activityFeed.length})</span>
                    </span>
                    <span className="text-[11px]">{showFeed ? '▲' : '▼'}</span>
                </button>
                {showFeed && (
                    <div className="mt-2 space-y-1.5 max-h-44 overflow-y-auto pr-1" data-testid="collab-activity-feed">
                        {activityFeed.length === 0 ? (
                            <p className="text-[11px] text-slate-400 dark:text-slate-500 text-center py-2">尚無變更紀錄</p>
                        ) : (
                            activityFeed.slice(0, 15).map((log) => (
                                <div key={log.id} className="text-[11px] px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/70 border border-slate-200/60 dark:border-slate-700/60 flex items-center justify-between gap-2">
                                    <span className="text-slate-700 dark:text-slate-200 truncate">
                                        <strong className="text-indigo-600 dark:text-indigo-400 mr-1">{log.actor}</strong>
                                        {log.summary}
                                    </span>
                                    <span className="text-[10px] font-mono text-slate-400 shrink-0">
                                        {new Date(log.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                    </span>
                                </div>
                            ))
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
