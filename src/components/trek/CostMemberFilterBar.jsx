/**
 * CostMemberFilterBar.jsx
 * U4 模組化拆分：自 CostManager.jsx 抽離的成員明細快篩列
 */

import React from 'react';
import { Users } from 'lucide-react';
import { ALL_MEMBERS_VALUE } from '../../utils/memberFilter';
import { useI18n } from '../../i18n';

export default function CostMemberFilterBar({ members = [], activeMember = ALL_MEMBERS_VALUE, onSelect }) {
    const { t } = useI18n();
    if (!Array.isArray(members) || members.length <= 1) return null;

    return (
        <div className="flex flex-wrap items-center gap-1.5 bg-white border border-slate-200/80 rounded-xl px-3 py-2 shadow-2xs">
            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 mr-1">
                <Users className="w-3.5 h-3.5 text-indigo-500" />
                <span>{t('cost.memberFilterLabel')}</span>
            </span>
            <button
                type="button"
                onClick={() => onSelect(ALL_MEMBERS_VALUE)}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition ${
                    activeMember === ALL_MEMBERS_VALUE
                        ? 'bg-indigo-600 text-white shadow-xs'
                        : 'bg-slate-100 text-slate-600 hover:bg-indigo-50'
                }`}
            >
                {t('cost.memberAll')}
            </button>
            {members.map((m) => (
                <button
                    key={m}
                    type="button"
                    onClick={() => onSelect(m)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold transition ${
                        activeMember === m
                            ? 'bg-indigo-600 text-white shadow-xs'
                            : 'bg-slate-100 text-slate-600 hover:bg-indigo-50'
                    }`}
                >
                    {m}
                </button>
            ))}
        </div>
    );
}
