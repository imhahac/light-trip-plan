/**
 * TaxiCardModal.jsx
 * 「給計程車司機／飯店櫃檯看」高對比全螢幕大字地址卡 ＋ ⭐6.2「旅遊指指通（日／韓／泰／英）」。
 * - 維持高對比白底＋琥珀金框（即使 Dark Mode 下亦便於戶外強光直接出示給司機與店員）
 * - 完整接入全站三語 i18n（繁中／English／日本語），切換語系時視窗 UI 與 68 張字卡標題即時同步更新
 * - 開啟時依當前旅程／地點自動預選目標語句語言（wasOpenRef 免疫背景同步重渲染）
 * - 支援羅馬拼音發音提示開關、⭐ 常用收藏分頁、泰文男／女敬語切換與原生離線語音朗讀
 */
import React, { useEffect, useState, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
    X, Copy, MapPin, Hash, Car, MessageSquare, Plus, Minus,
    Search, Volume2, Square, Star, Languages,
} from 'lucide-react';
import { toast } from 'sonner';
import { copyToClipboard } from '../../utils/clipboard';
import { cleanPlaceQueryText, isDescriptiveAddressNote } from '../../services/map/transitousService';
import { speakText, stopSpeaking, isSpeechSupported, warmupSpeechVoices, detectPlaceSpeechLang } from '../../utils/speechService';
import {
    PHRASE_LANGUAGES,
    PHRASE_CATEGORIES,
    buildTravelPhraseCards,
    getPhraseTitle,
    getPhraseDisplayPayload,
    detectPhraseLangFromContext,
} from '../../constants/travelPhraseCards';
import { STORAGE_KEYS } from '../../constants/storageKeys';
import { useI18n } from '../../i18n';

const DEFAULT_PREFS = {
    favorites: [],
    showRomaji: true,
    thaiGender: 'male',
};

function loadPhrasebookPrefs() {
    try {
        if (typeof window === 'undefined' || !window.localStorage) return DEFAULT_PREFS;
        const raw = window.localStorage.getItem(STORAGE_KEYS.PHRASEBOOK_PREFS);
        if (!raw) return DEFAULT_PREFS;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return DEFAULT_PREFS;
        return {
            favorites: Array.isArray(parsed.favorites)
                ? parsed.favorites.filter((id) => typeof id === 'string')
                : [],
            showRomaji: typeof parsed.showRomaji === 'boolean' ? parsed.showRomaji : true,
            thaiGender: parsed.thaiGender === 'female' ? 'female' : 'male',
        };
    } catch {
        return DEFAULT_PREFS;
    }
}

function savePhrasebookPrefs(prefs) {
    try {
        if (typeof window === 'undefined' || !window.localStorage) return;
        window.localStorage.setItem(STORAGE_KEYS.PHRASEBOOK_PREFS, JSON.stringify(prefs));
    } catch {
        // ignore storage quota errors
    }
}

