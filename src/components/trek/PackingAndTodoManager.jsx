/**
 * PackingAndTodoManager.jsx
 * 行李清單、行前待辦事項與 50MB/500MB 檔案管理中心：
 * - 行李清單：範本套用、分類篩選、三級能見度、行李重量累計滾動
 * - 待辦事項：到期倒數、優先級標籤、逾期預警
 * - 檔案中心：50MB 大檔與 500MB 影片直傳 Google Drive、軟刪除垃圾桶與一鍵還原
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { 
    CheckSquare, 
    Square, 
    Plus, 
    Trash2, 
    Scale, 
    Calendar, 
    AlertCircle, 
    UploadCloud, 
    FileText, 
    Video, 
    Image as ImageIcon, 
    RotateCcw, 
    ExternalLink, 
    Layers, 
    SlidersHorizontal,
    Sparkles,
    Loader2,
    MapPin,
    Globe,
    Copy,
    RefreshCw,
} from 'lucide-react';
import { toast } from 'sonner';
import { useTrek } from '../../contexts/TrekContext';
import { packingRepo, todoRepo, fileRepo, STORES } from '../../services/db';
import { PACKING_CATEGORIES, PACKING_TEMPLATES, calculatePackingStats } from '../../services/packing/packingTemplates';
import { calculateBaggageAllowance } from '../../services/packing/baggageAllowanceService';
import { sanitizeSafeHref } from '../../utils/imageSafety';
import { uploadLargeFileToDrive } from '../../services/files/gdriveUploadService';
import {
    uploadMediaToR2,
    listMediaFromR2,
    deleteMediaFromR2,
} from '../../services/api/ingestApiService';
import { resolveSyncAuthContext } from '../../services/auth/teamAuthService';
import { useConfirmDialog } from '../common/ConfirmDialog';
import { formatDateWithWeekday } from '../../utils/dateHelpers';
import { useI18n } from '../../i18n';
import { useSyncContext } from '../../contexts/SyncContext';
import { STORAGE_KEYS } from '../../constants/storageKeys';
import { useLocalStorage } from '../../hooks/useLocalStorage';
import { loadGoogleSyncMap, isTodoDone } from '../../utils/googleSync/syncState';
import { copyToClipboard } from '../../utils/clipboard';
import BookingCountdownWidget from './BookingCountdownWidget';

export default function PackingAndTodoManager() {
    const { lang } = useI18n();
    const { activeTrip, trips = [], dataVersion = 0, updateTrip } = useTrek();
    const { accessToken, isSyncing, handleSyncToTasks, handleSyncToCalendar, login } = useSyncContext();
    const [googleSyncMap, setGoogleSyncMap] = useState(() => loadGoogleSyncMap());

    // 範圍模式：'trip' (預設：僅當前選定行程) | 'all' (全域：所有行程整合總匯)
    const [scope, setScope] = useLocalStorage(STORAGE_KEYS.PACKING_SCOPE, 'trip');

    const [activeSubTab, setActiveSubTab] = useLocalStorage(STORAGE_KEYS.PACKING_SUB_TAB, 'packing'); // 'packing' | 'todos' | 'files'

    // ── 行李狀態 ──────────────────────────────────────────────────────────
    const [packingItems, setPackingItems] = useState([]);
    const [selectedCategory, setSelectedCategory] = useLocalStorage(STORAGE_KEYS.PACKING_CATEGORY, 'all');
    const [selectedVisibility, setSelectedVisibility] = useLocalStorage(STORAGE_KEYS.PACKING_VISIBILITY, 'all');
    const [showWeightRollup, setShowWeightRollup] = useLocalStorage(STORAGE_KEYS.PACKING_WEIGHT_ROLLUP, true);
    const [newPackingName, setNewPackingName] = useState('');
    const [newPackingCategory, setNewPackingCategory] = useState('essential');
    const [newPackingNotes, setNewPackingNotes] = useState('');
    const [newPackingWeight, setNewPackingWeight] = useState(200);
    const [newPackingBag, setNewPackingBag] = useState('隨身背包');
    const [newPackingVisibility, setNewPackingVisibility] = useState('all');
    const [newPackingAssignee, setNewPackingAssignee] = useState('全體');
    const [mobileWeightExpanded, setMobileWeightExpanded] = useState(false);
    const packingInputRef = useRef(null);
    const todoInputRef = useRef(null);

    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        const onFabAdd = (e) => {
            if (e?.detail?.tab === 'packing') {
                if (activeSubTab === 'todos') {
                    setTimeout(() => {
                        todoInputRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
                        todoInputRef.current?.focus?.();
                    }, 60);
                } else {
                    setActiveSubTab('packing');
                    setTimeout(() => {
                        packingInputRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
                        packingInputRef.current?.focus?.();
                    }, 60);
                }
            }
        };
        window.addEventListener('treklite:mobile-fab-add', onFabAdd);
        return () => window.removeEventListener('treklite:mobile-fab-add', onFabAdd);
    }, [activeSubTab]);

    // ── 待辦狀態 ──────────────────────────────────────────────────────────
    const [todos, setTodos] = useState([]);
    const [newTodoTitle, setNewTodoTitle] = useState('');
    const [newTodoPriority, setNewTodoPriority] = useState('medium');
    const [newTodoDueDate, setNewTodoDueDate] = useState('');
    const [newTodoAssignee, setNewTodoAssignee] = useState('我');
    const [newTodoCategory, setNewTodoCategory] = useState('general');
    const [todoAssigneeFilter, setTodoAssigneeFilter] = useState('all');

    // ── 檔案狀態 ──────────────────────────────────────────────────────────
    const [files, setFiles] = useState([]);
    const [showTrash, setShowTrash] = useLocalStorage(STORAGE_KEYS.PACKING_SHOW_TRASH, false);
    const { confirm: requestConfirm, ConfirmDialogElement } = useConfirmDialog();
    const [uploadProgress, setUploadProgress] = useState(null);

    const resolveCloudMediaAuth = useCallback(() => {
        const { endpointUrl, apiToken, hasAuth } = resolveSyncAuthContext();
        const channel = String(activeTrip?.syncChannel || '').trim();
        return {
            endpointUrl,
            apiToken,
            channel,
            canSync: Boolean(endpointUrl && channel && hasAuth),
        };
    }, [activeTrip?.syncChannel]);

    // 1. 載入資料 (依 Scope 區分當前旅程或全域；已綁定雲端頻道時同步合併 Cloudflare R2 附件，附序號守衛防競態)
    const loadSeqRef = useRef(0);
    const loadAllData = useCallback(async () => {
        const seq = ++loadSeqRef.current;
        if (scope === 'trip') {
            if (!activeTrip?.id) {
                if (seq === loadSeqRef.current) {
                    setPackingItems([]);
                    setTodos([]);
                    setFiles([]);
                }
                return;
            }
            const pItems = await packingRepo.getByTrip(activeTrip.id);
            if (seq !== loadSeqRef.current) return;
            setPackingItems(pItems);

            const tItems = await todoRepo.getByTrip(activeTrip.id);
            if (seq !== loadSeqRef.current) return;
            tItems.sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || ''));
            setTodos(tItems);

            const fItems = await fileRepo.getByTrip(activeTrip.id);
            if (seq !== loadSeqRef.current) return;
            let mergedFiles = fItems;
            const cloudAuth = resolveCloudMediaAuth();
            if (cloudAuth.canSync) {
                try {
                    const r2Res = await listMediaFromR2({
                        endpointUrl: cloudAuth.endpointUrl,
                        apiToken: cloudAuth.apiToken,
                        channel: cloudAuth.channel,
                    });
                    const r2Map = new Map((r2Res.items || []).map((it) => [it.id, it]));
                    const seenR2Ids = new Set();
                    mergedFiles = fItems.map((lf) => {
                        if (lf.r2MediaId && r2Map.has(lf.r2MediaId)) {
                            seenR2Ids.add(lf.r2MediaId);
                            return { ...lf, r2SignedUrl: r2Map.get(lf.r2MediaId).signedUrl || lf.r2SignedUrl };
                        }
                        return lf;
                    });
                    for (const rm of r2Res.items || []) {
                        if (seenR2Ids.has(rm.id)) continue;
                        mergedFiles.push({
                            id: `r2_${rm.id}`,
                            tripId: activeTrip.id,
                            parentId: activeTrip.id,
                            parentType: 'trip',
                            fileName: rm.fileName || rm.id,
                            fileSize: Number(rm.sizeBytes || 0),
                            mimeType: rm.contentType || 'application/octet-stream',
                            r2MediaId: rm.id,
                            r2SignedUrl: rm.signedUrl || null,
                            isRemoteOnly: true,
                            isTrash: false,
                            uploadedAt: rm.createdAt ? new Date(rm.createdAt).getTime() : Date.now(),
                        });
                    }
                } catch {
                    // 離線或未綁定 R2 時靜默降級回本地檔案列表
                }
            }
            if (seq === loadSeqRef.current) setFiles(mergedFiles);
        } else {
            const pItems = await packingRepo.getAll();
            if (seq !== loadSeqRef.current) return;
            setPackingItems(pItems);

            const tItems = await todoRepo.getAll();
            if (seq !== loadSeqRef.current) return;
            tItems.sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || ''));
            setTodos(tItems);

            const fItems = await fileRepo.getAll();
            if (seq !== loadSeqRef.current) return;
            setFiles(fItems);
        }
    }, [scope, activeTrip, resolveCloudMediaAuth]);

    useEffect(() => {
        loadAllData();
    }, [loadAllData, dataVersion]);

    // 監聽 Google Tasks 雙向拉回完成狀態與同步對應表更新
    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        const onMapUpdated = () => setGoogleSyncMap(loadGoogleSyncMap());
        const onLocalMutation = (e) => {
            if (e?.detail?.storeName === STORES.TODOS) {
                loadAllData();
            }
        };
        window.addEventListener('treklite:google-sync-map-updated', onMapUpdated);
        window.addEventListener('treklite:local-mutation', onLocalMutation);
        return () => {
            window.removeEventListener('treklite:google-sync-map-updated', onMapUpdated);
            window.removeEventListener('treklite:local-mutation', onLocalMutation);
        };
    }, [loadAllData]);

    if (!activeTrip && scope === 'trip') return null;

    // ── 行李操作 ──────────────────────────────────────────────────────────
    const handleTogglePacked = async (item) => {
        const updated = { ...item, isPacked: !item.isPacked };
        await packingRepo.save(updated);
        setPackingItems(prev => prev.map(i => i.id === item.id ? updated : i));
    };

    const handleAddPackingItem = async (e) => {
        e.preventDefault();
        if (!newPackingName.trim()) return;

        const targetTripId = activeTrip?.id || (trips[0]?.id || 'default');
        const newItem = {
            id: `pack_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            tripId: targetTripId,
            category: newPackingCategory,
            itemName: newPackingName.trim(),
            notes: newPackingNotes.trim(),
            isPacked: false,
            assignee: newPackingAssignee.trim() || '全體',
            visibilityTier: newPackingVisibility, // 'all' | 'travellers' | 'private'
            weightGrams: Number(newPackingWeight) || 0,
            bagName: newPackingBag || '未分袋',
            createdAt: Date.now()
        };

        await packingRepo.save(newItem);
        setPackingItems(prev => [...prev, newItem]);
        setNewPackingName('');
        setNewPackingNotes('');
        toast.success(`已加入行李清單：${newItem.itemName}`);
    };

    const handleApplyTemplate = async (templateId) => {
        const tpl = PACKING_TEMPLATES.find(t => t.id === templateId);
        if (!tpl) return;

        const targetTripId = activeTrip?.id || (trips[0]?.id || 'default');
        const newItems = tpl.items.map(item => ({
            id: `pack_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            tripId: targetTripId,
            category: item.category,
            itemName: item.name,
            notes: item.notes || '',
            isPacked: false,
            assignee: '全體',
            visibilityTier: 'all',
            weightGrams: item.weightGrams || 0,
            createdAt: Date.now()
        }));

        await packingRepo.saveBatch(newItems);
        setPackingItems(prev => [...prev, ...newItems]);
        toast.success(`✨ 已套用「${tpl.title}」範本 (共加入 ${newItems.length} 項)`);
    };

    const handleDeletePackingItem = async (id) => {
        await packingRepo.delete(id);
        setPackingItems(prev => prev.filter(i => i.id !== id));
    };

    const packingStats = calculatePackingStats(packingItems);

    // ── 待辦操作 ──────────────────────────────────────────────────────────
    const handleToggleTodo = async (todo) => {
        const nextDone = !isTodoDone(todo);
        const updated = { ...todo, completed: nextDone, isDone: nextDone, updatedAt: Date.now() };
        await todoRepo.save(updated);
        setTodos(prev => prev.map(t => t.id === todo.id ? updated : t));
    };

    const handleCopyTodosChecklist = async () => {
        if (todos.length === 0) {
            toast.info('目前沒有行前待辦可複製');
            return;
        }
        const header = activeTrip?.title && scope === 'trip' ? `✈️ ${activeTrip.title} 行前待辦` : '✈️ 行前待辦清單';
        const lines = todos.map((t) => {
            const done = isTodoDone(t);
            const due = t.dueDate ? ` (截止 ${t.dueDate})` : '';
            const who = t.assignee ? ` [${t.assignee}]` : '';
            return `- [${done ? 'x' : ' '}] ${t.title}${due}${who}`;
        });
        const ok = await copyToClipboard(`${header}\n${lines.join('\n')}`);
        if (ok) {
            toast.success('已複製核取清單！可直接貼到 Google Keep 或 LINE');
        } else {
            toast.error('複製失敗，請手動選取複製');
        }
    };

    const handleAddTodo = async (e) => {
        e.preventDefault();
        if (!newTodoTitle.trim()) return;

        const targetTripId = activeTrip?.id || (trips[0]?.id || 'default');
        const newTodo = {
            id: `todo_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            tripId: targetTripId,
            title: newTodoTitle.trim(),
            priority: newTodoPriority,
            dueDate: newTodoDueDate || activeTrip?.startDate || '',
            assignee: newTodoAssignee || '我',
            category: newTodoCategory || 'general',
            completed: false,
            createdAt: Date.now()
        };

        await todoRepo.save(newTodo);
        setTodos(prev => [...prev, newTodo]);
        setNewTodoTitle('');
        toast.success('已新增待辦事項');
    };

    const handleDeleteTodo = async (id) => {
        await todoRepo.delete(id);
        setTodos(prev => prev.filter(t => t.id !== id));
    };

    const handleAddBookingTodo = async ({ title, bookingOpensAt, bookingRule, bookingUrl, dueDate, priority }) => {
        const targetTripId = activeTrip?.id || (trips[0]?.id || 'default');
        const newTodo = {
            id: `todo_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            tripId: targetTripId,
            title,
            priority: priority || 'high',
            dueDate: dueDate || activeTrip?.startDate || '',
            assignee: newTodoAssignee || '我',
            completed: false,
            bookingOpensAt,
            bookingRule,
            bookingUrl,
            createdAt: Date.now(),
        };
        await todoRepo.save(newTodo);
        setTodos((prev) => [...prev, newTodo]);
    };

    // 計算待辦倒數狀態
    const getTodoDueStatus = (dueDate) => {
        if (!dueDate) return null;
        const today = new Date().toISOString().split('T')[0];
        const diffMs = new Date(dueDate).setHours(0, 0, 0, 0) - new Date(today).setHours(0, 0, 0, 0);
        const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));
        if (diffDays < 0) return { text: `逾期 ${Math.abs(diffDays)} 天`, className: 'text-red-700 bg-red-50 border-red-200' };
        if (diffDays === 0) return { text: '今天截止', className: 'text-amber-800 bg-amber-50 border-amber-200' };
        if (diffDays <= 3) return { text: `剩 ${diffDays} 天`, className: 'text-orange-700 bg-orange-50 border-orange-200' };
        return { text: `還有 ${diffDays} 天`, className: 'text-slate-600 bg-slate-50 border-slate-200' };
    };

    // ── 檔案操作 (Google Drive 50MB/500MB Resumable) ──────────────────────
    const handleFileUpload = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;

        const isVideo = file.type.startsWith('video/');
        const limitBytes = isVideo ? 500 * 1024 * 1024 : 50 * 1024 * 1024;

        if (file.size > limitBytes) {
            toast.error(`檔案過大！${isVideo ? '影片上限 500MB' : '檔案上限 50MB'}`);
            return;
        }

        setUploadProgress(1);

        try {
            let gdriveId = null;
            let r2MediaId = null;
            let r2SignedUrl = null;

            const cloudAuth = resolveCloudMediaAuth();
            const R2_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'application/gpx+xml']);
            const isR2Supported = (R2_MIMES.has(file.type) || /\.gpx$/i.test(file.name)) && file.size <= 10 * 1024 * 1024;
            if (cloudAuth.canSync && isR2Supported) {
                try {
                    setUploadProgress(35);
                    const r2Res = await uploadMediaToR2({
                        endpointUrl: cloudAuth.endpointUrl,
                        apiToken: cloudAuth.apiToken,
                        channel: cloudAuth.channel,
                        file,
                    });
                    if (r2Res?.id) {
                        r2MediaId = r2Res.id;
                        r2SignedUrl = r2Res.signedUrl || null;
                    }
                    setUploadProgress(85);
                } catch (r2Err) {
                    toast.warning(`R2 雲端同步未完成（改存本機）：${r2Err.message}`);
                }
            }

            if (!r2MediaId && accessToken) {
                const uploadRes = await uploadLargeFileToDrive(file, accessToken, (pct) => {
                    setUploadProgress(pct);
                });
                if (uploadRes.success) {
                    gdriveId = uploadRes.fileId;
                }
            }

            if (!r2MediaId && !gdriveId) {
                toast.error('上傳失敗：請先綁定 R2 雲端頻道或登入 Google Drive');
                return;
            }

            const targetTripId = activeTrip?.id || (trips[0]?.id || 'default');
            const newFile = {
                id: `file_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                tripId: targetTripId,
                parentId: targetTripId,
                parentType: 'trip',
                fileName: file.name,
                fileSize: file.size,
                mimeType: file.type,
                gdriveFileId: gdriveId,
                r2MediaId,
                r2SignedUrl,
                isTrash: false,
                uploadedAt: Date.now()
            };

            await fileRepo.save(newFile);
            setFiles(prev => [...prev, newFile]);
            toast.success(r2MediaId ? `☁️ 檔案已同步至 R2 雲端：${file.name}` : `檔案已上傳成功：${file.name}`);
        } catch (err) {
            toast.error(`上傳失敗: ${err.message}`);
        } finally {
            setUploadProgress(null);
            e.target.value = '';
        }
    };

    const handleMoveToTrash = async (id) => {
        const target = files.find((f) => f.id === id);
        if (target?.isRemoteOnly && target?.r2MediaId) {
            const ok = await requestConfirm({
                message: `確定要從雲端 R2 永久刪除「${target.fileName}」嗎？`,
                danger: true,
            });
            if (!ok) return;
            const cloudAuth = resolveCloudMediaAuth();
            if (cloudAuth.canSync) {
                try {
                    await deleteMediaFromR2({
                        endpointUrl: cloudAuth.endpointUrl,
                        apiToken: cloudAuth.apiToken,
                        mediaId: target.r2MediaId,
                    });
                } catch (err) {
                    toast.error(`刪除雲端檔案失敗：${err.message}`);
                    return;
                }
            }
            setFiles((prev) => prev.filter((f) => f.id !== id));
            toast.info('已從雲端 R2 刪除檔案');
            return;
        }
        await fileRepo.moveToTrash(id);
        setFiles(prev => prev.map(f => f.id === id ? { ...f, isTrash: true, trashedAt: Date.now() } : f));
        toast.info('檔案已移至垃圾桶');
    };

    const handleRestoreFile = async (id) => {
        await fileRepo.restore(id);
        setFiles(prev => prev.map(f => f.id === id ? { ...f, isTrash: false, trashedAt: null } : f));
        toast.success('檔案已還原');
    };

    const handlePermanentDelete = async (id) => {
        const ok = await requestConfirm({
            message: '確定要永久刪除此檔案嗎？此動作無法復原。',
            danger: true,
        });
        if (ok) {
            const target = files.find((f) => f.id === id);
            if (target?.r2MediaId) {
                const cloudAuth = resolveCloudMediaAuth();
                if (cloudAuth.canSync) {
                    await deleteMediaFromR2({
                        endpointUrl: cloudAuth.endpointUrl,
                        apiToken: cloudAuth.apiToken,
                        mediaId: target.r2MediaId,
                    }).catch(() => {});
                }
            }
            if (!target?.isRemoteOnly) {
                await fileRepo.permanentDelete(id);
            }
            setFiles(prev => prev.filter(f => f.id !== id));
            toast.info('檔案已永久刪除');
        }
    };

    const activeFiles = files.filter(f => !f.isTrash);
    const trashedFiles = files.filter(f => f.isTrash);

    const filteredPackingItems = packingItems.filter(item => {
        const matchCategory = selectedCategory === 'all' || item.category === selectedCategory;
        const matchVisibility = selectedVisibility === 'all' || item.visibilityTier === selectedVisibility;
        return matchCategory && matchVisibility;
    });

    return (
        <div className="space-y-4 pb-24 md:pb-4">
            {/* 1. 主功能切換按鈕 (行李 / 待辦 / 檔案) + Scope 範圍切換器 */}
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 border-b border-gray-200 pb-3">
                <div className="flex items-center gap-1.5 p-1 bg-slate-100 rounded-xl">
                    <button
                        onClick={() => setActiveSubTab('packing')}
                        className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
                            activeSubTab === 'packing'
                                ? 'bg-white text-indigo-700 shadow-sm'
                                : 'text-slate-600 hover:text-slate-900'
                        }`}
                    >
                        <span>🎒 行李清單 ({packingItems.length})</span>
                    </button>
                    <button
                        onClick={() => setActiveSubTab('todos')}
                        className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
                            activeSubTab === 'todos'
                                ? 'bg-white text-indigo-700 shadow-sm'
                                : 'text-slate-600 hover:text-slate-900'
                        }`}
                    >
                        <span>✅ 行前待辦 ({todos.length})</span>
                    </button>
                    <button
                        onClick={() => setActiveSubTab('files')}
                        className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
                            activeSubTab === 'files'
                                ? 'bg-white text-indigo-700 shadow-sm'
                                : 'text-slate-600 hover:text-slate-900'
                        }`}
                    >
                        <span>📁 附件檔案 ({activeFiles.length})</span>
                    </button>
                </div>

                {/* Scope 切換器：當前行程 vs 全域總匯 */}
                <div className="flex items-center p-1 bg-slate-100 rounded-xl border border-slate-200/80">
                    <button
                        onClick={() => setScope('trip')}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
                            scope === 'trip'
                                ? 'bg-white text-indigo-700 shadow-sm'
                                : 'text-slate-600 hover:text-slate-900'
                        }`}
                        title={`僅統計當前行程：${activeTrip?.title || '未選定'}`}
                    >
                        <MapPin className="w-3.5 h-3.5 text-indigo-500" />
                        <span className="max-w-[140px] truncate">{activeTrip?.title || '當前行程'}</span>
                    </button>
                    <button
                        onClick={() => setScope('all')}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
                            scope === 'all'
                                ? 'bg-white text-indigo-700 shadow-sm'
                                : 'text-slate-600 hover:text-slate-900'
                        }`}
                        title="聚合全站所有行程的行李與待辦事項"
                    >
                        <Globe className="w-3.5 h-3.5 text-emerald-500" />
                        <span>全域總匯</span>
                    </button>
                </div>
            </div>

            {/* ── SubTab 1: 行李清單 ─────────────────────────────────────── */}
            {activeSubTab === 'packing' && (
                <div className="space-y-4">
                    {/* 進度與重量加總總覽 */}
                    <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-gray-200 dark:border-slate-800 shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                        <div className="flex-1 w-full">
                            <div className="flex items-center justify-between text-xs font-bold mb-1.5">
                                <span className="text-slate-700 dark:text-slate-200">打包進度 ({packingStats.packedCount}/{packingStats.totalCount})</span>
                                <span className={packingStats.progressPercent === 100 ? 'text-emerald-600 dark:text-emerald-400 font-mono' : 'text-indigo-600 dark:text-indigo-400 font-mono'}>
                                    {packingStats.progressPercent === 100 && packingStats.totalCount > 0 ? '🎉 100% 完成' : `${packingStats.progressPercent}%`}
                                </span>
                            </div>
                            <div className="w-full h-2.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                                <div
                                    className="h-full bg-gradient-to-r from-indigo-500 to-emerald-400 transition-all duration-300 rounded-full"
                                    style={{ width: `${packingStats.progressPercent}%` }}
                                />
                            </div>
                        </div>

                        <div className="flex items-center gap-2">
                            {showWeightRollup && (
                                <div className="flex items-center gap-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3.5 py-2 rounded-xl text-xs shrink-0">
                                    <Scale className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                                    <div>
                                        <span className="text-slate-400 font-medium">行李預估重量:</span>
                                        <span className="font-bold font-mono text-slate-800 dark:text-slate-100 ml-1">
                                            {packingStats.packedWeightKg} kg / {packingStats.totalWeightKg} kg
                                        </span>
                                    </div>
                                </div>
                            )}
                            <button
                                type="button"
                                onClick={() => setShowWeightRollup(!showWeightRollup)}
                                title={showWeightRollup ? '隱藏重量統計' : '顯示重量統計'}
                                className={`touch-target inline-flex items-center justify-center p-2 rounded-xl border text-xs transition ${
                                    showWeightRollup ? 'bg-indigo-50 dark:bg-indigo-950/60 border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300' : 'bg-white dark:bg-slate-900 border-gray-200 dark:border-slate-700 text-slate-400'
                                }`}
                            >
                                <Scale className="w-4 h-4" />
                            </button>
                        </div>
                    </div>

                    {/* 快速套用範本與分類篩選 */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none max-w-full w-full sm:w-auto">
                            <button
                                onClick={() => setSelectedCategory('all')}
                                className={`min-h-[38px] sm:min-h-0 px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 ${
                                    selectedCategory === 'all'
                                        ? 'bg-slate-900 dark:bg-indigo-600 text-white'
                                        : 'bg-white dark:bg-slate-800 border dark:border-slate-700 text-slate-600 dark:text-slate-300'
                                }`}
                            >
                                全部
                            </button>
                            {PACKING_CATEGORIES.map(cat => (
                                <button
                                    key={cat.key}
                                    onClick={() => setSelectedCategory(cat.key)}
                                    className={`min-h-[38px] sm:min-h-0 px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 flex items-center gap-1 ${
                                        selectedCategory === cat.key
                                            ? 'bg-indigo-600 text-white'
                                            : 'bg-white dark:bg-slate-800 border dark:border-slate-700 text-slate-600 dark:text-slate-300'
                                    }`}
                                >
                                    <span>{cat.emoji}</span>
                                    <span>{cat.label}</span>
                                </button>
                            ))}
                        </div>

                        {/* 範本選擇器 */}
                        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0 sm:flex-wrap max-w-full w-full scrollbar-none">
                            <span className="text-xs text-slate-400 font-bold shrink-0 whitespace-nowrap">快速套用範本:</span>
                            {PACKING_TEMPLATES.map(tpl => (
                                <button
                                    key={tpl.id}
                                    onClick={() => handleApplyTemplate(tpl.id)}
                                    className="px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/50 dark:hover:bg-indigo-900/60 text-indigo-700 dark:text-indigo-200 rounded-lg text-xs font-bold transition border border-indigo-100 dark:border-indigo-800/70 whitespace-nowrap shrink-0"
                                >
                                    {tpl.title}
                                </button>
                            ))}
                        </div>
                    </div>

                    {/* 權限能見度篩選與標籤 */}
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="text-slate-400 font-bold whitespace-nowrap">能見度篩選:</span>
                        {[
                            { key: 'all', label: '所有項目' },
                            { key: 'travellers', label: '👥 僅同伴' },
                            { key: 'private', label: '🔒 私人' }
                        ].map(t => (
                            <button
                                key={t.key}
                                onClick={() => setSelectedVisibility(t.key)}
                                className={`px-2 py-0.5 rounded text-[11px] font-medium transition whitespace-nowrap ${
                                    selectedVisibility === t.key
                                        ? 'bg-slate-800 dark:bg-indigo-600 text-white'
                                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                                }`}
                            >
                                {t.label}
                            </button>
                        ))}
                    </div>

                    {/* 分袋重量統計列 ＋ ⭐6.3 行李限重配額分配器（手機預設收合為單行進度條，點擊展開編輯） */}
                    {showWeightRollup && packingItems.length > 0 && (() => {
                        const bagTotals = packingItems.reduce((acc, item) => {
                            const bag = item.bagName || '未分袋';
                            acc[bag] = (acc[bag] || 0) + (Number(item.weightGrams) || 0);
                            return acc;
                        }, {});
                        const allowance = calculateBaggageAllowance(packingItems, activeTrip?.baggageAllowance);
                        const handleUpdateAllowance = (field, rawVal) => {
                            if (!activeTrip || typeof updateTrip !== 'function') return;
                            const num = Math.max(1, Math.min(60, Number(rawVal) || (field === 'checkedKg' ? 23 : 7)));
                            updateTrip({
                                ...activeTrip,
                                baggageAllowance: {
                                    checkedKg: allowance.checkedLimitKg,
                                    carryOnKg: allowance.carryOnLimitKg,
                                    [field]: num,
                                },
                            }, { silent: true });
                        };
                        return (
                            <div className="space-y-2">
                                <button
                                    type="button"
                                    onClick={() => setMobileWeightExpanded((v) => !v)}
                                    className="sm:hidden w-full min-h-[40px] flex items-center justify-between gap-2 rounded-xl px-3 py-2 bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-100 dark:border-indigo-800/60 text-xs font-bold text-indigo-900 dark:text-indigo-200"
                                >
                                    <span className="flex items-center gap-1.5 font-mono">
                                        <Scale className="w-3.5 h-3.5" />
                                        <span>託運 {allowance.checkedKg}/{allowance.checkedLimitKg}kg · 手提 {allowance.carryOnKg}/{allowance.carryOnLimitKg}kg</span>
                                    </span>
                                    <span className="text-[10px]">{mobileWeightExpanded ? '▲' : '▼'}</span>
                                </button>
                                <div className={`${mobileWeightExpanded ? 'flex' : 'hidden sm:flex'} flex-wrap items-center gap-2 text-[11px] bg-indigo-50/60 dark:bg-indigo-950/30 border border-indigo-100 dark:border-indigo-800/60 rounded-xl px-3 py-2`}>
                                    <span className="font-extrabold text-indigo-800 dark:text-indigo-300 flex items-center gap-1">
                                        <Scale className="w-3.5 h-3.5" /> 行李袋配重：
                                    </span>
                                    {Object.entries(bagTotals).map(([bag, grams]) => (
                                        <span key={bag} className="bg-white dark:bg-slate-800 border border-indigo-200/80 dark:border-indigo-800/70 text-slate-700 dark:text-slate-200 font-bold px-2 py-0.5 rounded-lg">
                                            {bag}: {(grams / 1000).toFixed(2)} kg
                                        </span>
                                    ))}
                                </div>
                                <div className={`${mobileWeightExpanded ? 'grid' : 'hidden sm:grid'} grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]`}>
                                    <div className={`p-2.5 rounded-xl border space-y-1 ${allowance.checkedOverweight ? 'bg-rose-50 dark:bg-rose-950/45 border-rose-300 dark:border-rose-800' : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700'}`}>
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="font-extrabold text-slate-700 dark:text-slate-200">🧳 託運行李配額</span>
                                            <span className="inline-flex items-center gap-1 font-mono font-bold">
                                                <span>{allowance.checkedKg} /</span>
                                                <input
                                                    type="number"
                                                    min="1"
                                                    max="60"
                                                    value={allowance.checkedLimitKg}
                                                    onChange={(e) => handleUpdateAllowance('checkedKg', e.target.value)}
                                                    className="w-16 sm:w-11 px-1 py-0.2 border border-slate-300 dark:border-slate-600 rounded text-center bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                                                    title="託運上限公斤"
                                                />
                                                <span>kg</span>
                                            </span>
                                        </div>
                                        <div className="w-full h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                                            <div className={`h-full rounded-full ${allowance.checkedOverweight ? 'bg-rose-500' : 'bg-indigo-500'}`} style={{ width: `${allowance.checkedPct}%` }} />
                                        </div>
                                        <div className={`text-[10px] font-bold ${allowance.checkedOverweight ? 'text-rose-700 dark:text-rose-300' : 'text-emerald-700 dark:text-emerald-300'}`}>
                                            {allowance.checkedOverweight
                                                ? `⚠️ 已超重 ${Math.abs(allowance.checkedRemainingKg)} kg`
                                                : `🎁 剩餘可買伴手禮額度：${allowance.checkedRemainingKg} kg`}
                                        </div>
                                    </div>
                                    <div className={`p-2.5 rounded-xl border space-y-1 ${allowance.carryOnOverweight ? 'bg-rose-50 dark:bg-rose-950/45 border-rose-300 dark:border-rose-800' : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700'}`}>
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="font-extrabold text-slate-700 dark:text-slate-200">🎒 手提／隨身配額</span>
                                            <span className="inline-flex items-center gap-1 font-mono font-bold">
                                                <span>{allowance.carryOnKg} /</span>
                                                <input
                                                    type="number"
                                                    min="1"
                                                    max="30"
                                                    value={allowance.carryOnLimitKg}
                                                    onChange={(e) => handleUpdateAllowance('carryOnKg', e.target.value)}
                                                    className="w-16 sm:w-11 px-1 py-0.2 border border-slate-300 dark:border-slate-600 rounded text-center bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                                                    title="手提上限公斤"
                                                />
                                                <span>kg</span>
                                            </span>
                                        </div>
                                        <div className="w-full h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                                            <div className={`h-full rounded-full ${allowance.carryOnOverweight ? 'bg-rose-500' : 'bg-emerald-500'}`} style={{ width: `${allowance.carryOnPct}%` }} />
                                        </div>
                                        <div className={`text-[10px] font-bold ${allowance.carryOnOverweight ? 'text-rose-700 dark:text-rose-300' : 'text-slate-600 dark:text-slate-300'}`}>
                                            {allowance.carryOnOverweight
                                                ? `⚠️ 手提已超重 ${Math.abs(allowance.carryOnRemainingKg)} kg`
                                                : `剩餘手提空間：${allowance.carryOnRemainingKg} kg`}
                                        </div>
                                    </div>
                                </div>
                            </div>
                        );
                    })()}

                    {/* 新增行李項目輸入行 */}
                    <form onSubmit={handleAddPackingItem} className="bg-white p-3 rounded-xl border border-gray-200 shadow-sm flex flex-wrap gap-2">
                        <input
                            ref={packingInputRef}
                            type="text"
                            placeholder="輸入行李物品名稱 (例如: 護照、行動電源、防曬乳)"
                            value={newPackingName}
                            onChange={(e) => setNewPackingName(e.target.value)}
                            className="flex-1 min-w-[160px] border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-lg px-3 py-2 sm:py-1.5 text-base sm:text-xs focus:outline-none focus:border-indigo-500"
                        />
                        <select
                            value={newPackingCategory}
                            onChange={(e) => setNewPackingCategory(e.target.value)}
                            className="border border-gray-300 rounded-lg px-2 py-1.5 text-xs bg-white focus:outline-none"
                        >
                            {PACKING_CATEGORIES.map(c => (
                                <option key={c.key} value={c.key}>{c.emoji} {c.label}</option>
                            ))}
                        </select>
                        <select
                            value={newPackingBag}
                            onChange={(e) => setNewPackingBag(e.target.value)}
                            className="border border-gray-300 rounded-lg px-2 py-1.5 text-xs bg-white focus:outline-none"
                            title="選擇歸屬行李袋"
                        >
                            <option value="隨身背包">🎒 隨身背包</option>
                            <option value="登機箱">🧳 登機箱 (7kg)</option>
                            <option value="託運行李">🛄 託運行李 (23kg)</option>
                            <option value="未分袋">📦 未分袋</option>
                        </select>
                        <input
                            type="text"
                            placeholder="備註 (例: 樂敦、需大於6個月效期...)"
                            value={newPackingNotes}
                            onChange={(e) => setNewPackingNotes(e.target.value)}
                            className="w-40 border border-gray-300 rounded-lg px-2 py-1.5 text-xs focus:outline-none"
                        />
                        <select
                            value={newPackingVisibility}
                            onChange={(e) => setNewPackingVisibility(e.target.value)}
                            className="border border-gray-300 rounded-lg px-2 py-1.5 text-xs bg-white focus:outline-none"
                            title="能見度"
                        >
                            <option value="all">🌐 全員可見</option>
                            <option value="travellers">👥 旅伴可見</option>
                            <option value="private">🔒 僅自己可見</option>
                        </select>
                        <input
                            type="text"
                            list="trip-member-assignee-options"
                            placeholder="指派 (例: 我/全體)"
                            value={newPackingAssignee}
                            onChange={(e) => setNewPackingAssignee(e.target.value)}
                            className="w-full sm:w-28 border border-gray-300 dark:border-slate-700 rounded-lg px-2 py-2 sm:py-1.5 text-xs focus:outline-none"
                        />
                        <input
                            type="number"
                            placeholder="重量 (克)"
                            value={newPackingWeight}
                            onChange={(e) => setNewPackingWeight(e.target.value)}
                            className="w-full sm:w-24 border border-gray-300 dark:border-slate-700 rounded-lg px-2 py-2 sm:py-1.5 text-xs focus:outline-none"
                        />
                        <button
                            type="submit"
                            className="w-full sm:w-auto min-h-[44px] sm:min-h-0 px-4 py-2 sm:py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-bold transition flex items-center justify-center gap-1 shrink-0"
                        >
                            <Plus className="w-3.5 h-3.5" />
                            <span>加入</span>
                        </button>
                    </form>

                    {/* 行李清單 */}
                    <div className="space-y-2">
                        {filteredPackingItems.length === 0 ? (
                            <div className="bg-white dark:bg-slate-900 p-8 rounded-xl text-center text-slate-400 border border-gray-200 dark:border-slate-800">
                                尚未加入符合條件的行李物品，請點擊上方輸入加入或套用範本
                            </div>
                        ) : (
                            filteredPackingItems.map(item => (
                                <div
                                    key={item.id}
                                    onClick={() => handleTogglePacked(item)}
                                    className={`min-h-[48px] p-3 rounded-xl border transition-all cursor-pointer flex items-center justify-between gap-3 ${
                                        item.isPacked
                                            ? 'bg-slate-50 dark:bg-slate-900/60 border-gray-200 dark:border-slate-800 opacity-60'
                                            : 'bg-white dark:bg-slate-900 border-gray-200 dark:border-slate-800 hover:border-indigo-300 dark:hover:border-indigo-700 shadow-sm'
                                    }`}
                                >
                                    <div className="flex items-center gap-3">
                                        {item.isPacked ? (
                                             <CheckSquare className="w-4 h-4 text-emerald-600 shrink-0" />
                                        ) : (
                                            <Square className="w-4 h-4 text-slate-400 shrink-0" />
                                        )}
                                        <div>
                                            <span className={`text-xs font-semibold ${item.isPacked ? 'line-through text-slate-400' : 'text-slate-800 dark:text-slate-100'}`}>
                                                {item.itemName}
                                            </span>
                                            {item.notes && (
                                                <div className="mt-1">
                                                    <span className="text-[11px] text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/50 border border-amber-200/60 dark:border-amber-800/60 px-2 py-0.5 rounded-md inline-flex items-center gap-1 font-medium">
                                                        💡 {item.notes}
                                                    </span>
                                                </div>
                                            )}
                                            <div className="flex items-center gap-2 mt-1 text-[10px] text-slate-400">
                                                <span>負責: {item.assignee || '全體'}</span>
                                                {item.visibilityTier === 'private' && (
                                                    <span className="text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 px-1 rounded">🔒 私人</span>
                                                )}
                                                {item.visibilityTier === 'travellers' && (
                                                    <span className="text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/50 px-1 rounded">👥 旅伴</span>
                                                )}
                                            </div>
                                        </div>
                                    </div>

                                    <div className="flex items-center gap-3">
                                        {item.weightGrams > 0 && (
                                            <span className="text-[11px] font-mono text-slate-400">
                                                {item.weightGrams}g
                                            </span>
                                        )}
                                        <button
                                            type="button"
                                            onClick={(e) => { e.stopPropagation(); handleDeletePackingItem(item.id); }}
                                            aria-label="刪除行李項目"
                                            className="touch-target inline-flex items-center justify-center p-1.5 text-slate-400 hover:text-red-600 rounded-lg transition"
                                        >
                                            <Trash2 className="w-4 h-4" />
                                        </button>
                                    </div>
                                </div>
                            ))
                        )}
                    </div>
                </div>
            )}

            {/* 共用成員指派候選清單（行李與待辦分頁皆可用） */}
            <datalist id="trip-member-assignee-options">
                <option value="全體" />
                <option value="我" />
                {(Array.isArray(activeTrip?.members) ? activeTrip.members : []).map((m) => (
                    <option key={m} value={m} />
                ))}
            </datalist>

            {/* ── SubTab 2: 行前待辦 ─────────────────────────────────────── */}
            {activeSubTab === 'todos' && (
                <div className="space-y-4">
                    {/* F06：行前搶票／預約開搶倒數引擎 */}
                    <BookingCountdownWidget
                        activeTrip={activeTrip}
                        todos={todos}
                        onAddBookingTodo={handleAddBookingTodo}
                        onDeleteTodo={handleDeleteTodo}
                    />
                    {/* Google Tasks / 日曆同步與 Keep 複製快捷列 */}
                    <div className="bg-white dark:bg-slate-900 p-3 rounded-xl border border-gray-200 dark:border-slate-800 shadow-sm flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs text-slate-600 dark:text-slate-300 font-medium">
                            可同步至 <span className="font-bold text-cyan-600 dark:text-cyan-400">Google Tasks</span>（每趟旅程獨立清單＋雙向勾選）或 <span className="font-bold text-blue-600 dark:text-blue-400">Google 日曆</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                            <button
                                type="button"
                                disabled={isSyncing}
                                onClick={() => {
                                    if (!accessToken) {
                                        login?.();
                                        return;
                                    }
                                    handleSyncToTasks?.(scope === 'trip' ? activeTrip?.id : null);
                                }}
                                className="px-3 py-1.5 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg text-xs font-bold transition flex items-center gap-1.5 disabled:opacity-50"
                            >
                                <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                                <span>{accessToken ? '同步 Google Tasks' : '連結 Google 同步 Tasks'}</span>
                            </button>
                            {accessToken && (
                                <button
                                    type="button"
                                    disabled={isSyncing}
                                    onClick={() => handleSyncToCalendar?.()}
                                    className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-xs font-bold transition flex items-center gap-1.5 disabled:opacity-50"
                                >
                                    <Calendar className="w-3.5 h-3.5" />
                                    <span>同步日曆</span>
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={handleCopyTodosChecklist}
                                className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-lg text-xs font-bold transition flex items-center gap-1.5"
                                title="複製為核取清單，可貼到 Google Keep 或 LINE"
                            >
                                <Copy className="w-3.5 h-3.5" />
                                <span>複製清單 (Keep)</span>
                            </button>
                        </div>
                    </div>

                    {/* 新增待辦輸入行 */}
                    <form onSubmit={handleAddTodo} className="bg-white dark:bg-slate-900 p-3.5 rounded-xl border border-gray-200 dark:border-slate-800 shadow-sm flex flex-wrap gap-2.5">
                        <input
                            ref={todoInputRef}
                            type="text"
                            placeholder="輸入行前待辦任務 (例如: 辦理國際駕照、購買 eSIM、換日幣)"
                            value={newTodoTitle}
                            onChange={(e) => setNewTodoTitle(e.target.value)}
                            className="flex-1 min-w-[200px] border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-lg px-3 py-2 text-base sm:text-xs focus:outline-none focus:border-indigo-500"
                        />
                        <select
                            value={newTodoPriority}
                            onChange={(e) => setNewTodoPriority(e.target.value)}
                            className="w-full sm:w-auto border border-gray-300 dark:border-slate-700 rounded-lg px-2.5 py-2 text-xs bg-white dark:bg-slate-900"
                        >
                            <option value="low">低優先級</option>
                            <option value="medium">中優先級</option>
                            <option value="high">高優先級</option>
                            <option value="urgent">🔥 緊急</option>
                        </select>
                        <select
                            value={newTodoCategory}
                            onChange={(e) => setNewTodoCategory(e.target.value)}
                            aria-label="任務分類"
                            className="w-full sm:w-auto border border-gray-300 dark:border-slate-700 rounded-lg px-2.5 py-2 text-xs bg-white dark:bg-slate-900"
                        >
                            <option value="general">一般</option>
                            <option value="transport">🚄 交通</option>
                            <option value="lodging">🏨 住宿</option>
                            <option value="insurance">🛡️ 保險/網卡</option>
                            <option value="ticket">🎫 票券</option>
                            <option value="packing">🧳 行李</option>
                        </select>
                        <input
                            type="text"
                            list="trip-member-assignee-options"
                            placeholder="負責人 (例: 全體)"
                            value={newTodoAssignee}
                            onChange={(e) => setNewTodoAssignee(e.target.value)}
                            className="w-full sm:w-28 border border-gray-300 dark:border-slate-700 rounded-lg px-2.5 py-2 text-xs focus:outline-none"
                        />
                        <input
                            type="date"
                            value={newTodoDueDate}
                            onChange={(e) => setNewTodoDueDate(e.target.value)}
                            className="w-full sm:w-auto border border-gray-300 dark:border-slate-700 rounded-lg px-2.5 py-2 text-xs"
                        />
                        <button
                            type="submit"
                            className="w-full sm:w-auto min-h-[44px] sm:min-h-0 px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-bold transition flex items-center justify-center gap-1"
                        >
                            <Plus className="w-3.5 h-3.5" />
                            <span>新增待辦</span>
                        </button>
                    </form>

                    {/* F16：旅伴分工篩選列 */}
                    {todos.length > 0 && (() => {
                        const assignees = Array.from(new Set(todos.map((tItem) => tItem.assignee || '我').filter(Boolean)));
                        return assignees.length > 1 ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                    type="button"
                                    onClick={() => setTodoAssigneeFilter('all')}
                                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${todoAssigneeFilter === 'all' ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}`}
                                >
                                    全部 ({todos.length})
                                </button>
                                {assignees.map((person) => (
                                    <button
                                        key={person}
                                        type="button"
                                        onClick={() => setTodoAssigneeFilter(person)}
                                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${todoAssigneeFilter === person ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}`}
                                    >
                                        {person}
                                    </button>
                                ))}
                            </div>
                        ) : null;
                    })()}

                    {/* 待辦列表 */}
                    <div className="space-y-2">
                        {todos.length === 0 ? (
                            <div className="bg-white p-8 rounded-xl text-center text-slate-400 border border-gray-200">
                                尚無待辦事項，請新增出發前需完成的任務
                            </div>
                        ) : (
                            todos
                                .filter((todo) => todoAssigneeFilter === 'all' || (todo.assignee || '我') === todoAssigneeFilter)
                                .map(todo => {
                                const isUrgent = todo.priority === 'urgent';
                                const isHigh = todo.priority === 'high';
                                const dueStatus = getTodoDueStatus(todo.dueDate);
                                const todoDone = isTodoDone(todo);
                                const syncedCal = Boolean(googleSyncMap?.calendar?.[`todo:${todo.id}`]?.eventId);
                                const syncedTask = Boolean(googleSyncMap?.tasks?.items?.[todo.id]?.taskId);

                                return (
                                    <div
                                        key={todo.id}
                                        onClick={() => handleToggleTodo(todo)}
                                        className={`p-3.5 rounded-xl border transition-all cursor-pointer flex items-center justify-between gap-3 ${
                                            todoDone
                                                ? 'bg-slate-50 dark:bg-slate-900/60 border-gray-200 dark:border-slate-800 opacity-60'
                                                : 'bg-white dark:bg-slate-900 border-gray-200 dark:border-slate-800 hover:border-indigo-300 dark:hover:border-indigo-700 shadow-sm'
                                        }`}
                                    >
                                        <div className="flex items-center gap-3">
                                            {todoDone ? (
                                                <CheckSquare className="w-4 h-4 text-emerald-600 shrink-0" />
                                            ) : (
                                                <Square className="w-4 h-4 text-slate-400 shrink-0" />
                                            )}
                                            <div>
                                                <span className={`text-xs font-bold ${todoDone ? 'line-through text-slate-400' : 'text-slate-800 dark:text-slate-100'}`}>
                                                    {todo.title}
                                                </span>
                                                <div className="text-[10px] text-slate-400 mt-1 flex flex-wrap items-center gap-2">
                                                    {todo.dueDate && (
                                                        <span className="flex items-center gap-1">
                                                            <Calendar className="w-3 h-3" /> 截止: {formatDateWithWeekday(todo.dueDate, lang)}
                                                        </span>
                                                    )}
                                                    {dueStatus && !todoDone && (
                                                        <span className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${dueStatus.className}`}>
                                                            {dueStatus.text}
                                                        </span>
                                                    )}
                                                    <span>負責: {todo.assignee}</span>
                                                    {syncedTask && (
                                                        <span className="px-1.5 py-0.5 rounded bg-cyan-50 text-cyan-700 border border-cyan-200 font-semibold">
                                                            ☑️ Tasks
                                                        </span>
                                                    )}
                                                    {syncedCal && !todoDone && (
                                                        <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 font-semibold">
                                                            📅 日曆
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        </div>

                                        <div className="flex items-center gap-2">
                                            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                                                isUrgent ? 'bg-red-100 text-red-700' : isHigh ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-600'
                                            }`}>
                                                {todo.priority.toUpperCase()}
                                            </span>
                                            <button
                                                type="button"
                                                onClick={(e) => { e.stopPropagation(); handleDeleteTodo(todo.id); }}
                                                aria-label="刪除待辦"
                                                className="touch-target inline-flex items-center justify-center p-1.5 text-slate-400 hover:text-red-600 rounded-lg transition"
                                            >
                                                <Trash2 className="w-4 h-4" />
                                            </button>
                                        </div>
                                    </div>
                                );
                            })
                        )}
                    </div>
                </div>
            )}

            {/* ── SubTab 3: 50MB/500MB 附件檔案與垃圾桶 ───────────────────── */}
            {activeSubTab === 'files' && (
                <div className="space-y-4">
                    {/* 上傳橫幅 */}
                    <div className="relative border-2 border-dashed border-indigo-200 dark:border-indigo-800 hover:border-indigo-400 bg-indigo-50/50 dark:bg-indigo-950/30 hover:bg-indigo-50/80 dark:hover:bg-indigo-950/50 rounded-2xl p-6 text-center transition-all cursor-pointer">
                        <input
                            type="file"
                            onChange={handleFileUpload}
                            disabled={uploadProgress !== null}
                            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                        />
                        <div className="flex flex-col items-center justify-center pointer-events-none">
                            <div className="w-11 h-11 rounded-full bg-indigo-100 dark:bg-indigo-900/60 flex items-center justify-center text-indigo-600 dark:text-indigo-300 mb-2">
                                {uploadProgress !== null ? <Loader2 className="w-6 h-6 animate-spin" /> : <UploadCloud className="w-6 h-6" />}
                            </div>
                            <p className="text-sm font-bold text-slate-800 dark:text-slate-100">
                                {uploadProgress !== null ? `正在上傳 Google Drive (${uploadProgress}%)...` : '上傳行程附件或旅遊紀錄影片'}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                                檔案上限 <strong>50MB</strong> · 影片上限 <strong>500MB</strong> · 分塊串流直傳個人 Google Drive
                            </p>
                        </div>
                    </div>

                    {/* 工具列：切換一般與垃圾桶 */}
                    <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-slate-700">
                            {showTrash ? `垃圾桶 (${trashedFiles.length})` : `所有檔案 (${activeFiles.length})`}
                        </span>
                        <button
                            onClick={() => setShowTrash(!showTrash)}
                            className="text-indigo-600 font-bold hover:underline"
                        >
                            {showTrash ? '返回檔案清單' : `查看垃圾桶 (${trashedFiles.length})`}
                        </button>
                    </div>

                    {/* 檔案卡片列表 */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {(showTrash ? trashedFiles : activeFiles).length === 0 ? (
                            <div className="col-span-2 bg-white p-8 rounded-xl text-center text-slate-400 border border-gray-200">
                                {showTrash ? '垃圾桶是空的' : '尚無附件檔案'}
                            </div>
                        ) : (
                            (showTrash ? trashedFiles : activeFiles).map(file => {
                                const isVideo = file.mimeType?.startsWith('video/');
                                const isImg = file.mimeType?.startsWith('image/');
                                const sizeMB = (file.fileSize / (1024 * 1024)).toFixed(1);

                                return (
                                    <div key={file.id} className="bg-white rounded-xl p-3.5 border border-gray-200 shadow-sm flex items-center justify-between gap-3">
                                        <div className="flex items-center gap-3 flex-1 min-w-0">
                                            <div className="p-2.5 rounded-lg bg-indigo-50 text-indigo-600 shrink-0">
                                                {isVideo ? <Video className="w-5 h-5" /> : isImg ? <ImageIcon className="w-5 h-5" /> : <FileText className="w-5 h-5" />}
                                            </div>
                                            <div className="truncate flex-1">
                                                <div className="font-bold text-xs text-slate-800 truncate">{file.fileName}</div>
                                                <div className="text-[10px] text-slate-400 mt-0.5 font-mono">
                                                    {sizeMB} MB · {file.r2MediaId ? '☁️ R2 雲端同步' : (file.gdriveFileId ? '☁️ 已同步 Google Drive' : '本地暫存')}
                                                </div>
                                            </div>
                                        </div>

                                        <div className="flex items-center gap-1.5 shrink-0">
                                            {sanitizeSafeHref(file.r2SignedUrl) && (
                                                <a
                                                    href={sanitizeSafeHref(file.r2SignedUrl)}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    title="開啟／下載 R2 雲端檔案"
                                                    className="p-1.5 text-emerald-600 hover:bg-emerald-50 rounded-lg transition"
                                                >
                                                    <ExternalLink className="w-4 h-4" />
                                                </a>
                                            )}
                                            {file.gdriveFileId && (
                                                <a
                                                    href={`https://drive.google.com/file/d/${encodeURIComponent(file.gdriveFileId)}/view`}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    title="在 Google 雲端硬碟開啟"
                                                    className="p-1.5 text-indigo-600 hover:bg-indigo-50 rounded-lg transition"
                                                >
                                                    <ExternalLink className="w-4 h-4" />
                                                </a>
                                            )}
                                            {showTrash ? (
                                                <>
                                                    <button
                                                        onClick={() => handleRestoreFile(file.id)}
                                                        title="還原檔案"
                                                        className="p-1.5 text-emerald-600 hover:bg-emerald-50 rounded-lg transition"
                                                    >
                                                        <RotateCcw className="w-4 h-4" />
                                                    </button>
                                                    <button
                                                        onClick={() => handlePermanentDelete(file.id)}
                                                        title="永久刪除"
                                                        className="p-1.5 text-red-500 hover:bg-red-50 rounded-lg transition"
                                                    >
                                                        <Trash2 className="w-4 h-4" />
                                                    </button>
                                                </>
                                            ) : (
                                                <button
                                                    onClick={() => handleMoveToTrash(file.id)}
                                                    title="移至垃圾桶"
                                                    className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition"
                                                >
                                                    <Trash2 className="w-4 h-4" />
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                );
                            })
                        )}
                    </div>
                </div>
            )}
            {ConfirmDialogElement}
        </div>
    );
}
