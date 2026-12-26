/**
 * TransitPassCalculator.jsx
 * v0.5.0 功能 #8：交通周遊券回本計算機（嵌入財務中心 CostManager）
 * - 內建常見日本／歐洲周遊券快選範本，可建立多張 Pass 並逐筆新增單程車資
 * - 即時計算原價總和、省下金額、回本率 (%) 與綠／紅燈判定
 * - 持久化存於 activeTrip.transitPasses（靜音儲存不洗版 Toast，隨整包 JSON 與雲端備份同步）
 */

import React, { useState } from 'react';
import { Ticket, Plus, Trash2, CheckCircle2, AlertTriangle, ChevronDown, ChevronUp } from 'lucide-react';
import { toast } from 'sonner';
import { useI18n } from '../../i18n';

const PASS_PRESETS = [
    { name: 'JR TOKYO Wide Pass (東京廣域)', price: 16000, currency: 'JPY', validDays: 3 },
    { name: 'JR Pass 全日本 7 日券', price: 50000, currency: 'JPY', validDays: 7 },
    { name: 'JR 關西廣域周遊券 (5日)', price: 12000, currency: 'JPY', validDays: 5 },
    { name: 'Tokyo Subway Ticket 72h', price: 1500, currency: 'JPY', validDays: 3 },
    { name: 'Eurail Global Pass 4日', price: 283, currency: 'EUR', validDays: 4 },
];

