/**
 * AiAssistantDrawer.jsx
 * T2-1：右下角懸浮 AI 旅遊規劃助手
 * - 預設走 Cloudflare Workers AI (免填 Key)，可選切 BYOK Gemini / OpenAI
 * - 所有修改皆透過「Apply / Discard 變更卡片」確認才寫入，套用後 15 分鐘內可一鍵復原
 */

import React, { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Sparkles, X, Send, Loader2, Check, Ban, RotateCcw, ShieldAlert, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import {
    buildCompactTripContext,
    buildTransitGroundingHint,
    resolveTripBiasCenter,
    verifyAiProposalsWithOsm,
    askTripAssistant,
    applyAiProposal,
} from '../../services/ai/tripAssistantService';
import { placeItemRepo, todoRepo } from '../../services/db';
import { resolveTeamApiBaseUrl } from '../../services/auth/teamAuthService';
import { isEffectivelyOffline } from '../../services/sync/offlineModeService';
import { useTrek } from '../../contexts/TrekContext';
import { useI18n } from '../../i18n';
import { STORAGE_KEYS } from '../../constants/storageKeys';

/**
 * 輕量安全文字格式化（支援 **粗體**、`行內程式碼`、編號清單與項目符號，零 XSS 風險）
 */
function renderInlineFormatting(line) {
    const parts = String(line || '').split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
    return parts.map((part, idx) => {
        if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
            return <strong key={idx} className="font-bold text-slate-900 dark:text-slate-100">{part.slice(2, -2)}</strong>;
        }
        if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
            return <code key={idx} className="px-1 py-0.5 rounded bg-slate-200/70 dark:bg-slate-700 font-mono text-[11px]">{part.slice(1, -1)}</code>;
        }
        return <React.Fragment key={idx}>{part}</React.Fragment>;
    });
}

function FormattedAiMessage({ text }) {
    const lines = String(text || '').split(/\r?\n/);
    return (
        <div className="space-y-1.5">
            {lines.map((rawLine, idx) => {
                const line = rawLine.trim();
                if (!line) return <div key={idx} className="h-1" />;
                const numMatch = line.match(/^(\d+[.)、])\s*(.+)$/);
                if (numMatch) {
                    return (
                        <div key={idx} className="flex items-start gap-1.5 pl-0.5">
                            <span className="font-bold text-indigo-600 shrink-0 font-mono">{numMatch[1]}</span>
                            <span className="flex-1 min-w-0 break-words">{renderInlineFormatting(numMatch[2])}</span>
                        </div>
                    );
                }
                const bulletMatch = line.match(/^[-•*]\s+(.+)$/);
                if (bulletMatch) {
                    return (
                        <div key={idx} className="flex items-start gap-1.5 pl-1">
                            <span className="text-indigo-500 font-bold shrink-0">•</span>
                            <span className="flex-1 min-w-0 break-words">{renderInlineFormatting(bulletMatch[1])}</span>
                        </div>
                    );
                }
                return <p key={idx} className="break-words">{renderInlineFormatting(line)}</p>;
            })}
        </div>
    );
}

const UNDO_WINDOW_MS = 15 * 60 * 1000;

