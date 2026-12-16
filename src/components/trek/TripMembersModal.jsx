/**
 * TripMembersModal.jsx
 * 統一「旅程成員中心」視窗：
 * - 集中管理同行旅伴（含無帳號家人標籤）與雲端 RBAC 權限（owner / editor / viewer）
 * - 支援暱稱行內改名（自動全旅程級聯更新景點／預訂／帳務／結算／整備負責人）
 * - 支援軟移除（保留歷史帳務不破壞，可選同步撤銷雲端 RBAC 權限）
 * - 支援一鍵同步雲端 RBAC 成員至同行名單、指派成員與產生一鍵協作邀請連結
 */

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
    Users, X, Plus, Edit2, Check, Trash2, Cloud, RefreshCw,
    UserPlus, Link2, ShieldCheck, Loader2, AlertCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import {
    placeItemRepo,
    reservationRepo,
    expenseRepo,
    settlementLogRepo,
    packingRepo,
    todoRepo,
} from '../../services/db';
import {
    normalizeMemberProfiles,
    addMemberToTrip,
    reconcileCloudRbacMembers,
    getTripMemberUsageStats,
    renameTripMemberCascade,
    removeMemberFromTrip,
    findOrphanMemberTags,
    removeOrphanMemberTagCascade,
} from '../../services/trips/tripMemberService';
import {
    resolveSyncAuthContext,
    listTripMembers,
    upsertTripMember,
    removeTripMember,
    createTripInviteLink,
    buildInviteLinkUrl,
} from '../../services/auth/teamAuthService';
import { isEffectivelyOffline } from '../../services/sync/offlineModeService';
import { copyToClipboard } from '../../utils/clipboard';
import { useI18n } from '../../i18n';

