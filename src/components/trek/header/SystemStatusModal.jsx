import React from 'react';
import { createPortal } from 'react-dom';
import { ShieldCheck, X, Info } from 'lucide-react';
import { useI18n } from '../../../i18n';

/**
 * 系統運行環境與狀態彈窗（雙主題高對比）
 */
export default function SystemStatusModal({
    isOpen,
    dialogProps,
    onClose,
    accessToken,
    configWarnings = [],
}) {
    const { t } = useI18n();
    if (!isOpen || typeof document === 'undefined' || !document.body) return null;

    return createPortal(
        <div
            className="fixed inset-0 bg-black/70 backdrop-blur-sm z-[80] flex items-center justify-center p-4"
            onClick={onClose}
        >
            <div
                {...dialogProps}
                onClick={(e) => e.stopPropagation()}
                aria-label={t('statusModal.title', 'System Status')}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl max-w-md w-full p-6 shadow-2xl text-slate-800 dark:text-slate-100 animate-in fade-in zoom-in-95 duration-150"
            >
                <div className="flex items-center justify-between mb-4 pb-2 border-b border-slate-100 dark:border-slate-800">
                    <h3 className="text-base font-bold flex items-center gap-2 text-slate-900 dark:text-white">
                        <ShieldCheck className="w-5 h-5 text-indigo-600 dark:text-indigo-400" /> {t('statusModal.title')}
                    </h3>
                    <button
                        type="button"
                        aria-label={t('common.close', '關閉')}
                        onClick={onClose}
                        className="text-slate-400 hover:text-slate-700 dark:hover:text-white transition"
                    >
                        <X className="w-4 h-4" />
                    </button>
                </div>
                <div className="space-y-3 text-xs">
                    <div className="bg-slate-50 dark:bg-slate-800/70 p-3 rounded-xl border border-slate-200/80 dark:border-slate-700/60">
                        <div className="font-semibold text-slate-700 dark:text-slate-300 mb-1 flex items-center justify-between">
                            <span>{t('statusModal.offlineStorage')}</span>
                            <span className="text-emerald-600 dark:text-emerald-400 font-bold">{t('statusModal.offlineReady')}</span>
                        </div>
                        <p className="text-slate-600 dark:text-slate-400 text-[11px] leading-relaxed">
                            {t('statusModal.offlineDesc')}
                        </p>
                    </div>
                    <div className="bg-slate-50 dark:bg-slate-800/70 p-3 rounded-xl border border-slate-200/80 dark:border-slate-700/60">
                        <div className="font-semibold text-slate-700 dark:text-slate-300 mb-1 flex items-center justify-between">
                            <span>{t('statusModal.mapEngine')}</span>
                            <span className="text-emerald-600 dark:text-emerald-400 font-bold">{t('statusModal.mapReady')}</span>
                        </div>
                        <p className="text-slate-600 dark:text-slate-400 text-[11px] leading-relaxed">
                            {t('statusModal.mapDesc')}
                        </p>
                    </div>
                    <div className="bg-slate-50 dark:bg-slate-800/70 p-3 rounded-xl border border-slate-200/80 dark:border-slate-700/60">
                        <div className="font-semibold text-slate-700 dark:text-slate-300 mb-1 flex items-center justify-between">
                            <span>{t('statusModal.googleSync')}</span>
                            <span className={accessToken ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-slate-500 dark:text-slate-400'}>
                                {accessToken ? t('statusModal.connected') : t('statusModal.notSignedIn')}
                            </span>
                        </div>
                        <p className="text-slate-600 dark:text-slate-400 text-[11px] leading-relaxed">
                            {t('statusModal.googleDesc')}
                        </p>
                    </div>
                    {configWarnings && configWarnings.length > 0 && (
                        <div className="bg-amber-50 dark:bg-amber-950/30 p-3 rounded-xl border border-amber-200 dark:border-amber-500/30 text-amber-800 dark:text-amber-200">
                            <div className="font-bold flex items-center gap-1.5 mb-1 text-amber-900 dark:text-amber-300">
                                <Info className="w-3.5 h-3.5" /> {t('statusModal.configNotices')}
                            </div>
                            <ul className="list-disc pl-4 space-y-1 text-[11px]">
                                {configWarnings.map((warn, i) => (
                                    <li key={i}>{warn}</li>
                                ))}
                            </ul>
                        </div>
                    )}
                </div>
                <div className="mt-5 pt-3 border-t border-slate-100 dark:border-slate-800 flex justify-end">
                    <button
                        type="button"
                        onClick={onClose}
                        className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white font-bold rounded-lg text-xs transition"
                    >
                        {t('common.close')}
                    </button>
                </div>
            </div>
        </div>,
        document.body
    );
}
