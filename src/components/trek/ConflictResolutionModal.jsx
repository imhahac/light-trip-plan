/**
 * ConflictResolutionModal.jsx
 * Visual Keep-Mine / Keep-Theirs conflict resolution dialog for Offline Outbox sync.
 */
import React from 'react';
import { AlertTriangle, CloudDownload, UploadCloud, X } from 'lucide-react';
import { useAccessibleDialog } from '../common/AccessibleModal';
import { useI18n } from '../../i18n';

export default function ConflictResolutionModal({ conflict, onResolve, onClose, isResolving = false }) {
    const { t } = useI18n();
    const { dialogProps } = useAccessibleDialog({ isOpen: Boolean(conflict), onClose });
    if (!conflict) return null;
    const { item, remote } = conflict;

    const countKeys = (obj) => {
        if (!obj || typeof obj !== 'object') return t('conflict.zeroItems');
        const counts = ['tickets', 'hotels', 'activities', 'places', 'reservations', 'expenses']
            .filter((k) => Array.isArray(obj[k]) && obj[k].length > 0)
            .map((k) => `${k}: ${obj[k].length}`);
        return counts.length > 0 ? counts.join(' · ') : t('conflict.singleUpdate');
    };

    return (
        <div className="fixed inset-0 z-[90] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
            <div {...dialogProps} aria-label={t('conflict.title')} className="bg-white dark:bg-slate-900 rounded-2xl max-w-lg w-full p-5 shadow-2xl border border-amber-200 dark:border-amber-700 space-y-4 text-slate-800 dark:text-slate-100">
                <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
                    <h3 className="font-extrabold text-sm flex items-center gap-2 text-amber-800 dark:text-amber-300">
                        <AlertTriangle className="w-5 h-5 text-amber-500" />
                        <span>{t('conflict.title')}</span>
                    </h3>
                    <button type="button" onClick={onClose} aria-label={t('conflict.closeAria')} className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition">
                        <X className="w-4 h-4" />
                    </button>
                </div>

                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    {t('conflict.desc', { channel: item.channel, baseRev: item.baseRevision, remoteRev: remote?.revision ?? '?' })}
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div className="p-3 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 space-y-1">
                        <div className="font-extrabold text-indigo-900 dark:text-indigo-200">{t('conflict.localTitle')}</div>
                        <div className="text-indigo-700 dark:text-indigo-300">{item.label || t('conflict.localDefaultLabel')}</div>
                        <div className="text-[11px] text-slate-600 dark:text-slate-300">{countKeys(item.payload)}</div>
                        <div className="text-[10px] text-slate-400 font-mono">Key: {item.idempotencyKey?.slice(0, 14)}…</div>
                    </div>

                    <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 space-y-1">
                        <div className="font-extrabold text-emerald-900 dark:text-emerald-200">{t('conflict.remoteTitle')}</div>
                        <div className="text-emerald-700 dark:text-emerald-300">v{remote?.revision}</div>
                        <div className="text-[11px] text-slate-600 dark:text-slate-300">{countKeys(remote?.data)}</div>
                        <div className="text-[10px] text-slate-400">{remote?.updatedAt ? new Date(remote.updatedAt).toLocaleString() : ''}</div>
                    </div>
                </div>

                <div className="flex flex-col sm:flex-row gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <button
                        type="button"
                        disabled={isResolving}
                        onClick={() => onResolve('keep-mine')}
                        className="flex-1 py-2 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50"
                    >
                        <UploadCloud className="w-4 h-4" />
                        <span>{t('conflict.keepMineBtn')}</span>
                    </button>
                    <button
                        type="button"
                        disabled={isResolving}
                        onClick={() => onResolve('keep-theirs')}
                        className="flex-1 py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50"
                    >
                        <CloudDownload className="w-4 h-4" />
                        <span>{t('conflict.keepTheirsBtn')}</span>
                    </button>
                </div>
            </div>
        </div>
    );
}
