/**
 * TaxiCardModal.jsx
 * 「給計程車司機／飯店櫃檯看」高對比全螢幕大字地址卡 ＋ ⭐6.2「日／韓／泰指指通大字卡」。
 * 在國外搭車、餐廳候位、過敏提醒、寄放行李或結帳免稅時，一鍵全螢幕放大出示。
 */
import React, { useEffect, useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { X, Copy, MapPin, Hash, Car, MessageSquare, Plus, Minus, Search } from 'lucide-react';
import { copyToClipboard } from '../../utils/clipboard';
import { PHRASE_LANGUAGES, PHRASE_CATEGORIES, buildTravelPhraseCards } from '../../constants/travelPhraseCards';

export function TaxiCardModal({ isOpen, onClose, title, hotelName, address, confirmationNo, subtitle }) {
    const [activeTab, setActiveTab] = useState('address'); // 'address' | 'phrases'
    const [phraseLang, setPhraseLang] = useState('ja');
    const [phraseCategory, setPhraseCategory] = useState('greeting');
    const [phraseSearch, setPhraseSearch] = useState('');
    const [adults, setAdults] = useState(2);
    const [childrenCount, setChildrenCount] = useState(0);
    const [selectedPhraseId, setSelectedPhraseId] = useState('greet_hello');

    const phraseCards = useMemo(
        () => buildTravelPhraseCards({ adults, children: childrenCount }),
        [adults, childrenCount]
    );

    const categoryCounts = useMemo(() => {
        const counts = {};
        for (const card of phraseCards) {
            counts[card.category] = (counts[card.category] || 0) + 1;
        }
        return counts;
    }, [phraseCards]);

    const visiblePhraseCards = useMemo(() => {
        const q = phraseSearch.trim().toLowerCase();
        if (q) {
            return phraseCards.filter((card) =>
                card.zhTitle.toLowerCase().includes(q)
                || card.ja.toLowerCase().includes(q)
                || card.ko.toLowerCase().includes(q)
                || card.th.toLowerCase().includes(q)
            );
        }
        return phraseCards.filter((card) => card.category === phraseCategory);
    }, [phraseCards, phraseCategory, phraseSearch]);

    const activePhrase = visiblePhraseCards.find((p) => p.id === selectedPhraseId)
        || visiblePhraseCards[0]
        || phraseCards[0];

    const handleSelectCategory = (catId) => {
        setPhraseCategory(catId);
        setPhraseSearch('');
        const firstInCat = phraseCards.find((p) => p.category === catId);
        if (firstInCat) setSelectedPhraseId(firstInCat.id);
    };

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
                            <div className="bg-amber-50/70 rounded-2xl p-5 sm:p-6 border-2 border-amber-300 space-y-2.5">
                                <div className="text-xs font-bold text-amber-800 flex items-center justify-between gap-2">
                                    <span>{activePhrase.icon} {activePhrase.zhTitle}</span>
                                    <button
                                        type="button"
                                        onClick={() => copyToClipboard(activePhrase[phraseLang], '指指通語句')}
                                        className="px-2.5 py-1 rounded-lg bg-white border border-amber-200 text-amber-900 hover:bg-amber-100 inline-flex items-center gap-1 shrink-0"
                                    >
                                        <Copy className="w-3 h-3" />
                                        複製
                                    </button>
                                </div>
                                <p className="text-2xl sm:text-3xl font-black text-slate-950 leading-snug whitespace-pre-line select-all">
                                    {activePhrase[phraseLang]}
                                </p>
                            </div>
                        )}

                        {/* 分類標籤列 + 快速關鍵字搜尋 */}
                        <div className="space-y-2">
                            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                                {PHRASE_CATEGORIES.map((cat) => {
                                    const isActive = !phraseSearch.trim() && phraseCategory === cat.id;
                                    return (
                                        <button
                                            key={cat.id}
                                            type="button"
                                            onClick={() => handleSelectCategory(cat.id)}
                                            className={`px-2.5 py-1.5 rounded-xl text-xs font-extrabold border whitespace-nowrap shrink-0 flex items-center gap-1 transition ${
                                                isActive
                                                    ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                                                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                                            }`}
                                        >
                                            <span>{cat.icon}</span>
                                            <span>{cat.label}</span>
                                            <span className={`text-[10px] px-1 rounded font-mono ${
                                                isActive ? 'bg-white/20 text-white' : 'bg-slate-200/80 text-slate-500'
                                            }`}>
                                                {categoryCounts[cat.id] || 0}
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>
                            <div className="relative">
                                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                                <input
                                    type="text"
                                    value={phraseSearch}
                                    onChange={(e) => setPhraseSearch(e.target.value)}
                                    placeholder="全分類快搜（如：Wi-Fi、免稅、不辣、廁所、計程車…）"
                                    className="w-full pl-8 pr-8 py-1.5 rounded-xl border border-slate-200 bg-slate-50 text-xs font-medium text-slate-800 placeholder:text-slate-400 focus:bg-white focus:border-indigo-400 focus:outline-none transition"
                                />
                                {phraseSearch && (
                                    <button
                                        type="button"
                                        onClick={() => setPhraseSearch('')}
                                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                                        aria-label="清除搜尋"
                                    >
                                        <X className="w-3.5 h-3.5" />
                                    </button>
                                )}
                            </div>
                        </div>

                        {/* 常用場景快選 */}
                        {visiblePhraseCards.length === 0 ? (
                            <div className="text-center py-6 text-xs text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">
                                找不到符合「{phraseSearch}」的指指通語句
                            </div>
                        ) : (
                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-[34vh] overflow-y-auto pr-0.5">
                                {visiblePhraseCards.map((card) => (
                                    <button
                                        key={card.id}
                                        type="button"
                                        onClick={() => setSelectedPhraseId(card.id)}
                                        className={`p-2.5 rounded-xl border text-left text-xs font-bold transition ${
                                            activePhrase?.id === card.id
                                                ? 'bg-indigo-50 border-indigo-400 text-indigo-900'
                                                : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300'
                                        }`}
                                    >
                                        <span className="mr-1">{card.icon}</span>
                                        <span>{card.zhTitle}</span>
                                    </button>
                                ))}
                            </div>
                        )}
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
