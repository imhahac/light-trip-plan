/**
 * ShareButton.jsx ── 分享行程按鈕
 *
 * 支援將當前旅程透過 Cloudflare Worker 建立唯讀分享連結，
 * 或在未設定 Worker 時自動降級為系統原生分享 (Web Share API) 與剪貼簿文字摘要。
 */
import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { Share2, Check, Loader2, X, Radio, UserPlus, Camera, Lock, Eye, Pencil, Copy } from 'lucide-react';
import { toast } from 'sonner';
import { createShareSnapshot, buildFilteredShareSnapshot } from '../services/shareService';
import { copyToClipboard } from '../utils/clipboard';
import { getStoredApiSyncConfig, createLiveShareLink } from '../services/api/ingestApiService';
import {
    getStoredTeamJwt,
    getStoredTeamUser,
    resolveTeamApiBaseUrl,
    createTripInviteLink,
    buildInviteLinkUrl,
} from '../services/auth/teamAuthService';
import { packingRepo, expenseRepo, placeItemRepo } from '../services/db';
import { useFilterContext } from '../contexts/FilterContext';
import { useTicketDataContext } from '../contexts/DataContext';
import { useTrek } from '../contexts/TrekContext';
import { useI18n } from '../i18n';

const PROXY_BASE = (import.meta.env.VITE_FLIGHT_PROXY_URL || 'https://flight-api-proxy.imhahac.workers.dev').replace(/\/+$/, '');