export default function TransitPassCalculator({ activeTrip, updateTrip }) {
    const { t } = useI18n();
    const initialPasses = Array.isArray(activeTrip?.transitPasses) ? activeTrip.transitPasses : [];
    const [isExpanded, setIsExpanded] = useState(initialPasses.length > 0);
    const [showNewForm, setShowNewForm] = useState(false);
    const [draftName, setDraftName] = useState('');
    const [draftPrice, setDraftPrice] = useState('');
    const [draftCurrency, setDraftCurrency] = useState('JPY');
    const [draftDays, setDraftDays] = useState('3');
    const [legDrafts, setLegDrafts] = useState({}); // { [passId]: { label, singleFare } }

    if (!activeTrip) return null;

    const passes = Array.isArray(activeTrip.transitPasses) ? activeTrip.transitPasses : [];

    const persistPasses = async (nextPasses) => {
        if (!updateTrip) return;
        await updateTrip({ ...activeTrip, transitPasses: nextPasses }, { silent: true });
    };

    const handleAddPass = async (preset = null) => {
        const name = (preset ? preset.name : draftName).trim();
        const price = Number(preset ? preset.price : draftPrice);
        const currency = (preset ? preset.currency : draftCurrency) || 'JPY';
        const validDays = Math.max(1, Number(preset ? preset.validDays : draftDays) || 1);

        if (!name || !Number.isFinite(price) || price <= 0) {
            toast.error('請輸入周遊券名稱與有效的票券價格');
            return;
        }
        const newPass = {
            id: `pass_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name,
            price: Math.round(price),
            currency,
            validDays,
            legs: [],
        };
        await persistPasses([...passes, newPass]);
        setDraftName('');
        setDraftPrice('');
        setShowNewForm(false);
        toast.success(`已建立周遊券：${name}`);
    };

    const handleDeletePass = async (passId) => {
        await persistPasses(passes.filter((p) => p.id !== passId));
    };

    const handleAddLeg = async (passId) => {
        const draft = legDrafts[passId] || {};
        const label = String(draft.label || '').trim();
        const singleFare = Number(draft.singleFare);
        if (!label || !Number.isFinite(singleFare) || singleFare <= 0) {
            toast.error('請輸入路段名稱與有效單程票價');
            return;
        }
        const nextPasses = passes.map((p) => {
            if (p.id !== passId) return p;
            const nextLegs = [
                ...(Array.isArray(p.legs) ? p.legs : []),
                {
                    id: `leg_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
                    label,
                    singleFare: Math.round(singleFare),
                },
            ];
            return { ...p, legs: nextLegs };
        });
        await persistPasses(nextPasses);
        setLegDrafts((prev) => ({ ...prev, [passId]: { label: '', singleFare: '' } }));
    };

    const handleRemoveLeg = async (passId, legId) => {
        const nextPasses = passes.map((p) => {
            if (p.id !== passId) return p;
            return { ...p, legs: (p.legs || []).filter((l) => l.id !== legId) };
        });
        await persistPasses(nextPasses);
    };

    return (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700/80 shadow-sm overflow-hidden">
            <div className="px-4 py-3 bg-gradient-to-r from-emerald-50/80 via-teal-50/40 to-white dark:from-slate-800 dark:to-slate-900 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-2 flex-wrap">
                <button
                    type="button"
                    onClick={() => setIsExpanded((v) => !v)}
                    className="flex items-center gap-2 text-left"
                >
                    <Ticket className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    <span className="font-black text-sm text-slate-800 dark:text-slate-100">
                        {t('transitPass.title', '交通周遊券回本計算機')}
                    </span>
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300">
                        {passes.length} 張
                    </span>
                    {isExpanded ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
                </button>
                <div className="flex items-center gap-2">
                    <span className="text-[10px] text-slate-400 hidden sm:inline">隨整包旅程 JSON／雲端備份保存</span>
                    <button
                        type="button"
                        onClick={() => { setIsExpanded(true); setShowNewForm((v) => !v); }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition"
                    >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{t('transitPass.addBtn', '新增周遊券')}</span>
                    </button>
                </div>
            </div>

            {isExpanded && (
                <div className="p-4 space-y-4">
                    {/* 快選範本列 */}
                    <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mr-1">⚡ 熱門範本：</span>
                        {PASS_PRESETS.map((preset) => (
                            <button
                                key={preset.name}
                                type="button"
                                onClick={() => handleAddPass(preset)}
                                className="px-2 py-1 rounded-lg bg-slate-50 dark:bg-slate-800 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 border border-slate-200 dark:border-slate-700 hover:border-emerald-300 text-[11px] font-semibold text-slate-700 dark:text-slate-200 transition"
                            >
                                + {preset.name} ({preset.currency} {preset.price.toLocaleString()})
                            </button>
                        ))}
                    </div>

                    {/* 自訂新增表單 */}
                    {showNewForm && (
                        <div className="grid grid-cols-1 sm:grid-cols-5 gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
                            <input
                                type="text"
                                value={draftName}
                                onChange={(e) => setDraftName(e.target.value)}
                                placeholder="周遊券名稱（例：JR 東京廣域）"
                                className="sm:col-span-2 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-100"
                            />
                            <input
                                type="number"
                                min="1"
                                value={draftPrice}
                                onChange={(e) => setDraftPrice(e.target.value)}
                                placeholder="票券售價"
                                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs font-mono text-slate-800 dark:text-slate-100"
                            />
                            <div className="flex gap-1">
                                <select
                                    value={draftCurrency}
                                    onChange={(e) => setDraftCurrency(e.target.value)}
                                    className="flex-1 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs font-bold text-slate-800 dark:text-slate-100"
                                >
                                    <option value="JPY">JPY</option>
                                    <option value="TWD">TWD</option>
                                    <option value="EUR">EUR</option>
                                    <option value="USD">USD</option>
                                    <option value="KRW">KRW</option>
                                </select>
                                <input
                                    type="number"
                                    min="1"
                                    value={draftDays}
                                    onChange={(e) => setDraftDays(e.target.value)}
                                    placeholder="天"
                                    title="有效天數"
                                    className="w-14 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs font-mono text-slate-800 dark:text-slate-100"
                                />
                            </div>
                            <button
                                type="button"
                                onClick={() => handleAddPass()}
                                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold"
                            >
                                建立
                            </button>
                        </div>
                    )}

                    {/* 周遊券卡片列表 */}
                    {passes.length === 0 ? (
                        <div className="text-center py-6 text-xs text-slate-400 border border-dashed border-slate-200 dark:border-slate-700 rounded-xl">
                            尚未建立任何周遊券，點擊上方熱門範本或「新增周遊券」開始試算回本率。
                        </div>
                    ) : (
                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                            {passes.map((pass) => {
                                const legs = Array.isArray(pass.legs) ? pass.legs : [];
                                const singleFareTotal = legs.reduce((sum, l) => sum + (Number(l.singleFare) || 0), 0);
                                const savings = singleFareTotal - (Number(pass.price) || 0);
                                const roiPercent = pass.price > 0 ? Math.round((singleFareTotal / pass.price) * 100) : 0;
                                const isWorth = savings >= 0;
                                const legDraft = legDrafts[pass.id] || { label: '', singleFare: '' };

                                return (
                                    <div key={pass.id} className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 bg-slate-50/50 dark:bg-slate-800/40 space-y-3">
                                        <div className="flex items-start justify-between gap-2">
                                            <div>
                                                <div className="font-black text-sm text-slate-800 dark:text-slate-100">{pass.name}</div>
                                                <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                                                    售價 {pass.currency} {Number(pass.price).toLocaleString()} · {pass.validDays} 日券
                                                </div>
                                            </div>
                                            <div className="flex items-center gap-1.5">
                                                <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-black border ${
                                                    isWorth
                                                        ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                                                        : 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                                                }`}>
                                                    {isWorth ? <CheckCircle2 className="w-3 h-3" /> : <AlertTriangle className="w-3 h-3" />}
                                                    <span>{isWorth ? `划算 · 回本 ${roiPercent}%` : `未回本 (${roiPercent}%)`}</span>
                                                </span>
                                                <button
                                                    type="button"
                                                    onClick={() => handleDeletePass(pass.id)}
                                                    className="p-1 text-slate-400 hover:text-rose-500 rounded"
                                                    title="刪除此周遊券"
                                                >
                                                    <Trash2 className="w-3.5 h-3.5" />
                                                </button>
                                            </div>
                                        </div>

                                        {/* 統計條 */}
                                        <div className="grid grid-cols-3 gap-2 text-center bg-white dark:bg-slate-900 rounded-lg p-2 border border-slate-200/70 dark:border-slate-700/70 text-[11px]">
                                            <div>
                                                <div className="text-slate-400">單買原價</div>
                                                <div className="font-mono font-black text-slate-800 dark:text-slate-100">
                                                    {pass.currency} {singleFareTotal.toLocaleString()}
                                                </div>
                                            </div>
                                            <div>
                                                <div className="text-slate-400">{isWorth ? '現省金額' : '尚差金額'}</div>
                                                <div className={`font-mono font-black ${isWorth ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                                                    {isWorth ? '+' : ''}{pass.currency} {Math.abs(savings).toLocaleString()}
                                                </div>
                                            </div>
                                            <div>
                                                <div className="text-slate-400">回本率</div>
                                                <div className="font-mono font-black text-indigo-600 dark:text-indigo-400">{roiPercent}%</div>
                                            </div>
                                        </div>

                                        {/* 涵蓋路段清單 */}
                                        {legs.length > 0 && (
                                            <div className="space-y-1">
                                                {legs.map((leg) => (
                                                    <div key={leg.id} className="flex items-center justify-between text-xs bg-white dark:bg-slate-900 px-2.5 py-1.5 rounded-lg border border-slate-200/60 dark:border-slate-700/60">
                                                        <span className="font-semibold text-slate-700 dark:text-slate-200 truncate">{leg.label}</span>
                                                        <div className="flex items-center gap-2 shrink-0">
                                                            <span className="font-mono font-bold text-slate-600 dark:text-slate-300">
                                                                {pass.currency} {Number(leg.singleFare).toLocaleString()}
                                                            </span>
                                                            <button
                                                                type="button"
                                                                onClick={() => handleRemoveLeg(pass.id, leg.id)}
                                                                className="text-slate-400 hover:text-rose-500"
                                                            >
                                                                <Trash2 className="w-3 h-3" />
                                                            </button>
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        )}

                                        {/* 新增涵蓋車資 */}
                                        <div className="flex items-center gap-1.5">
                                            <input
                                                type="text"
                                                value={legDraft.label}
                                                onChange={(e) => setLegDrafts((prev) => ({ ...prev, [pass.id]: { ...legDraft, label: e.target.value } }))}
                                                placeholder="路段（例：東京↔GALA 新幹線）"
                                                className="flex-1 min-w-0 px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-100"
                                                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddLeg(pass.id); } }}
                                            />
                                            <input
                                                type="number"
                                                min="1"
                                                value={legDraft.singleFare}
                                                onChange={(e) => setLegDrafts((prev) => ({ ...prev, [pass.id]: { ...legDraft, singleFare: e.target.value } }))}
                                                placeholder={`單程 (${pass.currency})`}
                                                className="w-24 px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs font-mono text-slate-800 dark:text-slate-100"
                                                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddLeg(pass.id); } }}
                                            />
                                            <button
                                                type="button"
                                                onClick={() => handleAddLeg(pass.id)}
                                                className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shrink-0"
                                            >
                                                + 加入
                                            </button>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
