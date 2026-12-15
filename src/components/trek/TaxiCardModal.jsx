/**
 * TaxiCardModal.jsx
 * 「給計程車司機／飯店櫃檯看」高對比全螢幕大字地址卡 ＋ ⭐6.2「日／韓／泰指指通大字卡」。
 * 在國外搭車、餐廳候位、過敏提醒、寄放行李或結帳免稅時，一鍵全螢幕放大出示。
 */
import React, { useEffect, useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { X, Copy, MapPin, Hash, Car, MessageSquare, Plus, Minus } from 'lucide-react';
import { copyToClipboard } from '../../utils/clipboard';
import { PHRASE_LANGUAGES, buildTravelPhraseCards } from '../../constants/travelPhraseCards';

export function TaxiCardModal({ isOpen, onClose, title, hotelName, address, confirmationNo, subtitle }) {
    const [activeTab, setActiveTab] = useState('address'); // 'address' | 'phrases'
    const [phraseLang, setPhraseLang] = useState('ja');
    const [adults, setAdults] = useState(2);
    const [childrenCount, setChildrenCount] = useState(0);
    const [selectedPhraseId, setSelectedPhraseId] = useState('dining_wait');

    const phraseCards = useMemo(
        () => buildTravelPhraseCards({ adults, children: childrenCount }),
        [adults, childrenCount]
    );
    const activePhrase = phraseCards.find((p) => p.id === selectedPhraseId) || phraseCards[0];

    useEffect(() => {
        if (!isOpen) return undefined;
        const onKeyDown = (e) => {
            if (e.key === 'Escape') onClose?.();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [isOpen, onClose]);

    if (!isOpen) return null;

    const displayTitle = title || hotelName || '未命名地點';

    const modal = (
        <div
            className="fixed inset-0 z-[1000] bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6 animate-in fade-in duration-150"
            onClick={onClose}
            role="dialog"
            aria-modal="true"
            aria-label="計程車與旅遊指指通大字卡"
        >
            <div
                className="bg-white text-slate-950 rounded-3xl max-w-2xl w-full max-h-[92dvh] overflow-y-auto p-5 sm:p-8 shadow-2xl border-4 border-amber-400 relative"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="flex items-center justify-between gap-2 mb-4 pb-3 border-b border-slate-200">
                    <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-xl">
                        <button
                            type="button"
                            onClick={() => setActiveTab('address')}
                            className={`px-3 py-1.5 rounded-lg text-xs font-black flex items-center gap-1.5 transition ${
                                activeTab === 'address'
                                    ? 'bg-amber-400 text-slate-950 shadow-xs'
                                    : 'text-slate-600 hover:text-slate-900'
                            }`}
                        >
                            <Car className="w-4 h-4" />
                            <span>地址大字卡</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setActiveTab('phrases')}
                            className={`px-3 py-1.5 rounded-lg text-xs font-black flex items-center gap-1.5 transition ${
                                activeTab === 'phrases'
                                    ? 'bg-indigo-600 text-white shadow-xs'
                                    : 'text-slate-600 hover:text-slate-900'
                            }`}
                        >
                            <MessageSquare className="w-4 h-4" />
                            <span>日韓泰指指通</span>
                        </button>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 transition shrink-0"
                        aria-label="關閉大字卡"
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {activeTab === 'address' ? (
                    <div className="space-y-5">
                        <div>
                            <div className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-1">
                                目的地 / Destination
                            </div>
                            <h2 className="text-2xl sm:text-4xl font-black text-slate-950 leading-tight break-words">
                                {displayTitle}
                            </h2>
                            {subtitle && (
                                <p className="text-sm font-semibold text-slate-500 mt-1">{subtitle}</p>
                            )}
                        </div>

                        {address && (
                            <div className="bg-slate-50 rounded-2xl p-4 sm:p-5 border-2 border-slate-200">
                                <div className="flex items-center justify-between gap-2 mb-1.5">
                                    <span className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1">
                                        <MapPin className="w-3.5 h-3.5 text-rose-500" />
                                        地址 / Address
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => copyToClipboard(address, '地址')}
                                        className="px-2.5 py-1 rounded-lg bg-white hover:bg-indigo-50 border border-slate-200 text-xs font-bold text-indigo-600 flex items-center gap-1 transition"
                                    >
                                        <Copy className="w-3.5 h-3.5" />
                                        複製地址
                                    </button>
                                </div>
                                <p className="text-xl sm:text-3xl font-extrabold text-slate-900 leading-snug break-words select-all">
                                    {address}
                                </p>
                            </div>
                        )}

                        {confirmationNo && (
                            <div className="bg-indigo-50 rounded-2xl p-4 border border-indigo-200 flex items-center justify-between gap-3 flex-wrap">
                                <div>
                                    <div className="text-xs font-bold text-indigo-500 flex items-center gap-1">
                                        <Hash className="w-3.5 h-3.5" />
                                        訂房確認號 / Confirmation No.
                                    </div>
                                    <div className="text-2xl sm:text-3xl font-mono font-black text-indigo-950 tracking-wider mt-0.5 select-all">
                                        {confirmationNo}
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => copyToClipboard(confirmationNo, '確認號')}
                                    className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1.5 transition"
                                >
                                    <Copy className="w-3.5 h-3.5" />
                                    複製確認號
                                </button>
                            </div>
                        )}
                    </div>
                ) : (
                    <div className="space-y-4">
                        {/* 語言切換與人數調整 */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                                {PHRASE_LANGUAGES.map((l) => (
                                    <button
                                        key={l.id}
                                        type="button"
                                        onClick={() => setPhraseLang(l.id)}
                                        className={`px-3 py-1.5 rounded-xl text-xs font-extrabold border transition ${
                                            phraseLang === l.id
                                                ? 'bg-slate-900 text-white border-slate-900'
                                                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                                        }`}
                                    >
                                        {l.label}
                                    </button>
                                ))}
                            </div>
                            {activePhrase?.dynamicPeople && (
                                <div className="flex items-center gap-2 text-xs font-bold bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-1">
                                    <span>大人</span>
                                    <button type="button" onClick={() => setAdults((n) => Math.max(1, n - 1))} className="p-0.5 rounded bg-white border"><Minus className="w-3 h-3" /></button>
                                    <span className="font-mono w-4 text-center">{adults}</span>
                                    <button type="button" onClick={() => setAdults((n) => Math.min(20, n + 1))} className="p-0.5 rounded bg-white border"><Plus className="w-3 h-3" /></button>
                                    <span className="ml-1">小孩</span>
                                    <button type="button" onClick={() => setChildrenCount((n) => Math.max(0, n - 1))} className="p-0.5 rounded bg-white border"><Minus className="w-3 h-3" /></button>
                                    <span className="font-mono w-4 text-center">{childrenCount}</span>
                                    <button type="button" onClick={() => setChildrenCount((n) => Math.min(20, n + 1))} className="p-0.5 rounded bg-white border"><Plus className="w-3 h-3" /></button>
                                </div>
                            )}
                        </div>

                        {/* 超大高對比當地語句出示區 */}
                        {activePhrase && (
                            <div className="bg-amber-50/70 rounded-2xl p-5 sm:p-7 border-2 border-amber-300 space-y-3">
                                <div className="text-xs font-bold text-amber-800 flex items-center justify-between gap-2">
                                    <span>{activePhrase.icon} {activePhrase.zhTitle}</span>
                                    <button
                                        type="button"
                                        onClick={() => copyToClipboard(activePhrase[phraseLang], '指指通語句')}
                                        className="px-2.5 py-1 rounded-lg bg-white border border-amber-200 text-amber-900 hover:bg-amber-100 inline-flex items-center gap-1"
                                    >
                                        <Copy className="w-3 h-3" />
                                        複製
                                    </button>
                                </div>
                                <p className="text-2xl sm:text-4xl font-black text-slate-950 leading-snug whitespace-pre-line select-all">
                                    {activePhrase[phraseLang]}
                                </p>
                            </div>
                        )}

                        {/* 常用場景快選 */}
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                            {phraseCards.map((card) => (
                                <button
                                    key={card.id}
                                    type="button"
                                    onClick={() => setSelectedPhraseId(card.id)}
                                    className={`p-2.5 rounded-xl border text-left text-xs font-bold transition ${
                                        selectedPhraseId === card.id
                                            ? 'bg-indigo-50 border-indigo-400 text-indigo-900'
                                            : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300'
                                    }`}
                                >
                                    <span className="mr-1">{card.icon}</span>
                                    <span>{card.zhTitle}</span>
                                </button>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );

    if (typeof document !== 'undefined' && document.body) {
        return createPortal(modal, document.body);
    }
    return modal;
}
