/**
 * TripSwitcher.jsx
 * 獨立的旅程切換器元件（僅於 My Trips 工作區內顯示，與 4 大工作台同行整合）：
 * 包含所有旅程分組下拉（規劃中／進行中 vs 已結束／封存）、新增旅程 Modal、編輯旅程 Modal、封存與刪除。
 */

import React, { useState, useMemo, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
    Calendar, Plus, ChevronDown, ChevronRight, Edit2, Archive, ArchiveRestore, Trash2, X, Cloud, CloudDownload, Loader2, RefreshCw, Lock, Unlock,
} from 'lucide-react';
import { toast } from 'sonner';
import { useTrek } from '../../contexts/TrekContext';
import {
    useTicketDataContext,
    useHotelDataContext,
    useActivityDataContext,
    useOverrideDataContext,
} from '../../contexts/DataContext';
import { useI18n } from '../../i18n';
import { getTripStatus, isTripArchivedOrEnded } from '../../services/trips/tripStatusService';
import { formatDateRangeWithWeekday } from '../../utils/dateHelpers';
import {
    suggestSyncChannel,
    sanitizeChannelSlug,
    isValidSyncChannel,
    deriveOwnerSlug,
    composeOwnerChannel,
    stripOwnerPrefix,
} from '../../utils/channelSlug';
import {
    listRemoteChannels,
    pullFromIngestApi,
    pushToIngestApi,
    setLastSyncedRevision,
} from '../../services/api/ingestApiService';
import { resolveSyncAuthContext, getStoredTeamUser } from '../../services/auth/teamAuthService';
import { isEffectivelyOffline } from '../../services/sync/offlineModeService';
import { parseUnifiedJsonInput, executeUnifiedJsonImport, buildFullJsonExport } from '../../services/import/jsonTripImportService';
import { tripRepo, withRemoteSyncGuard } from '../../services/db';
import { STARTER_TEMPLATES, createTripFromStarterTemplate } from '../../services/trips/starterTemplatesService';
import { useConfirmDialog } from '../common/ConfirmDialog';
import { useAccessibleDialog } from '../common/AccessibleModal';

