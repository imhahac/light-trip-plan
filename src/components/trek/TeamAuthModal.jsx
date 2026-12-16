/**
 * TeamAuthModal.jsx
 * Light Trip Plan v4.0 多租戶團隊帳號登入、邀請碼管理與行程成員 RBAC 視窗
 * - Google ID Token (RS256) + 邀請碼登入
 * - Resend Email Magic Link (15 分鐘單次有效 + 頻率保護) 登入
 * - 邀請碼產生 / 複製 / 撤銷（Admin / Master Token）
 * - 行程成員權限管理（owner / editor / viewer）
 */

import React, { useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { GoogleLogin } from '@react-oauth/google';
import {
    X,
    Users,
    Mail,
    KeyRound,
    ShieldCheck,
    LogOut,
    Copy,
    Trash2,
    Plus,
    RefreshCw,
    CheckCircle2,
    Loader2,
    Ticket,
    Eye,
    EyeOff,
    Link2,
} from 'lucide-react';
import { toast } from 'sonner';
import { CONFIG } from '../../constants/config';
import { getStoredApiSyncConfig, getLastSyncedRevision } from '../../services/api/ingestApiService';
import {
    resolveTeamApiBaseUrl,
    fetchTeamAuthMe,
    loginWithGoogleIdToken,
    requestEmailMagicLink,
    verifyEmailMagicLink,
    logoutTeamSession,
    deleteTeamAccount,
    listInviteCodes,
    createInviteCode,
    revokeInviteCode,
    listTripMembers,
    upsertTripMember,
    removeTripMember,
    buildInviteLinkUrl,
    acceptTripInvite,
} from '../../services/auth/teamAuthService';
import { copyToClipboard } from '../../utils/clipboard';
import { useI18n } from '../../i18n';
import { useTrek } from '../../contexts/TrekContext';
import { useAccessibleDialog } from '../common/AccessibleModal';
import TurnstileWidget from '../common/TurnstileWidget';
import LegalComplianceModal from './LegalComplianceModal';

export default function TeamAuthModal({
    isOpen,
    onClose,
    teamUser,
    onTeamUserChange,
    initialInviteCode = '',
    initialInviteChannel = '',
}) {
    const { t } = useI18n();
    const { activeTrip, trips = [] } = useTrek();
    const { dialogProps } = useAccessibleDialog({ isOpen, onClose });
    const [showLegalModal, setShowLegalModal] = useState(false);
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
    const [deleteConfirmEmail, setDeleteConfirmEmail] = useState('');
    const [turnstileToken, setTurnstileToken] = useState('');
    const [activeTab, setActiveTab] = useState('login'); // 'login' | 'invites' | 'members'
    const [apiUrl, setApiUrl] = useState(() => resolveTeamApiBaseUrl());
    const [inviteCode, setInviteCode] = useState('');
    const [email, setEmail] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [clearSyncedOnLogout, setClearSyncedOnLogout] = useState(false);
    const [magicLinkSentMsg, setMagicLinkSentMsg] = useState('');
    const [debugMagicToken, setDebugMagicToken] = useState('');

    // 管理員憑證（僅於已存金鑰非 ltp_sk_ 子金鑰且非 3 段式 User JWT 時預帶，避免誤送非 Master 金鑰報錯）
    const getStoredMasterCandidate = () => {
        const tok = String(getStoredApiSyncConfig().apiToken || '').trim();
        if (!tok || tok.startsWith('ltp_sk_') || tok.split('.').length === 3) return '';
        return tok;
    };
    const [adminToken, setAdminToken] = useState(getStoredMasterCandidate);
    const [adminTokenVerified, setAdminTokenVerified] = useState(false);
    const [showAdminToken, setShowAdminToken] = useState(false);
    const [inviteAuthHint, setInviteAuthHint] = useState('');
    const [invites, setInvites] = useState([]);
    const [isLoadingInvites, setIsLoadingInvites] = useState(false);
    const [newInviteCustomCode, setNewInviteCustomCode] = useState('');
    const [newInviteMaxUses, setNewInviteMaxUses] = useState(10);
    const [newInviteExpireDays, setNewInviteExpireDays] = useState(30);

    // 行程成員 RBAC
    const [memberChannel, setMemberChannel] = useState(() => getStoredApiSyncConfig().channel || 'default');
    const [members, setMembers] = useState([]);
    const [isLoadingMembers, setIsLoadingMembers] = useState(false);
    const [newMemberEmail, setNewMemberEmail] = useState('');
    const [newMemberRole, setNewMemberRole] = useState('editor');

    useEffect(() => {
        setShowAdminToken(false);
        if (!isOpen) return;
        const cfg = getStoredApiSyncConfig();
        setApiUrl(resolveTeamApiBaseUrl());
        const candidate = getStoredMasterCandidate();
        if (!adminToken && candidate) setAdminToken(candidate);
        const preferredChannel = String(activeTrip?.syncChannel || cfg.channel || '').trim();
        if (preferredChannel) setMemberChannel(preferredChannel);
        if (initialInviteCode) {
            setInviteCode(initialInviteCode);
            setActiveTab('login');
        }
        setMagicLinkSentMsg('');
        setDebugMagicToken('');
        setInviteAuthHint('');
        setClearSyncedOnLogout(false);
    }, [isOpen, activeTrip?.syncChannel, initialInviteCode]);

    const loadInvites = useCallback(async () => {
        if (!apiUrl) return;
        const cleanToken = adminToken.trim();
        if (!cleanToken && !teamUser) {
            toast.info('請先輸入 Cloudflare Worker 的 Master API_SECRET_TOKEN');
            return;
        }
        setIsLoadingInvites(true);
        setInviteAuthHint('');
        try {
            const list = await listInviteCodes({ endpointUrl: apiUrl, adminToken: cleanToken });
            setInvites(list);
            if (cleanToken) setAdminTokenVerified(true);
        } catch (err) {
            const msg = err.message || '載入邀請碼失敗';
            if (msg.includes('401') || msg.includes('403')) {
                setInvites([]);
                setAdminTokenVerified(false);
                setInviteAuthHint('請確認輸入的是 Cloudflare Worker 的 Master API_SECRET_TOKEN（非子金鑰 ltp_sk_，且未被瀏覽器密碼自動填入覆蓋）。');
            }
            toast.error(msg);
        } finally {
            setIsLoadingInvites(false);
        }
    }, [apiUrl, adminToken, teamUser]);

    const loadMembers = useCallback(async () => {
        if (!apiUrl || !memberChannel.trim()) return;
        setIsLoadingMembers(true);
        try {
            const list = await listTripMembers({ channel: memberChannel, endpointUrl: apiUrl, adminToken: adminToken.trim() });
            setMembers(list);
        } catch (err) {
            toast.error(err.message);
        } finally {
            setIsLoadingMembers(false);
        }
    }, [apiUrl, memberChannel, adminToken]);

    // 僅在切換分頁時自動載入一次（已登入用戶可看自己建立的邀請碼；已驗證 Master Token 或 Admin 可看全部），絕不因打字修改 adminToken 而逐字發送請求噴 401
    useEffect(() => {
        if (!isOpen) return;
        if (activeTab === 'invites' && (teamUser || (adminTokenVerified && adminToken.trim()))) {
            loadInvites();
        } else if (activeTab === 'members' && (teamUser || (adminTokenVerified && adminToken.trim()))) {
            loadMembers();
        }
    }, [isOpen, activeTab]);

    if (!isOpen || typeof document === 'undefined' || !document.body) return null;

    const handleGoogleCredentialSuccess = async (credentialResponse) => {
        const idToken = credentialResponse?.credential;
        if (!idToken) {
            toast.error('未取得 Google ID Token，請重試');
            return;
        }
        setIsSubmitting(true);
        try {
            const res = await loginWithGoogleIdToken({
                idToken,
                inviteCode,
                turnstileToken,
                endpointUrl: apiUrl,
            });
            onTeamUserChange?.(res.user);
            if (res.joinedTrip?.channel) {
                window.dispatchEvent(new CustomEvent('treklite:joined-trip-channel', { detail: res.joinedTrip }));
                toast.success(`🎉 已登入並自動加入行程「${res.joinedTrip.channel}」（${res.joinedTrip.role}）`);
                onClose?.();
            } else {
                toast.success(res.isNew ? `歡迎加入團隊，${res.user?.displayName || res.user?.email}！` : `已登入團隊帳號：${res.user?.email}`);
            }
        } catch (err) {
            toast.error(err.message);
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleSendMagicLink = async (e) => {
        e.preventDefault();
        if (!email.trim()) return;
        setIsSubmitting(true);
        setMagicLinkSentMsg('');
        setDebugMagicToken('');
        try {
            const res = await requestEmailMagicLink({
                email,
                inviteCode,
                turnstileToken,
                endpointUrl: apiUrl,
            });
            setMagicLinkSentMsg(res.message || '登入連結已寄出，請於 15 分鐘內點擊信中連結登入');
            if (res.debugToken) setDebugMagicToken(res.debugToken);
            toast.success('📧 免密碼登入連結已寄出！');
        } catch (err) {
            toast.error(err.message);
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleVerifyDebugToken = async () => {
        if (!debugMagicToken) return;
        setIsSubmitting(true);
        try {
            const res = await verifyEmailMagicLink({
                token: debugMagicToken,
                inviteCode,
                turnstileToken,
                endpointUrl: apiUrl,
            });
            onTeamUserChange?.(res.user);
            setDebugMagicToken('');
            if (res.joinedTrip?.channel) {
                window.dispatchEvent(new CustomEvent('treklite:joined-trip-channel', { detail: res.joinedTrip }));
                toast.success(`🎉 已登入並自動加入行程「${res.joinedTrip.channel}」（${res.joinedTrip.role}）`);
                onClose?.();
            } else {
                toast.success(`✅ 登入成功：${res.user?.email}`);
            }
        } catch (err) {
            toast.error(err.message);
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleAcceptPendingInvite = async () => {
        const code = String(initialInviteCode || inviteCode || '').trim();
        if (!code) return;
        setIsSubmitting(true);
        try {
            const res = await acceptTripInvite({ inviteCode: code, endpointUrl: apiUrl });
            window.dispatchEvent(new CustomEvent('treklite:joined-trip-channel', { detail: res }));
            toast.success(`🎉 已加入協作行程「${res.channel}」（${res.role}）`);
            onClose?.();
        } catch (err) {
            toast.error(err.message || '兌換邀請碼失敗');
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleLogout = async () => {
        const shouldPurge = clearSyncedOnLogout;
        const syncedChannels = shouldPurge
            ? (trips || [])
                .map((tr) => String(tr?.syncChannel || '').trim())
                .filter((ch) => ch && getLastSyncedRevision(ch) > 0)
            : [];
        await logoutTeamSession({ endpointUrl: apiUrl });
        setInvites([]);
        setMembers([]);
        setAdminToken('');
        setAdminTokenVerified(false);
        setShowAdminToken(false);
        setInviteAuthHint('');
        setClearSyncedOnLogout(false);
        onTeamUserChange?.(null);
        if (syncedChannels.length > 0 && typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('treklite:channel-access-revoked', {
                detail: { channels: syncedChannels, reason: 'logout_cleanup' },
            }));
        } else {
            toast.info('已登出團隊帳號');
        }
    };

    const handleRefreshMe = async () => {
        setIsSubmitting(true);
        try {
            const res = await fetchTeamAuthMe({ endpointUrl: apiUrl });
            onTeamUserChange?.(res.authenticated ? res.user : null);
            toast.info(res.authenticated ? `已連線：${res.user?.email || res.user?.displayName}` : '目前尚未登入');
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleCreateInvite = async (e) => {
        e.preventDefault();
        const cleanToken = adminToken.trim();
        if (!cleanToken && teamUser?.role !== 'admin') {
            toast.info('請先輸入 Cloudflare Worker 的 Master API_SECRET_TOKEN');
            return;
        }
        setIsSubmitting(true);
        setInviteAuthHint('');
        try {
            const created = await createInviteCode({
                code: newInviteCustomCode,
                maxUses: newInviteMaxUses,
                expiresInDays: newInviteExpireDays,
                endpointUrl: apiUrl,
                adminToken: cleanToken,
            });
            setNewInviteCustomCode('');
            toast.success(`🎟️ 已建立邀請碼：${created.code}`);
            await loadInvites();
        } catch (err) {
            const msg = err.message || '建立邀請碼失敗';
            if (msg.includes('401') || msg.includes('403')) {
                setInviteAuthHint('請確認輸入的是 Cloudflare Worker 的 Master API_SECRET_TOKEN（非子金鑰 ltp_sk_，且未被瀏覽器密碼自動填入覆蓋）。');
            }
            toast.error(msg);
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleRevokeInvite = async (code) => {
        try {
            await revokeInviteCode({ code, endpointUrl: apiUrl, adminToken: adminToken.trim() });
            toast.success(`已撤銷邀請碼 ${code}`);
            await loadInvites();
        } catch (err) {
            toast.error(err.message);
        }
    };

    const handleAddMember = async (e) => {
        e.preventDefault();
        if (!newMemberEmail.trim()) return;
        setIsSubmitting(true);
        try {
            await upsertTripMember({
                channel: memberChannel,
                email: newMemberEmail,
                role: newMemberRole,
                endpointUrl: apiUrl,
                adminToken: adminToken.trim(),
            });
            setNewMemberEmail('');
            toast.success(`✅ 已將 ${newMemberEmail} 設為 ${newMemberRole}`);
            await loadMembers();
        } catch (err) {
            toast.error(err.message);
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleRemoveMember = async (targetEmail) => {
        try {
            await removeTripMember({ channel: memberChannel, email: targetEmail, endpointUrl: apiUrl, adminToken: adminToken.trim() });
            toast.success(`已移除成員 ${targetEmail}`);
            await loadMembers();
        } catch (err) {
            toast.error(err.message);
        }
    };

    const handleDeleteAccount = async () => {
        if (!teamUser?.email) return;
        setIsSubmitting(true);
        try {
            await deleteTeamAccount({ confirmEmail: deleteConfirmEmail, endpointUrl: apiUrl });
            setShowDeleteConfirm(false);
            setDeleteConfirmEmail('');
            onTeamUserChange?.(null);
            toast.success(t('legal.deleteAccountSuccess'));
        } catch (err) {
            toast.error(err.message);
        } finally {
            setIsSubmitting(false);
        }
    };

    return createPortal(
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs z-[70] flex items-center justify-center p-4">
            <div {...dialogProps} aria-label={t('teamAuth.title')} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl max-w-xl w-full max-h-[90vh] flex flex-col shadow-2xl overflow-hidden text-slate-800 dark:text-slate-100">
                {/* 標題列 */}
                <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900">
                    <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-xs">
                            <Users className="w-4 h-4" />
                        </div>
                        <div>
                            <h2 className="text-sm font-black text-slate-900 dark:text-white">{t('teamAuth.title')}</h2>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">{t('teamAuth.subtitle')}</p>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition"
                        aria-label={t('teamAuth.closeAria')}
                    >
                        <X className="w-4 h-4" />
                    </button>
                </div>

                {/* 分頁切換列 */}
                <div className="flex items-center gap-1 px-5 pt-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                    {[
                        { id: 'login', label: teamUser ? t('teamAuth.tabAccount') : t('teamAuth.tabLogin'), icon: ShieldCheck },
                        { id: 'invites', label: t('teamAuth.tabInvites'), icon: Ticket },
                        { id: 'members', label: t('teamAuth.tabMembers'), icon: Users },
                    ].map((tab) => {
                        const Icon = tab.icon;
                        const active = activeTab === tab.id;
                        return (
                            <button
                                key={tab.id}
                                type="button"
                                onClick={() => setActiveTab(tab.id)}
                                className={`flex items-center gap-1.5 px-3 py-2 text-xs font-bold border-b-2 transition ${active
                                        ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400'
                                        : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                                    }`}
                            >
                                <Icon className="w-3.5 h-3.5" />
                                <span>{tab.label}</span>
                            </button>
                        );
                    })}
                </div>

                {/* 內容區 */}
                <div className="p-5 overflow-y-auto space-y-4 text-xs">
                    {/* API 端點提示 */}
                    <div className="flex items-center gap-2 bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2">
                        <span className="text-[11px] font-bold text-slate-500 shrink-0">{t('teamAuth.apiEndpoint')}</span>
                        <input
                            type="url"
                            value={apiUrl}
                            onChange={(e) => setApiUrl(e.target.value)}
                            placeholder="https://trip-api.imcloud.dev"
                            className="flex-1 bg-transparent text-xs font-mono text-slate-700 dark:text-slate-200 focus:outline-none"
                        />
                    </div>

                    {/* Tab 1: 團隊登入 / 目前帳號 */}
                    {activeTab === 'login' && (
                        teamUser ? (
                            <div className="space-y-4">
                                <div className="rounded-2xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/70 dark:bg-emerald-950/30 p-4 flex items-center justify-between gap-3">
                                    <div className="flex items-center gap-3 min-w-0">
                                        <div className="w-10 h-10 rounded-full bg-emerald-600 text-white font-black flex items-center justify-center text-sm shrink-0">
                                            {(teamUser.displayName || teamUser.email || 'U').slice(0, 1).toUpperCase()}
                                        </div>
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-2">
                                                <span className="font-black text-sm text-slate-900 dark:text-white truncate">
                                                    {teamUser.displayName || teamUser.email}
                                                </span>
                                                <span className="px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 text-[10px] font-black uppercase">
                                                    {teamUser.role || 'user'}
                                                </span>
                                            </div>
                                            {teamUser.email && (
                                                <p className="text-[11px] text-slate-600 dark:text-slate-300 truncate">{teamUser.email}</p>
                                            )}
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={handleRefreshMe}
                                        disabled={isSubmitting}
                                        className="p-2 rounded-lg border border-emerald-200 bg-white hover:bg-emerald-50 text-emerald-700 transition"
                                        title={t('teamAuth.refreshStatusTitle')}
                                    >
                                        <RefreshCw className={`w-3.5 h-3.5 ${isSubmitting ? 'animate-spin' : ''}`} />
                                    </button>
                                </div>

                                {initialInviteCode && (
                                    <div className="rounded-xl border border-violet-200 dark:border-violet-800 bg-violet-50/80 dark:bg-violet-950/40 p-3.5 space-y-2.5">
                                        <div className="text-[11px] text-violet-900 dark:text-violet-200 leading-relaxed">
                                            <span className="font-black">🎉 偵測到待兌換的協作邀請碼（{initialInviteCode}）</span>
                                            {initialInviteChannel ? `，點擊下方按鈕即可加入行程「${initialInviteChannel}」。` : '，點擊下方按鈕即可加入協作行程。'}
                                        </div>
                                        <button
                                            type="button"
                                            onClick={handleAcceptPendingInvite}
                                            disabled={isSubmitting}
                                            className="w-full py-2 px-3 rounded-xl bg-violet-600 hover:bg-violet-700 text-white font-bold transition disabled:opacity-50"
                                        >
                                            {isSubmitting ? '加入中...' : `立即兌換邀請碼並加入${initialInviteChannel ? `「${initialInviteChannel}」` : '行程'}`}
                                        </button>
                                    </div>
                                )}

                                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                                    {t('teamAuth.signedInHint')}
                                </p>

                                <label className="flex items-start gap-2 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 cursor-pointer">
                                    <input
                                        type="checkbox"
                                        checked={clearSyncedOnLogout}
                                        onChange={(e) => setClearSyncedOnLogout(e.target.checked)}
                                        className="rounded text-rose-600 mt-0.5"
                                    />
                                    <span className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                                        {t('teamAuth.logoutClearSyncedLabel')}
                                    </span>
                                </label>

                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <button
                                        type="button"
                                        onClick={() => setShowLegalModal(true)}
                                        className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
                                    >
                                        {t('legal.openLink')}
                                    </button>
                                    <div className="flex items-center gap-2">
                                        {teamUser.email && (
                                            <button
                                                type="button"
                                                onClick={() => setShowDeleteConfirm((prev) => !prev)}
                                                className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 hover:border-rose-300 text-[11px] font-bold transition"
                                            >
                                                {t('legal.deleteAccountBtn')}
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            onClick={handleLogout}
                                            className="px-4 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 font-bold flex items-center gap-1.5 transition"
                                        >
                                            <LogOut className="w-3.5 h-3.5" />
                                            <span>{t('teamAuth.logout')}</span>
                                        </button>
                                    </div>
                                </div>

                                {showDeleteConfirm && teamUser.email && (
                                    <div className="rounded-xl border border-rose-300 dark:border-rose-700 bg-rose-50/70 dark:bg-rose-950/30 p-3.5 space-y-2.5">
                                        <p className="text-[11px] text-rose-800 dark:text-rose-200 leading-relaxed">
                                            {t('legal.deleteAccountWarn', { email: teamUser.email })}
                                        </p>
                                        <div className="flex gap-2">
                                            <input
                                                type="email"
                                                value={deleteConfirmEmail}
                                                onChange={(e) => setDeleteConfirmEmail(e.target.value)}
                                                placeholder={teamUser.email}
                                                className="flex-1 bg-white dark:bg-slate-800 border border-rose-300 dark:border-rose-700 rounded-lg px-2.5 py-1.5 text-xs"
                                            />
                                            <button
                                                type="button"
                                                disabled={isSubmitting || deleteConfirmEmail.trim().toLowerCase() !== teamUser.email.toLowerCase()}
                                                onClick={handleDeleteAccount}
                                                className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold disabled:opacity-50"
                                            >
                                                {t('legal.deleteAccountConfirmBtn')}
                                            </button>
                                        </div>
                                    </div>
                                )}
                                <LegalComplianceModal isOpen={showLegalModal} onClose={() => setShowLegalModal(false)} />
                            </div>
                        ) : (
                            <div className="space-y-4">
                                {initialInviteCode && (
                                    <div className="rounded-xl border border-violet-200 dark:border-violet-800 bg-violet-50 dark:bg-violet-950/40 p-3 text-violet-900 dark:text-violet-200 flex items-start gap-2">
                                        <Ticket className="w-4 h-4 text-violet-600 shrink-0 mt-0.5" />
                                        <div className="text-[11px] leading-relaxed">
                                            <span className="font-black">🎉 已為您自動帶入邀請碼！</span>
                                            {initialInviteChannel
                                                ? ` 使用下方 Google 或 Email 登入後，系統將自動為您加入行程「${initialInviteChannel}」並同步最新內容。`
                                                : ' 請選擇下方 Google 或 Email 完成註冊與登入。'}
                                        </div>
                                    </div>
                                )}
                                {/* 邀請碼輸入（首次加入團隊必填） */}
                                <div className="rounded-xl border border-indigo-100 dark:border-indigo-900/60 bg-indigo-50/50 dark:bg-indigo-950/20 p-3.5 space-y-1.5">
                                    <label className="block font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                                        <Ticket className="w-3.5 h-3.5 text-indigo-600" />
                                        <span>{t('teamAuth.inviteCodeLabel')}</span>
                                        <span className="text-[10px] font-normal text-slate-500">{t('teamAuth.inviteCodeHint')}</span>
                                    </label>
                                    <input
                                        type="text"
                                        value={inviteCode}
                                        onChange={(e) => setInviteCode(e.target.value)}
                                        placeholder={t('teamAuth.inviteCodePlaceholder')}
                                        className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs font-mono font-bold focus:outline-none focus:border-indigo-500"
                                    />
                                </div>

                                {/* 方式一：Google 帳號登入 (RS256 ID Token) */}
                                <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-4 space-y-2.5">
                                    <div className="font-black text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                                        <ShieldCheck className="w-4 h-4 text-emerald-600" />
                                        <span>{t('teamAuth.methodGoogle')}</span>
                                    </div>
                                    {CONFIG.googleClientId ? (
                                        <div className="flex items-center justify-center py-1">
                                            <GoogleLogin
                                                onSuccess={handleGoogleCredentialSuccess}
                                                onError={() => toast.error('Google 帳號驗證失敗，請重試')}
                                                useOneTap={false}
                                                shape="pill"
                                                theme="outline"
                                                size="large"
                                                text="signin_with"
                                            />
                                        </div>
                                    ) : (
                                        <p className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-lg px-3 py-2">
                                            {t('teamAuth.googleNotConfigured')}
                                        </p>
                                    )}
                                </div>

                                {/* 方式二：Resend Email Magic Link */}
                                <form onSubmit={handleSendMagicLink} className="rounded-xl border border-slate-200 dark:border-slate-700 p-4 space-y-3">
                                    <div className="font-black text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                                        <Mail className="w-4 h-4 text-indigo-600" />
                                        <span>{t('teamAuth.methodMagicLink')}</span>
                                    </div>
                                    <div className="flex gap-2">
                                        <input
                                            type="email"
                                            required
                                            value={email}
                                            onChange={(e) => setEmail(e.target.value)}
                                            placeholder="name@example.com"
                                            className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs focus:outline-none focus:border-indigo-500"
                                        />
                                        <button
                                            type="submit"
                                            disabled={isSubmitting || !email.trim()}
                                            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold flex items-center gap-1.5 transition disabled:opacity-50 shrink-0"
                                        >
                                            {isSubmitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Mail className="w-3.5 h-3.5" />}
                                            <span>{t('teamAuth.sendMagicLink')}</span>
                                        </button>
                                    </div>
                                    <TurnstileWidget onToken={setTurnstileToken} />
                                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                        {t('teamAuth.magicLinkHint')}
                                    </p>

                                    {magicLinkSentMsg && (
                                        <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 p-3 text-emerald-800 dark:text-emerald-200 space-y-2">
                                            <div className="flex items-center gap-1.5 font-bold">
                                                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                                                <span>{magicLinkSentMsg}</span>
                                            </div>
                                            {debugMagicToken && (
                                                <button
                                                    type="button"
                                                    onClick={handleVerifyDebugToken}
                                                    disabled={isSubmitting}
                                                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold transition"
                                                >
                                                    {t('teamAuth.devVerifyBtn')}
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </form>
                                <div className="pt-1 text-center">
                                    <button
                                        type="button"
                                        onClick={() => setShowLegalModal(true)}
                                        className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
                                    >
                                        {t('legal.openLink')}
                                    </button>
                                    <LegalComplianceModal isOpen={showLegalModal} onClose={() => setShowLegalModal(false)} />
                                </div>
                            </div>
                        )
                    )}

                    {/* Tab 2: 邀請碼管理 (Admin) */}
                    {activeTab === 'invites' && (
                        <div className="space-y-4">
                            <div className="space-y-1.5">
                                <div className="flex items-center gap-2">
                                    <KeyRound className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                    <div className="relative flex-1">
                                        <input
                                            type={showAdminToken ? 'text' : 'password'}
                                            name="ltp_admin_master_token"
                                            autoComplete="new-password"
                                            spellCheck={false}
                                            autoCapitalize="off"
                                            value={adminToken}
                                            onChange={(e) => {
                                                setAdminToken(e.target.value);
                                                setAdminTokenVerified(false);
                                                if (inviteAuthHint) setInviteAuthHint('');
                                            }}
                                            onKeyDown={(e) => e.key === 'Enter' && loadInvites()}
                                            placeholder={t('teamAuth.adminTokenPlaceholder')}
                                            className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 pl-3 pr-8 py-1.5 text-xs font-mono focus:outline-none focus:border-indigo-500"
                                        />
                                        <button
                                            type="button"
                                            aria-label={showAdminToken ? '隱藏金鑰' : '顯示金鑰'}
                                            onClick={() => setShowAdminToken((v) => !v)}
                                            className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                                        >
                                            {showAdminToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                                        </button>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={loadInvites}
                                        disabled={isLoadingInvites}
                                        className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-bold flex items-center gap-1"
                                    >
                                        <RefreshCw className={`w-3.5 h-3.5 ${isLoadingInvites ? 'animate-spin' : ''}`} />
                                        <span>{t('teamAuth.loadBtn')}</span>
                                    </button>
                                </div>
                                <p className="text-[11px] text-slate-500 dark:text-slate-400 pl-5">
                                    {t('teamAuth.inviteTokenNote')}
                                </p>
                                {inviteAuthHint && (
                                    <div className="ml-5 px-2.5 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-[11px] text-rose-700 dark:text-rose-300">
                                        {inviteAuthHint}
                                    </div>
                                )}
                            </div>

                            <form onSubmit={handleCreateInvite} className="grid grid-cols-1 sm:grid-cols-4 gap-2 bg-slate-50 dark:bg-slate-800/60 p-3 rounded-xl border border-slate-200 dark:border-slate-700">
                                <input
                                    type="text"
                                    value={newInviteCustomCode}
                                    onChange={(e) => setNewInviteCustomCode(e.target.value)}
                                    placeholder={t('teamAuth.customCodePlaceholder')}
                                    className="sm:col-span-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs font-mono"
                                />
                                <input
                                    type="number"
                                    min="1"
                                    max="500"
                                    value={newInviteMaxUses}
                                    onChange={(e) => setNewInviteMaxUses(Number(e.target.value))}
                                    title={t('teamAuth.maxUsesTitle')}
                                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs"
                                    placeholder={t('teamAuth.maxUsesPlaceholder')}
                                />
                                <button
                                    type="submit"
                                    disabled={isSubmitting}
                                    className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold flex items-center justify-center gap-1 disabled:opacity-50"
                                >
                                    <Plus className="w-3.5 h-3.5" />
                                    <span>{t('teamAuth.createInviteBtn')}</span>
                                </button>
                                <div className="sm:col-span-4 flex items-center gap-2 text-[11px] text-slate-500">
                                    <span>{t('teamAuth.validDays')}</span>
                                    <input
                                        type="number"
                                        min="1"
                                        max="365"
                                        value={newInviteExpireDays}
                                        onChange={(e) => setNewInviteExpireDays(Number(e.target.value))}
                                        className="w-16 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-1.5 py-0.5 text-xs"
                                    />
                                    <span>{t('teamAuth.daysUnit')}</span>
                                </div>
                            </form>

                            <div className="space-y-2 max-h-56 overflow-y-auto">
                                {invites.length === 0 ? (
                                    <div className="text-center py-6 text-slate-400">{t('teamAuth.noInvites')}</div>
                                ) : invites.map((inv) => {
                                    const isRevoked = Number(inv.revoked) === 1;
                                    return (
                                        <div key={inv.code} className={`flex items-center justify-between gap-2 p-2.5 rounded-xl border ${isRevoked ? 'bg-slate-50 dark:bg-slate-800/40 border-slate-200 opacity-60' : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700'}`}>
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-2 flex-wrap">
                                                    <span className="font-mono font-black text-indigo-700 dark:text-indigo-300">{inv.code}</span>
                                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-700 font-bold">
                                                        {t('teamAuth.usesCount', { used: inv.used_count, max: inv.max_uses })}
                                                    </span>
                                                    {inv.trip_channel && (
                                                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-violet-100 dark:bg-violet-900/50 text-violet-700 dark:text-violet-300 font-bold">
                                                            📍 {inv.trip_channel} · {inv.trip_role || 'editor'}
                                                        </span>
                                                    )}
                                                    {isRevoked && (
                                                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 font-bold">{t('teamAuth.revoked')}</span>
                                                    )}
                                                </div>
                                                {inv.expires_at && (
                                                    <div className="text-[10px] text-slate-400 mt-0.5">{t('teamAuth.expiresAt', { date: inv.expires_at.slice(0, 10) })}</div>
                                                )}
                                            </div>
                                            <div className="flex items-center gap-1 shrink-0">
                                                {!isRevoked && (
                                                    <button
                                                        type="button"
                                                        onClick={() => copyToClipboard(buildInviteLinkUrl(inv.code, inv.trip_channel || ''), '邀請連結')}
                                                        className="p-1.5 rounded-lg hover:bg-violet-50 dark:hover:bg-violet-900/40 text-violet-600 dark:text-violet-300"
                                                        title="複製一鍵邀請連結"
                                                    >
                                                        <Link2 className="w-3.5 h-3.5" />
                                                    </button>
                                                )}
                                                <button
                                                    type="button"
                                                    onClick={() => copyToClipboard(inv.code, t('teamAuth.inviteCodeLabel'))}
                                                    className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300"
                                                    title={t('teamAuth.copyInviteTitle')}
                                                >
                                                    <Copy className="w-3.5 h-3.5" />
                                                </button>
                                                {!isRevoked && (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleRevokeInvite(inv.code)}
                                                        className="p-1.5 rounded-lg hover:bg-rose-50 text-rose-600"
                                                        title={t('teamAuth.revokeInviteTitle')}
                                                    >
                                                        <Trash2 className="w-3.5 h-3.5" />
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* Tab 3: 行程成員 RBAC */}
                    {activeTab === 'members' && (
                        <div className="space-y-4">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <input
                                    type="text"
                                    value={memberChannel}
                                    onChange={(e) => setMemberChannel(e.target.value)}
                                    placeholder={t('teamAuth.channelPlaceholder')}
                                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono"
                                />
                                <div className="flex gap-1.5">
                                    <div className="relative flex-1">
                                        <input
                                            type={showAdminToken ? 'text' : 'password'}
                                            name="ltp_owner_master_token"
                                            autoComplete="new-password"
                                            spellCheck={false}
                                            autoCapitalize="off"
                                            value={adminToken}
                                            onChange={(e) => setAdminToken(e.target.value)}
                                            onKeyDown={(e) => e.key === 'Enter' && loadMembers()}
                                            placeholder={t('teamAuth.ownerTokenPlaceholder')}
                                            className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 pl-3 pr-8 py-1.5 text-xs font-mono"
                                        />
                                        <button
                                            type="button"
                                            aria-label={showAdminToken ? '隱藏金鑰' : '顯示金鑰'}
                                            onClick={() => setShowAdminToken((v) => !v)}
                                            className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                                        >
                                            {showAdminToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                                        </button>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={loadMembers}
                                        disabled={isLoadingMembers}
                                        className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-bold"
                                    >
                                        <RefreshCw className={`w-3.5 h-3.5 ${isLoadingMembers ? 'animate-spin' : ''}`} />
                                    </button>
                                </div>
                            </div>

                            <form onSubmit={handleAddMember} className="flex flex-wrap sm:flex-nowrap gap-2 bg-slate-50 dark:bg-slate-800/60 p-3 rounded-xl border border-slate-200 dark:border-slate-700">
                                <input
                                    type="email"
                                    required
                                    value={newMemberEmail}
                                    onChange={(e) => setNewMemberEmail(e.target.value)}
                                    placeholder={t('teamAuth.memberEmailPlaceholder')}
                                    className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs"
                                />
                                <select
                                    value={newMemberRole}
                                    onChange={(e) => setNewMemberRole(e.target.value)}
                                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs font-bold"
                                >
                                    <option value="editor">{t('teamAuth.roleEditor')}</option>
                                    <option value="viewer">{t('teamAuth.roleViewer')}</option>
                                    <option value="owner">{t('teamAuth.roleOwner')}</option>
                                </select>
                                <button
                                    type="submit"
                                    disabled={isSubmitting || !newMemberEmail.trim()}
                                    className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold flex items-center gap-1 disabled:opacity-50"
                                >
                                    <Plus className="w-3.5 h-3.5" />
                                    <span>{t('teamAuth.assignBtn')}</span>
                                </button>
                            </form>

                            <div className="space-y-2 max-h-56 overflow-y-auto">
                                {members.length === 0 ? (
                                    <div className="text-center py-6 text-slate-400">{t('teamAuth.noMembers')}</div>
                                ) : members.map((m) => (
                                    <div key={m.user_id || m.email} className="flex items-center justify-between gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800">
                                        <div className="min-w-0">
                                            <div className="font-bold text-slate-800 dark:text-slate-100 truncate">{m.display_name || m.email}</div>
                                            <div className="text-[11px] text-slate-500 truncate">{m.email}</div>
                                        </div>
                                        <div className="flex items-center gap-2 shrink-0">
                                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${m.role === 'owner'
                                                    ? 'bg-amber-100 text-amber-800'
                                                    : m.role === 'editor'
                                                        ? 'bg-emerald-100 text-emerald-800'
                                                        : 'bg-slate-100 text-slate-700'
                                                }`}>
                                                {m.role}
                                            </span>
                                            {m.role !== 'owner' && (
                                                <button
                                                    type="button"
                                                    onClick={() => handleRemoveMember(m.email)}
                                                    className="p-1.5 rounded-lg hover:bg-rose-50 text-rose-600"
                                                    title={t('teamAuth.removeMemberTitle')}
                                                >
                                                    <Trash2 className="w-3.5 h-3.5" />
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>,
        document.body
    );
}