export function TaxiCardModal({
    isOpen,
    onClose,
    title,
    hotelName,
    address,
    confirmationNo,
    subtitle,
    trip = null,
}) {
    const { t, lang } = useI18n();
    const [activeTab, setActiveTab] = useState('address'); // 'address' | 'phrases'
    const [phraseLang, setPhraseLang] = useState('ja');
    const [phraseCategory, setPhraseCategory] = useState('greeting'); // 'favorites' | PHRASE_CATEGORIES[].id
    const [phraseSearch, setPhraseSearch] = useState('');
    const [adults, setAdults] = useState(2);
    const [childrenCount, setChildrenCount] = useState(0);
    const [selectedPhraseId, setSelectedPhraseId] = useState('greet_hello');
    const [isSpeaking, setIsSpeaking] = useState(false);
    const [speechRate, setSpeechRate] = useState(1.0); // 1.0 | 0.75
    const [prefs, setPrefs] = useState(loadPhrasebookPrefs);
    const wasOpenRef = useRef(false);
    const speechAvailable = isSpeechSupported();

    const favoriteSet = useMemo(() => new Set(prefs.favorites), [prefs.favorites]);

    const updatePrefs = (updater) => {
        setPrefs((prev) => {
            const next = typeof updater === 'function' ? updater(prev) : { ...prev, ...updater };
            savePhrasebookPrefs(next);
            return next;
        });
    };

    const phraseCards = useMemo(
        () => buildTravelPhraseCards({ adults, children: childrenCount }),
        [adults, childrenCount]
    );

    const categoryCounts = useMemo(() => {
        const counts = { favorites: 0 };
        for (const card of phraseCards) {
            counts[card.category] = (counts[card.category] || 0) + 1;
            if (favoriteSet.has(card.id)) counts.favorites += 1;
        }
        return counts;
    }, [phraseCards, favoriteSet]);

    const visiblePhraseCards = useMemo(() => {
        const q = phraseSearch.trim().toLowerCase();
        if (q) {
            return phraseCards.filter((card) => {
                const titleZh = String(card.titles?.['zh-TW'] || card.zhTitle || '').toLowerCase();
                const titleEn = String(card.titles?.en || '').toLowerCase();
                const titleJa = String(card.titles?.ja || '').toLowerCase();
                const romajiAll = `${card.romaji?.ja || ''} ${card.romaji?.ko || ''} ${card.romaji?.th || ''}`.toLowerCase();
                return (
                    titleZh.includes(q)
                    || titleEn.includes(q)
                    || titleJa.includes(q)
                    || card.ja.toLowerCase().includes(q)
                    || card.ko.toLowerCase().includes(q)
                    || card.th.toLowerCase().includes(q)
                    || (card.en || '').toLowerCase().includes(q)
                    || romajiAll.includes(q)
                );
            });
        }
        if (phraseCategory === 'favorites') {
            return phraseCards.filter((card) => favoriteSet.has(card.id));
        }
        return phraseCards.filter((card) => card.category === phraseCategory);
    }, [phraseCards, phraseCategory, phraseSearch, favoriteSet]);

    // R-5：收藏為空或搜尋無結果時不誤顯示無關字卡
    const activePhrase = visiblePhraseCards.length > 0
        ? (visiblePhraseCards.find((p) => p.id === selectedPhraseId) || visiblePhraseCards[0])
        : null;

    const activeDisplay = useMemo(
        () => (activePhrase
            ? getPhraseDisplayPayload(activePhrase, { langId: phraseLang, thaiGender: prefs.thaiGender })
            : { text: '', romaji: '' }),
        [activePhrase, phraseLang, prefs.thaiGender]
    );

    // R-1：僅在視窗由關轉開瞬間執行一次目的地自動選語，免疫背景同步造成的 trip 物件重渲染
    const stableTripTitle = trip?.title || '';
    const stableTripDest = trip?.destination || '';
    const stableTripChannel = trip?.syncChannel || '';
    const stableAddress = address || '';
    const stablePlaceTitle = title || hotelName || '';

    useEffect(() => {
        const justOpened = Boolean(isOpen) && !wasOpenRef.current;
        wasOpenRef.current = Boolean(isOpen);
        if (justOpened) {
            const detected = detectPhraseLangFromContext({
                trip: { title: stableTripTitle, destination: stableTripDest, syncChannel: stableTripChannel },
                address: stableAddress,
                title: stablePlaceTitle,
                uiLocale: lang,
            });
            setPhraseLang(detected);
        }
    }, [isOpen, stableTripTitle, stableTripDest, stableTripChannel, stableAddress, stablePlaceTitle, lang]);

    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;

    useEffect(() => {
        if (!isOpen) {
            stopSpeaking();
            setIsSpeaking(false);
            return undefined;
        }
        const cleanupVoices = warmupSpeechVoices();
        const onKeyDown = (e) => {
            if (e.key === 'Escape') onCloseRef.current?.();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => {
            window.removeEventListener('keydown', onKeyDown);
            cleanupVoices();
            stopSpeaking();
            setIsSpeaking(false);
        };
    }, [isOpen]);

    useEffect(() => {
        stopSpeaking();
        setIsSpeaking(false);
    }, [activeTab, phraseLang, selectedPhraseId, prefs.thaiGender]);

    const handleSelectCategory = (catId) => {
        setPhraseCategory(catId);
        setPhraseSearch('');
        if (catId === 'favorites') {
            const firstFav = phraseCards.find((p) => favoriteSet.has(p.id));
            if (firstFav) setSelectedPhraseId(firstFav.id);
            return;
        }
        const firstInCat = phraseCards.find((p) => p.category === catId);
        if (firstInCat) setSelectedPhraseId(firstInCat.id);
    };

    const handleSelectCard = (card) => {
        setSelectedPhraseId(card.id);
        // R-5：搜尋結果點擊字卡時對齊所屬分類，清空搜尋後仍留在該字卡不跳走
        if (phraseSearch.trim() && card.category) {
            setPhraseCategory(card.category);
        }
    };

    const handleToggleFavorite = (cardId) => {
        if (!cardId) return;
        updatePrefs((prev) => {
            const exists = prev.favorites.includes(cardId);
            return {
                ...prev,
                favorites: exists
                    ? prev.favorites.filter((id) => id !== cardId)
                    : [...prev.favorites, cardId],
            };
        });
    };

    const handleToggleSpeak = () => {
        if (!activePhrase || !activeDisplay.text) return;
        if (isSpeaking) {
            stopSpeaking();
            setIsSpeaking(false);
            return;
        }
        if (!speechAvailable) {
            toast.info(t('taxiCard.speechUnsupported'));
            return;
        }
        const res = speakText(activeDisplay.text, {
            langId: phraseLang,
            rate: speechRate,
            thaiGender: prefs.thaiGender,
            onStart: () => setIsSpeaking(true),
            onEnd: () => setIsSpeaking(false),
            onError: () => setIsSpeaking(false),
        });
        if (res.ok) {
            setIsSpeaking(true);
            if (res.missingVoice) {
                toast.info(t('taxiCard.speechMissingVoice'));
            }
        } else {
            toast.info(t('taxiCard.speechFailed'));
        }
    };

    if (!isOpen) return null;

    const displayTitle = cleanPlaceQueryText(title || hotelName || '') || t('taxiCard.unnamedPlace');
    const isAddressDescriptive = isDescriptiveAddressNote(address);
    const isActiveFav = Boolean(activePhrase && favoriteSet.has(activePhrase.id));

    const modal = (
        <div
            className="fixed inset-0 z-[1000] bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6 animate-in fade-in duration-150"
            onClick={onClose}
            role="dialog"
            aria-modal="true"
            aria-label={t('taxiCard.dialogAria')}
        >
            <div
                className="force-light bg-white text-slate-950 rounded-3xl max-w-2xl w-full max-h-[92dvh] overflow-y-auto p-5 sm:p-8 shadow-2xl border-4 border-amber-400 relative"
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
                            <span>{t('taxiCard.tabAddress')}</span>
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
                            <span>{t('taxiCard.tabPhrases')}</span>
                        </button>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 transition shrink-0"
                        aria-label={t('taxiCard.closeAria')}
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {activeTab === 'address' ? (
                    <div className="space-y-5">
                        <div>
                            <div className="flex items-center justify-between gap-2 mb-1">
                                <div className="text-xs font-bold uppercase tracking-wider text-slate-400">
                                    {t('taxiCard.destinationLabel')}
                                </div>
                                {speechAvailable && (displayTitle || address) && (
                                    <div className="flex items-center gap-1.5">
                                        <button
                                            type="button"
                                            onClick={() => setSpeechRate((r) => (r === 1.0 ? 0.75 : 1.0))}
                                            aria-label={t('taxiCard.toggleRateAria', '切換語速')}
                                            className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-mono font-bold transition"
                                        >
                                            {speechRate === 1.0 ? '1.0x' : '0.75x'}
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                if (isSpeaking) {
                                                    stopSpeaking();
                                                    setIsSpeaking(false);
                                                    return;
                                                }
                                                const speakTarget = `${displayTitle}${address ? `。${address}` : ''}`;
                                                const autoLang = detectPlaceSpeechLang(speakTarget, phraseLang || 'ja');
                                                const res = speakText(speakTarget, {
                                                    langId: autoLang,
                                                    rate: speechRate,
                                                    thaiGender: prefs.thaiGender,
                                                    onStart: () => setIsSpeaking(true),
                                                    onEnd: () => setIsSpeaking(false),
                                                    onError: () => setIsSpeaking(false),
                                                });
                                                if (res.ok) {
                                                    setIsSpeaking(true);
                                                    if (res.missingVoice) toast.info(t('taxiCard.speechMissingVoice'));
                                                } else {
                                                    toast.info(t('taxiCard.speechFailed'));
                                                }
                                            }}
                                            aria-label={isSpeaking ? t('taxiCard.stopSpeakAria', '停止朗讀') : t('taxiCard.speakPlaceAria', '朗讀目的地與地址')}
                                            className={`px-2.5 py-1 rounded-lg text-xs font-bold flex items-center gap-1 transition ${
                                                isSpeaking
                                                    ? 'bg-rose-600 text-white animate-pulse'
                                                    : 'bg-indigo-600 hover:bg-indigo-700 text-white'
                                            }`}
                                        >
                                            {isSpeaking ? <Square className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                                            <span>{isSpeaking ? t('taxiCard.stopBtn', '停止') : t('taxiCard.speakBtn', '朗讀')}</span>
                                        </button>
                                    </div>
                                )}
                            </div>
                            <h2 className="text-2xl sm:text-4xl font-black text-slate-950 leading-tight break-words">
                                {displayTitle}
                            </h2>
                            {subtitle && (
                                <p className="text-sm font-semibold text-slate-500 mt-1">{subtitle}</p>
                            )}
                        </div>

                        {address && (
                            <div className={`rounded-2xl p-4 sm:p-5 border-2 ${isAddressDescriptive ? 'bg-amber-50/70 border-amber-200' : 'bg-slate-50 border-slate-200'}`}>
                                <div className="flex items-center justify-between gap-2 mb-1.5 flex-wrap">
                                    <span className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                                        <MapPin className="w-3.5 h-3.5 text-rose-500" />
                                        <span>{isAddressDescriptive ? '位置備註（非正式街址）' : t('taxiCard.addressLabel')}</span>
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => copyToClipboard(address, t('taxiCard.copyAddressToast'))}
                                        className="px-2.5 py-1 rounded-lg bg-white hover:bg-indigo-50 border border-slate-200 text-xs font-bold text-indigo-600 flex items-center gap-1 transition"
                                    >
                                        <Copy className="w-3.5 h-3.5" />
                                        {t('taxiCard.copyAddress')}
                                    </button>
                                </div>
                                <p className={`${isAddressDescriptive ? 'text-base sm:text-xl font-bold text-slate-800' : 'text-xl sm:text-3xl font-extrabold text-slate-900'} leading-snug break-words select-all`}>
                                    {address}
                                </p>
                                {isAddressDescriptive && (
                                    <p className="text-[11px] font-semibold text-amber-800 mt-2">
                                        提示：此欄為相對距離備註，建議搭配上方目的地名稱或補上正式街道地址／座標後再出示給司機。
                                    </p>
                                )}
                            </div>
                        )}

                        {confirmationNo && (
                            <div className="bg-indigo-50 rounded-2xl p-4 border border-indigo-200 flex items-center justify-between gap-3 flex-wrap">
                                <div>
                                    <div className="text-xs font-bold text-indigo-500 flex items-center gap-1">
                                        <Hash className="w-3.5 h-3.5" />
                                        {t('taxiCard.confirmationLabel')}
                                    </div>
                                    <div className="text-2xl sm:text-3xl font-mono font-black text-indigo-950 tracking-wider mt-0.5 select-all">
                                        {confirmationNo}
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => copyToClipboard(confirmationNo, t('taxiCard.copyConfirmationToast'))}
                                    className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1.5 transition"
                                >
                                    <Copy className="w-3.5 h-3.5" />
                                    {t('taxiCard.copyConfirmation')}
                                </button>
                            </div>
                        )}
                    </div>
                ) : (
                    <div className="space-y-4">
                        {/* 語言切換 ＋ 泰文敬語性別 ＋ 動態人數調整 */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                                {PHRASE_LANGUAGES.map((l) => (
                                    <button
                                        key={l.id}
                                        type="button"
                                        onClick={() => setPhraseLang(l.id)}
                                        className={`px-2.5 sm:px-3 py-1.5 rounded-xl text-xs font-extrabold border transition ${
                                            phraseLang === l.id
                                                ? 'bg-slate-900 text-white border-slate-900'
                                                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                                        }`}
                                    >
                                        {l.label}
                                    </button>
                                ))}
                                {phraseLang === 'th' && (
                                    <div
                                        className="inline-flex items-center p-0.5 rounded-xl bg-amber-100/80 border border-amber-300/80"
                                        title={t('taxiCard.thaiGenderTitle')}
                                    >
                                        <button
                                            type="button"
                                            onClick={() => updatePrefs({ thaiGender: 'male' })}
                                            className={`px-2 py-1 rounded-lg text-[11px] font-extrabold transition ${
                                                prefs.thaiGender === 'male'
                                                    ? 'bg-white text-slate-900 shadow-2xs'
                                                    : 'text-amber-900/70 hover:text-slate-900'
                                            }`}
                                        >
                                            {t('taxiCard.thaiMale')}
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => updatePrefs({ thaiGender: 'female' })}
                                            className={`px-2 py-1 rounded-lg text-[11px] font-extrabold transition ${
                                                prefs.thaiGender === 'female'
                                                    ? 'bg-white text-slate-900 shadow-2xs'
                                                    : 'text-amber-900/70 hover:text-slate-900'
                                            }`}
                                        >
                                            {t('taxiCard.thaiFemale')}
                                        </button>
                                    </div>
                                )}
                            </div>
                            {activePhrase?.dynamicPeople && (
                                <div className="flex items-center gap-2 text-xs font-bold bg-slate-50 border border-slate-300 rounded-xl px-2.5 py-1 text-slate-800">
                                    <span>{t('taxiCard.adults')}</span>
                                    <button
                                        type="button"
                                        onClick={() => setAdults((n) => Math.max(1, n - 1))}
                                        className="p-1 rounded-md bg-white border border-slate-300 text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 hover:border-indigo-300 transition"
                                        aria-label={t('taxiCard.decreaseAdults')}
                                    >
                                        <Minus className="w-3 h-3" strokeWidth={2.5} />
                                    </button>
                                    <span className="font-mono w-4 text-center">{adults}</span>
                                    <button
                                        type="button"
                                        onClick={() => setAdults((n) => Math.min(20, n + 1))}
                                        className="p-1 rounded-md bg-white border border-slate-300 text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 hover:border-indigo-300 transition"
                                        aria-label={t('taxiCard.increaseAdults')}
                                    >
                                        <Plus className="w-3 h-3" strokeWidth={2.5} />
                                    </button>
                                    <span className="ml-1">{t('taxiCard.children')}</span>
                                    <button
                                        type="button"
                                        onClick={() => setChildrenCount((n) => Math.max(0, n - 1))}
                                        className="p-1 rounded-md bg-white border border-slate-300 text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 hover:border-indigo-300 transition"
                                        aria-label={t('taxiCard.decreaseChildren')}
                                    >
                                        <Minus className="w-3 h-3" strokeWidth={2.5} />
                                    </button>
                                    <span className="font-mono w-4 text-center">{childrenCount}</span>
                                    <button
                                        type="button"
                                        onClick={() => setChildrenCount((n) => Math.min(20, n + 1))}
                                        className="p-1 rounded-md bg-white border border-slate-300 text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 hover:border-indigo-300 transition"
                                        aria-label={t('taxiCard.increaseChildren')}
                                    >
                                        <Plus className="w-3 h-3" strokeWidth={2.5} />
                                    </button>
                                </div>
                            )}
                        </div>

                        {/* 超大高對比當地語句出示區 */}
                        {activePhrase && (
                            <div className="bg-amber-50/70 rounded-2xl p-5 sm:p-6 border-2 border-amber-300 space-y-2.5">
                                <div className="text-xs font-bold text-amber-800 flex flex-wrap items-center justify-between gap-2">
                                    <span className="flex items-center gap-1.5">
                                        <span>{activePhrase.icon}</span>
                                        <span>{getPhraseTitle(activePhrase, lang)}</span>
                                    </span>
                                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                        <button
                                            type="button"
                                            onClick={() => handleToggleFavorite(activePhrase.id)}
                                            className={`p-1.5 rounded-lg border transition ${
                                                isActiveFav
                                                    ? 'bg-amber-400 border-amber-500 text-slate-950'
                                                    : 'bg-white border-amber-200 text-amber-700 hover:bg-amber-100'
                                            }`}
                                            aria-label={isActiveFav ? t('taxiCard.favoriteRemove') : t('taxiCard.favoriteAdd')}
                                            title={isActiveFav ? t('taxiCard.favoriteRemove') : t('taxiCard.favoriteAdd')}
                                        >
                                            <Star className={`w-3.5 h-3.5 ${isActiveFav ? 'fill-current' : ''}`} />
                                        </button>
                                        <button
                                            type="button"
                                            onClick={handleToggleSpeak}
                                            className={`px-2.5 py-1 rounded-lg border inline-flex items-center gap-1 font-extrabold transition ${
                                                isSpeaking
                                                    ? 'bg-rose-600 border-rose-600 text-white hover:bg-rose-700'
                                                    : 'bg-indigo-600 border-indigo-600 text-white hover:bg-indigo-700'
                                            }`}
                                            aria-label={isSpeaking ? t('taxiCard.stopAria') : t('taxiCard.speakAria')}
                                        >
                                            {isSpeaking ? <Square className="w-3 h-3 fill-current" /> : <Volume2 className="w-3.5 h-3.5" />}
                                            <span>{isSpeaking ? t('taxiCard.stop') : t('taxiCard.speak')}</span>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setSpeechRate((r) => (r < 1 ? 1.0 : 0.75))}
                                            className={`px-2 py-1 rounded-lg border text-[11px] font-bold transition ${
                                                speechRate < 1
                                                    ? 'bg-amber-200 border-amber-400 text-amber-950'
                                                    : 'bg-white border-amber-200 text-amber-900 hover:bg-amber-100'
                                            }`}
                                            title={t('taxiCard.toggleSpeedTitle')}
                                        >
                                            {speechRate < 1 ? t('taxiCard.slowSpeed') : t('taxiCard.normalSpeed')}
                                        </button>
                                        {phraseLang !== 'en' && (
                                            <button
                                                type="button"
                                                onClick={() => updatePrefs((prev) => ({ ...prev, showRomaji: !prev.showRomaji }))}
                                                className={`px-2 py-1 rounded-lg border text-[11px] font-bold inline-flex items-center gap-1 transition ${
                                                    prefs.showRomaji
                                                        ? 'bg-amber-200 border-amber-400 text-amber-950'
                                                        : 'bg-white border-amber-200 text-amber-900 hover:bg-amber-100'
                                                }`}
                                                title={t('taxiCard.romajiToggleTitle')}
                                            >
                                                <Languages className="w-3 h-3" />
                                                <span>{t('taxiCard.romajiToggle')}</span>
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            onClick={() => copyToClipboard(activeDisplay.text, t('taxiCard.copyPhraseToast'))}
                                            className="px-2.5 py-1 rounded-lg bg-white border border-amber-200 text-amber-900 hover:bg-amber-100 inline-flex items-center gap-1"
                                        >
                                            <Copy className="w-3 h-3" />
                                            <span>{t('taxiCard.copy')}</span>
                                        </button>
                                    </div>
                                </div>
                                <p className="text-2xl sm:text-3xl font-black text-slate-950 leading-snug whitespace-pre-line select-all">
                                    {activeDisplay.text}
                                </p>
                                {prefs.showRomaji && activeDisplay.romaji && (
                                    <p className="text-xs sm:text-sm font-semibold text-amber-900/80 leading-relaxed pt-1 border-t border-amber-200/80">
                                        {activeDisplay.romaji}
                                    </p>
                                )}
                            </div>
                        )}

                        {/* 分類標籤列（含 ⭐ 常用收藏）＋ 全分類快搜 */}
                        <div className="space-y-2">
                            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                                <button
                                    type="button"
                                    onClick={() => handleSelectCategory('favorites')}
                                    className={`px-2.5 py-1.5 rounded-xl text-xs font-extrabold border whitespace-nowrap shrink-0 flex items-center gap-1 transition ${
                                        !phraseSearch.trim() && phraseCategory === 'favorites'
                                            ? 'bg-amber-500 text-white border-amber-500 shadow-xs'
                                            : 'bg-amber-50 text-amber-900 border-amber-200 hover:bg-amber-100'
                                    }`}
                                >
                                    <span>⭐</span>
                                    <span>{t('taxiCard.catFavorites')}</span>
                                    <span className={`text-[10px] px-1 rounded font-mono ${
                                        !phraseSearch.trim() && phraseCategory === 'favorites'
                                            ? 'bg-white/25 text-white'
                                            : 'bg-amber-200/80 text-amber-900'
                                    }`}>
                                        {categoryCounts.favorites || 0}
                                    </span>
                                </button>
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
                                            <span>{t(cat.labelKey, cat.label)}</span>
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
                                    placeholder={t('taxiCard.searchPlaceholder')}
                                    className="w-full pl-8 pr-8 py-1.5 rounded-xl border border-slate-200 bg-slate-50 text-xs font-medium text-slate-800 placeholder:text-slate-400 focus:bg-white focus:border-indigo-400 focus:outline-none transition"
                                />
                                {phraseSearch && (
                                    <button
                                        type="button"
                                        onClick={() => setPhraseSearch('')}
                                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                                        aria-label={t('taxiCard.clearSearch')}
                                    >
                                        <X className="w-3.5 h-3.5" />
                                    </button>
                                )}
                            </div>
                        </div>

                        {/* 常用場景快選 */}
                        {visiblePhraseCards.length === 0 ? (
                            <div className="text-center py-8 px-4 text-xs font-medium text-slate-500 bg-slate-50 rounded-2xl border border-dashed border-slate-200">
                                {phraseSearch.trim()
                                    ? t('taxiCard.emptySearch', { query: phraseSearch.trim() })
                                    : t('taxiCard.emptyFavorites')}
                            </div>
                        ) : (
                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-[34vh] overflow-y-auto pr-0.5">
                                {visiblePhraseCards.map((card) => {
                                    const isFav = favoriteSet.has(card.id);
                                    return (
                                        <button
                                            key={card.id}
                                            type="button"
                                            onClick={() => handleSelectCard(card)}
                                            className={`p-2.5 rounded-xl border text-left text-xs font-bold transition relative ${
                                                activePhrase?.id === card.id
                                                    ? 'bg-indigo-50 border-indigo-400 text-indigo-900'
                                                    : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300'
                                            }`}
                                        >
                                            <span className="mr-1">{card.icon}</span>
                                            <span>{getPhraseTitle(card, lang)}</span>
                                            {isFav && (
                                                <span className="ml-1 text-amber-500" aria-hidden="true">★</span>
                                            )}
                                        </button>
                                    );
                                })}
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