export default function TripMembersModal({
    isOpen,
    onClose,
    activeTrip,
    updateTrip,
    refreshTrips,
    activeMemberFilter,
    setActiveMemberFilter,
    tickets = [],
    activities = [],
    dataSetters = {},
}) {
    const { t } = useI18n();
    const [newMemberInput, setNewMemberInput] = useState('');
    const [editingOldName, setEditingOldName] = useState('');
    const [editingNewName, setEditingNewName] = useState('');
    const [isRenaming, setIsRenaming] = useState(false);

    // 本趟關聯資料（供移除時顯示關聯筆數）
    const [tripData, setTripData] = useState({
        places: [],
        reservations: [],
        expenses: [],
        settlementLogs: [],
        packingItems: [],
        todos: [],
    });

    // 雲端 RBAC 狀態
    const [rbacMembers, setRbacMembers] = useState([]);
    const [isLoadingRbac, setIsLoadingRbac] = useState(false);
    const [rbacError, setRbacError] = useState('');
    const [assignEmail, setAssignEmail] = useState('');
    const [assignRole, setAssignRole] = useState('editor');
    const [isAssigning, setIsAssigning] = useState(false);
    const [inviteRole, setInviteRole] = useState('editor');
    const [isCreatingInvite, setIsCreatingInvite] = useState(false);
    const [generatedInviteUrl, setGeneratedInviteUrl] = useState('');

    // 移除確認狀態
    const [confirmRemoveMember, setConfirmRemoveMember] = useState(null);
    const [alsoRevokeCloud, setAlsoRevokeCloud] = useState(false);
    const [isRemoving, setIsRemoving] = useState(false);
    const [orphanActionBusy, setOrphanActionBusy] = useState('');

    const syncChannel = String(activeTrip?.syncChannel || '').trim();
    const authCtx = useMemo(() => (isOpen ? resolveSyncAuthContext() : resolveSyncAuthContext()), [isOpen]);
    const offline = isEffectivelyOffline();

    const { memberProfiles } = useMemo(
        () => normalizeMemberProfiles(activeTrip?.members, activeTrip?.memberProfiles),
        [activeTrip?.members, activeTrip?.memberProfiles]
    );

    const myRbacRole = useMemo(() => {
        if (!syncChannel) return 'owner';
        if (authCtx.storedApiToken || authCtx.teamUser?.role === 'admin') return 'owner';
        const myEmail = String(authCtx.teamUser?.email || '').trim().toLowerCase();
        const myId = String(authCtx.teamUser?.id || '').trim();
        const found = rbacMembers.find((m) => (
            (myEmail && String(m.email || '').trim().toLowerCase() === myEmail)
            || (myId && String(m.user_id || m.userId || '') === myId)
        ));
        if (found?.role) return found.role;
        // 離線或雲端清單尚未回傳時，回退檢查本地 memberProfiles 避免 viewer 越權編輯
        const localProfile = memberProfiles.find((p) => (
            (myEmail && String(p.email || '').trim().toLowerCase() === myEmail)
            || (myId && String(p.userId || '') === myId)
        ));
        return localProfile?.role || null;
    }, [syncChannel, authCtx.storedApiToken, authCtx.teamUser, rbacMembers, memberProfiles]);

    const isReadOnlyViewer = Boolean(syncChannel && !authCtx.storedApiToken && myRbacRole === 'viewer');
    const canManageCloudRbac = Boolean(
        syncChannel
        && !offline
        && authCtx.endpointUrl
        && authCtx.hasAuth
        && (authCtx.storedApiToken || myRbacRole === 'owner' || authCtx.teamUser?.role === 'admin')
    );

    const loadUsageAndRbac = useCallback(async () => {
        if (!isOpen || !activeTrip?.id) return;
        try {
            const [places, reservations, expenses, settlementLogs, packingItems, todos] = await Promise.all([
                placeItemRepo.getByTrip(activeTrip.id).catch(() => []),
                reservationRepo.getByTrip(activeTrip.id).catch(() => []),
                expenseRepo.getByTrip(activeTrip.id).catch(() => []),
                settlementLogRepo.getByTrip(activeTrip.id).catch(() => []),
                packingRepo.getByTrip(activeTrip.id).catch(() => []),
                todoRepo.getByTrip(activeTrip.id).catch(() => []),
            ]);
            setTripData({ places, reservations, expenses, settlementLogs, packingItems, todos });
        } catch {
            // ignore
        }

        if (syncChannel && !isEffectivelyOffline() && authCtx.endpointUrl && authCtx.hasAuth) {
            setIsLoadingRbac(true);
            setRbacError('');
            try {
                const list = await listTripMembers({
                    channel: syncChannel,
                    endpointUrl: authCtx.endpointUrl,
                    adminToken: authCtx.storedApiToken,
                });
                setRbacMembers(Array.isArray(list) ? list : []);
            } catch (err) {
                setRbacMembers([]);
                setRbacError(err?.message || '');
            } finally {
                setIsLoadingRbac(false);
            }
        } else {
            setRbacMembers([]);
            setRbacError('');
        }
    }, [isOpen, activeTrip?.id, syncChannel, authCtx.endpointUrl, authCtx.hasAuth, authCtx.storedApiToken]);

    useEffect(() => {
        if (isOpen) {
            setGeneratedInviteUrl('');
            setConfirmRemoveMember(null);
            setEditingOldName('');
            loadUsageAndRbac();
        }
    }, [isOpen, loadUsageAndRbac]);

    useEffect(() => {
        if (!isOpen) return undefined;
        const onKeyDown = (e) => {
            if (e.key === 'Escape') {
                if (editingOldName) {
                    setEditingOldName('');
                    return;
                }
                if (confirmRemoveMember) {
                    setConfirmRemoveMember(null);
                    return;
                }
                onClose?.();
            }
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [isOpen, onClose, editingOldName, confirmRemoveMember]);

    const rbacReconcile = useMemo(
        () => reconcileCloudRbacMembers(activeTrip, rbacMembers),
        [activeTrip, rbacMembers]
    );

    const rbacByEmail = useMemo(() => {
        const map = new Map();
        for (const m of rbacMembers) {
            const em = String(m?.email || '').trim().toLowerCase();
            if (em) map.set(em, m);
        }
        return map;
    }, [rbacMembers]);

    const orphanTags = useMemo(
        () => findOrphanMemberTags({
            trip: activeTrip,
            places: tripData.places,
            reservations: tripData.reservations,
            tickets,
            activities,
        }),
        [activeTrip, tripData.places, tripData.reservations, tickets, activities]
    );

    if (!isOpen || !activeTrip || typeof document === 'undefined' || !document.body) return null;

    const handleAddCompanion = async (e) => {
        e.preventDefault();
        if (isReadOnlyViewer || !newMemberInput.trim()) return;
        const next = addMemberToTrip(activeTrip, newMemberInput);
        await updateTrip({ ...activeTrip, ...next }, { silent: true });
        setNewMemberInput('');
        toast.success(t('tripMembers.addedSuccess'));
    };

    const handleSyncRbacToRoster = async () => {
        if (isReadOnlyViewer) return;
        const next = {
            members: rbacReconcile.members,
            memberProfiles: rbacReconcile.memberProfiles,
        };
        await updateTrip({ ...activeTrip, ...next }, { silent: true });
        toast.success(t('tripMembers.syncedRbacSuccess', { count: rbacReconcile.addedNames.length || rbacReconcile.updatedCount }));
    };

    const handleAdoptOrphanTag = async (tagName) => {
        if (isReadOnlyViewer || !tagName) return;
        setOrphanActionBusy(tagName);
        try {
            const next = addMemberToTrip(activeTrip, tagName);
            await updateTrip({ ...activeTrip, ...next }, { silent: true });
            toast.success(`已將「${tagName}」納入正式成員名單`);
        } finally {
            setOrphanActionBusy('');
        }
    };

    const handleMergeOrphanTag = async (tagName, targetName) => {
        if (isReadOnlyViewer || !tagName || !targetName) return;
        setOrphanActionBusy(tagName);
        try {
            const res = await renameTripMemberCascade({
                trip: activeTrip,
                oldName: tagName,
                newName: targetName,
                allowMerge: true,
                dataSetters,
            });
            if (!res.ok) {
                toast.error(res.error || '合併標籤失敗');
                return;
            }
            if (activeMemberFilter && activeMemberFilter.toLowerCase() === tagName.toLowerCase()) {
                setActiveMemberFilter?.(targetName);
            }
            await refreshTrips?.(activeTrip.id);
            await loadUsageAndRbac();
            toast.success(`已將舊標籤「${tagName}」合併至「${targetName}」`);
        } catch (err) {
            toast.error(err?.message || '合併標籤失敗');
        } finally {
            setOrphanActionBusy('');
        }
    };

    const handleRemoveOrphanTag = async (tagName) => {
        if (isReadOnlyViewer || !tagName) return;
        setOrphanActionBusy(tagName);
        try {
            const res = await removeOrphanMemberTagCascade({
                trip: activeTrip,
                tagName,
                dataSetters,
            });
            if (!res.ok) {
                toast.error(res.error || '清除標籤失敗');
                return;
            }
            if (activeMemberFilter && activeMemberFilter.toLowerCase() === tagName.toLowerCase()) {
                setActiveMemberFilter?.('all');
            }
            await refreshTrips?.(activeTrip.id);
            await loadUsageAndRbac();
            toast.success(`已清除未列管舊標籤「${tagName}」`);
        } catch (err) {
            toast.error(err?.message || '清除標籤失敗');
        } finally {
            setOrphanActionBusy('');
        }
    };

    const handleConfirmRename = async (oldName) => {
        const cleanNew = editingNewName.trim();
        if (!cleanNew || cleanNew === oldName) {
            setEditingOldName('');
            return;
        }
        setIsRenaming(true);
        try {
            const res = await renameTripMemberCascade({
                trip: activeTrip,
                oldName,
                newName: cleanNew,
                dataSetters,
            });
            if (!res.ok) {
                toast.error(res.error || t('tripMembers.renameFailed'));
                return;
            }
            if (activeMemberFilter && activeMemberFilter.toLowerCase() === oldName.toLowerCase()) {
                setActiveMemberFilter?.(cleanNew);
            }
            await refreshTrips?.(activeTrip.id);
            await loadUsageAndRbac();
            setEditingOldName('');
            const totalUpdated = Object.values(res.updatedCounts || {}).reduce((s, n) => s + (Number(n) || 0), 0);
            toast.success(t('tripMembers.renameSuccess', { oldName, newName: cleanNew, count: totalUpdated }));
        } catch (err) {
            toast.error(err?.message || t('tripMembers.renameFailed'));
        } finally {
            setIsRemoving(false);
            setIsRenaming(false);
        }
    };

    const handleRequestRemove = (profile) => {
        const liveRbac = profile.email ? rbacByEmail.get(profile.email.toLowerCase()) : null;
        const effectiveRole = liveRbac?.role || profile.role || '';
        const stats = getTripMemberUsageStats({ memberName: profile.name, ...tripData });
        setConfirmRemoveMember({ profile, stats, effectiveRole });
        setAlsoRevokeCloud(false);
    };

    const handleConfirmRemove = async () => {
        if (!confirmRemoveMember) return;
        const { profile, effectiveRole } = confirmRemoveMember;
        setIsRemoving(true);
        try {
            const shouldRevokeCloud = Boolean(
                alsoRevokeCloud && canManageCloudRbac && profile.email && effectiveRole !== 'owner'
            );
            // 先撤銷雲端權限，成功後再移除本地名單，防止雲端失敗造成狀態分裂
            if (shouldRevokeCloud) {
                await removeTripMember({
                    channel: syncChannel,
                    email: profile.email,
                    endpointUrl: authCtx.endpointUrl,
                    adminToken: authCtx.storedApiToken,
                });
            }
            const next = removeMemberFromTrip(activeTrip, profile.name);
            await updateTrip({ ...activeTrip, members: next.members, memberProfiles: next.memberProfiles }, { silent: true });
            if (activeMemberFilter && activeMemberFilter.toLowerCase() === profile.name.toLowerCase()) {
                setActiveMemberFilter?.('all');
            }
            if (shouldRevokeCloud) {
                toast.success(t('tripMembers.removedWithRbac', { name: profile.name }));
            } else {
                toast.success(t('tripMembers.removedRosterOnly', { name: profile.name }));
            }
            setConfirmRemoveMember(null);
            await loadUsageAndRbac();
        } catch (err) {
            toast.error(err?.message || t('tripMembers.removeFailed'));
        } finally {
            setIsRemoving(false);
        }
    };

    const handleAssignRbac = async (e) => {
        e.preventDefault();
        const email = assignEmail.trim().toLowerCase();
        if (!email || !canManageCloudRbac) return;
        setIsAssigning(true);
        try {
            await upsertTripMember({
                channel: syncChannel,
                email,
                role: assignRole,
                endpointUrl: authCtx.endpointUrl,
                adminToken: authCtx.storedApiToken,
            });
            const updatedList = await listTripMembers({
                channel: syncChannel,
                endpointUrl: authCtx.endpointUrl,
                adminToken: authCtx.storedApiToken,
            }).catch(() => rbacMembers);
            setRbacMembers(Array.isArray(updatedList) ? updatedList : rbacMembers);
            const matched = (updatedList || []).find((m) => String(m.email || '').trim().toLowerCase() === email);
            const displayName = matched?.display_name || matched?.displayName || email.split('@')[0];
            const next = addMemberToTrip(activeTrip, {
                name: displayName,
                email,
                userId: matched?.user_id || matched?.userId || '',
                role: assignRole,
                avatarUrl: matched?.avatar_url || matched?.avatarUrl || '',
            });
            await updateTrip({ ...activeTrip, ...next }, { silent: true });
            setAssignEmail('');
            toast.success(t('tripMembers.assignedRbacSuccess', { email, role: assignRole }));
        } catch (err) {
            toast.error(err?.message || t('tripMembers.assignRbacFailed'));
        } finally {
            setIsAssigning(false);
        }
    };

    const handleGenerateInviteLink = async () => {
        if (!canManageCloudRbac) return;
        setIsCreatingInvite(true);
        try {
            const invite = await createTripInviteLink({
                channel: syncChannel,
                role: inviteRole,
                maxUses: 10,
                expiresInDays: 7,
                endpointUrl: authCtx.endpointUrl,
                adminToken: authCtx.storedApiToken,
            });
            const url = buildInviteLinkUrl(invite.code, syncChannel);
            setGeneratedInviteUrl(url);
            const copied = await copyToClipboard(url).catch(() => false);
            toast.success(copied ? t('tripMembers.inviteCopied') : t('tripMembers.inviteCreated'));
        } catch (err) {
            toast.error(err?.message || t('tripMembers.inviteFailed'));
        } finally {
            setIsCreatingInvite(false);
        }
    };

    const roleBadgeClass = (role) => {
        if (role === 'owner') return 'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-900/40 dark:text-amber-200 dark:border-amber-700';
        if (role === 'editor') return 'bg-indigo-100 text-indigo-800 border-indigo-200 dark:bg-indigo-900/40 dark:text-indigo-200 dark:border-indigo-700';
        if (role === 'viewer') return 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
        return 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-800';
    };

    return createPortal(
        <div
            className="fixed inset-0 z-[75] bg-black/55 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={onClose}
        >
            <div
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl w-full max-w-xl max-h-[88vh] flex flex-col overflow-hidden text-slate-900 dark:text-slate-100"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
                <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-9 h-9 rounded-xl bg-indigo-100 dark:bg-indigo-900/50 text-indigo-600 dark:text-indigo-300 flex items-center justify-center shrink-0">
                            <Users className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                            <h3 className="text-base font-extrabold truncate">{t('tripMembers.title')}</h3>
                            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                                {activeTrip.title}{syncChannel ? ` · ☁️ ${syncChannel}` : ` · ${t('tripMembers.localOnlyMode')}`}
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                        aria-label="Close"
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {/* Body */}
                <div className="p-5 overflow-y-auto space-y-5 flex-1">
                    {isReadOnlyViewer && (
                        <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs text-slate-600 dark:text-slate-300">
                            <AlertCircle className="w-4 h-4 shrink-0 text-slate-500" />
                            <span>{t('tripMembers.viewerReadOnlyHint')}</span>
                        </div>
                    )}

                    {/* 新增同行旅伴（支援逗號批次輸入） */}
                    {!isReadOnlyViewer && (
                        <form onSubmit={handleAddCompanion} className="flex gap-2">
                            <input
                                type="text"
                                value={newMemberInput}
                                onChange={(e) => setNewMemberInput(e.target.value)}
                                placeholder={t('tripMembers.addPlaceholder')}
                                className="flex-1 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3.5 py-2 text-sm focus:outline-none focus:border-indigo-500"
                            />
                            <button
                                type="submit"
                                disabled={!newMemberInput.trim()}
                                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white text-xs font-bold transition shrink-0"
                            >
                                <Plus className="w-4 h-4" />
                                <span>{t('tripMembers.addBtn')}</span>
                            </button>
                        </form>
                    )}

                    {/* 雲端 RBAC 待同步提醒條 */}
                    {!isReadOnlyViewer && (rbacReconcile.missingFromRoster.length > 0 || rbacReconcile.updatedCount > 0) && (
                        <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800">
                            <div className="text-xs text-indigo-800 dark:text-indigo-200 flex items-center gap-2">
                                <Cloud className="w-4 h-4 shrink-0 text-indigo-500" />
                                <span>
                                    {rbacReconcile.missingFromRoster.length > 0
                                        ? t('tripMembers.rbacPendingSync', { count: rbacReconcile.missingFromRoster.length })
                                        : t('tripMembers.rbacRolesUpdated')}
                                </span>
                            </div>
                            <button
                                type="button"
                                onClick={handleSyncRbacToRoster}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold shrink-0 transition"
                            >
                                <RefreshCw className="w-3 h-3" />
                                <span>{t('tripMembers.syncRbacBtn')}</span>
                            </button>
                        </div>
                    )}

                    {/* 統一同行成員清單 */}
                    <div className="space-y-2">
                        <div className="flex items-center justify-between">
                            <h4 className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                                {t('tripMembers.rosterHeading', { count: memberProfiles.length })}
                            </h4>
                            {syncChannel && !offline && (
                                <button
                                    type="button"
                                    onClick={loadUsageAndRbac}
                                    disabled={isLoadingRbac}
                                    className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-indigo-600 transition"
                                >
                                    <RefreshCw className={`w-3 h-3 ${isLoadingRbac ? 'animate-spin' : ''}`} />
                                    <span>{t('tripMembers.refreshBtn')}</span>
                                </button>
                            )}
                        </div>

                        {memberProfiles.length === 0 ? (
                            <div className="text-center py-6 px-4 rounded-xl border border-dashed border-slate-200 dark:border-slate-700 text-xs text-slate-400">
                                {t('tripMembers.emptyRoster')}
                            </div>
                        ) : (
                            <div className="space-y-2">
                                {memberProfiles.map((profile) => {
                                    const liveRbac = profile.email ? rbacByEmail.get(profile.email.toLowerCase()) : null;
                                    const effectiveRole = liveRbac?.role || profile.role || '';
                                    const stats = getTripMemberUsageStats({ memberName: profile.name, ...tripData });
                                    const isEditing = editingOldName === profile.name;

                                    return (
                                        <div
                                            key={profile.name}
                                            className="p-3 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-800/40 flex items-center justify-between gap-3"
                                        >
                                            <div className="flex items-center gap-3 min-w-0 flex-1">
                                                <div className="w-8 h-8 rounded-full bg-indigo-600/15 dark:bg-indigo-400/20 text-indigo-700 dark:text-indigo-300 font-extrabold text-xs flex items-center justify-center shrink-0">
                                                    {profile.name.slice(0, 2).toUpperCase()}
                                                </div>
                                                <div className="min-w-0 flex-1">
                                                    {isEditing ? (
                                                        <div className="flex items-center gap-1.5">
                                                            <input
                                                                type="text"
                                                                value={editingNewName}
                                                                onChange={(e) => setEditingNewName(e.target.value)}
                                                                onKeyDown={(e) => {
                                                                    if (e.key === 'Enter') handleConfirmRename(profile.name);
                                                                    if (e.key === 'Escape') {
                                                                        e.stopPropagation();
                                                                        setEditingOldName('');
                                                                    }
                                                                }}
                                                                autoFocus
                                                                className="w-36 sm:w-44 px-2 py-1 text-xs rounded-lg border border-indigo-400 bg-white dark:bg-slate-900 focus:outline-none"
                                                            />
                                                            <button
                                                                type="button"
                                                                disabled={isRenaming || !editingNewName.trim()}
                                                                onClick={() => handleConfirmRename(profile.name)}
                                                                className="p-1 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40"
                                                                title={t('tripMembers.saveRename')}
                                                            >
                                                                {isRenaming ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => setEditingOldName('')}
                                                                className="p-1 rounded-lg text-slate-400 hover:text-slate-600"
                                                            >
                                                                <X className="w-3.5 h-3.5" />
                                                            </button>
                                                        </div>
                                                    ) : (
                                                        <div className="flex items-center gap-2 flex-wrap">
                                                            <span className="text-sm font-bold truncate">{profile.name}</span>
                                                            <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-md border ${roleBadgeClass(effectiveRole)}`}>
                                                                {effectiveRole ? effectiveRole.toUpperCase() : t('tripMembers.localTagBadge')}
                                                            </span>
                                                        </div>
                                                    )}
                                                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                                        {profile.email ? `${profile.email} · ` : ''}
                                                        {t('tripMembers.usageSummary', {
                                                            places: stats.places,
                                                            expenses: stats.expenses,
                                                            prep: stats.prep,
                                                        })}
                                                    </div>
                                                </div>
                                            </div>

                                            {!isReadOnlyViewer && !isEditing && (
                                                <div className="flex items-center gap-1.5 shrink-0">
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setEditingOldName(profile.name);
                                                            setEditingNewName(profile.name);
                                                        }}
                                                        className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:text-indigo-600 hover:border-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-900/40 transition"
                                                        title={t('tripMembers.renameHint')}
                                                    >
                                                        <Edit2 className="w-3.5 h-3.5" />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => handleRequestRemove(profile)}
                                                        className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:text-rose-600 hover:border-rose-300 hover:bg-rose-50 dark:hover:bg-rose-900/40 transition"
                                                        title={t('tripMembers.removeHint')}
                                                    >
                                                        <Trash2 className="w-3.5 h-3.5" />
                                                    </button>
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        )}

                        {/* 未列管舊標籤偵測與一鍵合併／清理 */}
                        {!isReadOnlyViewer && orphanTags.length > 0 && (
                            <div className="mt-3 p-3 rounded-xl border border-amber-300/60 dark:border-amber-700/60 bg-amber-50/70 dark:bg-amber-950/30 space-y-2">
                                <div className="flex items-center gap-1.5 text-xs font-bold text-amber-800 dark:text-amber-300">
                                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                                    <span>偵測到未列管舊標籤 ({orphanTags.length})</span>
                                </div>
                                <p className="text-[11px] text-amber-700/90 dark:text-amber-300/80 leading-relaxed">
                                    這些名稱出現在本趟行程的景點或預訂標籤中，但不在上方正式名單內。可納入名單、合併至現有成員，或直接清除標籤。
                                </p>
                                <div className="space-y-1.5">
                                    {orphanTags.map((tag) => {
                                        const busy = orphanActionBusy === tag;
                                        return (
                                            <div
                                                key={tag}
                                                className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-white/80 dark:bg-slate-900/60 border border-amber-200/70 dark:border-amber-800/60"
                                            >
                                                <span className="text-xs font-bold text-slate-800 dark:text-slate-100">{tag}</span>
                                                <div className="flex flex-wrap items-center gap-1.5">
                                                    <button
                                                        type="button"
                                                        disabled={busy}
                                                        onClick={() => handleAdoptOrphanTag(tag)}
                                                        className="px-2 py-1 rounded-md text-[11px] font-bold bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50 transition"
                                                    >
                                                        納入名單
                                                    </button>
                                                    {memberProfiles.length > 0 && (
                                                        <select
                                                            disabled={busy}
                                                            defaultValue=""
                                                            onChange={(e) => {
                                                                const target = e.target.value;
                                                                if (target) handleMergeOrphanTag(tag, target);
                                                                e.target.value = '';
                                                            }}
                                                            className="px-2 py-1 rounded-md text-[11px] font-bold bg-amber-100 dark:bg-amber-900/50 text-amber-900 dark:text-amber-200 border border-amber-300/70 dark:border-amber-700/70 cursor-pointer disabled:opacity-50"
                                                        >
                                                            <option value="">合併至成員…</option>
                                                            {memberProfiles.map((p) => (
                                                                <option key={p.name} value={p.name}>
                                                                    合併至 {p.name}
                                                                </option>
                                                            ))}
                                                        </select>
                                                    )}
                                                    <button
                                                        type="button"
                                                        disabled={busy}
                                                        onClick={() => handleRemoveOrphanTag(tag)}
                                                        className="px-2 py-1 rounded-md text-[11px] font-bold bg-rose-50 dark:bg-rose-950/60 hover:bg-rose-100 text-rose-600 dark:text-rose-300 border border-rose-200 dark:border-rose-800 disabled:opacity-50 transition"
                                                    >
                                                        清除標籤
                                                    </button>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}
                    </div>

                    {/* 移除確認區塊 */}
                    {confirmRemoveMember && (
                        <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 space-y-2.5">
                            <div className="text-xs font-bold text-rose-800 dark:text-rose-200">
                                {t('tripMembers.confirmRemoveTitle', { name: confirmRemoveMember.profile.name })}
                            </div>
                            <p className="text-[11px] text-rose-700/90 dark:text-rose-300/90">
                                {t('tripMembers.confirmRemoveDesc', { total: confirmRemoveMember.stats.total })}
                            </p>
                            {canManageCloudRbac && confirmRemoveMember.profile.email && confirmRemoveMember.effectiveRole !== 'owner' && (
                                <label className="flex items-center gap-2 text-xs text-rose-800 dark:text-rose-200 cursor-pointer">
                                    <input
                                        type="checkbox"
                                        checked={alsoRevokeCloud}
                                        onChange={(e) => setAlsoRevokeCloud(e.target.checked)}
                                        className="rounded border-rose-300 text-rose-600"
                                    />
                                    <span>{t('tripMembers.alsoRevokeCloudLabel', { email: confirmRemoveMember.profile.email })}</span>
                                </label>
                            )}
                            <div className="flex items-center justify-end gap-2 pt-1">
                                <button
                                    type="button"
                                    onClick={() => setConfirmRemoveMember(null)}
                                    className="px-3 py-1.5 rounded-lg text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-800"
                                >
                                    {t('tripMembers.cancelBtn')}
                                </button>
                                <button
                                    type="button"
                                    disabled={isRemoving}
                                    onClick={handleConfirmRemove}
                                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold disabled:opacity-50"
                                >
                                    {isRemoving && <Loader2 className="w-3 h-3 animate-spin" />}
                                    <span>{t('tripMembers.confirmRemoveBtn')}</span>
                                </button>
                            </div>
                        </div>
                    )}

                    {/* 雲端共編 RBAC 與一鍵邀請區塊（僅 Owner / 擁有者裝置） */}
                    {canManageCloudRbac && (
                        <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
                            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-slate-200">
                                <ShieldCheck className="w-4 h-4 text-indigo-500" />
                                <span>{t('tripMembers.cloudCollabHeading')}</span>
                            </div>

                            <form onSubmit={handleAssignRbac} className="flex flex-col sm:flex-row gap-2">
                                <input
                                    type="email"
                                    value={assignEmail}
                                    onChange={(e) => setAssignEmail(e.target.value)}
                                    placeholder={t('tripMembers.assignEmailPlaceholder')}
                                    className="flex-1 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-indigo-500"
                                />
                                <select
                                    value={assignRole}
                                    onChange={(e) => setAssignRole(e.target.value)}
                                    className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-2 text-xs font-semibold"
                                >
                                    <option value="editor">editor ({t('tripMembers.roleEditor')})</option>
                                    <option value="viewer">viewer ({t('tripMembers.roleViewer')})</option>
                                </select>
                                <button
                                    type="submit"
                                    disabled={isAssigning || !assignEmail.trim()}
                                    className="inline-flex items-center justify-center gap-1 px-3.5 py-2 rounded-xl bg-slate-900 dark:bg-indigo-600 hover:bg-slate-800 dark:hover:bg-indigo-700 disabled:opacity-40 text-white text-xs font-bold transition shrink-0"
                                >
                                    {isAssigning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UserPlus className="w-3.5 h-3.5" />}
                                    <span>{t('tripMembers.assignBtn')}</span>
                                </button>
                            </form>

                            <div className="flex flex-wrap items-center gap-2 pt-1">
                                <select
                                    value={inviteRole}
                                    onChange={(e) => setInviteRole(e.target.value)}
                                    className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-semibold"
                                >
                                    <option value="editor">{t('tripMembers.inviteEditor')}</option>
                                    <option value="viewer">{t('tripMembers.inviteViewer')}</option>
                                </select>
                                <button
                                    type="button"
                                    disabled={isCreatingInvite}
                                    onClick={handleGenerateInviteLink}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-900/40 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 text-indigo-700 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-700 text-xs font-bold transition"
                                >
                                    {isCreatingInvite ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2 className="w-3.5 h-3.5" />}
                                    <span>{t('tripMembers.generateInviteBtn')}</span>
                                </button>
                            </div>

                            {generatedInviteUrl && (
                                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center gap-2">
                                    <input
                                        type="text"
                                        readOnly
                                        value={generatedInviteUrl}
                                        onFocus={(e) => e.target.select()}
                                        className="flex-1 bg-transparent text-[11px] font-mono text-slate-700 dark:text-slate-200 focus:outline-none"
                                    />
                                    <button
                                        type="button"
                                        onClick={() => {
                                            copyToClipboard(generatedInviteUrl).then((ok) => {
                                                if (ok) toast.success(t('tripMembers.inviteCopied'));
                                            });
                                        }}
                                        className="px-2.5 py-1 rounded-lg bg-indigo-600 text-white text-[11px] font-bold shrink-0"
                                    >
                                        {t('tripMembers.copyBtn')}
                                    </button>
                                </div>
                            )}

                            {rbacError && (
                                <p className="text-[11px] text-amber-600 dark:text-amber-400">{rbacError}</p>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>,
        document.body
    );
}
