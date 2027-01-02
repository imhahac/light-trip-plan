/**
 * OfflineEmergencyCardModal.jsx
 * TR-05：離線緊急救援專線（1-Tap tel: 撥號）＋ 純本機旅平險／醫療／緊急聯絡人小卡
 */
import React, { useState, useEffect } from 'react';
import { PhoneCall, ShieldAlert, X, Save, Lock } from 'lucide-react';
import { toast } from 'sonner';
import AccessibleModal from '../../common/AccessibleModal';
import { useI18n } from '../../../i18n';
import {
    COUNTRY_EMERGENCY_PRESETS,
    getEmergencyPresetForTrip,
    loadEmergencyCardVault,
    saveEmergencyCardVault,
} from '../../../services/trips/emergencyInfoService';

function sanitizeTelHref(raw) {
    const cleaned = String(raw || '').replace(/[^0-9+*#,-]/g, '');
    return cleaned ? `tel:${cleaned}` : '';
}

export default function OfflineEmergencyCardModal({ isOpen, onClose, activeTrip }) {
    const i18n = useI18n?.() || null;
    const t = i18n?.t || ((_, fb) => fb);
    const [countryCode, setCountryCode] = useState(() => getEmergencyPresetForTrip(activeTrip).code);
    const [vault, setVault] = useState(() => loadEmergencyCardVault());

    useEffect(() => {
        if (isOpen) {
            setCountryCode(getEmergencyPresetForTrip(activeTrip).code);
        }
    }, [isOpen, activeTrip]);

    const preset = getEmergencyPresetForTrip(activeTrip, countryCode);

    const handleSave = (e) => {
        e.preventDefault();
        const saved = saveEmergencyCardVault(vault);
        setVault(saved);
        toast.success('已儲存本機離線緊急小卡（純本機儲存，不上傳雲端）');
    };

    return (
        <AccessibleModal isOpen={isOpen} onClose={onClose} ariaLabel={t('sos.modalTitle', '離線緊急救援 ＆ 旅平險小卡')} maxWidthClass="max-w-lg">
            <div className="px-5 py-3.5 bg-gradient-to-r from-rose-600 to-red-600 text-white flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2">
                    <ShieldAlert className="w-5 h-5 shrink-0" />
                    <div>
                        <h3 className="text-sm font-black">{t('sos.modalTitle', '離線緊急救援 ＆ 旅平險小卡')}</h3>
                        <p className="text-[10px] text-rose-100">{t('sos.subtitle', '無網路也能隨時查看與一鍵撥號')}</p>
                    </div>
                </div>
                <button
                    type="button"
                    onClick={onClose}
                    aria-label={t('sos.closeLabel', '關閉緊急小卡')}
                    className="touch-target inline-flex items-center justify-center p-1.5 rounded-lg bg-white/15 hover:bg-white/25 transition"
                >
                    <X className="w-4 h-4" />
                </button>
            </div>

            <div className="p-4 space-y-4 overflow-y-auto flex-1">
                {/* 目的地當地緊急專線一鍵撥號 */}
                <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-extrabold text-slate-700 dark:text-slate-200">
                            {preset.flag} {t('sos.localNumbers', '當地緊急專線（一鍵撥號）')}
                        </span>
                        <select
                            value={countryCode}
                            onChange={(e) => setCountryCode(e.target.value)}
                            aria-label={t('sos.countrySelectAria', '選擇目的地國家')}
                            className="text-xs font-bold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2 py-1"
                        >
                            {Object.entries(COUNTRY_EMERGENCY_PRESETS).map(([code, item]) => (
                                <option key={code} value={code}>
                                    {item.flag} {item.countryName}
                                </option>
                            ))}
                        </select>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {preset.numbers.map((item) => (
                            <a
                                key={item.tel}
                                href={`tel:${item.tel}`}
                                className={`min-h-[44px] px-3 py-2 rounded-xl border flex items-center justify-between gap-2 transition active:scale-95 ${
                                    item.urgent
                                        ? 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200 hover:bg-rose-100'
                                        : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-100'
                                }`}
                            >
                                <div className="min-w-0">
                                    <div className="text-[11px] font-bold truncate">{item.label}</div>
                                    <div className="text-xs font-mono font-black">{item.tel}</div>
                                </div>
                                <PhoneCall className="w-4 h-4 shrink-0 opacity-80" />
                            </a>
                        ))}
                    </div>
                </div>

                {/* 個人離線旅平險與急難小卡（純本機） */}
                <form onSubmit={handleSave} className="space-y-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                    <div className="flex items-center justify-between">
                        <span className="text-xs font-extrabold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                            <Lock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                            {t('sos.vaultTitle', '個人旅平險與醫療備忘（僅存本機）')}
                        </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                            type="text"
                            placeholder="旅平險公司（例：富邦／國泰）"
                            value={vault.insuranceCompany}
                            onChange={(e) => setVault((v) => ({ ...v, insuranceCompany: e.target.value }))}
                            className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs"
                        />
                        <input
                            type="text"
                            placeholder="保單號碼 (Policy #)"
                            value={vault.policyNumber}
                            onChange={(e) => setVault((v) => ({ ...v, policyNumber: e.target.value }))}
                            className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-mono"
                        />
                    </div>

                    <div className="flex items-center gap-2">
                        <input
                            type="tel"
                            placeholder="24h 海外急難救助專線"
                            value={vault.assistancePhone}
                            onChange={(e) => setVault((v) => ({ ...v, assistancePhone: e.target.value }))}
                            className="flex-1 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-mono"
                        />
                        {sanitizeTelHref(vault.assistancePhone) && (
                            <a
                                href={sanitizeTelHref(vault.assistancePhone)}
                                className="touch-target px-3 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold inline-flex items-center gap-1 shrink-0"
                            >
                                <PhoneCall className="w-3.5 h-3.5" /> 撥打
                            </a>
                        )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                            type="text"
                            placeholder="緊急聯絡人姓名"
                            value={vault.emergencyContactName}
                            onChange={(e) => setVault((v) => ({ ...v, emergencyContactName: e.target.value }))}
                            className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs"
                        />
                        <div className="flex items-center gap-2">
                            <input
                                type="tel"
                                placeholder="緊急聯絡人電話"
                                value={vault.emergencyContactPhone}
                                onChange={(e) => setVault((v) => ({ ...v, emergencyContactPhone: e.target.value }))}
                                className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-mono"
                            />
                            {sanitizeTelHref(vault.emergencyContactPhone) && (
                                <a
                                    href={sanitizeTelHref(vault.emergencyContactPhone)}
                                    aria-label={t('sos.callContactAria', '撥打緊急聯絡人電話')}
                                    className="touch-target px-2.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center gap-1 shrink-0"
                                >
                                    <PhoneCall className="w-3.5 h-3.5" />
                                </a>
                            )}
                        </div>
                    </div>

                    <input
                        type="text"
                        placeholder="血型 / 藥物過敏 / 常用藥物（例：O型、對盤尼西林過敏）"
                        value={vault.bloodTypeAndAllergies}
                        onChange={(e) => setVault((v) => ({ ...v, bloodTypeAndAllergies: e.target.value }))}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs"
                    />

                    <div className="flex items-center gap-2">
                        <input
                            type="tel"
                            placeholder="信用卡掛失專線"
                            value={vault.lostCardPhone}
                            onChange={(e) => setVault((v) => ({ ...v, lostCardPhone: e.target.value }))}
                            className="flex-1 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-mono"
                        />
                        {sanitizeTelHref(vault.lostCardPhone) && (
                            <a
                                href={sanitizeTelHref(vault.lostCardPhone)}
                                className="touch-target px-3 py-2 rounded-xl bg-amber-600 text-white text-xs font-bold inline-flex items-center gap-1 shrink-0"
                            >
                                <PhoneCall className="w-3.5 h-3.5" /> 撥打
                            </a>
                        )}
                    </div>

                    <button
                        type="submit"
                        className="w-full min-h-[44px] py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5 transition"
                    >
                        <Save className="w-4 h-4" />
                        <span>{t('sos.saveVaultBtn', '儲存離線緊急小卡')}</span>
                    </button>
                </form>
            </div>
        </AccessibleModal>
    );
}