export default function ShareButton({ variant = 'default', className = '' }) {
    const { t } = useI18n();
    const [isSharing, setIsSharing] = useState(false);
    const [isCreatingLive, setIsCreatingLive] = useState(false);
    const [isDisablingLive, setIsDisablingLive] = useState(false);
    const [isCreatingInvite, setIsCreatingInvite] = useState(false);
    const [shareMode, setShareMode] = useState('collab'); // 'collab' | 'live' | 'snapshot'
    const [inviteRole, setInviteRole] = useState('editor');
    const [copied, setCopied] = useState(false);
    const [showOptions, setShowOptions] = useState(false);
    const [lastGeneratedLink, setLastGeneratedLink] = useState(null); // { url, label }
    const [shareScopes, setShareScopes] = useState({
        includeMap: true,
        includeBookings: true,
        includePacking: false,
        includeCosts: false,
    });
    const { filteredItinerary, safeHotels, safeActivities } = useFilterContext();
    const { tripLabels } = useTicketDataContext();
    const { activeTrip, dayPlans, reservations } = useTrek();

    const tryCopyLinkSilently = async (url) => {
        if (navigator?.clipboard?.writeText) {
            try {
                await navigator.clipboard.writeText(url);
                return true;
            } catch {
                // fallback below (Safari/iOS after async fetch)
            }
        }
        if (typeof document !== 'undefined' && document.body) {
            try {
                const ta = document.createElement('textarea');
                ta.value = url;
                ta.setAttribute('readonly', '');
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.select();
                const ok = Boolean(document.execCommand('copy'));
                document.body.removeChild(ta);
                return ok;
            } catch {
                return false;
            }
        }
        return false;
    };

    const handleCreateLiveShare = async () => {
        const cfg = getStoredApiSyncConfig();
        const endpointUrl = resolveTeamApiBaseUrl(cfg?.endpointUrl || '');
        const hasTeamSession = Boolean(getStoredTeamUser());
        const teamJwt = getStoredTeamJwt().trim();
        // 已登入團隊帳號時優先使用團隊 JWT/Cookie，避免本機舊唯讀子金鑰 (ltp_sk_) 覆蓋導致 403
        const apiToken = hasTeamSession ? teamJwt : (cfg?.apiToken || teamJwt || '').trim();
        if (!endpointUrl || (!apiToken && !hasTeamSession)) {
            toast.error(t('shareModal.liveNeedAuth'));
            return;
        }
        const channel = (activeTrip?.syncChannel || cfg?.channel || 'default').trim() || 'default';
        setIsCreatingLive(true);
        try {
            const res = await createLiveShareLink({
                endpointUrl,
                apiToken,
                channel,
                enabled: true,
                includeCosts: shareScopes.includeCosts,
            });
            if (!res?.liveShareToken) throw new Error(t('shareModal.liveToastFailed'));
            const baseUrl = `${window.location.origin}${window.location.pathname}`;
            const liveUrl = `${baseUrl}?live=${encodeURIComponent(res.liveShareToken)}&ch=${encodeURIComponent(channel)}`;
            const copiedOk = await tryCopyLinkSilently(liveUrl);
            setLastGeneratedLink({ url: liveUrl, label: t('shareModal.liveHeading') });
            if (copiedOk) {
                toast.success(
                    shareScopes.includeCosts
                        ? t('shareModal.liveToastCopiedWithCosts')
                        : t('shareModal.liveToastCopiedNoCosts')
                );
            } else {
                toast.info(t('shareModal.liveToastCreated'));
            }
        } catch (err) {
            toast.error(err.message || t('shareModal.liveToastFailed'));
        } finally {
            setIsCreatingLive(false);
        }
    };

    const handleDisableLiveShare = async () => {
        const cfg = getStoredApiSyncConfig();
        const endpointUrl = resolveTeamApiBaseUrl(cfg?.endpointUrl || '');
        const hasTeamSession = Boolean(getStoredTeamUser());
        const teamJwt = getStoredTeamJwt().trim();
        const apiToken = hasTeamSession ? teamJwt : (cfg?.apiToken || teamJwt || '').trim();
        if (!endpointUrl || (!apiToken && !hasTeamSession)) {
            toast.error(t('shareModal.liveNeedAuth'));
            return;
        }
        const channel = (activeTrip?.syncChannel || cfg?.channel || 'default').trim() || 'default';
        setIsDisablingLive(true);
        try {
            await createLiveShareLink({
                endpointUrl,
                apiToken,
                channel,
                enabled: false,
                includeCosts: false,
            });
            setLastGeneratedLink(null);
            toast.success(t('shareModal.liveDisabledToast'));
        } catch (err) {
            toast.error(err.message || t('shareModal.liveDisableFailed'));
        } finally {
            setIsDisablingLive(false);
        }
    };

    const handleCreateCollabInvite = async () => {
        const cfg = getStoredApiSyncConfig();
        const endpointUrl = resolveTeamApiBaseUrl(cfg?.endpointUrl || '');
        const hasTeamSession = Boolean(getStoredTeamUser());
        const teamJwt = getStoredTeamJwt().trim();
        const fallbackToken = (cfg?.apiToken || '').trim();
        if (!endpointUrl || (!hasTeamSession && !teamJwt && !fallbackToken)) {
            setShowOptions(false);
            toast.info(t('shareModal.collabNeedAuth'));
            window.dispatchEvent(new CustomEvent('treklite:open-team-auth'));
            return;
        }
        const channel = (activeTrip?.syncChannel || cfg?.channel || 'default').trim() || 'default';
        setIsCreatingInvite(true);
        try {
            const invite = await createTripInviteLink({
                channel,
                role: inviteRole,
                maxUses: 10,
                expiresInDays: 7,
                endpointUrl,
                // 已登入團隊帳號時不帶 cfg.apiToken，避免覆蓋團隊 JWT/Cookie
                adminToken: hasTeamSession ? '' : fallbackToken,
            });
            const inviteUrl = buildInviteLinkUrl(invite.code, channel);
            const copiedOk = await tryCopyLinkSilently(inviteUrl);
            setLastGeneratedLink({ url: inviteUrl, label: `${t('shareModal.collabTabLabel')} (${invite.code})` });
            if (copiedOk) {
                setCopied(true);
                setTimeout(() => setCopied(false), 3000);
                toast.success(t('shareModal.collabToastCopied'), {
                    description: t('shareModal.collabToastCopiedDesc', {
                        channel,
                        role: inviteRole === 'viewer' ? t('shareModal.roleViewerLabel') : t('shareModal.roleEditorLabel'),
                        code: invite.code,
                    }),
                });
            } else {
                toast.info(t('shareModal.collabToastCreated'));
            }
        } catch (err) {
            toast.error(err.message || t('shareModal.collabToastFailed'));
        } finally {
            setIsCreatingInvite(false);
        }
    };

    const handleShare = async () => {
        setIsSharing(true);
        try {
            // 1. 若有配置 Cloudflare Worker，走雲端快照連結分享
            if (PROXY_BASE) {
                let tripToShare = activeTrip;
                if (!tripToShare && filteredItinerary?.length > 0) {
                    const firstItin = filteredItinerary[0];
                    const seg = firstItin.segments?.[0];
                    tripToShare = {
                        id: `trip_shared_${Date.now()}`,
                        title: firstItin.customLabel || (seg?.airline && seg?.flightNo ? `${seg.airline} ${seg.flightNo} 旅程` : '精彩旅程'),
                        startDate: firstItin.tripStartAt ? firstItin.tripStartAt.slice(0, 10) : new Date().toISOString().slice(0, 10),
                        endDate: firstItin.tripEndAt ? firstItin.tripEndAt.slice(0, 10) : new Date().toISOString().slice(0, 10),
                        baseCurrency: 'TWD',
                        budget: firstItin.totalCostTWD || 0,
                        status: 'planning',
                        createdAt: Date.now(),
                        updatedAt: Date.now()
                    };
                }

                const [places, packingItems, expenses] = await Promise.all([
                    shareScopes.includeMap && tripToShare?.id ? placeItemRepo.getByTrip(tripToShare.id).catch(() => []) : Promise.resolve([]),
                    shareScopes.includePacking && tripToShare?.id ? packingRepo.getByTrip(tripToShare.id).catch(() => []) : Promise.resolve([]),
                    shareScopes.includeCosts && tripToShare?.id ? expenseRepo.getByTrip(tripToShare.id).catch(() => []) : Promise.resolve([]),
                ]);

                const snapshot = buildFilteredShareSnapshot(
                    {
                        trip: tripToShare,
                        itinerary: filteredItinerary,
                        tripLabels,
                        hotels: safeHotels,
                        activities: safeActivities,
                        dayPlans: dayPlans || [],
                        places,
                        reservations: reservations || [],
                        packingItems,
                        expenses,
                        createdAt: new Date().toISOString(),
                    },
                    shareScopes
                );

                const id = await createShareSnapshot(snapshot);
                const shareUrl = `${window.location.origin}${window.location.pathname}?view=${id}`;
                const copiedOk = await tryCopyLinkSilently(shareUrl);
                setLastGeneratedLink({ url: shareUrl, label: t('shareModal.snapshotHeading') });
                if (copiedOk) {
                    setCopied(true);
                    toast.success(t('shareModal.snapshotToastCopied'), {
                        description: t('shareModal.snapshotToastCopiedDesc'),
                    });
                    setTimeout(() => setCopied(false), 3000);
                } else {
                    toast.info(t('shareModal.snapshotToastCopied'));
                }
                return;
            }

            // 2. 備援方案 A：原生 Web Share API（手機或 macOS 支援原生分享）
            const tripTitle = activeTrip?.title || '精彩旅程';
            const tripDates = activeTrip?.startDate && activeTrip?.endDate 
                ? `${activeTrip.startDate} ~ ${activeTrip.endDate}`
                : '';
            const shareText = `🎒 【${tripTitle}】\n${tripDates ? `📅 日期：${tripDates}\n` : ''}🔗 行程連結：${window.location.href}`;

            if (navigator.share) {
                try {
                    await navigator.share({
                        title: tripTitle,
                        text: shareText,
                        url: window.location.href
                    });
                    setCopied(true);
                    toast.success('已開啟分享選單！');
                    setTimeout(() => setCopied(false), 3000);
                    return;
                } catch (shareErr) {
                    if (shareErr.name === 'AbortError') return; // 使用者主動取消
                }
            }

            // 3. 備援方案 B：直接複製行程純文字摘要至剪貼簿
            await navigator.clipboard.writeText(shareText);
            setCopied(true);
            toast.success('行程資訊已複製到剪貼簿！', {
                description: '可直接貼上傳送給同行旅伴。'
            });
            setTimeout(() => setCopied(false), 3000);
        } catch (err) {
            toast.error(t('shareModal.shareFailed'), { description: err.message });
        } finally {
            setIsSharing(false);
        }
    };

    // 樣式判斷：Header 專用深色風格 vs 預設淺色風格
    const isHeader = variant === 'header';

    const headerClasses = isSharing
        ? 'bg-indigo-500/10 text-indigo-300 border-indigo-500/20'
        : copied
            ? 'bg-emerald-500/25 text-emerald-200 border-emerald-400/40'
            : 'bg-indigo-500/25 hover:bg-indigo-500/40 text-indigo-100 hover:text-white border-indigo-400/30 hover:border-indigo-300/50 shadow-xs';

    const defaultClasses = isSharing
        ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
        : copied
            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
            : 'bg-indigo-50 border-indigo-200 text-indigo-700 hover:bg-indigo-100';

    const busy = isSharing || isCreatingLive || isCreatingInvite;
    const activeChannel = (activeTrip?.syncChannel || getStoredApiSyncConfig()?.channel || 'default').trim() || 'default';

    return (
        <div className="relative inline-flex items-center">
            <button
                type="button"
                onClick={() => setShowOptions(true)}
                disabled={busy}
                title={t('shareModal.btnTitle')}
                className={`flex items-center gap-1.5 px-2.5 py-1 text-xs font-bold rounded-lg border transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed ${
                    isHeader ? headerClasses : defaultClasses
                } ${className}`}
            >
                {busy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : copied ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                    <Share2 className="w-3.5 h-3.5" />
                )}
                <span>{copied ? t('shareModal.btnCopied') : busy ? t('shareModal.btnCreating') : t('shareModal.btnLabel')}</span>
            </button>

            {showOptions && (typeof document !== 'undefined' && document.body
                ? createPortal(
                    <div
                        className="fixed inset-0 z-[90] bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4"
                        onClick={() => {
                            setShowOptions(false);
                            setLastGeneratedLink(null);
                        }}
                    >
                        <div
                            className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl overflow-hidden text-xs text-slate-700 dark:text-slate-200"
                            onClick={(e) => e.stopPropagation()}
                        >
                            {/* 標題列 */}
                            <div className="flex items-center justify-between px-4 py-3.5 border-b border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900">
                                <div className="min-w-0">
                                    <h3 className="font-black text-sm text-slate-900 dark:text-white flex items-center gap-1.5">
                                        <Share2 className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                                        <span>{t('shareModal.title')}</span>
                                    </h3>
                                    <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                        {activeTrip?.title || t('shareModal.defaultTripTitle')} · {t('shareModal.channelLabel')} <span className="font-mono font-bold">{activeChannel}</span>
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setShowOptions(false);
                                        setLastGeneratedLink(null);
                                    }}
                                    aria-label={t('shareModal.closeAria')}
                                    className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-1 rounded-lg hover:bg-slate-200/60 dark:hover:bg-slate-800 transition"
                                >
                                    <X className="w-4 h-4" />
                                </button>
                            </div>

                            {/* 三種分享模式選擇器 */}
                            <div className="p-4 space-y-3.5">
                                <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80">
                                    {[
                                        {
                                            id: 'collab',
                                            label: t('shareModal.collabTabLabel'),
                                            sub: t('shareModal.collabTabSub'),
                                            icon: UserPlus,
                                            activeClass: 'bg-white dark:bg-slate-900 text-violet-700 dark:text-violet-300 shadow-xs ring-1 ring-violet-200 dark:ring-violet-800',
                                        },
                                        {
                                            id: 'live',
                                            label: t('shareModal.liveTabLabel'),
                                            sub: t('shareModal.liveTabSub'),
                                            icon: Radio,
                                            activeClass: 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 shadow-xs ring-1 ring-emerald-200 dark:ring-emerald-800',
                                        },
                                        {
                                            id: 'snapshot',
                                            label: t('shareModal.snapshotTabLabel'),
                                            sub: t('shareModal.snapshotTabSub'),
                                            icon: Camera,
                                            activeClass: 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 shadow-xs ring-1 ring-indigo-200 dark:ring-indigo-800',
                                        },
                                    ].map((mode) => {
                                        const Icon = mode.icon;
                                        const isActive = shareMode === mode.id;
                                        return (
                                            <button
                                                key={mode.id}
                                                type="button"
                                                onClick={() => {
                                                    setShareMode(mode.id);
                                                    setLastGeneratedLink(null);
                                                }}
                                                className={`flex flex-col items-center gap-0.5 py-2 px-1.5 rounded-lg transition ${
                                                    isActive
                                                        ? mode.activeClass
                                                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                                                }`}
                                            >
                                                <Icon className="w-4 h-4" />
                                                <span className="font-extrabold text-[11px]">{mode.label}</span>
                                                <span className="text-[10px] opacity-75">{mode.sub}</span>
                                            </button>
                                        );
                                    })}
                                </div>

                                {/* 模式 1：旅伴協作邀請 (含邀請碼) */}
                                {shareMode === 'collab' && (
                                    <div className="rounded-xl border border-violet-200/80 dark:border-violet-800/60 bg-violet-50/40 dark:bg-violet-950/20 p-3.5 space-y-3">
                                        <div className="space-y-1">
                                            <div className="flex items-center justify-between gap-2">
                                                <span className="font-black text-violet-900 dark:text-violet-200">{t('shareModal.collabHeading')}</span>
                                                <span className="text-[10px] px-2 py-0.5 rounded-full bg-violet-100 dark:bg-violet-900/60 text-violet-700 dark:text-violet-300 font-bold shrink-0">
                                                    {t('shareModal.collabBadge')}
                                                </span>
                                            </div>
                                            <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                                                {t('shareModal.collabDesc')}
                                            </p>
                                        </div>

                                        <div className="grid grid-cols-2 gap-2">
                                            <button
                                                type="button"
                                                onClick={() => setInviteRole('editor')}
                                                className={`flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-xl border font-bold transition ${
                                                    inviteRole === 'editor'
                                                        ? 'bg-violet-600 text-white border-violet-600 shadow-xs'
                                                        : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-violet-300'
                                                }`}
                                            >
                                                <Pencil className="w-3.5 h-3.5" />
                                                <span>{t('shareModal.collabRoleEditor')}</span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setInviteRole('viewer')}
                                                className={`flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-xl border font-bold transition ${
                                                    inviteRole === 'viewer'
                                                        ? 'bg-violet-600 text-white border-violet-600 shadow-xs'
                                                        : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-violet-300'
                                                }`}
                                            >
                                                <Eye className="w-3.5 h-3.5" />
                                                <span>{t('shareModal.collabRoleViewer')}</span>
                                            </button>
                                        </div>

                                        <div className="text-[10px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                                            <Lock className="w-3 h-3 text-violet-500 shrink-0" />
                                            <span>{t('shareModal.collabFooter')}</span>
                                        </div>

                                        <button
                                            type="button"
                                            onClick={handleCreateCollabInvite}
                                            disabled={isCreatingInvite}
                                            className="w-full py-2.5 px-3 bg-violet-600 hover:bg-violet-700 text-white rounded-xl font-black flex items-center justify-center gap-1.5 transition shadow-xs disabled:opacity-50"
                                        >
                                            {isCreatingInvite ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserPlus className="w-4 h-4" />}
                                            <span>{isCreatingInvite ? t('shareModal.collabCreating') : t('shareModal.collabCta')}</span>
                                        </button>
                                    </div>
                                )}

                                {/* 模式 2：即時同步觀看連結 (Live) */}
                                {shareMode === 'live' && (
                                    <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-800/60 bg-emerald-50/40 dark:bg-emerald-950/20 p-3.5 space-y-3">
                                        <div className="space-y-1">
                                            <div className="flex items-center justify-between gap-2">
                                                <span className="font-black text-emerald-900 dark:text-emerald-200">{t('shareModal.liveHeading')}</span>
                                                <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 font-bold shrink-0">
                                                    {t('shareModal.liveBadge')}
                                                </span>
                                            </div>
                                            <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                                                {t('shareModal.liveDesc')}
                                            </p>
                                        </div>

                                        <label className="flex items-center justify-between gap-2.5 p-2.5 rounded-xl bg-white dark:bg-slate-800/80 border border-emerald-200/70 dark:border-slate-700 cursor-pointer">
                                            <div>
                                                <div className="font-bold text-slate-800 dark:text-slate-100">{t('shareModal.liveShowCosts')}</div>
                                                <div className="text-[10px] text-slate-500 dark:text-slate-400">{t('shareModal.liveShowCostsHint')}</div>
                                            </div>
                                            <input
                                                type="checkbox"
                                                checked={shareScopes.includeCosts}
                                                onChange={(e) => setShareScopes((p) => ({ ...p, includeCosts: e.target.checked }))}
                                                className="rounded text-emerald-600 w-4 h-4"
                                            />
                                        </label>

                                        <button
                                            type="button"
                                            onClick={handleCreateLiveShare}
                                            disabled={isCreatingLive || isDisablingLive}
                                            className="w-full py-2.5 px-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-black flex items-center justify-center gap-1.5 transition shadow-xs disabled:opacity-50"
                                        >
                                            {isCreatingLive ? <Loader2 className="w-4 h-4 animate-spin" /> : <Radio className="w-4 h-4" />}
                                            <span>{isCreatingLive ? t('shareModal.btnCreating') : t('shareModal.liveCta')}</span>
                                        </button>

                                        <button
                                            type="button"
                                            onClick={handleDisableLiveShare}
                                            disabled={isCreatingLive || isDisablingLive}
                                            className="w-full py-2 px-3 bg-white dark:bg-slate-800 hover:bg-rose-50 dark:hover:bg-rose-950/30 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800/60 rounded-xl font-bold flex items-center justify-center gap-1.5 transition disabled:opacity-50"
                                        >
                                            {isDisablingLive ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <X className="w-3.5 h-3.5" />}
                                            <span>{isDisablingLive ? t('shareModal.liveDisabling') : t('shareModal.liveDisableBtn')}</span>
                                        </button>
                                    </div>
                                )}

                                {/* 模式 3：30 天靜態快照 */}
                                {shareMode === 'snapshot' && (
                                    <div className="rounded-xl border border-indigo-200/80 dark:border-indigo-800/60 bg-indigo-50/40 dark:bg-indigo-950/20 p-3.5 space-y-3">
                                        <div className="space-y-1">
                                            <div className="flex items-center justify-between gap-2">
                                                <span className="font-black text-indigo-900 dark:text-indigo-200">{t('shareModal.snapshotHeading')}</span>
                                                <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 font-bold shrink-0">
                                                    {t('shareModal.snapshotBadge')}
                                                </span>
                                            </div>
                                            <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                                                {t('shareModal.snapshotDesc')}
                                            </p>
                                        </div>

                                        <div className="grid grid-cols-2 gap-1.5">
                                            <label className="flex items-center gap-2 p-2 rounded-xl bg-white dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700 cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    checked={shareScopes.includeMap}
                                                    onChange={(e) => setShareScopes((p) => ({ ...p, includeMap: e.target.checked }))}
                                                    className="rounded text-indigo-600"
                                                />
                                                <span className="font-semibold text-slate-800 dark:text-slate-100">{t('shareModal.scopeMap')}</span>
                                            </label>
                                            <label className="flex items-center gap-2 p-2 rounded-xl bg-white dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700 cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    checked={shareScopes.includeBookings}
                                                    onChange={(e) => setShareScopes((p) => ({ ...p, includeBookings: e.target.checked }))}
                                                    className="rounded text-indigo-600"
                                                />
                                                <span className="font-semibold text-slate-800 dark:text-slate-100">{t('shareModal.scopeBookings')}</span>
                                            </label>
                                            <label className="flex items-center gap-2 p-2 rounded-xl bg-white dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700 cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    checked={shareScopes.includePacking}
                                                    onChange={(e) => setShareScopes((p) => ({ ...p, includePacking: e.target.checked }))}
                                                    className="rounded text-indigo-600"
                                                />
                                                <span className="font-semibold text-slate-800 dark:text-slate-100">{t('shareModal.scopePacking')}</span>
                                            </label>
                                            <label className="flex items-center gap-2 p-2 rounded-xl bg-white dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700 cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    checked={shareScopes.includeCosts}
                                                    onChange={(e) => setShareScopes((p) => ({ ...p, includeCosts: e.target.checked }))}
                                                    className="rounded text-indigo-600"
                                                />
                                                <span className="font-semibold text-slate-800 dark:text-slate-100">{t('shareModal.scopeCosts')}</span>
                                            </label>
                                        </div>

                                        <button
                                            type="button"
                                            onClick={handleShare}
                                            disabled={isSharing}
                                            className="w-full py-2.5 px-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-black flex items-center justify-center gap-1.5 transition shadow-xs disabled:opacity-50"
                                        >
                                            {isSharing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Camera className="w-4 h-4" />}
                                            <span>{isSharing ? t('shareModal.snapshotCreating') : t('shareModal.snapshotCta')}</span>
                                        </button>
                                    </div>
                                )}

                                {/* 產生成功後永遠顯示連結預覽框與一鍵複製按鈕 */}
                                {lastGeneratedLink?.url && (
                                    <div className="rounded-xl border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/30 p-3 space-y-2">
                                        <div className="text-[11px] font-bold text-emerald-900 dark:text-emerald-200">
                                            {t('shareModal.fallbackCopyLabel', { label: lastGeneratedLink.label })}
                                        </div>
                                        <div className="flex items-center gap-1.5">
                                            <input
                                                type="text"
                                                readOnly
                                                value={lastGeneratedLink.url}
                                                onFocus={(e) => e.target.select()}
                                                className="flex-1 min-w-0 rounded-lg border border-emerald-200 dark:border-emerald-700 bg-white dark:bg-slate-800 px-2 py-1.5 text-[11px] font-mono text-slate-700 dark:text-slate-200"
                                            />
                                            <button
                                                type="button"
                                                onClick={() => copyToClipboard(lastGeneratedLink.url, lastGeneratedLink.label)}
                                                className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold flex items-center gap-1 shrink-0"
                                            >
                                                <Copy className="w-3.5 h-3.5" />
                                                <span>{t('shareModal.copyBtn')}</span>
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>,
                    document.body
                )
                : null)}
        </div>
    );
}