export default function TripSwitcher() {
    const { lang, t } = useI18n();
    const { confirm: requestConfirm, ConfirmDialogElement } = useConfirmDialog();
    const {
        trips,
        activeTrip,
        activeTripId,
        selectTrip,
        createTrip,
        updateTrip,
        deleteTrip,
        toggleArchiveTrip,
        refreshTrips,
        isSharedView,
        isLoading,
    } = useTrek();

    const ticketContext = useTicketDataContext();
    const hotelContext = useHotelDataContext();
    const activityContext = useActivityDataContext();
    const overrideContext = useOverrideDataContext();

    const [isDropdownOpen, setIsDropdownOpen] = useState(false);
    const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
    const { dialogProps: createDialogProps } = useAccessibleDialog({
        isOpen: isCreateModalOpen,
        onClose: () => setIsCreateModalOpen(false),
    });
    const [isArchivedExpanded, setIsArchivedExpanded] = useState(true);
    const dropdownRef = useRef(null);

    // 雲端其他旅程探索（展開下拉按需查詢 + 60 秒快取）
    const [cloudTrips, setCloudTrips] = useState([]);
    const [isLoadingCloudTrips, setIsLoadingCloudTrips] = useState(false);
    const [importingChannel, setImportingChannel] = useState('');
    const cloudCacheRef = useRef({ ts: 0, authKey: '', items: [] });

    // Create Trip Form
    const [newTitle, setNewTitle] = useState('');
    const [newStartDate, setNewStartDate] = useState(() => new Date().toISOString().split('T')[0]);
    const [newEndDate, setNewEndDate] = useState(() => {
        const d = new Date();
        d.setDate(d.getDate() + 4);
        return d.toISOString().split('T')[0];
    });
    const [newCurrency, setNewCurrency] = useState('TWD');
    const [newSyncEnabled, setNewSyncEnabled] = useState(true);
    const [newSyncChannel, setNewSyncChannel] = useState('');
    const [isChannelManuallyEdited, setIsChannelManuallyEdited] = useState(false);
    const [isCustomChannelUnlocked, setIsCustomChannelUnlocked] = useState(false);

    // Edit Trip Form
    const [editingTrip, setEditingTrip] = useState(null);
    const [editTitle, setEditTitle] = useState('');
    const [editStartDate, setEditStartDate] = useState('');
    const [editEndDate, setEditEndDate] = useState('');
    const [editCurrency, setEditCurrency] = useState('TWD');
    const [editStatus, setEditStatus] = useState('planning');
    const [editSyncEnabled, setEditSyncEnabled] = useState(false);
    const [editSyncChannel, setEditSyncChannel] = useState('');
    const [editHadExistingChannel, setEditHadExistingChannel] = useState(false);
    const [isEditCustomChannelUnlocked, setIsEditCustomChannelUnlocked] = useState(false);

    const currentTeamUser = getStoredTeamUser();
    const ownerSlug = deriveOwnerSlug(currentTeamUser);
    const canUnlockCustomChannel = Boolean(resolveSyncAuthContext().storedApiToken);
    const useNewOwnerPrefix = Boolean(ownerSlug) && !isCustomChannelUnlocked;
    const useEditOwnerPrefix = Boolean(ownerSlug) && !editHadExistingChannel && !isEditCustomChannelUnlocked;

    const cloudMetaByChannel = useMemo(() => {
        const map = new Map();
        for (const ct of cloudTrips || []) {
            if (ct?.channel) map.set(ct.channel, ct);
        }
        return map;
    }, [cloudTrips]);

    const existingChannels = useMemo(
        () => [
            ...(trips || []).map((tr) => tr.syncChannel).filter(Boolean),
            ...(cloudTrips || []).map((ct) => ct.channel).filter(Boolean),
        ],
        [trips, cloudTrips]
    );

    // 建立旅程時自動推導 syncChannel（一旦使用者手動改過則不再覆蓋）
    useEffect(() => {
        if (!isCreateModalOpen || !newSyncEnabled || isChannelManuallyEdited) return;
        if (!newTitle.trim()) {
            setNewSyncChannel('');
            return;
        }
        const suggested = suggestSyncChannel({
            title: newTitle,
            startDate: newStartDate,
            existingChannels,
            ownerSlug: useNewOwnerPrefix ? ownerSlug : '',
        });
        setNewSyncChannel(useNewOwnerPrefix ? stripOwnerPrefix(suggested, ownerSlug) : suggested);
    }, [isCreateModalOpen, newTitle, newStartDate, newSyncEnabled, isChannelManuallyEdited, existingChannels, ownerSlug, useNewOwnerPrefix]);

    // 展開下拉選單時按需查詢雲端旅程清單（60 秒快取，離線／未認證時靜默略過）
    const fetchCloudTrips = async ({ force = false } = {}) => {
        if (isSharedView || isEffectivelyOffline()) return;
        const { endpointUrl, apiToken: effectiveToken, storedApiToken, teamJwt, hasTeamSession, hasAuth, authCacheKey } = resolveSyncAuthContext();
        if (!endpointUrl || !hasAuth) {
            cloudCacheRef.current = { ts: 0, authKey: '', items: [] };
            setCloudTrips([]);
            return;
        }
        const now = Date.now();
        if (!force && cloudCacheRef.current.authKey === authCacheKey && now - cloudCacheRef.current.ts < 60000 && cloudCacheRef.current.items.length > 0) {
            setCloudTrips(cloudCacheRef.current.items);
            return;
        }
        setIsLoadingCloudTrips(true);
        try {
            const res = await listRemoteChannels({
                endpointUrl,
                apiToken: effectiveToken,
                withMeta: true,
                fallbackToCookieOn401: Boolean(storedApiToken && hasTeamSession),
                fallbackToken: teamJwt,
            });
            const items = Array.isArray(res?.items) ? res.items : [];
            cloudCacheRef.current = { ts: Date.now(), authKey: authCacheKey, items };
            setCloudTrips(items);
        } catch {
            // 靜默降級：不干擾本地旅程切換
        } finally {
            setIsLoadingCloudTrips(false);
        }
    };

    useEffect(() => {
        if (isDropdownOpen) {
            fetchCloudTrips();
        }
    }, [isDropdownOpen]);

    // 過濾出尚未綁定到任何本機旅程的「☁️ 雲端其他旅程」
    const unimportedCloudTrips = useMemo(() => {
        const localChannelSet = new Set(
            (trips || []).map((tr) => String(tr.syncChannel || '').trim().toLowerCase()).filter(Boolean)
        );
        return (cloudTrips || []).filter(
            (ct) => ct?.channel && !localChannelSet.has(String(ct.channel).trim().toLowerCase())
        );
    }, [cloudTrips, trips]);

    // 點擊「☁️ 雲端其他旅程」一鍵拉取建檔（R-02 withRemoteSyncGuard + R-04 強制 merge + new）
    const handleImportCloudTrip = async (cloudItem) => {
        const ch = String(cloudItem?.channel || '').trim();
        if (!ch || importingChannel) return;

        // 防重複建檔：若本機已有相同 syncChannel 直接切換
        const existingLocal = (trips || []).find(
            (tr) => String(tr.syncChannel || '').trim().toLowerCase() === ch.toLowerCase()
        );
        if (existingLocal) {
            selectTrip(existingLocal.id);
            setIsDropdownOpen(false);
            return;
        }

        const { endpointUrl, apiToken: effectiveToken } = resolveSyncAuthContext();
        if (!endpointUrl) return;

        setImportingChannel(ch);
        const toastId = toast.loading(t('tripSwitcher.importingCloudTrip', { channel: ch }));
        try {
            const res = await pullFromIngestApi({
                endpointUrl,
                apiToken: effectiveToken,
                channel: ch,
                sinceRevision: -1,
            });
            if (!res?.data) {
                toast.info(t('tripSwitcher.cloudTripEmpty', { channel: ch }), { id: toastId });
                return;
            }
            const parsed = parseUnifiedJsonInput(JSON.stringify(res.data), { activeTrip: null });
            const importRes = await withRemoteSyncGuard(() => executeUnifiedJsonImport({
                parsed,
                activeTrip: null,
                mode: 'merge',
                tripTarget: 'new',
                dataSetters: {
                    setTickets: ticketContext.setTickets,
                    setTripLabels: ticketContext.setTripLabels,
                    setTripBudgets: ticketContext.setTripBudgets,
                    setHotels: hotelContext.setHotels,
                    setActivities: activityContext.setActivities,
                    setOverrides: overrideContext.setOverrides,
                },
            }));
            if (importRes?.targetTripId) {
                const created = await tripRepo.get(importRes.targetTripId);
                if (created) {
                    await withRemoteSyncGuard(() => tripRepo.save({
                        ...created,
                        syncChannel: ch,
                        ...(cloudItem.ownerName ? { cloudOwnerName: cloudItem.ownerName } : {}),
                        ...(cloudItem.myRole ? { cloudMyRole: cloudItem.myRole } : {}),
                        updatedAt: Date.now(),
                    }));
                }
            }
            if (res.revision) {
                setLastSyncedRevision(ch, res.revision);
            }
            await refreshTrips(importRes?.targetTripId || null);
            setIsDropdownOpen(false);
            toast.success(t('tripSwitcher.importCloudSuccess', { title: cloudItem.title || ch, rev: res.revision || 1 }), { id: toastId });
        } catch (err) {
            toast.error(t('tripSwitcher.importCloudError', { message: err.message }), { id: toastId });
        } finally {
            setImportingChannel('');
        }
    };

    useEffect(() => {
        if (!isDropdownOpen) return undefined;
        const onClickOutside = (e) => {
            if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
                setIsDropdownOpen(false);
            }
        };
        document.addEventListener('mousedown', onClickOutside);
        return () => document.removeEventListener('mousedown', onClickOutside);
    }, [isDropdownOpen]);

    useEffect(() => {
        const onOpenCreate = () => {
            setIsDropdownOpen(false);
            setIsCreateModalOpen(true);
        };
        window.addEventListener('treklite:open-create-trip', onOpenCreate);
        return () => window.removeEventListener('treklite:open-create-trip', onOpenCreate);
    }, []);

    const { activeTrips, archivedTrips } = useMemo(() => {
        const active = [];
        const archived = [];
        (trips || []).forEach((trip) => {
            if (isTripArchivedOrEnded(trip)) archived.push(trip);
            else active.push(trip);
        });
        return { activeTrips: active, archivedTrips: archived };
    }, [trips]);

    const handleCreateSubmit = async (e) => {
        e.preventDefault();
        if (!newTitle.trim()) return;
        const resolvedChannel = newSyncEnabled
            ? (useNewOwnerPrefix
                ? (composeOwnerChannel(ownerSlug, newSyncChannel) || suggestSyncChannel({ title: newTitle, startDate: newStartDate, existingChannels, ownerSlug }))
                : (sanitizeChannelSlug(newSyncChannel) || suggestSyncChannel({ title: newTitle, startDate: newStartDate, existingChannels })))
            : '';
        const createdTrip = await createTrip({
            title: newTitle.trim(),
            startDate: newStartDate,
            endDate: newEndDate,
            baseCurrency: newCurrency,
            syncChannel: resolvedChannel,
            ...(resolvedChannel && currentTeamUser?.displayName ? { cloudOwnerName: currentTeamUser.displayName, cloudMyRole: 'owner' } : {}),
        });

        // 若開啟雲端同步且在線已認證，背景自動首次推送開通新頻道
        if (resolvedChannel && createdTrip && !isEffectivelyOffline()) {
            const { endpointUrl, apiToken: effectiveToken, hasAuth } = resolveSyncAuthContext();
            if (endpointUrl && hasAuth) {
                const payload = buildFullJsonExport({ trip: createdTrip });
                pushToIngestApi({
                    endpointUrl,
                    apiToken: effectiveToken,
                    channel: resolvedChannel,
                    payload,
                    mode: 'merge',
                }).then((res) => {
                    if (res?.revision) {
                        setLastSyncedRevision(resolvedChannel, res.revision);
                        cloudCacheRef.current.ts = 0;
                        toast.success(t('tripSwitcher.cloudChannelOpened', { channel: resolvedChannel, rev: res.revision }));
                    }
                }).catch((err) => {
                    const msg = String(err?.message || '');
                    if (err?.status === 403 || /403|Forbidden|權限不足/i.test(msg)) {
                        toast.error(t('tripSwitcher.channelConflict403', { channel: resolvedChannel }));
                    }
                });
            }
        }

        setNewTitle('');
        setNewSyncEnabled(true);
        setNewSyncChannel('');
        setIsChannelManuallyEdited(false);
        setIsCustomChannelUnlocked(false);
        setIsCreateModalOpen(false);
        setIsDropdownOpen(false);
    };

    const handleOpenEdit = (trip, e) => {
        e.stopPropagation();
        setEditingTrip(trip);
        setEditTitle(trip.title || '');
        setEditStartDate(trip.startDate || '');
        setEditEndDate(trip.endDate || '');
        setEditCurrency(trip.baseCurrency || 'TWD');
        setEditStatus(trip.status || 'planning');
        const hasCh = isValidSyncChannel(trip.syncChannel);
        setEditHadExistingChannel(hasCh);
        setIsEditCustomChannelUnlocked(false);
        setEditSyncEnabled(hasCh);
        if (hasCh) {
            setEditSyncChannel(trip.syncChannel);
        } else {
            const suggested = suggestSyncChannel({ title: trip.title, startDate: trip.startDate, existingChannels, ownerSlug });
            setEditSyncChannel(ownerSlug ? stripOwnerPrefix(suggested, ownerSlug) : suggested);
        }
        setIsDropdownOpen(false);
    };

    const handleEditSubmit = async (e) => {
        e.preventDefault();
        if (!editingTrip || !editTitle.trim()) return;
        const nextChannel = editSyncEnabled
            ? (useEditOwnerPrefix
                ? (composeOwnerChannel(ownerSlug, editSyncChannel) || suggestSyncChannel({ title: editTitle, startDate: editStartDate, existingChannels, ownerSlug }))
                : (sanitizeChannelSlug(editSyncChannel) || suggestSyncChannel({ title: editTitle, startDate: editStartDate, existingChannels })))
            : '';
        await updateTrip({
            ...editingTrip,
            title: editTitle.trim(),
            startDate: editStartDate,
            endDate: editEndDate,
            baseCurrency: editCurrency,
            status: editStatus,
            syncChannel: nextChannel,
            ...(!editHadExistingChannel && nextChannel && currentTeamUser?.displayName
                ? { cloudOwnerName: currentTeamUser.displayName, cloudMyRole: 'owner' }
                : {}),
        });
        setIsEditCustomChannelUnlocked(false);
        setEditingTrip(null);
    };

    const renderOwnershipBadge = ({ myRole, ownerName } = {}) => {
        if (!myRole) return null;
        if (myRole === 'owner') {
            return (
                <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 shrink-0 font-semibold">
                    {t('tripSwitcher.badgeMine')}
                </span>
            );
        }
        const roleLabel = myRole === 'editor' ? t('tripSwitcher.roleEditor') : t('tripSwitcher.roleViewer');
        const badgeText = ownerName
            ? t('tripSwitcher.badgeSharedBy', { owner: ownerName, role: roleLabel })
            : t('tripSwitcher.badgeSharedRole', { role: roleLabel });
        const cls = myRole === 'editor'
            ? 'bg-violet-50 text-violet-700 border-violet-200'
            : 'bg-slate-100 text-slate-600 border-slate-200';
        return (
            <span className={`text-[10px] px-1.5 py-0.2 rounded-full border shrink-0 font-medium max-w-[140px] truncate ${cls}`} title={badgeText}>
                {badgeText}
            </span>
        );
    };

    return (
        <div className="relative" ref={dropdownRef}>
            <button
                type="button"
                onClick={() => !isSharedView && setIsDropdownOpen((v) => !v)}
                className="flex items-center gap-2 bg-slate-50 hover:bg-slate-100 border border-slate-200/90 px-3 py-1.5 rounded-xl text-xs sm:text-sm transition-all text-slate-900 shadow-2xs"
            >
                <Calendar className="w-4 h-4 text-indigo-600 shrink-0" />
                <span className="font-extrabold max-w-[140px] sm:max-w-[220px] truncate">
                    {activeTrip ? activeTrip.title : (isLoading ? t('tripSwitcher.loading') : t('tripSwitcher.selectOrCreate'))}
                </span>
                {activeTrip && (
                    <span className="text-[11px] text-slate-500 font-medium hidden xl:inline">
                        ({formatDateRangeWithWeekday(activeTrip.startDate, activeTrip.endDate, lang, true)})
                    </span>
                )}
                {activeTrip && (() => {
                    const st = getTripStatus(activeTrip);
                    if (st === 'ongoing') {
                        return <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold hidden sm:inline">{t('tripSwitcher.ongoing')}</span>;
                    }
                    if (st === 'completed') {
                        return <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200 font-bold hidden sm:inline">{t('tripSwitcher.completed')}</span>;
                    }
                    if (st === 'archived') {
                        return <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 font-bold hidden sm:inline">{t('tripSwitcher.archived')}</span>;
                    }
                    return null;
                })()}
                {!isSharedView && <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
            </button>

            {isDropdownOpen && !isSharedView && (
                <div className="absolute left-0 mt-2 w-80 sm:w-96 bg-white border border-slate-200 rounded-2xl shadow-2xl py-2 z-50 animate-in fade-in zoom-in-95 duration-100">
                    <div className="px-3.5 py-2 border-b border-slate-100 flex items-center justify-between text-xs text-slate-500 font-bold uppercase tracking-wider">
                        <span>{t('tripSwitcher.allTrips', { count: trips.length })}</span>
                        <button
                            type="button"
                            onClick={() => { setIsCreateModalOpen(true); setIsDropdownOpen(false); }}
                            className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold normal-case transition"
                        >
                            <Plus className="w-3.5 h-3.5" /> {t('tripSwitcher.newTrip')}
                        </button>
                    </div>

                    <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                        {/* 規劃與進行中 */}
                        <div className="py-1">
                            <div className="px-3.5 py-1 text-[11px] font-bold text-slate-400">
                                {t('tripSwitcher.activeSection', { count: activeTrips.length })}
                            </div>
                            {activeTrips.length === 0 ? (
                                <div className="px-4 py-3 text-xs text-slate-400 text-center">{t('tripSwitcher.noActive')}</div>
                            ) : (
                                activeTrips.map((trip) => {
                                    const status = getTripStatus(trip);
                                    const isActive = trip.id === activeTripId;
                                    return (
                                        <div
                                            key={trip.id}
                                            className={`px-3.5 py-2 flex items-center justify-between hover:bg-slate-50 cursor-pointer transition ${isActive ? 'bg-indigo-50/70 text-indigo-900 font-bold border-l-2 border-indigo-600' : 'text-slate-700'
                                                }`}
                                            onClick={() => { selectTrip(trip.id); setIsDropdownOpen(false); }}
                                        >
                                            <div className="truncate pr-2 flex-1">
                                                <div className="text-sm truncate flex items-center gap-1.5">
                                                    <span className="truncate">{trip.title}</span>
                                                    {renderOwnershipBadge({
                                                        myRole: cloudMetaByChannel.get(trip.syncChannel)?.myRole || trip.cloudMyRole || '',
                                                        ownerName: cloudMetaByChannel.get(trip.syncChannel)?.ownerName || trip.cloudOwnerName || '',
                                                    })}
                                                    {status === 'ongoing' && (
                                                        <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 shrink-0 font-semibold">
                                                            進行中
                                                        </span>
                                                    )}
                                                </div>
                                                <div className="text-[11px] text-slate-400 mt-0.5">{formatDateRangeWithWeekday(trip.startDate, trip.endDate, lang)}</div>
                                            </div>
                                            <div className="flex items-center gap-0.5 shrink-0">
                                                <button
                                                    type="button"
                                                    onClick={(e) => handleOpenEdit(trip, e)}
                                                    className="text-slate-400 hover:text-indigo-600 p-1.5 rounded-lg hover:bg-indigo-50 transition"
                                                    title="編輯旅程"
                                                >
                                                    <Edit2 className="w-3.5 h-3.5" />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={(e) => { e.stopPropagation(); toggleArchiveTrip(trip.id); }}
                                                    className="text-slate-400 hover:text-amber-600 p-1.5 rounded-lg hover:bg-amber-50 transition"
                                                    title="封存此旅程"
                                                >
                                                    <Archive className="w-3.5 h-3.5" />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={async (e) => {
                                                        e.stopPropagation();
                                                        const ok = await requestConfirm({
                                                            message: `確定要刪除旅程「${trip.title}」及其所有預訂與日程嗎？此操作無法復原。`,
                                                            danger: true,
                                                        });
                                                        if (ok) {
                                                            deleteTrip(trip.id);
                                                        }
                                                    }}
                                                    className="text-slate-400 hover:text-rose-600 p-1.5 rounded-lg hover:bg-rose-50 transition"
                                                    title="刪除旅程"
                                                >
                                                    <Trash2 className="w-3.5 h-3.5" />
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })
                            )}
                        </div>

                        {/* 已結束與封存 */}
                        {archivedTrips.length > 0 && (
                            <div className="pt-1 bg-slate-50/60">
                                <button
                                    type="button"
                                    onClick={(e) => { e.stopPropagation(); setIsArchivedExpanded((v) => !v); }}
                                    className="w-full px-3.5 py-1.5 flex items-center justify-between text-xs text-slate-500 hover:text-slate-800 transition font-bold"
                                >
                                    <span className="flex items-center gap-1.5">
                                        <Archive className="w-3 h-3 text-slate-400" />
                                        <span>{t('tripSwitcher.archivedSection', { count: archivedTrips.length })}</span>
                                    </span>
                                    {isArchivedExpanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                                </button>
                                {isArchivedExpanded && (
                                    <div className="pb-1">
                                        {archivedTrips.map((trip) => {
                                            const status = getTripStatus(trip);
                                            const isActive = trip.id === activeTripId;
                                            return (
                                                <div
                                                    key={trip.id}
                                                    className={`px-3.5 py-2 flex items-center justify-between hover:bg-slate-100/80 cursor-pointer transition ${isActive ? 'bg-indigo-50/70 text-indigo-900 font-bold border-l-2 border-indigo-600' : 'text-slate-500 hover:text-slate-800'
                                                        }`}
                                                    onClick={() => { selectTrip(trip.id); setIsDropdownOpen(false); }}
                                                >
                                                    <div className="truncate pr-2 flex-1">
                                                        <div className="text-sm truncate flex items-center gap-1.5">
                                                            <span className="truncate">{trip.title}</span>
                                                            {renderOwnershipBadge({
                                                                myRole: cloudMetaByChannel.get(trip.syncChannel)?.myRole || trip.cloudMyRole || '',
                                                                ownerName: cloudMetaByChannel.get(trip.syncChannel)?.ownerName || trip.cloudOwnerName || '',
                                                            })}
                                                            {status === 'completed' && (
                                                                <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-slate-200/70 text-slate-600 shrink-0 font-normal">已結束</span>
                                                            )}
                                                            {status === 'archived' && (
                                                                <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-amber-50 text-amber-700 border border-amber-200 shrink-0 font-normal">已封存</span>
                                                            )}
                                                        </div>
                                                        <div className="text-[11px] text-slate-400 mt-0.5">{formatDateRangeWithWeekday(trip.startDate, trip.endDate, lang)}</div>
                                                    </div>
                                                    <div className="flex items-center gap-0.5 shrink-0">
                                                        <button
                                                            type="button"
                                                            onClick={(e) => handleOpenEdit(trip, e)}
                                                            className="text-slate-400 hover:text-indigo-600 p-1.5 rounded-lg hover:bg-indigo-50 transition"
                                                            title="編輯旅程"
                                                        >
                                                            <Edit2 className="w-3.5 h-3.5" />
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={(e) => { e.stopPropagation(); toggleArchiveTrip(trip.id); }}
                                                            className="text-slate-400 hover:text-emerald-600 p-1.5 rounded-lg hover:bg-emerald-50 transition"
                                                            title="解除封存"
                                                        >
                                                            <ArchiveRestore className="w-3.5 h-3.5" />
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={async (e) => {
                                                                e.stopPropagation();
                                                                const ok = await requestConfirm({
                                                                    message: `確定要刪除旅程「${trip.title}」及其所有預訂與日程嗎？此操作無法復原。`,
                                                                    danger: true,
                                                                });
                                                                if (ok) {
                                                                    deleteTrip(trip.id);
                                                                }
                                                            }}
                                                            className="text-slate-400 hover:text-rose-600 p-1.5 rounded-lg hover:bg-rose-50 transition"
                                                            title="刪除旅程"
                                                        >
                                                            <Trash2 className="w-3.5 h-3.5" />
                                                        </button>
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        )}

                        {/* ☁️ 雲端其他旅程（尚未匯入至本機之頻道，展開自動按需查詢） */}
                        {(isLoadingCloudTrips || unimportedCloudTrips.length > 0) && (
                            <div className="pt-1 border-t border-slate-100 bg-indigo-50/30">
                                <div className="px-3.5 py-1.5 flex items-center justify-between text-[11px] font-bold text-indigo-700">
                                    <span className="flex items-center gap-1.5">
                                        <Cloud className="w-3.5 h-3.5 text-indigo-500" />
                                        <span>{t('tripSwitcher.cloudTripsSection', { count: unimportedCloudTrips.length })}</span>
                                    </span>
                                    <button
                                        type="button"
                                        onClick={(e) => { e.stopPropagation(); fetchCloudTrips({ force: true }); }}
                                        disabled={isLoadingCloudTrips}
                                        className="text-indigo-500 hover:text-indigo-700 p-0.5 rounded transition disabled:opacity-50"
                                        title={t('tripSwitcher.refreshCloudTrips')}
                                    >
                                        <RefreshCw className={`w-3 h-3 ${isLoadingCloudTrips ? 'animate-spin' : ''}`} />
                                    </button>
                                </div>
                                {isLoadingCloudTrips && unimportedCloudTrips.length === 0 ? (
                                    <div className="px-3.5 py-2 text-[11px] text-slate-400 flex items-center gap-1.5">
                                        <Loader2 className="w-3 h-3 animate-spin" />
                                        <span>{t('tripSwitcher.scanningCloudTrips')}</span>
                                    </div>
                                ) : (
                                    <div className="pb-1">
                                        {unimportedCloudTrips.map((ct) => {
                                            const isPulling = importingChannel === ct.channel;
                                            return (
                                                <button
                                                    key={ct.channel}
                                                    type="button"
                                                    disabled={Boolean(importingChannel)}
                                                    onClick={(e) => { e.stopPropagation(); handleImportCloudTrip(ct); }}
                                                    className="w-full px-3.5 py-2 flex items-center justify-between gap-2 text-left hover:bg-indigo-100/60 transition disabled:opacity-60"
                                                >
                                                    <div className="min-w-0 flex-1">
                                                        <div className="text-xs font-bold text-slate-800 truncate flex items-center gap-1.5">
                                                            <span className="truncate">{ct.title || ct.channel}</span>
                                                            {renderOwnershipBadge({ myRole: ct.myRole, ownerName: ct.ownerName })}
                                                            {ct.revision > 0 && (
                                                                <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-indigo-100 text-indigo-700 shrink-0">
                                                                    v{ct.revision}
                                                                </span>
                                                            )}
                                                        </div>
                                                        <div className="text-[10px] text-slate-500 font-mono truncate mt-0.5">
                                                            {ct.channel}{ct.startDate ? ` · ${ct.startDate}` : ''}{ct.endDate ? ` ~ ${ct.endDate}` : ''}
                                                        </div>
                                                    </div>
                                                    <span className="shrink-0 inline-flex items-center gap-1 text-[11px] font-bold text-indigo-600 bg-white border border-indigo-200 px-2 py-1 rounded-lg shadow-2xs">
                                                        {isPulling ? <Loader2 className="w-3 h-3 animate-spin" /> : <CloudDownload className="w-3 h-3" />}
                                                        <span>{t('tripSwitcher.pullCloudTripBtn')}</span>
                                                    </span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* Create Trip Modal */}
            {isCreateModalOpen && typeof document !== 'undefined' && document.body && createPortal(
                <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-[80] flex items-center justify-center p-4">
                    <div {...createDialogProps} aria-label={t('tripSwitcher.createTitle')} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl max-w-md w-full p-6 shadow-2xl text-slate-900 dark:text-slate-100 animate-in fade-in zoom-in-95 duration-150">
                        <h3 className="text-lg font-extrabold mb-3 flex items-center gap-2">
                            <Calendar className="w-5 h-5 text-indigo-600 dark:text-indigo-400" /> {t('tripSwitcher.createTitle')}
                        </h3>
                        {/* 從精選範本快速建立 */}
                        <div className="mb-4 p-2.5 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-100 dark:border-indigo-800/70 space-y-2">
                            <div className="text-[11px] font-extrabold text-indigo-800 dark:text-indigo-200">
                                ✨ {t('tripSwitcher.starterStripTitle')}
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                                {STARTER_TEMPLATES.map((tpl) => (
                                    <button
                                        key={tpl.id}
                                        type="button"
                                        onClick={async () => {
                                            try {
                                                const res = await createTripFromStarterTemplate(tpl.id);
                                                await refreshTrips();
                                                selectTrip(res.trip.id);
                                                setIsCreateModalOpen(false);
                                                toast.success(tpl.title);
                                            } catch (err) {
                                                toast.error(err?.message || '建立範本失敗');
                                            }
                                        }}
                                        className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 hover:bg-indigo-100 dark:hover:bg-slate-700 border border-indigo-200 dark:border-indigo-700 text-[11px] font-bold text-indigo-700 dark:text-indigo-200 transition"
                                    >
                                        {tpl.emoji} {tpl.title}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <form onSubmit={handleCreateSubmit} className="space-y-4">
                            <div>
                                <label className="block text-xs font-bold text-slate-500 mb-1">旅程名稱</label>
                                <input
                                    type="text"
                                    required
                                    placeholder="例如：2026 東京富士山賞櫻"
                                    value={newTitle}
                                    onChange={(e) => setNewTitle(e.target.value)}
                                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-indigo-500"
                                />
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs font-bold text-slate-500 mb-1">出發日期</label>
                                    <input
                                        type="date"
                                        required
                                        value={newStartDate}
                                        onChange={(e) => setNewStartDate(e.target.value)}
                                        className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-indigo-500"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-slate-500 mb-1">回程日期</label>
                                    <input
                                        type="date"
                                        required
                                        value={newEndDate}
                                        onChange={(e) => setNewEndDate(e.target.value)}
                                        className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-indigo-500"
                                    />
                                </div>
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-slate-500 mb-1">結算基準幣別</label>
                                <select
                                    value={newCurrency}
                                    onChange={(e) => setNewCurrency(e.target.value)}
                                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-indigo-500"
                                >
                                    <option value="TWD">TWD - 新台幣 (預設)</option>
                                    <option value="JPY">JPY - 日圓</option>
                                    <option value="USD">USD - 美元</option>
                                    <option value="EUR">EUR - 歐元</option>
                                    <option value="KRW">KRW - 韓元</option>
                                    <option value="THB">THB - 泰銖</option>
                                </select>
                            </div>
                            <div className="p-3 rounded-xl bg-indigo-50/60 border border-indigo-100 space-y-2">
                                <label className="flex items-center gap-2 cursor-pointer">
                                    <input
                                        type="checkbox"
                                        checked={newSyncEnabled}
                                        onChange={(e) => setNewSyncEnabled(e.target.checked)}
                                        className="rounded text-indigo-600"
                                    />
                                    <span className="text-xs font-bold text-indigo-900 flex items-center gap-1">
                                        <Cloud className="w-3.5 h-3.5 text-indigo-600" />
                                        {t('tripSwitcher.enableCloudSync')}
                                    </span>
                                </label>
                                {newSyncEnabled && (
                                    <div>
                                        <div className="flex items-center justify-between gap-2 mb-1">
                                            <label className="block text-[11px] font-semibold text-indigo-700">
                                                {t('tripSwitcher.syncChannelLabel')}
                                            </label>
                                            {ownerSlug && canUnlockCustomChannel && (
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        const nextUnlocked = !isCustomChannelUnlocked;
                                                        setIsCustomChannelUnlocked(nextUnlocked);
                                                        if (nextUnlocked) {
                                                            setNewSyncChannel(composeOwnerChannel(ownerSlug, newSyncChannel) || newSyncChannel);
                                                        } else {
                                                            setNewSyncChannel(stripOwnerPrefix(newSyncChannel, ownerSlug));
                                                        }
                                                    }}
                                                    className="inline-flex items-center gap-1 text-[10px] font-semibold text-indigo-600 hover:text-indigo-800 transition"
                                                >
                                                    {isCustomChannelUnlocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                                                    <span>{isCustomChannelUnlocked ? t('tripSwitcher.lockOwnerPrefix') : t('tripSwitcher.unlockCustomChannel')}</span>
                                                </button>
                                            )}
                                        </div>
                                        {useNewOwnerPrefix ? (
                                            <div className="flex items-stretch rounded-lg border border-indigo-200 bg-white overflow-hidden focus-within:border-indigo-500">
                                                <span className="px-2.5 py-1.5 text-xs font-mono font-bold bg-indigo-100/80 text-indigo-800 border-r border-indigo-200 select-none shrink-0">
                                                    {ownerSlug}-
                                                </span>
                                                <input
                                                    type="text"
                                                    value={newSyncChannel}
                                                    onChange={(e) => {
                                                        setIsChannelManuallyEdited(true);
                                                        setNewSyncChannel(e.target.value);
                                                    }}
                                                    placeholder="osaka-2027"
                                                    className="w-full bg-white px-2.5 py-1.5 text-xs font-mono text-slate-900 focus:outline-none"
                                                />
                                            </div>
                                        ) : (
                                            <input
                                                type="text"
                                                value={newSyncChannel}
                                                onChange={(e) => {
                                                    setIsChannelManuallyEdited(true);
                                                    setNewSyncChannel(e.target.value);
                                                }}
                                                placeholder="osaka-2027"
                                                className="w-full bg-white border border-indigo-200 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-900 focus:outline-none focus:border-indigo-500"
                                            />
                                        )}
                                        {useNewOwnerPrefix && composeOwnerChannel(ownerSlug, newSyncChannel) && (
                                            <p className="text-[10px] font-mono text-indigo-800 mt-1">
                                                {t('tripSwitcher.channelPreview', { channel: composeOwnerChannel(ownerSlug, newSyncChannel) })}
                                            </p>
                                        )}
                                        <p className="text-[10px] text-indigo-700/80 mt-1">{t('tripSwitcher.syncChannelHint')}</p>
                                    </div>
                                )}
                            </div>
                            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                                <button
                                    type="button"
                                    onClick={() => {
                                        setIsCustomChannelUnlocked(false);
                                        setIsChannelManuallyEdited(false);
                                        setIsCreateModalOpen(false);
                                    }}
                                    className="px-4 py-2 rounded-xl text-sm font-bold text-slate-500 hover:bg-slate-100"
                                >
                                    取消
                                </button>
                                <button
                                    type="submit"
                                    className="px-5 py-2 bg-slate-900 hover:bg-indigo-600 rounded-xl text-sm font-bold text-white shadow-sm transition"
                                >
                                    建立旅程
                                </button>
                            </div>
                        </form>
                    </div>
                </div>,
                document.body
            )}

            {/* Edit Trip Modal */}
            {editingTrip && typeof document !== 'undefined' && document.body && createPortal(
                <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-[80] flex items-center justify-center p-4">
                    <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-6 shadow-2xl text-slate-900 animate-in fade-in zoom-in-95 duration-150">
                        <div className="flex items-center justify-between mb-4 border-b border-slate-100 pb-3">
                            <h3 className="font-extrabold text-base flex items-center gap-2">
                                <Edit2 className="w-4 h-4 text-indigo-600" />
                                <span>編輯旅程資訊</span>
                            </h3>
                            <button type="button" onClick={() => { setIsEditCustomChannelUnlocked(false); setEditingTrip(null); }} className="text-slate-400 hover:text-slate-700">
                                <X className="w-5 h-5" />
                            </button>
                        </div>
                        <form onSubmit={handleEditSubmit} className="space-y-4">
                            <div>
                                <label className="block text-xs font-bold text-slate-500 mb-1">旅程名稱</label>
                                <input
                                    type="text"
                                    required
                                    value={editTitle}
                                    onChange={(e) => setEditTitle(e.target.value)}
                                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-indigo-500"
                                />
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs font-bold text-slate-500 mb-1">出發日期</label>
                                    <input
                                        type="date"
                                        required
                                        value={editStartDate}
                                        onChange={(e) => setEditStartDate(e.target.value)}
                                        className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-indigo-500"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-slate-500 mb-1">回程日期</label>
                                    <input
                                        type="date"
                                        required
                                        value={editEndDate}
                                        onChange={(e) => setEditEndDate(e.target.value)}
                                        className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-indigo-500"
                                    />
                                </div>
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-slate-500 mb-1">結算基準幣別</label>
                                <select
                                    value={editCurrency}
                                    onChange={(e) => setEditCurrency(e.target.value)}
                                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-indigo-500"
                                >
                                    <option value="TWD">TWD - 新台幣</option>
                                    <option value="JPY">JPY - 日圓</option>
                                    <option value="USD">USD - 美元</option>
                                    <option value="EUR">EUR - 歐元</option>
                                    <option value="KRW">KRW - 韓元</option>
                                    <option value="THB">THB - 泰銖</option>
                                </select>
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-slate-500 mb-1">旅程狀態</label>
                                <select
                                    value={editStatus}
                                    onChange={(e) => setEditStatus(e.target.value)}
                                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-indigo-500"
                                >
                                    <option value="planning">規劃中 (依行程日期自動運作)</option>
                                    <option value="ongoing">進行中 (手動指定)</option>
                                    <option value="completed">已結束 (行程結束)</option>
                                    <option value="archived">已封存 (封存收納)</option>
                                </select>
                            </div>
                            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                                <label className="flex items-center gap-2 cursor-pointer">
                                    <input
                                        type="checkbox"
                                        checked={editSyncEnabled}
                                        onChange={(e) => setEditSyncEnabled(e.target.checked)}
                                        className="rounded text-indigo-600"
                                    />
                                    <span className="text-xs font-bold text-slate-800 flex items-center gap-1">
                                        <Cloud className="w-3.5 h-3.5 text-indigo-600" />
                                        {t('tripSwitcher.enableCloudSync')}
                                    </span>
                                </label>
                                {editSyncEnabled ? (
                                    <div>
                                        {!editHadExistingChannel && ownerSlug && canUnlockCustomChannel && (
                                            <div className="flex justify-end mb-1">
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        const nextUnlocked = !isEditCustomChannelUnlocked;
                                                        setIsEditCustomChannelUnlocked(nextUnlocked);
                                                        if (nextUnlocked) {
                                                            setEditSyncChannel(composeOwnerChannel(ownerSlug, editSyncChannel) || editSyncChannel);
                                                        } else {
                                                            setEditSyncChannel(stripOwnerPrefix(editSyncChannel, ownerSlug));
                                                        }
                                                    }}
                                                    className="inline-flex items-center gap-1 text-[10px] font-semibold text-indigo-600 hover:text-indigo-800 transition"
                                                >
                                                    {isEditCustomChannelUnlocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                                                    <span>{isEditCustomChannelUnlocked ? t('tripSwitcher.lockOwnerPrefix') : t('tripSwitcher.unlockCustomChannel')}</span>
                                                </button>
                                            </div>
                                        )}
                                        {useEditOwnerPrefix ? (
                                            <div className="flex items-stretch rounded-lg border border-slate-300 bg-white overflow-hidden focus-within:border-indigo-500">
                                                <span className="px-2.5 py-1.5 text-xs font-mono font-bold bg-indigo-50 text-indigo-800 border-r border-slate-300 select-none shrink-0">
                                                    {ownerSlug}-
                                                </span>
                                                <input
                                                    type="text"
                                                    value={editSyncChannel}
                                                    onChange={(e) => setEditSyncChannel(e.target.value)}
                                                    placeholder="osaka-2027"
                                                    className="w-full bg-white px-2.5 py-1.5 text-xs font-mono text-slate-900 focus:outline-none"
                                                />
                                            </div>
                                        ) : (
                                            <input
                                                type="text"
                                                value={editSyncChannel}
                                                onChange={(e) => setEditSyncChannel(e.target.value)}
                                                placeholder="tokyo-2026"
                                                className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-900 focus:outline-none focus:border-indigo-500"
                                            />
                                        )}
                                        {useEditOwnerPrefix && composeOwnerChannel(ownerSlug, editSyncChannel) && (
                                            <p className="text-[10px] font-mono text-indigo-700 mt-1">
                                                {t('tripSwitcher.channelPreview', { channel: composeOwnerChannel(ownerSlug, editSyncChannel) })}
                                            </p>
                                        )}
                                        <p className="text-[10px] text-slate-500 mt-1">{t('tripSwitcher.syncChannelHint')}</p>
                                    </div>
                                ) : (
                                    <p className="text-[10px] text-slate-500">{t('tripSwitcher.localOnlyHint')}</p>
                                )}
                            </div>
                            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                                <button
                                    type="button"
                                    onClick={() => { setIsEditCustomChannelUnlocked(false); setEditingTrip(null); }}
                                    className="px-4 py-2 rounded-xl text-sm font-bold text-slate-500 hover:bg-slate-100"
                                >
                                    取消
                                </button>
                                <button
                                    type="submit"
                                    className="px-5 py-2 bg-slate-900 hover:bg-indigo-600 rounded-xl text-sm font-bold text-white shadow-sm transition"
                                >
                                    儲存修改
                                </button>
                            </div>
                        </form>
                    </div>
                </div>,
                document.body
            )}
            {ConfirmDialogElement}
        </div>
    );
}