export default function AiAssistantDrawer() {
    const { activeTrip, dayPlans = [], refreshTrips, isSharedView } = useTrek();
    const { t } = useI18n();
    const [isOpen, setIsOpen] = useState(false);
    const [isScrolling, setIsScrolling] = useState(false);
    const isScrollingRef = useRef(false);
    const scrollIdleTimerRef = useRef(null);
    const applyingProposalIdsRef = useRef(new Set());

    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        const onOpen = () => setIsOpen(true);
        window.addEventListener('treklite:open-ai-assistant', onOpen);
        return () => window.removeEventListener('treklite:open-ai-assistant', onOpen);
    }, []);

    // RM-04：以 capture 捕獲全站（含內嵌容器）捲動；僅在行動端 (< 768px) 啟用並防重複觸發重渲染
    useEffect(() => {
        if (isOpen || typeof window === 'undefined') {
            isScrollingRef.current = false;
            setIsScrolling(false);
            return undefined;
        }
        const onScroll = () => {
            if (window.innerWidth >= 768) return;
            if (!isScrollingRef.current) {
                isScrollingRef.current = true;
                setIsScrolling(true);
            }
            if (scrollIdleTimerRef.current) clearTimeout(scrollIdleTimerRef.current);
            scrollIdleTimerRef.current = setTimeout(() => {
                isScrollingRef.current = false;
                setIsScrolling(false);
            }, 600);
        };
        window.addEventListener('scroll', onScroll, { passive: true, capture: true });
        return () => {
            window.removeEventListener('scroll', onScroll, { capture: true });
            if (scrollIdleTimerRef.current) {
                clearTimeout(scrollIdleTimerRef.current);
                scrollIdleTimerRef.current = null;
            }
        };
    }, [isOpen]);
    const [provider, setProvider] = useState('workers-ai');
    const [byokKey, setByokKey] = useState(() => {
        try {
            // FE-P0-2：改用 sessionStorage 儲存 BYOK 金鑰並主動清除舊版 localStorage 明文殘留
            const legacy = window.localStorage.getItem(STORAGE_KEYS.AI_ASSISTANT_BYOK);
            if (legacy) {
                window.sessionStorage.setItem(STORAGE_KEYS.AI_ASSISTANT_BYOK, legacy);
                window.localStorage.removeItem(STORAGE_KEYS.AI_ASSISTANT_BYOK);
            }
            return window.sessionStorage.getItem(STORAGE_KEYS.AI_ASSISTANT_BYOK) || '';
        } catch {
            return '';
        }
    });
    const [privacyAccepted, setPrivacyAccepted] = useState(() => {
        try { return window.localStorage.getItem(STORAGE_KEYS.AI_PRIVACY_OK) === '1'; } catch { return false; }
    });
    const [input, setInput] = useState('');
    const [isSending, setIsSending] = useState(false);
    const [progressStage, setProgressStage] = useState('');
    const [remainingToday, setRemainingToday] = useState(null);
    const [aiSearchBound, setAiSearchBound] = useState(false);
    const [includeDocs, setIncludeDocs] = useState(true);
    const welcomeText = t('ai.welcome');
    const createWelcomeMessage = () => ({
        id: 'welcome',
        role: 'assistant',
        text: welcomeText,
        proposals: [],
    });
    const [messages, setMessages] = useState([createWelcomeMessage()]);
    // proposalId -> { status: 'applied'|'discarded'|'undone', appliedAt?, undoFn? }
    const [proposalStates, setProposalStates] = useState({});
    const listRef = useRef(null);
    const prevTripIdRef = useRef(activeTrip?.id || null);

    // 切換行程時自動清空對話記憶，避免跨行程上下文污染
    useEffect(() => {
        const nextId = activeTrip?.id || null;
        if (prevTripIdRef.current !== nextId) {
            prevTripIdRef.current = nextId;
            setMessages([{
                id: 'welcome',
                role: 'assistant',
                text: welcomeText,
                proposals: [],
            }]);
            setProposalStates({});
        }
    }, [activeTrip?.id, welcomeText]);

    useEffect(() => {
        if (isOpen && listRef.current) {
            listRef.current.scrollTop = listRef.current.scrollHeight;
        }
    }, [messages, isOpen, progressStage]);

    // F6：監聽來自行程健檢等工具的按需 AI 提問事件（僅開啟抽屜並預填提示，不自動送出）
    useEffect(() => {
        const handler = (ev) => {
            const prompt = String(ev?.detail?.prompt || '').trim();
            if (!prompt) return;
            setIsOpen(true);
            setInput(prompt);
        };
        window.addEventListener('ltp-open-ai-with-prompt', handler);
        return () => window.removeEventListener('ltp-open-ai-with-prompt', handler);
    }, []);

    useEffect(() => {
        if (!isOpen) return undefined;
        const base = resolveTeamApiBaseUrl();
        if (!base) return undefined;
        const controller = new AbortController();
        fetch(`${base}/api/v1/health`, { signal: controller.signal })
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => {
                if (data) setAiSearchBound(Boolean(data.aiSearchBound));
            })
            .catch(() => {});
        return () => controller.abort();
    }, [isOpen]);

    if (isSharedView) return null;

    const handleSaveByokKey = (val) => {
        setByokKey(val);
        try {
            window.localStorage.removeItem(STORAGE_KEYS.AI_ASSISTANT_BYOK);
            if (val) window.sessionStorage.setItem(STORAGE_KEYS.AI_ASSISTANT_BYOK, val);
            else window.sessionStorage.removeItem(STORAGE_KEYS.AI_ASSISTANT_BYOK);
        } catch { /* ignore */ }
    };

    const handleAcceptPrivacy = () => {
        setPrivacyAccepted(true);
        try { window.localStorage.setItem(STORAGE_KEYS.AI_PRIVACY_OK, '1'); } catch { /* ignore */ }
    };

    const handleClearChat = () => {
        setMessages([createWelcomeMessage()]);
        setProposalStates({});
        toast.info(t('ai.clearChatDone'));
    };

    const handleSend = async (e) => {
        e?.preventDefault();
        const trimmed = input.trim();
        if (!trimmed || isSending) return;
        if (isEffectivelyOffline()) {
            toast.info('離線模式無法呼叫 AI 助手，請於恢復連線後再試');
            return;
        }
        if (!privacyAccepted) {
            toast.warning('請先確認隱私說明後再傳送對話');
            return;
        }

        // 取先前有效多輪對話（排除歡迎語與錯誤訊息，最多 6 輪 = 12 則）
        const priorHistory = messages
            .filter((m) => m.id !== 'welcome' && !String(m.id || '').startsWith('err_') && (m.role === 'user' || m.role === 'assistant'))
            .map((m) => ({ role: m.role, content: m.text }));

        const requestTripId = activeTrip?.id || null;
        const userMsg = { id: `u_${Date.now()}`, role: 'user', text: trimmed };
        setMessages((prev) => [...prev, userMsg]);
        setInput('');
        setIsSending(true);
        setProgressStage('reading');

        try {
            const [places, todos] = activeTrip
                ? await Promise.all([
                    placeItemRepo.getByTrip(activeTrip.id).catch(() => []),
                    todoRepo.getByTrip(activeTrip.id).catch(() => []),
                ])
                : [[], []];
            const baseContext = buildCompactTripContext({ activeTrip, dayPlans, places, todos });
            setProgressStage('transit');
            const transitHint = await buildTransitGroundingHint(trimmed, places, dayPlans, activeTrip).catch(() => '');
            const tripContext = transitHint ? `${baseContext}\n\n${transitHint}` : baseContext;
            setProgressStage('thinking');
            const res = await askTripAssistant({
                provider,
                byokApiKey: byokKey,
                message: trimmed,
                tripContext,
                history: priorHistory,
                includeDocs: provider === 'workers-ai' && aiSearchBound && includeDocs,
            });
            // 若在 AI 請求飛行期間使用者已切換旅程，安全捨棄舊旅程回覆避免跨行程串台
            if (prevTripIdRef.current !== requestTripId) return;
            const biasCenter = resolveTripBiasCenter(activeTrip, places);
            let verifiedProposals = res.proposals || [];
            if (verifiedProposals.length > 0) {
                setProgressStage('verifying');
                verifiedProposals = await verifyAiProposalsWithOsm(verifiedProposals, biasCenter).catch(() => verifiedProposals);
            }
            if (prevTripIdRef.current !== requestTripId) return;
            if (typeof res.remainingToday === 'number') setRemainingToday(res.remainingToday);
            setMessages((prev) => [
                ...prev,
                {
                    id: `a_${Date.now()}`,
                    role: 'assistant',
                    text: res.reply || '已整理建議如下：',
                    proposals: verifiedProposals,
                    docSources: res.docSources || [],
                    grounding: res.grounding || null,
                    model: res.model || null,
                },
            ]);
        } catch (err) {
            if (prevTripIdRef.current !== requestTripId) return;
            toast.error(err.message);
            setMessages((prev) => [
                ...prev,
                { id: `err_${Date.now()}`, role: 'assistant', text: `⚠️ ${err.message}`, proposals: [] },
            ]);
        } finally {
            setIsSending(false);
            setProgressStage('');
        }
    };

    const handleApplyProposal = async (prop) => {
        if (!prop?.id || applyingProposalIdsRef.current.has(prop.id)) return;
        applyingProposalIdsRef.current.add(prop.id);
        try {
            const undoFn = await applyAiProposal(prop, { activeTrip, dayPlans, refreshTrips });
            setProposalStates((prev) => ({
                ...prev,
                [prop.id]: { status: 'applied', appliedAt: Date.now(), undoFn },
            }));
            toast.success(`已套用：${prop.summary}`);
        } catch (err) {
            toast.error(`套用失敗：${err.message}`);
        } finally {
            applyingProposalIdsRef.current.delete(prop.id);
        }
    };

    const handleUndoProposal = async (propId) => {
        const st = proposalStates[propId];
        if (!st?.undoFn) return;
        if (Date.now() - (st.appliedAt || 0) > UNDO_WINDOW_MS) {
            toast.warning('已超過 15 分鐘復原時限');
            return;
        }
        try {
            await st.undoFn();
            setProposalStates((prev) => ({
                ...prev,
                [propId]: { status: 'undone' },
            }));
            toast.info('已復原該筆 AI 變更');
        } catch (err) {
            toast.error(`復原失敗：${err.message}`);
        }
    };

    const actionBadge = {
        add_place: t('ai.badgeAddPlace'),
        add_todo: t('ai.badgeAddTodo'),
        add_expense: t('ai.badgeAddExpense'),
        add_collection: t('ai.badgeAddCollection'),
    };

    return (
        <>
            {/* 懸浮開啟按鈕（僅桌面版顯示；手機版已整合至頂部 TrekHeader 釋放右下角黃金拇指區） */}
            {!isOpen && (
                <button
                    type="button"
                    onClick={() => setIsOpen(true)}
                    title={t('ai.openTitle')}
                    aria-label={t('ai.fabLabel')}
                    className={`hidden md:flex fixed bottom-6 right-6 z-[60] items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-full bg-gradient-to-r from-violet-600/95 to-indigo-600/95 hover:from-violet-500 hover:to-indigo-500 text-white text-xs font-extrabold shadow-lg shadow-indigo-600/30 transition-all duration-200 active:scale-95 ${
                        isScrolling ? 'opacity-40 scale-90 pointer-events-none md:opacity-100 md:scale-100 md:pointer-events-auto' : 'opacity-100 scale-100'
                    }`}
                >
                    <Sparkles className="w-4 h-4 shrink-0" />
                    <span>{t('ai.fabLabel')}</span>
                </button>
            )}

            {isOpen && typeof document !== 'undefined' && document.body && createPortal(
                <div className="fixed inset-0 z-[85] bg-black/40 backdrop-blur-xs flex justify-end overscroll-contain" onClick={() => setIsOpen(false)}>
                    <div
                        className="w-full max-w-md bg-white dark:bg-slate-900 h-[100dvh] shadow-2xl flex flex-col overflow-hidden pb-safe"
                        onClick={(e) => e.stopPropagation()}
                    >
                        {/* Header */}
                        <div className="px-4 py-3.5 bg-gradient-to-r from-slate-900 to-indigo-950 text-white flex items-center justify-between">
                            <div className="flex items-center gap-2">
                                <Sparkles className="w-5 h-5 text-violet-400" />
                                <div>
                                    <h2 className="text-sm font-extrabold">{t('ai.drawerTitle')}</h2>
                                    <p className="text-[10px] text-slate-300">
                                        {t('ai.drawerSubtitle')}
                                        {remainingToday !== null ? t('ai.remainingToday', { count: remainingToday }) : ''}
                                    </p>
                                </div>
                            </div>
                            <div className="flex items-center gap-1">
                                {messages.length > 1 && (
                                    <button
                                        type="button"
                                        onClick={handleClearChat}
                                        disabled={isSending}
                                        title={t('ai.clearChat')}
                                        className="p-1.5 rounded-lg hover:bg-white/10 text-slate-300 hover:text-white disabled:opacity-40 transition"
                                    >
                                        <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                )}
                                <button type="button" onClick={() => setIsOpen(false)} className="p-1 rounded-lg hover:bg-white/10">
                                    <X className="w-4 h-4" />
                                </button>
                            </div>
                        </div>

                        {/* Engine Selector */}
                        <div className="px-3.5 py-2 bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 flex flex-wrap items-center gap-2 text-[11px]">
                            <select
                                value={provider}
                                onChange={(e) => setProvider(e.target.value)}
                                className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 font-bold text-slate-700 dark:text-slate-200"
                            >
                                <option value="workers-ai">{t('ai.providerWorkersAi')}</option>
                                <option value="gemini">🔑 Gemini 3 Flash</option>
                                <option value="openai">🔑 OpenAI GPT-5.4 mini</option>
                            </select>
                            {provider !== 'workers-ai' && (
                                <input
                                    type="password"
                                    value={byokKey}
                                    onChange={(e) => handleSaveByokKey(e.target.value)}
                                    placeholder={t('ai.byokPlaceholder')}
                                    className="flex-1 min-w-[140px] px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-[11px]"
                                />
                            )}
                            {provider === 'workers-ai' && aiSearchBound && (
                                <label className="w-full flex items-center gap-1.5 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 cursor-pointer pt-0.5">
                                    <input
                                        type="checkbox"
                                        checked={includeDocs}
                                        onChange={(e) => setIncludeDocs(e.target.checked)}
                                        className="rounded border-slate-300 text-indigo-600"
                                    />
                                    <span>{t('ai.includeDocsToggle')}</span>
                                </label>
                            )}
                        </div>

                        {/* Privacy Consent Banner */}
                        {!privacyAccepted && (
                            <div className="mx-3.5 mt-3 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-100 space-y-2">
                                <div className="flex items-start gap-2">
                                    <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                                    <p className="leading-relaxed">
                                        {t('ai.privacyBody')}
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    onClick={handleAcceptPrivacy}
                                    className="w-full py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold"
                                >
                                    {t('ai.privacyAccept')}
                                </button>
                            </div>
                        )}

                        {/* Messages */}
                        <div ref={listRef} className="flex-1 overflow-y-auto p-3.5 space-y-3">
                            {messages.map((m) => (
                                <div key={m.id} className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}>
                                    <div
                                        className={`max-w-[88%] px-3 py-2 rounded-2xl text-xs leading-relaxed ${
                                            m.role === 'user'
                                                ? 'bg-indigo-600 text-white rounded-br-sm whitespace-pre-wrap'
                                                : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-bl-sm'
                                        }`}
                                    >
                                        {m.id === 'welcome'
                                            ? welcomeText
                                            : m.role === 'user'
                                                ? m.text
                                                : <FormattedAiMessage text={m.text} />}
                                    </div>

                                    {(m.grounding || m.model) && m.role === 'assistant' && m.id !== 'welcome' && (
                                        <div className="mt-1 flex flex-wrap items-center gap-1 max-w-[88%] text-[10px]">
                                            {m.grounding?.d1Facts && (
                                                <span className="px-1.5 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200/80 font-semibold">
                                                    ✓ {t('ai.badgeTripFacts')}
                                                </span>
                                            )}
                                            {m.grounding?.transitousVerified && (
                                                <span className="px-1.5 py-0.5 rounded-md bg-sky-50 text-sky-700 border border-sky-200/80 font-semibold">
                                                    ✓ {t('ai.badgeTransitous')}
                                                </span>
                                            )}
                                            {m.model && (
                                                <span className="px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-500 font-mono">
                                                    {String(m.model).split('/').pop()}
                                                </span>
                                            )}
                                        </div>
                                    )}

                                    {Array.isArray(m.docSources) && m.docSources.length > 0 && (
                                        <div className="mt-1.5 flex flex-wrap items-center gap-1 max-w-[88%]">
                                            <span className="text-[10px] font-bold text-slate-500">{t('ai.docSourcesTitle')}</span>
                                            {m.docSources.map((src, sIdx) => (
                                                <span
                                                    key={`${src.filename}-${sIdx}`}
                                                    className="px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 text-[10px] font-mono font-semibold text-indigo-700"
                                                    title={src.snippet || ''}
                                                >
                                                    {src.filename}
                                                </span>
                                            ))}
                                        </div>
                                    )}

                                    {Array.isArray(m.proposals) && m.proposals.length > 0 && (
                                        <div className="w-full mt-2 space-y-2">
                                            {m.proposals.map((prop) => {
                                                const st = proposalStates[prop.id];
                                                return (
                                                    <div key={prop.id} className="p-2.5 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/50 text-xs space-y-2">
                                                        <div className="flex items-center justify-between gap-2">
                                                            <div className="flex items-center gap-1.5 flex-wrap">
                                                                <span className="px-1.5 py-0.5 rounded bg-indigo-600 text-white text-[10px] font-bold">
                                                                    {actionBadge[prop.action] || prop.action}
                                                                </span>
                                                                {prop.osmVerified === true && (
                                                                    <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                                                                        ✓ {t('ai.badgeOsmVerified')}
                                                                    </span>
                                                                )}
                                                                {prop.osmVerified === false && (
                                                                    <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">
                                                                        ⚠️ {t('ai.badgeOsmUnverified')}
                                                                    </span>
                                                                )}
                                                            </div>
                                                            {st?.status === 'applied' && (
                                                                <span className="text-[10px] font-bold text-emerald-700">{t('ai.statusApplied')}</span>
                                                            )}
                                                            {st?.status === 'discarded' && (
                                                                <span className="text-[10px] font-bold text-slate-400">{t('ai.statusDiscarded')}</span>
                                                            )}
                                                            {st?.status === 'undone' && (
                                                                <span className="text-[10px] font-bold text-amber-700">{t('ai.statusUndone')}</span>
                                                            )}
                                                        </div>
                                                        <div className="font-bold text-slate-800 dark:text-slate-100">{prop.summary}</div>
                                                        <div className="flex items-center gap-1.5">
                                                            {!st && (
                                                                <>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handleApplyProposal(prop)}
                                                                        className="flex-1 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold flex items-center justify-center gap-1"
                                                                    >
                                                                        <Check className="w-3.5 h-3.5" />
                                                                        <span>{t('ai.apply')}</span>
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => setProposalStates((p) => ({ ...p, [prop.id]: { status: 'discarded' } }))}
                                                                        className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-slate-600 font-bold flex items-center gap-1"
                                                                    >
                                                                        <Ban className="w-3 h-3" />
                                                                        <span>{t('ai.skip')}</span>
                                                                    </button>
                                                                </>
                                                            )}
                                                            {st?.status === 'applied' && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => handleUndoProposal(prop.id)}
                                                                    className="px-2.5 py-1 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-800 font-bold flex items-center gap-1"
                                                                >
                                                                    <RotateCcw className="w-3 h-3" />
                                                                    <span>{t('ai.undo15m')}</span>
                                                                </button>
                                                            )}
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            ))}
                            {isSending && (
                                <div className="flex items-start">
                                    <div className="px-3 py-2 rounded-2xl rounded-bl-sm bg-indigo-50 border border-indigo-100 text-indigo-700 text-xs flex items-center gap-2 font-medium">
                                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                                        <span>
                                            {progressStage === 'reading'
                                                ? t('ai.stageReading')
                                                : progressStage === 'transit'
                                                    ? t('ai.stageTransit')
                                                    : progressStage === 'verifying'
                                                        ? t('ai.stageVerifying')
                                                        : t('ai.stageThinking')}
                                        </span>
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Quick Prompt Starter Chips */}
                        {messages.length <= 1 && privacyAccepted && !isSending && (
                            <div className="px-3.5 pb-2 flex flex-wrap gap-1.5 bg-white dark:bg-slate-900">
                                {[
                                    t('ai.promptOptimize', '✨ 優化今日動線與節奏'),
                                    t('ai.promptRainy', '☔ 推薦雨天備案行程'),
                                    t('ai.promptDinner', '🍜 推薦飯店周邊晚餐'),
                                    t('ai.promptAudit', '💰 健檢預算與遺漏預訂'),
                                ].map((prompt) => (
                                    <button
                                        key={prompt}
                                        type="button"
                                        onClick={() => setInput(prompt.replace(/^[^\p{L}\p{N}]+/u, '').trim())}
                                        className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-900/50 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 transition"
                                    >
                                        {prompt}
                                    </button>
                                ))}
                            </div>
                        )}

                        {/* Input */}
                        <form onSubmit={handleSend} className="p-3 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center gap-2">
                            <input
                                type="text"
                                value={input}
                                onChange={(e) => setInput(e.target.value)}
                                placeholder={t('ai.inputPlaceholder')}
                                disabled={isSending || !privacyAccepted}
                                className="flex-1 px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:bg-slate-100 dark:disabled:bg-slate-800/50"
                            />
                            <button
                                type="submit"
                                disabled={isSending || !privacyAccepted || !input.trim()}
                                className="p-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-40"
                            >
                                {isSending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                            </button>
                        </form>
                    </div>
                </div>,
                document.body
            )}
        </>
    );
}
