/**
 * LegalComplianceModal.jsx
 * GA 商業合規：隱私權政策（Privacy Policy）、服務條款（Terms of Service）與資料權利（GDPR 匯出／刪除）
 */
import React, { useState } from 'react';
import { Shield, FileText, X, Lock, Globe, Trash2 } from 'lucide-react';
import AccessibleModal from '../common/AccessibleModal';
import { useI18n } from '../../i18n';

export default function LegalComplianceModal({ isOpen, onClose, initialTab = 'privacy' }) {
    const { t } = useI18n();
    const [tab, setTab] = useState(initialTab);

    return (
        <AccessibleModal
            isOpen={isOpen}
            onClose={onClose}
            labelledBy="legal-compliance-title"
            maxWidthClass="max-w-2xl"
            zIndexClass="z-[90]"
        >
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900">
                <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-xl bg-indigo-600 text-white flex items-center justify-center">
                        <Shield className="w-4 h-4" />
                    </div>
                    <div>
                        <h2 id="legal-compliance-title" className="text-sm font-black text-slate-900 dark:text-white">
                            {t('legal.title')}
                        </h2>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {t('legal.subtitle')}
                        </p>
                    </div>
                </div>
                <button
                    type="button"
                    onClick={onClose}
                    aria-label={t('legal.closeAria')}
                    className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition"
                >
                    <X className="w-4 h-4" />
                </button>
            </div>

            <div className="flex items-center gap-1 px-5 pt-3 border-b border-slate-200 dark:border-slate-800">
                <button
                    type="button"
                    onClick={() => setTab('privacy')}
                    className={`flex items-center gap-1.5 px-3 py-2 text-xs font-bold border-b-2 transition ${
                        tab === 'privacy'
                            ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400'
                            : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                    }`}
                >
                    <Lock className="w-3.5 h-3.5" />
                    <span>{t('legal.tabPrivacy')}</span>
                </button>
                <button
                    type="button"
                    onClick={() => setTab('terms')}
                    className={`flex items-center gap-1.5 px-3 py-2 text-xs font-bold border-b-2 transition ${
                        tab === 'terms'
                            ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400'
                            : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                    }`}
                >
                    <FileText className="w-3.5 h-3.5" />
                    <span>{t('legal.tabTerms')}</span>
                </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                {tab === 'privacy' ? (
                    <>
                        <section className="space-y-1.5">
                            <h3 className="font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                                <Lock className="w-3.5 h-3.5 text-indigo-500" />
                                {t('legal.privacyStorageTitle')}
                            </h3>
                            <p>{t('legal.privacyStorageBody')}</p>
                        </section>
                        <section className="space-y-1.5">
                            <h3 className="font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                                <Globe className="w-3.5 h-3.5 text-indigo-500" />
                                {t('legal.privacyThirdPartyTitle')}
                            </h3>
                            <p>{t('legal.privacyThirdPartyBody')}</p>
                        </section>
                        <section className="space-y-1.5">
                            <h3 className="font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                                <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                                {t('legal.privacyRightsTitle')}
                            </h3>
                            <p>{t('legal.privacyRightsBody')}</p>
                        </section>
                    </>
                ) : (
                    <>
                        <section className="space-y-1.5">
                            <h3 className="font-black text-slate-900 dark:text-white">{t('legal.termsUseTitle')}</h3>
                            <p>{t('legal.termsUseBody')}</p>
                        </section>
                        <section className="space-y-1.5">
                            <h3 className="font-black text-slate-900 dark:text-white">{t('legal.termsDataTitle')}</h3>
                            <p>{t('legal.termsDataBody')}</p>
                        </section>
                        <section className="space-y-1.5">
                            <h3 className="font-black text-slate-900 dark:text-white">{t('legal.termsDisclaimerTitle')}</h3>
                            <p>{t('legal.termsDisclaimerBody')}</p>
                        </section>
                    </>
                )}
            </div>
        </AccessibleModal>
    );
}
