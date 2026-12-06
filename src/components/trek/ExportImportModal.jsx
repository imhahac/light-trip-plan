/**
 * ExportImportModal.jsx
 * 外部資料匯入匯出、旅程日期平移與手冊中心：
 * 1. JSON 整包匯入：一次匯入整趟旅程（多日景點、機票、住宿、活動、預訂、費用、行李、待辦）或舊版備份 JSON
 * 2. 景點匯入：GPX / KML / KMZ 檔案與 Google Maps / Naver Maps 連結解析
 * 3. 資料匯出：完整 JSON 備份、RFC 5545 .ics、GPX 1.1 .gpx 與除錯診斷包
 * 4. 旅程日期平移 (Move Trip Dates)：一鍵調整出發日期，級聯平移所有日程與預訂
 * 5. 專業旅遊手冊：A4 向量列印與 PDF 匯出
 */

import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
    X,
    Upload,
    Download,
    Calendar,
    BookOpen,
    Check,
    ArrowRight,
    Loader2,
    Share2,
    Compass,
    Bug,
    FileJson,
    Copy,
    Key,
    Trash2,
    Plus,
    RefreshCw,
} from 'lucide-react';
import { toast } from 'sonner';
import { useTrek } from '../../contexts/TrekContext';
import { parseGeoFile, parseMapLinks } from '../../services/import/geoImportService';
import {
    parseUnifiedJsonInput,
    executeUnifiedJsonImport,
    buildFullJsonExport,
    getJsonImportTemplate,
} from '../../services/import/jsonTripImportService';
import {
    getStoredApiSyncConfig,
    saveApiSyncConfig,
    getLastSyncedRevision,
    setLastSyncedRevision,
    pullFromIngestApi,
    pushToIngestApi,
    listSubKeys,
    createSubKey,
    revokeSubKey,
    checkApiWhoAmI,
    buildIngestCurlExamples,
    buildCategorizedCurlExamples,
} from '../../services/api/ingestApiService';
import { generateTripIcs, generateAllTripsIcs, downloadIcsFile } from '../../services/export/icsExportService';
import { generateTripGpx, downloadGpxFile } from '../../services/export/gpxExportService';
import { shiftTripDates, calculateDayDifference } from '../../services/trips/tripShiftService';
import { duplicateTrip } from '../../services/trips/tripDuplicateService';
import { tripRepo, dayPlanRepo, reservationRepo, placeItemRepo, packingRepo, expenseRepo, todoRepo, collectionRepo } from '../../services/db';
import AiPlaceExtractorPanel from './AiPlaceExtractorPanel';
import { downloadDiagnosticDump } from '../../utils/diagnosticDump';
import {
    useTicketDataContext,
    useHotelDataContext,
    useActivityDataContext,
    useOverrideDataContext,
} from '../../contexts/DataContext';
import { getUnifiedReservations } from '../../services/reservations/unifiedReservationService';
import { assembleTripDays } from '../../services/trips/tripExportAssembler';
import TripBrochureModal from './TripBrochureModal';
import { useI18n } from '../../i18n';

function triggerJsonDownload(filename, payload) {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    Object.assign(document.createElement('a'), {
        href: url,
        download: filename,
    }).click();
    URL.revokeObjectURL(url);
}

export default function ExportImportModal({ isOpen, onClose }) {
    const { t } = useI18n();
    const { activeTrip, dayPlans, reservations, refreshTrips } = useTrek();

    // 整合機票、飯店、活動與覆寫資料
    const ticketContext = useTicketDataContext?.() || {};
    const hotelContext = useHotelDataContext?.() || {};
    const activityContext = useActivityDataContext?.() || {};
    const overrideContext = useOverrideDataContext?.() || {};

    const tickets = ticketContext.tickets || [];
    const tripLabels = ticketContext.tripLabels || {};
    const tripBudgets = ticketContext.tripBudgets || {};
    const rawHotels = hotelContext.rawHotels || [];
    const activities = activityContext.activities || [];
    const tripOverrides = overrideContext.tripOverrides || {};

    const unifiedReservations = React.useMemo(() => {
        if (!activeTrip) return [];
        return getUnifiedReservations(activeTrip, reservations, tickets, rawHotels, activities);
    }, [activeTrip, reservations, tickets, rawHotels, activities]);

    const [activeTab, setActiveTab] = useState('json_import'); // 'json_import' | 'import' | 'export' | 'shift' | 'brochure'
    const [placeImportMode, setPlaceImportMode] = useState('geo'); // 'geo' | 'ai' (v0.5.0 UX-03)
    const [isBrochureOpen, setIsBrochureOpen] = useState(false);
    const [tripPlaces, setTripPlaces] = useState([]);

    // 計算可用天數清單 (確保無 dayPlan 紀錄時仍能精準選取 Day 1 ~ Day N)
    const tripDays = React.useMemo(() => {
        if (!activeTrip) return [];
        return assembleTripDays({ trip: activeTrip, dayPlans, places: [] });
    }, [activeTrip, dayPlans]);

    // ── JSON 一次性匯入狀態 ─────────────────────────────────────────────────
    const [jsonText, setJsonText] = useState('');
    const [parsedJson, setParsedJson] = useState(null);
    const [jsonError, setJsonError] = useState('');
    const [importMode, setImportMode] = useState('merge'); // 'merge' | 'replace'
    const [tripTarget, setTripTarget] = useState('current'); // 'current' | 'new'
    const [isImportingJson, setIsImportingJson] = useState(false);

    // ── 景點匯入狀態 ────────────────────────────────────────────────────────
    const [pastedLinks, setPastedLinks] = useState('');
    const [parsedPlaces, setParsedPlaces] = useState([]);
    const [selectedTargetDay, setSelectedTargetDay] = useState(0); // 0 = 第一天
    const [isImporting, setIsImporting] = useState(false);
    const [isParsingLinks, setIsParsingLinks] = useState(false);

    // ── 日期平移狀態 ────────────────────────────────────────────────────────
    const [newStartDate, setNewStartDate] = useState(activeTrip?.startDate || '');
    const [isShifting, setIsShifting] = useState(false);

    // ── 手冊附加資料狀態 ───────────────────────────────────────────────────
    const [packingItems, setPackingItems] = useState([]);
    const [expenses, setExpenses] = useState([]);

    // ── 外部寫入 API 同步配置狀態 ──────────────────────────────────────────
    const [apiConfig, setApiConfig] = useState(() => getStoredApiSyncConfig());
    const [isSyncingApi, setIsSyncingApi] = useState(false);

    // ── 子金鑰管理 (Sub-Key Management) 狀態（Master Token 僅暫存於記憶體，絕不寫入 localStorage）──
    const [masterAdminToken, setMasterAdminToken] = useState('');
    const [subKeys, setSubKeys] = useState([]);
    const [isLoadingSubKeys, setIsLoadingSubKeys] = useState(false);
    const [newKeyLabel, setNewKeyLabel] = useState('');
    const [newKeyPermMode, setNewKeyPermMode] = useState('read_write'); // 'read_write' | 'write_only' | 'read_only'
    const [newKeyChannels, setNewKeyChannels] = useState('*');
    const [newKeyExpiresDays, setNewKeyExpiresDays] = useState(0); // 0 = 永久
    const [newlyIssuedKey, setNewlyIssuedKey] = useState(null);
    const [curlCategory, setCurlCategory] = useState('quick_write');
    const [whoamiInfo, setWhoamiInfo] = useState(null);
    const [isCheckingWhoami, setIsCheckingWhoami] = useState(false);

    const handleCheckWhoAmI = async () => {
        if (!apiConfig.apiToken?.trim()) {
            toast.error('請先填寫同步 Token / 子金鑰');
            return;
        }
        setIsCheckingWhoami(true);
        try {
            const base = (apiConfig.endpointUrl || '').replace(/\/+$/, '');
            const [info, healthRes] = await Promise.all([
                checkApiWhoAmI({
                    endpointUrl: apiConfig.endpointUrl,
                    apiToken: apiConfig.apiToken,
                }),
                base ? fetch(`${base}/api/v1/health`).then((r) => (r.ok ? r.json() : null)).catch(() => null) : Promise.resolve(null),
            ]);
            const storageEngine = healthRes?.d1Bound ? 'd1-hybrid' : (healthRes?.storageEngine || null);
            const enriched = { ...info, storageEngine, workerVersion: healthRes?.version || null, health: healthRes || null };
            setWhoamiInfo(enriched);
            const engineLabel = storageEngine === 'd1-hybrid' ? ' · D1 強一致' : storageEngine === 'kv' ? ' · KV' : '';
            toast.success(`✅ 連線成功：${info.label || info.role} (${(info.permissions || []).join(', ')})${engineLabel}`);
        } catch (err) {
            setWhoamiInfo(null);
            toast.error(`金鑰檢驗失敗：${err.message}`);
        } finally {
            setIsCheckingWhoami(false);
        }
    };

    // 關閉視窗時強制清空記憶體中的 Master Admin Token 與一次性明文子金鑰
    useEffect(() => {
        if (!isOpen) {
            setMasterAdminToken('');
            setNewlyIssuedKey(null);
        }
    }, [isOpen]);

    useEffect(() => {
        setNewStartDate(activeTrip?.startDate || '');
        if (!activeTrip) {
            setTripTarget('new');
        }
    }, [activeTrip]);

    if (!isOpen) return null;

    // ── JSON 一次性匯入處理 ────────────────────────────────────────────────
    const parseJsonSource = (rawText) => {
        try {
            const parsed = parseUnifiedJsonInput(rawText, { activeTrip });
            setParsedJson(parsed);
            setJsonError('');
            if (!activeTrip) {
                setTripTarget('new');
            }
            toast.success(`成功解析 JSON！共 ${parsed.summary.totalItems} 筆項目，確認後即可一次性匯入`);
        } catch (err) {
            setParsedJson(null);
            setJsonError(err.message);
            toast.error(`JSON 解析失敗：${err.message}`);
        }
    };

    const handleJsonFileUpload = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
            const text = await file.text();
            setJsonText(text);
            parseJsonSource(text);
        } catch (err) {
            setJsonError(err.message);
            toast.error(`讀取檔案失敗：${err.message}`);
        } finally {
            e.target.value = '';
        }
    };

    const handleConfirmJsonImport = async () => {
        if (!parsedJson) return;
        setIsImportingJson(true);
        try {
            const result = await executeUnifiedJsonImport({
                parsed: parsedJson,
                activeTrip,
                mode: importMode,
                tripTarget: activeTrip ? tripTarget : 'new',
                dataSetters: {
                    setTickets: ticketContext.setTickets,
                    setTripLabels: ticketContext.setTripLabels,
                    setTripBudgets: ticketContext.setTripBudgets,
                    setHotels: hotelContext.setHotels,
                    setActivities: activityContext.setActivities,
                    setOverrides: overrideContext.setOverrides,
                },
            });

            await refreshTrips(result.targetTripId || activeTrip?.id || null);

            const s = result.summary;
            const details = [
                s.placesCount ? `${s.placesCount} 景點` : null,
                s.ticketsCount ? `${s.ticketsCount} 機票` : null,
                s.hotelsCount ? `${s.hotelsCount} 住宿` : null,
                s.activitiesCount ? `${s.activitiesCount} 活動` : null,
                s.reservationsCount ? `${s.reservationsCount} 預訂` : null,
                s.expensesCount ? `${s.expensesCount} 費用` : null,
                s.packingCount ? `${s.packingCount} 行李` : null,
                s.todosCount ? `${s.todosCount} 待辦` : null,
            ].filter(Boolean).join('、');

            toast.success(`🎉 一次性匯入完成！${details ? `（${details}）` : ''}`);
            setParsedJson(null);
            setJsonText('');
            setJsonError('');
            onClose();
        } catch (err) {
            toast.error(`匯入失敗：${err.message}`);
        } finally {
            setIsImportingJson(false);
        }
    };

    const handleCopyJsonTemplate = async () => {
        const tpl = JSON.stringify(getJsonImportTemplate(activeTrip), null, 2);
        try {
            await navigator.clipboard.writeText(tpl);
            toast.success('已複製標準 JSON 匯入範本到剪貼簿！');
        } catch {
            setJsonText(tpl);
            toast.info('已將範本填入下方文字框');
        }
    };

    const handleDownloadJsonTemplate = () => {
        const tpl = getJsonImportTemplate(activeTrip);
        triggerJsonDownload('trip-import-template.json', tpl);
        toast.success('已下載 JSON 匯入範本！');
    };

    // ── 完整 JSON 備份匯出 ─────────────────────────────────────────────────
    const handleExportFullJson = async () => {
        try {
            const [places, pItems, expItems, todos] = activeTrip
                ? await Promise.all([
                    placeItemRepo.getByTrip(activeTrip.id).catch(() => []),
                    packingRepo.getByTrip(activeTrip.id).catch(() => []),
                    expenseRepo.getByTrip(activeTrip.id).catch(() => []),
                    todoRepo.getByTrip(activeTrip.id).catch(() => []),
                ])
                : [[], [], [], []];

            const payload = buildFullJsonExport({
                trip: activeTrip,
                dayPlans,
                places,
                reservations,
                expenses: expItems,
                packingItems: pItems,
                todos,
                tickets,
                hotels: rawHotels,
                activities,
                tripLabels,
                tripBudgets,
                tripOverrides,
            });
            const dateStamp = new Date().toISOString().split('T')[0];
            const safeTitle = (activeTrip?.title || 'travel').replace(/[^\w\u4e00-\u9fa5-]+/g, '_');
            triggerJsonDownload(`${safeTitle}_backup_${dateStamp}.json`, payload);
            toast.success('已匯出完整旅程與票券 JSON 備份檔！');
        } catch (err) {
            toast.error(`匯出 JSON 失敗：${err.message}`);
        }
    };

    // 1. 處理檔案匯入 (GPX / KML / KMZ)
    const handleFileUpload = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;

        try {
            const places = await parseGeoFile(file);
            if (places.length === 0) {
                toast.warning('檔案中未找到有效的航點或地標');
                return;
            }
            setParsedPlaces(places);
            toast.success(`成功解析 ${places.length} 個地點！請確認後匯入行程`);
        } catch (err) {
            toast.error(`解析失敗: ${err.message}`);
        } finally {
            e.target.value = '';
        }
    };

    // 2. 處理文字貼上連結解析 (Google / Naver / 座標 / 純景點地名)
    const handleParseLinks = async () => {
        if (!pastedLinks.trim()) return;
        setIsParsingLinks(true);
        try {
            const places = await parseMapLinks(pastedLinks);
            if (places.length === 0) {
                toast.warning('未能識別出有效的地圖連結、景點名稱或座標');
                return;
            }
            setParsedPlaces(places);
            toast.success(`🎉 成功解析 ${places.length} 個地標！請確認後匯入行程`);
        } catch (err) {
            toast.error(`解析失敗: ${err.message}`);
        } finally {
            setIsParsingLinks(false);
        }
    };

    // 3. 確認匯入至指定日程
    const handleConfirmImport = async () => {
        if (parsedPlaces.length === 0 || !activeTrip) return;
        setIsImporting(true);

        try {
            const targetDayIndex = selectedTargetDay;
            const existingPlaces = await placeItemRepo.getByTrip(activeTrip.id).catch(() => []);
            const dayPlacesCount = existingPlaces.filter((p) => (p.dayIndex ?? 0) === targetDayIndex).length;

            const newPlaces = parsedPlaces.map((p, idx) => ({
                id: `place_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
                tripId: activeTrip.id,
                dayIndex: targetDayIndex,
                name: p.name,
                lat: p.lat,
                lng: p.lng,
                address: p.address || p.desc || p.originalUrl || '',
                notes: p.notes || `從外部匯入 (${p.source || '外部'})`,
                orderIndex: dayPlacesCount + idx,
                createdAt: Date.now(),
            }));

            await placeItemRepo.saveBatch(newPlaces);

            toast.success(`✨ 已將 ${newPlaces.length} 個景點成功匯入至 Day ${targetDayIndex + 1}！`);
            setParsedPlaces([]);
            setPastedLinks('');
            await refreshTrips(activeTrip.id);
            onClose();
        } catch (err) {
            toast.error(`匯入失敗: ${err.message}`);
        } finally {
            setIsImporting(false);
        }
    };

    // 4. 匯出 ICS 行事曆
    const handleExportIcs = async () => {
        if (!activeTrip) return;
        try {
            const [todos, places] = await Promise.all([
                todoRepo.getByTrip(activeTrip.id).catch(() => []),
                placeItemRepo.getByTrip(activeTrip.id).catch(() => []),
            ]);
            const assembledDays = assembleTripDays({ trip: activeTrip, dayPlans, places });
            const icsContent = generateTripIcs(activeTrip, assembledDays, unifiedReservations, todos);
            const fileName = `${activeTrip.title || 'trip'}_calendar.ics`;
            downloadIcsFile(fileName, icsContent);
            toast.success('已匯出 iCalendar 行事曆檔案 (.ics)！');
        } catch (err) {
            toast.error(`匯出 ICS 失敗: ${err.message}`);
        }
    };

    // 5. 匯出 GPX 航跡
    const handleExportGpx = async () => {
        if (!activeTrip) return;
        try {
            const places = await placeItemRepo.getByTrip(activeTrip.id).catch(() => []);
            const assembledDays = assembleTripDays({ trip: activeTrip, dayPlans, places });
            const gpxContent = generateTripGpx(activeTrip, assembledDays);
            const fileName = `${activeTrip.title || 'trip'}_route.gpx`;
            downloadGpxFile(fileName, gpxContent);
            toast.success('已匯出 GPX 航跡檔案 (.gpx)！');
        } catch (err) {
            toast.error(`匯出 GPX 失敗: ${err.message}`);
        }
    };

    // 5.1 匯出系統除錯診斷包 (Diagnostic Dump)
    const handleExportDiagnostic = async () => {
        try {
            await downloadDiagnosticDump();
            toast.success('已匯出系統除錯診斷包 (.json)！');
        } catch (err) {
            toast.error(`匯出診斷包失敗: ${err.message}`);
        }
    };

    // 6. 執行旅程日期平移
    const handleShiftDates = async () => {
        if (!newStartDate || !activeTrip) return;
        const diff = calculateDayDifference(activeTrip.startDate, newStartDate);
        if (diff === 0) {
            toast.info('新出發日期與原日期相同，無需平移');
            return;
        }

        if (!confirm(`確定要將旅程出發日平移 ${diff > 0 ? `+${diff}` : diff} 天至 ${newStartDate} 嗎？\n所有行程日程、機票航班時間與住宿日期將同步重新錨定。`)) {
            return;
        }

        setIsShifting(true);
        try {
            const res = await shiftTripDates(activeTrip.id, newStartDate, {
                tickets,
                hotels: rawHotels,
                activities,
                setTickets: ticketContext.setTickets,
                setHotels: hotelContext.setHotels,
                setActivities: activityContext.setActivities,
            });
            const extraCount = (res.shiftedTicketsCount || 0) + (res.shiftedHotelsCount || 0) + (res.shiftedActivitiesCount || 0);
            toast.success(`🎉 旅程日期已成功平移 ${res.dayDiff > 0 ? `+${res.dayDiff}` : res.dayDiff} 天！已更新 ${res.shiftedPlansCount} 個日程、${res.shiftedReservationsCount} 筆預訂與 ${extraCount} 筆機酒活動。`);
            await refreshTrips(activeTrip.id);
            onClose();
        } catch (err) {
            toast.error(`平移失敗: ${err.message}`);
        } finally {
            setIsShifting(false);
        }
    };

    // 7. 開啟手冊預覽時讀取景點、費用與行李資料
    const handleOpenBrochure = async () => {
        if (!activeTrip) return;
        try {
            const [pItems, expItems, places] = await Promise.all([
                packingRepo.getByTrip(activeTrip.id).catch(() => []),
                expenseRepo.getByTrip(activeTrip.id).catch(() => []),
                placeItemRepo.getByTrip(activeTrip.id).catch(() => []),
            ]);
            setPackingItems(pItems);
            setExpenses(expItems);
            setTripPlaces(places);
            setIsBrochureOpen(true);
        } catch {
            setIsBrochureOpen(true);
        }
    };

    const dayDiff = activeTrip ? calculateDayDifference(activeTrip.startDate, newStartDate) : 0;

    // ── API 寫入與拉取操作 ──────────────────────────────────────────────────
    const handleSaveApiConfig = async () => {
        const saved = saveApiSyncConfig(apiConfig);
        setApiConfig(saved);
        if (activeTrip && saved.channel && !saved.channel.startsWith('_') && activeTrip.syncChannel !== saved.channel) {
            try {
                await tripRepo.save({ ...activeTrip, syncChannel: saved.channel, updatedAt: Date.now() });
                await refreshTrips?.(activeTrip.id);
            } catch {
                // ignore
            }
        }
        toast.success('已儲存 API 寫入與自動拉取設定！');
    };

    const handleForcePullFromApi = async () => {
        const saved = saveApiSyncConfig(apiConfig);
        setApiConfig(saved);
        if (!saved.apiToken) {
            toast.error('請先填寫 API Secret Token');
            return;
        }
        setIsSyncingApi(true);
        try {
            const res = await pullFromIngestApi({
                endpointUrl: saved.endpointUrl,
                apiToken: saved.apiToken,
                channel: saved.channel,
                sinceRevision: -1, // 強制完整拉取
            });

            if (!res?.data) {
                toast.info(`雲端通道 (${saved.channel}) 目前尚無寫入資料`);
                return;
            }

            const parsed = parseUnifiedJsonInput(JSON.stringify(res.data), { activeTrip });
            const importRes = await executeUnifiedJsonImport({
                parsed,
                activeTrip,
                mode: saved.importMode || 'replace',
                tripTarget: activeTrip ? 'current' : 'new',
                dataSetters: {
                    setTickets: ticketContext.setTickets,
                    setTripLabels: ticketContext.setTripLabels,
                    setTripBudgets: ticketContext.setTripBudgets,
                    setHotels: hotelContext.setHotels,
                    setActivities: activityContext.setActivities,
                    setOverrides: overrideContext.setOverrides,
                },
            });

            setLastSyncedRevision(saved.channel, res.revision || 1);
            await refreshTrips(importRes.targetTripId || activeTrip?.id || null);
            toast.success(`🎉 已從雲端 API 通道 (${saved.channel}) 拉取並同步完成！(版本 #${res.revision || 1})`);
            onClose();
        } catch (err) {
            toast.error(`API 拉取失敗：${err.message}`);
        } finally {
            setIsSyncingApi(false);
        }
    };

    const handlePushCurrentToApi = async () => {
        const saved = saveApiSyncConfig(apiConfig);
        setApiConfig(saved);
        if (!saved.apiToken) {
            toast.error('請先填寫 API Secret Token');
            return;
        }
        setIsSyncingApi(true);
        try {
            const [places, pItems, expItems, todos] = activeTrip
                ? await Promise.all([
                    placeItemRepo.getByTrip(activeTrip.id).catch(() => []),
                    packingRepo.getByTrip(activeTrip.id).catch(() => []),
                    expenseRepo.getByTrip(activeTrip.id).catch(() => []),
                    todoRepo.getByTrip(activeTrip.id).catch(() => []),
                ])
                : [[], [], [], []];

            const payload = buildFullJsonExport({
                trip: activeTrip,
                dayPlans,
                places,
                reservations,
                expenses: expItems,
                packingItems: pItems,
                todos,
                tickets,
                hotels: rawHotels,
                activities,
                tripLabels,
                tripBudgets,
                tripOverrides,
            });

            const res = await pushToIngestApi({
                endpointUrl: saved.endpointUrl,
                apiToken: saved.apiToken,
                channel: saved.channel,
                payload,
                mode: 'replace',
            });

            setLastSyncedRevision(saved.channel, res.revision || 1);
            toast.success(`☁️ 已將目前行程推送至 API 通道 (${saved.channel})！版本 #${res.revision}`);
        } catch (err) {
            toast.error(`API 推送失敗：${err.message}`);
        } finally {
            setIsSyncingApi(false);
        }
    };

    const handleCopyCurlExample = async () => {
        const categories = buildCategorizedCurlExamples(apiConfig);
        const text = categories[curlCategory] || buildIngestCurlExamples(apiConfig);
        try {
            await navigator.clipboard.writeText(text);
            toast.success('已複製 curl API 寫入指令範例！');
        } catch {
            toast.error('複製失敗，請手動選取下方指令');
        }
    };

    // ── 子金鑰簽發、查詢與撤銷操作 (強制使用記憶體暫存之 Master Token，不寫入 localStorage) ──
    const handleLoadSubKeys = async () => {
        const token = masterAdminToken.trim();
        if (!token) {
            toast.error('請於下方「Master Admin Token」欄位輸入主管理金鑰（不會寫入 localStorage）');
            return;
        }
        setIsLoadingSubKeys(true);
        try {
            const list = await listSubKeys({
                endpointUrl: apiConfig.endpointUrl,
                apiToken: token,
            });
            setSubKeys(list);
            toast.success(`已載入 ${list.length} 組子金鑰`);
        } catch (err) {
            toast.error(`載入子金鑰失敗：${err.message}`);
        } finally {
            setIsLoadingSubKeys(false);
        }
    };

    const handleCreateSubKey = async () => {
        const token = masterAdminToken.trim();
        if (!token) {
            toast.error('請先輸入 Master Admin Token 才能簽發子金鑰');
            return;
        }
        if (!newKeyLabel.trim()) {
            toast.error('請輸入子金鑰名稱／用途（例如：旅伴小明、iOS 捷徑）');
            return;
        }

        const permissions =
            newKeyPermMode === 'write_only'
                ? ['write']
                : newKeyPermMode === 'read_only'
                    ? ['read']
                    : ['read', 'write'];

        const allowedChannels = String(newKeyChannels || '*')
            .split(',')
            .map((c) => c.trim())
            .filter(Boolean);

        setIsLoadingSubKeys(true);
        try {
            const created = await createSubKey({
                endpointUrl: apiConfig.endpointUrl,
                apiToken: token,
                label: newKeyLabel.trim(),
                permissions,
                allowedChannels: allowedChannels.length > 0 ? allowedChannels : ['*'],
                expiresInDays: Number(newKeyExpiresDays) || 0,
            });
            setNewlyIssuedKey(created);
            setNewKeyLabel('');
            const list = await listSubKeys({
                endpointUrl: apiConfig.endpointUrl,
                apiToken: token,
            });
            setSubKeys(list);
            toast.success(`🔑 已簽發子金鑰「${created.label}」！請立即複製保存`);
        } catch (err) {
            toast.error(`簽發失敗：${err.message}`);
        } finally {
            setIsLoadingSubKeys(false);
        }
    };

    const handleRevokeSubKey = async (keyItem) => {
        const token = masterAdminToken.trim();
        if (!token) {
            toast.error('請先輸入 Master Admin Token 才能撤銷子金鑰');
            return;
        }
        setIsLoadingSubKeys(true);
        try {
            await revokeSubKey({
                endpointUrl: apiConfig.endpointUrl,
                apiToken: token,
                keyId: keyItem.id,
            });
            setSubKeys((prev) => prev.filter((k) => k.id !== keyItem.id));
            if (newlyIssuedKey?.id === keyItem.id) {
                setNewlyIssuedKey(null);
            }
            toast.success(`🗑️ 已立即撤銷子金鑰「${keyItem.label}」`);
        } catch (err) {
            toast.error(`撤銷失敗：${err.message}`);
        } finally {
            setIsLoadingSubKeys(false);
        }
    };

    const tabs = [
        { key: 'json_import', label: t('exportModal.tabJsonImport') },
        { key: 'api_sync', label: t('exportModal.tabApiSync') },
        ...(activeTrip ? [{ key: 'import', label: t('exportModal.tabPlaceImport') }] : []),
        { key: 'export', label: t('exportModal.tabExport') },
        ...(activeTrip ? [{ key: 'shift', label: t('exportModal.tabShift') }] : []),
        ...(activeTrip ? [{ key: 'brochure', label: t('exportModal.tabBrochure') }] : []),
    ];

    const summaryBadges = parsedJson
        ? [
            { label: '日程天數', value: parsedJson.summary.daysCount },
            { label: '景點地標', value: parsedJson.summary.placesCount },
            { label: '機票訂單', value: parsedJson.summary.ticketsCount },
            { label: '飯店住宿', value: parsedJson.summary.hotelsCount },
            { label: '票券活動', value: parsedJson.summary.activitiesCount },
            { label: '其他預訂', value: parsedJson.summary.reservationsCount },
            { label: '日常支出', value: parsedJson.summary.expensesCount },
            { label: '行李項目', value: parsedJson.summary.packingCount },
            { label: '行前待辦', value: parsedJson.summary.todosCount },
        ].filter((b) => b.value > 0)
        : [];

    const modalContent = (
        <>
            <div className="fixed inset-0 z-[70] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
                <div className="bg-white rounded-3xl shadow-2xl max-w-2xl w-full overflow-hidden border border-gray-100 flex flex-col max-h-[90vh]">
                    {/* Header */}
                    <div className="p-4 sm:p-5 bg-slate-900 text-white flex items-center justify-between">
                        <div className="flex items-center gap-2.5">
                            <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-indigo-500 to-emerald-400 flex items-center justify-center text-white shadow-md">
                                <Share2 className="w-4 h-4" />
                            </div>
                            <div>
                                <h3 className="text-sm font-bold">{t('exportModal.title')}</h3>
                                <p className="text-[11px] text-slate-400 font-medium">
                                    {activeTrip ? activeTrip.title : t('exportModal.noTripSubtitle')}
                                </p>
                            </div>
                        </div>
                        <button onClick={onClose} className="p-1.5 text-slate-400 hover:text-white rounded-lg transition">
                            <X className="w-5 h-5" />
                        </button>
                    </div>

                    {/* Navigation Tabs */}
                    <div className="flex items-center border-b border-gray-200 bg-slate-50 px-4 pt-2 gap-1 overflow-x-auto scrollbar-none">
                        {tabs.map((tab) => (
                            <button
                                key={tab.key}
                                onClick={() => setActiveTab(tab.key)}
                                className={`px-3.5 py-2.5 text-xs font-bold rounded-t-xl transition-all border-b-2 whitespace-nowrap ${activeTab === tab.key
                                    ? 'bg-white border-indigo-600 text-indigo-700 shadow-sm'
                                    : 'border-transparent text-slate-500 hover:text-slate-800'
                                    }`}
                            >
                                {tab.label}
                            </button>
                        ))}
                    </div>

                    {/* Tab Content */}
                    <div className="p-5 overflow-y-auto space-y-4 flex-1">
                        {/* ── Tab 0: JSON 一次性整包匯入 ───────────────────────────── */}
                        {activeTab === 'json_import' && (
                            <div className="space-y-4">
                                <div className="flex flex-wrap items-center justify-between gap-2 bg-indigo-50/70 border border-indigo-100 rounded-2xl p-3">
                                    <p className="text-[11px] text-indigo-900 leading-relaxed flex-1">
                                        {t('exportModal.jsonIntro')}
                                    </p>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                        <button
                                            type="button"
                                            onClick={handleCopyJsonTemplate}
                                            className="px-2.5 py-1.5 bg-white hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-lg text-[11px] font-bold flex items-center gap-1 transition"
                                        >
                                            <Copy className="w-3 h-3" />
                                            <span>{t('exportModal.copyTemplate')}</span>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={handleDownloadJsonTemplate}
                                            className="px-2.5 py-1.5 bg-white hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-lg text-[11px] font-bold flex items-center gap-1 transition"
                                        >
                                            <Download className="w-3 h-3" />
                                            <span>{t('exportModal.downloadTemplate')}</span>
                                        </button>
                                    </div>
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    {/* 上傳 JSON 檔 */}
                                    <div className="border-2 border-dashed border-indigo-200 hover:border-indigo-400 bg-indigo-50/40 rounded-2xl p-4 text-center relative cursor-pointer transition flex flex-col items-center justify-center min-h-[124px]">
                                        <input
                                            type="file"
                                            accept=".json,application/json"
                                            onChange={handleJsonFileUpload}
                                            className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                                        />
                                        <FileJson className="w-6 h-6 text-indigo-600 mb-1.5" />
                                        <p className="text-xs font-bold text-slate-800">{t('exportModal.uploadJsonTitle')}</p>
                                        <p className="text-[10px] text-slate-500 mt-0.5">{t('exportModal.uploadJsonSub')}</p>
                                    </div>

                                    {/* 直接貼上 JSON */}
                                    <div className="flex flex-col gap-2">
                                        <textarea
                                            rows={4}
                                            value={jsonText}
                                            onChange={(e) => setJsonText(e.target.value)}
                                            placeholder={t('exportModal.pasteJsonPlaceholder')}
                                            className="w-full border border-gray-200 rounded-xl p-2.5 text-[11px] focus:outline-none focus:border-indigo-500 resize-none font-mono"
                                        />
                                        <button
                                            type="button"
                                            onClick={() => parseJsonSource(jsonText)}
                                            disabled={!jsonText.trim()}
                                            className="w-full py-2 bg-indigo-50 hover:bg-indigo-100 disabled:opacity-50 text-indigo-700 border border-indigo-200 rounded-xl text-xs font-bold transition"
                                        >
                                            {t('exportModal.parseJsonBtn')}
                                        </button>
                                    </div>
                                </div>

                                {jsonError && (
                                    <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 font-medium">
                                        ⚠️ {jsonError}
                                    </div>
                                )}

                                {parsedJson && (
                                    <div className="border border-emerald-200 rounded-2xl p-4 space-y-3 bg-emerald-50/40">
                                        <div className="flex items-center justify-between">
                                            <span className="text-xs font-bold text-emerald-900">
                                                ✅ 解析成功{parsedJson.summary.tripTitle ? `：${parsedJson.summary.tripTitle}` : ''}
                                            </span>
                                            <span className="text-[11px] font-mono font-bold text-emerald-700">
                                                共 {parsedJson.summary.totalItems} 筆項目
                                            </span>
                                        </div>

                                        {summaryBadges.length > 0 && (
                                            <div className="flex flex-wrap gap-1.5">
                                                {summaryBadges.map((b) => (
                                                    <span
                                                        key={b.label}
                                                        className="px-2.5 py-1 rounded-lg bg-white border border-emerald-200 text-[11px] font-bold text-slate-700"
                                                    >
                                                        {b.label} <span className="text-indigo-600 font-mono">{b.value}</span>
                                                    </span>
                                                ))}
                                            </div>
                                        )}

                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                                            {parsedJson.summary.hasTripScopedData && (
                                                <div>
                                                    <label className="block text-[11px] font-bold text-slate-600 mb-1">{t('exportModal.targetTrip')}</label>
                                                    <select
                                                        value={activeTrip ? tripTarget : 'new'}
                                                        onChange={(e) => setTripTarget(e.target.value)}
                                                        disabled={!activeTrip}
                                                        className="w-full border border-gray-300 rounded-lg px-2.5 py-1.5 text-xs bg-white font-bold text-slate-800"
                                                    >
                                                        {activeTrip && (
                                                            <option value="current">{t('exportModal.targetCurrent', { title: activeTrip.title })}</option>
                                                        )}
                                                        <option value="new">{t('exportModal.targetNew')}</option>
                                                    </select>
                                                </div>
                                            )}

                                            <div>
                                                <label className="block text-[11px] font-bold text-slate-600 mb-1">{t('exportModal.writeStrategy')}</label>
                                                <select
                                                    value={importMode}
                                                    onChange={(e) => setImportMode(e.target.value)}
                                                    className="w-full border border-gray-300 rounded-lg px-2.5 py-1.5 text-xs bg-white font-bold text-slate-800"
                                                >
                                                    <option value="merge">{t('exportModal.strategyMerge')}</option>
                                                    <option value="replace">{t('exportModal.strategyReplace')}</option>
                                                </select>
                                            </div>
                                        </div>

                                        <button
                                            type="button"
                                            onClick={handleConfirmJsonImport}
                                            disabled={isImportingJson}
                                            className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm transition"
                                        >
                                            {isImportingJson ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                                            <span>{t('exportModal.confirmImportAll')}</span>
                                        </button>
                                    </div>
                                )}
                            </div>
                        )}

                        {/* ── Tab 0.5: 具備認證之外部 API 寫入與自動拉取接口 ───────── */}
                        {activeTab === 'api_sync' && (
                            <div className="space-y-4">
                                <div className="bg-indigo-50/70 border border-indigo-100 rounded-2xl p-3 text-[11px] text-indigo-900 leading-relaxed">
                                    {t('exportModal.apiIntro')}
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <div className="sm:col-span-2">
                                        <label className="block text-[11px] font-bold text-slate-700 mb-1">{t('exportModal.endpointLabel')}</label>
                                        <input
                                            type="url"
                                            value={apiConfig.endpointUrl}
                                            onChange={(e) => setApiConfig((p) => ({ ...p, endpointUrl: e.target.value }))}
                                            placeholder="https://trip-api.imcloud.dev"
                                            className="w-full border border-gray-300 rounded-xl px-3 py-2 text-xs font-mono focus:outline-none focus:border-indigo-500"
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-[11px] font-bold text-slate-700 mb-1">{t('exportModal.subKeyLabel')}</label>
                                        <input
                                            type="password"
                                            value={apiConfig.apiToken}
                                            onChange={(e) => setApiConfig((p) => ({ ...p, apiToken: e.target.value }))}
                                            placeholder={t('exportModal.subKeyPlaceholder')}
                                            className="w-full border border-gray-300 rounded-xl px-3 py-2 text-xs font-mono focus:outline-none focus:border-indigo-500"
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-[11px] font-bold text-slate-700 mb-1">{t('exportModal.channelLabel')}</label>
                                        <input
                                            type="text"
                                            value={apiConfig.channel}
                                            onChange={(e) => setApiConfig((p) => ({ ...p, channel: e.target.value }))}
                                            placeholder="default"
                                            className="w-full border border-gray-300 rounded-xl px-3 py-2 text-xs font-mono focus:outline-none focus:border-indigo-500"
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-[11px] font-bold text-slate-700 mb-1">{t('exportModal.pullStrategyLabel')}</label>
                                        <select
                                            value={apiConfig.importMode || 'replace'}
                                            onChange={(e) => setApiConfig((p) => ({ ...p, importMode: e.target.value }))}
                                            className="w-full border border-gray-300 rounded-xl px-3 py-2 text-xs bg-white font-bold text-slate-800"
                                        >
                                            <option value="replace">{t('exportModal.pullReplace')}</option>
                                            <option value="merge">{t('exportModal.pullMerge')}</option>
                                        </select>
                                    </div>

                                    <div className="flex items-center pt-4">
                                        <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-slate-700">
                                            <input
                                                type="checkbox"
                                                checked={apiConfig.autoPullOnLoad !== false}
                                                onChange={(e) => setApiConfig((p) => ({ ...p, autoPullOnLoad: e.target.checked }))}
                                                className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                                            />
                                            <span>{t('exportModal.autoPullLabel')}</span>
                                        </label>
                                    </div>
                                </div>

                                <div className="flex flex-wrap items-center gap-2 pt-1">
                                    <button
                                        type="button"
                                        onClick={handleSaveApiConfig}
                                        className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold transition"
                                    >
                                        {t('exportModal.saveSettings')}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handleForcePullFromApi}
                                        disabled={isSyncingApi}
                                        className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition"
                                    >
                                        {isSyncingApi ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                                        <span>{t('exportModal.pullNow')}</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handlePushCurrentToApi}
                                        disabled={isSyncingApi}
                                        className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition"
                                    >
                                        {isSyncingApi ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                                        <span>{t('exportModal.pushNow')}</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handleCheckWhoAmI}
                                        disabled={isCheckingWhoami}
                                        className="px-3.5 py-2 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 rounded-xl text-xs font-bold flex items-center gap-1.5 transition disabled:opacity-50"
                                    >
                                        {isCheckingWhoami ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5 text-emerald-600" />}
                                        <span>{t('exportModal.testWhoami')}</span>
                                    </button>
                                </div>

                                {whoamiInfo && (
                                    <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-900 space-y-2">
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                            <span>
                                                🔑 <strong>{whoamiInfo.label || whoamiInfo.role}</strong> · 角色：<code>{whoamiInfo.role}</code> · 權限：<code>{(whoamiInfo.permissions || []).join(', ')}</code> · 通道：<code>{(whoamiInfo.allowedChannels || ['*']).join(', ')}</code>
                                            </span>
                                            <div className="flex items-center gap-1.5">
                                                {whoamiInfo.storageEngine && (
                                                    <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${whoamiInfo.storageEngine === 'd1-hybrid'
                                                        ? 'bg-sky-100 text-sky-800 border border-sky-200'
                                                        : 'bg-slate-100 text-slate-700 border border-slate-200'
                                                        }`}>
                                                        {whoamiInfo.storageEngine === 'd1-hybrid' ? 'D1 強一致' : 'KV'}
                                                        {whoamiInfo.workerVersion ? ` v${whoamiInfo.workerVersion}` : ''}
                                                    </span>
                                                )}
                                                {whoamiInfo.expiresAt && (
                                                    <span className="text-[10px] text-emerald-700">到期：{whoamiInfo.expiresAt.slice(0, 10)}</span>
                                                )}
                                            </div>
                                        </div>
                                        {whoamiInfo.health && (
                                            <div className="flex flex-wrap items-center gap-1 pt-1.5 border-t border-emerald-200/80">
                                                <span className="text-[10px] font-bold text-emerald-800 mr-1">☁️ 全棧模組：</span>
                                                {[
                                                    { on: whoamiInfo.health.d1Bound, label: 'D1' },
                                                    { on: whoamiInfo.health.kvBound, label: 'KV' },
                                                    { on: whoamiInfo.health.r2Bound, label: 'R2 媒體' },
                                                    { on: whoamiInfo.health.aiBound, label: 'Workers AI' },
                                                    { on: whoamiInfo.health.doBound, label: 'DO 即時室' },
                                                    { on: whoamiInfo.health.lineConfigured, label: 'LINE 推播' },
                                                    { on: whoamiInfo.health.resendConfigured, label: 'Resend 信件' },
                                                ].map((mod) => (
                                                    <span
                                                        key={mod.label}
                                                        className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${mod.on
                                                            ? 'bg-white text-emerald-800 border-emerald-300'
                                                            : 'bg-slate-100 text-slate-400 border-slate-200 line-through'
                                                            }`}
                                                    >
                                                        {mod.on ? '✓ ' : ''}{mod.label}
                                                    </span>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                )}

                                <div className="border border-slate-200 rounded-2xl overflow-hidden">
                                    <div className="bg-slate-100 px-3 py-2 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200">
                                        <div className="flex flex-wrap items-center gap-1">
                                            {[
                                                { key: 'quick_write', label: t('exportModal.curlQuick') },
                                                { key: 'patch_delete', label: t('exportModal.curlPatch') },
                                                { key: 'query_export', label: t('exportModal.curlQuery') },
                                                { key: 'admin_diag', label: t('exportModal.curlAdmin') },
                                            ].map((cat) => (
                                                <button
                                                    key={cat.key}
                                                    type="button"
                                                    onClick={() => setCurlCategory(cat.key)}
                                                    className={`px-2 py-1 rounded-lg text-[11px] font-bold transition ${curlCategory === cat.key
                                                        ? 'bg-indigo-600 text-white'
                                                        : 'bg-white text-slate-600 hover:bg-indigo-50 border border-slate-200'
                                                        }`}
                                                >
                                                    {cat.label}
                                                </button>
                                            ))}
                                        </div>
                                        <button
                                            type="button"
                                            onClick={handleCopyCurlExample}
                                            className="px-2 py-1 bg-white hover:bg-indigo-50 text-indigo-700 border border-slate-200 rounded-lg text-[11px] font-bold flex items-center gap-1 transition"
                                        >
                                            <Copy className="w-3 h-3" />
                                            <span>{t('exportModal.copyCmd')}</span>
                                        </button>
                                    </div>
                                    <pre className="p-3 bg-slate-950 text-slate-200 text-[10px] font-mono overflow-x-auto leading-relaxed max-h-56">
                                        {buildCategorizedCurlExamples(apiConfig)[curlCategory]}
                                    </pre>
                                </div>

                                {/* ── 子金鑰管理中心 (Sub-Key Management) ──────────────────── */}
                                <div className="border border-indigo-200/80 bg-slate-50/70 rounded-2xl p-4 space-y-3">
                                    <div className="flex items-center justify-between gap-2 flex-wrap">
                                        <div className="flex items-center gap-1.5">
                                            <Key className="w-4 h-4 text-indigo-600" />
                                            <h4 className="text-xs font-bold text-slate-800">
                                                {t('exportModal.subKeySectionTitle')}
                                            </h4>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={handleLoadSubKeys}
                                            disabled={isLoadingSubKeys}
                                            className="px-2.5 py-1 bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 rounded-lg text-[11px] font-bold flex items-center gap-1 transition"
                                        >
                                            <RefreshCw className={`w-3 h-3 ${isLoadingSubKeys ? 'animate-spin' : ''}`} />
                                            <span>{t('exportModal.reloadList')}</span>
                                        </button>
                                    </div>

                                    <p className="text-[11px] text-slate-500 leading-relaxed">
                                        {t('exportModal.subKeyMemoryHint')}
                                    </p>

                                    <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-2.5">
                                        <label className="block text-[10px] font-bold text-amber-900 mb-1">
                                            {t('exportModal.masterAdminTokenLabel')}
                                        </label>
                                        <input
                                            type="password"
                                            value={masterAdminToken}
                                            onChange={(e) => setMasterAdminToken(e.target.value)}
                                            placeholder={t('exportModal.masterAdminTokenPlaceholder')}
                                            className="w-full border border-amber-300 bg-white rounded-lg px-2.5 py-1.5 text-xs font-mono focus:outline-none focus:border-amber-500"
                                        />
                                    </div>

                                    {/* 簽發新子金鑰表單 */}
                                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 bg-white p-3 rounded-xl border border-slate-200">
                                        <div className="sm:col-span-4">
                                            <label className="block text-[10px] font-bold text-slate-600 mb-1">{t('exportModal.keyLabel')}</label>
                                            <input
                                                type="text"
                                                value={newKeyLabel}
                                                onChange={(e) => setNewKeyLabel(e.target.value)}
                                                placeholder={t('exportModal.keyLabelPlaceholder')}
                                                className="w-full border border-gray-300 rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:border-indigo-500"
                                            />
                                        </div>
                                        <div className="sm:col-span-3">
                                            <label className="block text-[10px] font-bold text-slate-600 mb-1">{t('exportModal.keyPermissions')}</label>
                                            <select
                                                value={newKeyPermMode}
                                                onChange={(e) => setNewKeyPermMode(e.target.value)}
                                                className="w-full border border-gray-300 rounded-lg px-2 py-1.5 text-xs bg-white font-bold text-slate-700"
                                            >
                                                <option value="read_write">{t('exportModal.permReadWrite')}</option>
                                                <option value="write_only">{t('exportModal.permWriteOnly')}</option>
                                                <option value="read_only">{t('exportModal.permReadOnly')}</option>
                                            </select>
                                        </div>
                                        <div className="sm:col-span-3">
                                            <label className="block text-[10px] font-bold text-slate-600 mb-1">{t('exportModal.keyAllowedChannels')}</label>
                                            <input
                                                type="text"
                                                value={newKeyChannels}
                                                onChange={(e) => setNewKeyChannels(e.target.value)}
                                                placeholder={t('exportModal.keyAllowedChannelsPlaceholder')}
                                                className="w-full border border-gray-300 rounded-lg px-2.5 py-1.5 text-xs font-mono focus:outline-none focus:border-indigo-500"
                                            />
                                        </div>
                                        <div className="sm:col-span-2">
                                            <label className="block text-[10px] font-bold text-slate-600 mb-1">{t('exportModal.keyExpiry')}</label>
                                            <select
                                                value={newKeyExpiresDays}
                                                onChange={(e) => setNewKeyExpiresDays(Number(e.target.value))}
                                                className="w-full border border-gray-300 rounded-lg px-2 py-1.5 text-xs bg-white font-bold text-slate-700"
                                            >
                                                <option value={0}>{t('exportModal.expiryForever')}</option>
                                                <option value={7}>{t('exportModal.expiryDays', { days: 7 })}</option>
                                                <option value={30}>{t('exportModal.expiryDays', { days: 30 })}</option>
                                                <option value={90}>{t('exportModal.expiryDays', { days: 90 })}</option>
                                            </select>
                                        </div>
                                        <div className="sm:col-span-12 flex justify-end pt-1">
                                            <button
                                                type="button"
                                                onClick={handleCreateSubKey}
                                                disabled={isLoadingSubKeys}
                                                className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white rounded-lg text-xs font-bold flex items-center gap-1 transition"
                                            >
                                                <Plus className="w-3.5 h-3.5" />
                                                <span>{t('exportModal.issueSubKeyBtn')}</span>
                                            </button>
                                        </div>
                                    </div>

                                    {/* 剛簽發之新子金鑰一次性明文顯示橫幅 */}
                                    {newlyIssuedKey && (
                                        <div className="p-3 bg-emerald-50 border border-emerald-300 rounded-xl space-y-2">
                                            <div className="flex items-center justify-between gap-2">
                                                <span className="text-xs font-bold text-emerald-900">
                                                    {t('exportModal.issuedOnceBanner', { label: newlyIssuedKey.label })}
                                                </span>
                                                <button
                                                    type="button"
                                                    onClick={async () => {
                                                        try {
                                                            await navigator.clipboard.writeText(newlyIssuedKey.token);
                                                            toast.success(t('exportModal.copiedSubKeyToast'));
                                                        } catch {
                                                            toast.error(t('exportModal.copyManualFallback'));
                                                        }
                                                    }}
                                                    className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-[11px] font-bold flex items-center gap-1 shrink-0"
                                                >
                                                    <Copy className="w-3 h-3" />
                                                    <span>{t('exportModal.copySubKeyBtn')}</span>
                                                </button>
                                            </div>
                                            <div className="p-2 bg-white border border-emerald-200 rounded-lg font-mono text-xs text-slate-900 select-all break-all">
                                                {newlyIssuedKey.token}
                                            </div>
                                        </div>
                                    )}

                                    {/* 已簽發子金鑰清單 */}
                                    {subKeys.length > 0 ? (
                                        <div className="space-y-1.5">
                                            {subKeys.map((k) => (
                                                <div
                                                    key={k.id}
                                                    className="bg-white border border-slate-200 rounded-xl px-3 py-2 flex items-center justify-between gap-2 flex-wrap"
                                                >
                                                    <div className="min-w-0 flex-1">
                                                        <div className="flex items-center gap-2 flex-wrap">
                                                            <span className="text-xs font-bold text-slate-800">{k.label}</span>
                                                            <code className="text-[10px] font-mono bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded">
                                                                {k.tokenMask}
                                                            </code>
                                                            <span className="text-[10px] font-bold bg-indigo-50 text-indigo-700 px-1.5 py-0.5 rounded">
                                                                {(k.permissions || []).join(' + ')}
                                                            </span>
                                                            <span className="text-[10px] font-mono bg-emerald-50 text-emerald-700 px-1.5 py-0.5 rounded">
                                                                {t('exportModal.channelPrefix')} {(k.allowedChannels || ['*']).join(', ')}
                                                            </span>
                                                            {k.isExpired && (
                                                                <span className="text-[10px] font-bold bg-rose-100 text-rose-700 px-1.5 py-0.5 rounded">
                                                                    {t('exportModal.expiredBadge')}
                                                                </span>
                                                            )}
                                                        </div>
                                                        <div className="text-[10px] text-slate-400 mt-0.5">
                                                            {t('exportModal.createdAtLabel')} {k.createdAt ? k.createdAt.slice(0, 10) : '-'}
                                                            {k.expiresAt ? ` · ${t('exportModal.expiresAtLabel')} ${k.expiresAt.slice(0, 10)}` : ` · ${t('exportModal.validForever')}`}
                                                        </div>
                                                    </div>
                                                    <button
                                                        type="button"
                                                        onClick={() => handleRevokeSubKey(k)}
                                                        disabled={isLoadingSubKeys}
                                                        className="px-2.5 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg text-[11px] font-bold flex items-center gap-1 transition shrink-0"
                                                    >
                                                        <Trash2 className="w-3 h-3" />
                                                        <span>{t('exportModal.revokeBtn')}</span>
                                                    </button>
                                                </div>
                                            ))}
                                        </div>
                                    ) : (
                                        <div className="text-center py-3 text-[11px] text-slate-400 bg-white rounded-xl border border-dashed border-slate-200">
                                            {t('exportModal.noSubKeysHint')}
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}

                        {/* ── Tab 1: 景點匯入 ────────────────────────────────────── */}
                        {activeTab === 'import' && activeTrip && (
                            <div className="space-y-4">
                                {/* v0.5.0 UX-03：GPX/連結 vs AI 文章抽景點模式切換膠囊 */}
                                <div className="inline-flex rounded-xl bg-slate-100 p-1 text-xs font-bold">
                                    <button
                                        type="button"
                                        onClick={() => setPlaceImportMode('geo')}
                                        className={`px-3 py-1.5 rounded-lg transition ${placeImportMode === 'geo' ? 'bg-white text-indigo-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'}`}
                                    >
                                        {t('exportModal.importGeoMode')}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setPlaceImportMode('ai')}
                                        className={`px-3 py-1.5 rounded-lg transition ${placeImportMode === 'ai' ? 'bg-violet-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'}`}
                                    >
                                        {t('exportModal.importAiMode')}
                                    </button>
                                </div>

                                {placeImportMode === 'ai' ? (
                                    <AiPlaceExtractorPanel
                                        channel={activeTrip.syncChannel || ''}
                                        tripDays={tripDays}
                                        onSaveToCollections={async (places, listName) => {
                                            for (const p of places) {
                                                await collectionRepo.save({
                                                    name: p.name,
                                                    listName,
                                                    category: p.category || 'attraction',
                                                    status: 'want',
                                                    rating: 0,
                                                    address: p.address || '',
                                                    notes: p.notes || '',
                                                    ...(p.lat !== null && p.lng !== null ? { lat: p.lat, lng: p.lng } : {}),
                                                });
                                            }
                                            toast.success(`已將 ${places.length} 個景點存入口袋庫「${listName}」`);
                                        }}
                                        onImportToDay={async (places, dayIndex) => {
                                            const existing = await placeItemRepo.getByTrip(activeTrip.id);
                                            const dayCount = existing.filter((x) => (x.dayIndex ?? 0) === dayIndex).length;
                                            const batch = places.map((p, idx) => ({
                                                id: `place_ai_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
                                                tripId: activeTrip.id,
                                                dayIndex,
                                                name: p.name,
                                                address: p.address || '',
                                                notes: p.notes || '',
                                                category: p.category || 'attraction',
                                                durationMin: p.durationMin || 60,
                                                ...(p.lat !== null && p.lng !== null ? { lat: p.lat, lng: p.lng } : {}),
                                                orderIndex: dayCount + idx,
                                                isLocked: false,
                                                createdAt: Date.now(),
                                            }));
                                            await placeItemRepo.saveBatch(batch);
                                            await refreshTrips?.(activeTrip.id);
                                            toast.success(`已將 ${batch.length} 個 AI 萃取景點排入 Day ${dayIndex + 1}`);
                                        }}
                                    />
                                ) : (
                                <>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    {/* 檔案上傳框 */}
                                    <div className="border-2 border-dashed border-indigo-200 hover:border-indigo-400 bg-indigo-50/40 rounded-2xl p-4 text-center relative cursor-pointer transition">
                                        <input
                                            type="file"
                                            accept=".gpx,.kml,.kmz"
                                            onChange={handleFileUpload}
                                            className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                                        />
                                        <Upload className="w-6 h-6 text-indigo-600 mx-auto mb-1.5" />
                                        <p className="text-xs font-bold text-slate-800">{t('exportModal.uploadGpxTitle')}</p>
                                        <p className="text-[10px] text-slate-500 mt-0.5">{t('exportModal.uploadGpxDesc')}</p>
                                    </div>

                                    {/* 地圖連結貼上框 */}
                                    <div className="flex flex-col gap-2">
                                        <textarea
                                            rows={3}
                                            value={pastedLinks}
                                            onChange={(e) => setPastedLinks(e.target.value)}
                                            placeholder={t('exportModal.pasteLinksPlaceholder')}
                                            className="w-full border border-gray-200 rounded-xl p-2.5 text-xs focus:outline-none focus:border-indigo-500 resize-none font-mono"
                                        />
                                        <button
                                            onClick={handleParseLinks}
                                            disabled={isParsingLinks || !pastedLinks.trim()}
                                            className="w-full py-2 bg-indigo-50 hover:bg-indigo-100 disabled:opacity-50 text-indigo-700 border border-indigo-200 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5"
                                        >
                                            {isParsingLinks ? (
                                                <>
                                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                                    <span>{t('exportModal.parsingLinks')}</span>
                                                </>
                                            ) : (
                                                <span>{t('exportModal.parseLinksBtn')}</span>
                                            )}
                                        </button>
                                    </div>
                                </div>

                                {/* 解析結果清單 */}
                                {parsedPlaces.length > 0 && (
                                    <div className="border border-gray-200 rounded-2xl p-4 space-y-3 bg-slate-50">
                                        <div className="flex items-center justify-between text-xs">
                                            <span className="font-bold text-slate-800">{t('exportModal.placesToImport', { count: parsedPlaces.length })}</span>
                                            <div className="flex items-center gap-1.5">
                                                <span className="text-slate-500">{t('exportModal.importToDay')}</span>
                                                <select
                                                    value={selectedTargetDay}
                                                    onChange={(e) => setSelectedTargetDay(Number(e.target.value))}
                                                    className="border border-gray-300 rounded-lg px-2 py-1 text-xs bg-white font-bold text-slate-800"
                                                >
                                                    {tripDays.map((td, idx) => (
                                                        <option key={idx} value={idx}>
                                                            Day {idx + 1} {td.date ? `(${td.date})` : ''}
                                                        </option>
                                                    ))}
                                                </select>
                                            </div>
                                        </div>

                                        <div className="max-h-48 overflow-y-auto space-y-1.5 pr-1">
                                            {parsedPlaces.map((p, idx) => (
                                                <div key={idx} className="bg-white p-2.5 rounded-xl border border-gray-200 text-xs flex items-center justify-between gap-2 shadow-xs">
                                                    <div className="truncate flex-1">
                                                        <span className="font-bold text-slate-800">{p.name}</span>
                                                        <span className="text-[10px] text-slate-400 font-mono ml-2">
                                                            ({p.lat.toFixed(4)}, {p.lng.toFixed(4)})
                                                        </span>
                                                    </div>
                                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 uppercase font-mono">
                                                        {p.source}
                                                    </span>
                                                </div>
                                            ))}
                                        </div>

                                        <button
                                            onClick={handleConfirmImport}
                                            disabled={isImporting}
                                            className="w-full py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm transition"
                                        >
                                            {isImporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                                            <span>{t('exportModal.confirmImportToDay', { day: selectedTargetDay + 1 })}</span>
                                        </button>
                                    </div>
                                )}
                                </>
                                )}
                            </div>
                        )}

                        {/* ── Tab 2: 資料匯出 ────────────────────────────────────── */}
                        {activeTab === 'export' && (
                            <div className="space-y-4">
                                <div className="p-4 rounded-2xl border border-indigo-200 bg-indigo-50/50 space-y-2">
                                    <div className="flex items-center gap-2 text-indigo-800 font-bold text-xs">
                                        <FileJson className="w-4 h-4 text-indigo-600" />
                                        <span>{t('exportModal.exportBackupTitle')}</span>
                                    </div>
                                    <p className="text-[11px] text-indigo-900/80 leading-relaxed">
                                        {t('exportModal.exportBackupDesc')}
                                    </p>
                                    <button
                                        onClick={handleExportFullJson}
                                        className="w-full py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 shadow-sm"
                                    >
                                        <Download className="w-4 h-4" />
                                        <span>{t('exportModal.downloadBackupBtn')}</span>
                                    </button>
                                </div>

                                {activeTrip && (
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                        <div className="p-4 rounded-2xl border border-gray-200 bg-slate-50 space-y-2">
                                            <div className="flex items-center gap-2 text-indigo-700 font-bold text-xs">
                                                <Calendar className="w-4 h-4" />
                                                <span>{t('exportModal.icsTitle')}</span>
                                            </div>
                                            <p className="text-[11px] text-slate-500 leading-relaxed">
                                                {t('exportModal.icsDesc')}
                                            </p>
                                            <button
                                                onClick={handleExportIcs}
                                                className="w-full py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5"
                                            >
                                                <Download className="w-4 h-4" />
                                                <span>{t('exportModal.downloadTripIcsBtn')}</span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={async () => {
                                                    try {
                                                        const [allTrips, allDays, allRes, allTodos] = await Promise.all([
                                                            tripRepo.getAll(),
                                                            dayPlanRepo.getAll().catch(() => []),
                                                            reservationRepo.getAll().catch(() => []),
                                                            todoRepo.getAll().catch(() => []),
                                                        ]);
                                                        const ics = generateAllTripsIcs(allTrips, allDays, allRes, allTodos);
                                                        downloadIcsFile('light-trip-plan-all-trips.ics', ics);
                                                        toast.success(t('exportModal.exportAllIcsSuccess', { count: allTrips.length }));
                                                    } catch (err) {
                                                        toast.error(t('exportModal.exportAllIcsError', { message: err.message }));
                                                    }
                                                }}
                                                className="w-full py-1.5 bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 rounded-xl text-[11px] font-bold transition flex items-center justify-center gap-1.5"
                                            >
                                                <Calendar className="w-3.5 h-3.5" />
                                                <span>{t('exportModal.exportAllIcsBtn')}</span>
                                            </button>
                                        </div>

                                        <div className="p-4 rounded-2xl border border-gray-200 bg-slate-50 space-y-2">
                                            <div className="flex items-center gap-2 text-emerald-700 font-bold text-xs">
                                                <Compass className="w-4 h-4" />
                                                <span>{t('exportModal.gpxDupTitle')}</span>
                                            </div>
                                            <p className="text-[11px] text-slate-500 leading-relaxed">
                                                {t('exportModal.gpxDupDesc')}
                                            </p>
                                            <button
                                                onClick={handleExportGpx}
                                                className="w-full py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5"
                                            >
                                                <Download className="w-4 h-4" />
                                                <span>{t('exportModal.downloadGpxBtn')}</span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={async () => {
                                                    try {
                                                        const res = await duplicateTrip(activeTrip.id);
                                                        await refreshTrips(res.trip.id);
                                                        toast.success(t('exportModal.duplicateTripSuccess', { title: res.trip.title, count: res.copiedPlaces }));
                                                        onClose();
                                                    } catch (err) {
                                                        toast.error(t('exportModal.duplicateTripError', { message: err.message }));
                                                    }
                                                }}
                                                className="w-full py-1.5 bg-white hover:bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-xl text-[11px] font-bold transition flex items-center justify-center gap-1.5"
                                            >
                                                <Copy className="w-3.5 h-3.5" />
                                                <span>{t('exportModal.duplicateTripBtn')}</span>
                                            </button>
                                        </div>
                                    </div>
                                )}

                                <div className="p-4 rounded-2xl border border-amber-200 bg-amber-50/50 space-y-2">
                                    <div className="flex items-center gap-2 text-amber-800 font-bold text-xs">
                                        <Bug className="w-4 h-4 text-amber-600" />
                                        <span>{t('exportModal.diagTitle')}</span>
                                    </div>
                                    <p className="text-[11px] text-amber-900/80 leading-relaxed">
                                        {t('exportModal.diagDesc')}
                                    </p>
                                    <button
                                        onClick={handleExportDiagnostic}
                                        className="w-full py-2 bg-amber-600 hover:bg-amber-500 text-white rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 shadow-sm"
                                    >
                                        <Download className="w-4 h-4" />
                                        <span>{t('exportModal.downloadDiagBtn')}</span>
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* ── Tab 3: 日期平移 ────────────────────────────────────── */}
                        {activeTab === 'shift' && activeTrip && (
                            <div className="space-y-4">
                                <div className="p-4 rounded-2xl bg-indigo-50/50 border border-indigo-100 space-y-3">
                                    <div className="text-xs text-indigo-900 font-bold flex items-center gap-1.5">
                                        <Calendar className="w-4 h-4 text-indigo-600" />
                                        <span>{t('exportModal.shiftTitle')}</span>
                                    </div>
                                    <p className="text-[11px] text-indigo-800/80 leading-relaxed">
                                        {t('exportModal.shiftDesc')}
                                    </p>

                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                                        <div>
                                            <label className="text-[11px] font-bold text-slate-500 mb-1 block">{t('exportModal.currentStartDate')}</label>
                                            <input
                                                type="text"
                                                disabled
                                                value={activeTrip.startDate}
                                                className="w-full bg-slate-100 border border-slate-200 rounded-xl px-3 py-1.5 text-xs text-slate-500 font-mono"
                                            />
                                        </div>
                                        <div>
                                            <label className="text-[11px] font-bold text-slate-700 mb-1 block">{t('exportModal.newStartDate')}</label>
                                            <input
                                                type="date"
                                                value={newStartDate}
                                                onChange={(e) => setNewStartDate(e.target.value)}
                                                className="w-full bg-white border border-gray-300 rounded-xl px-3 py-1.5 text-xs font-bold focus:outline-none focus:border-indigo-500"
                                            />
                                        </div>
                                    </div>

                                    {dayDiff !== 0 && (
                                        <div className="p-2.5 rounded-xl bg-white border border-indigo-200 text-xs flex items-center justify-between text-indigo-900">
                                            <span>{t('exportModal.estimatedShift')}</span>
                                            <span className="font-bold font-mono text-sm text-indigo-600">
                                                {t('exportModal.shiftDaysCount', { diff: dayDiff > 0 ? `+${dayDiff}` : dayDiff })}
                                            </span>
                                        </div>
                                    )}

                                    <button
                                        onClick={handleShiftDates}
                                        disabled={isShifting || dayDiff === 0}
                                        className={`w-full py-2.5 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 ${dayDiff === 0
                                            ? 'bg-slate-200 text-slate-400 cursor-not-allowed'
                                            : 'bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm'
                                            }`}
                                    >
                                        {isShifting ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowRight className="w-4 h-4" />}
                                        <span>{t('exportModal.confirmShiftBtn')}</span>
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* ── Tab 4: 專業手冊 ────────────────────────────────────── */}
                        {activeTab === 'brochure' && activeTrip && (
                            <div className="space-y-4 text-center py-4">
                                <div className="w-14 h-14 rounded-2xl bg-indigo-50 text-indigo-600 mx-auto flex items-center justify-center mb-2 shadow-inner">
                                    <BookOpen className="w-7 h-7" />
                                </div>
                                <h4 className="text-base font-bold text-slate-800">{t('exportModal.brochureTitle')}</h4>
                                <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
                                    {t('exportModal.brochureDesc')}
                                </p>
                                <button
                                    onClick={handleOpenBrochure}
                                    className="px-6 py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white font-bold rounded-2xl text-xs shadow-md transition inline-flex items-center gap-2"
                                >
                                    <BookOpen className="w-4 h-4" />
                                    <span>{t('exportModal.openBrochureBtn')}</span>
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* 旅遊手冊 Modal */}
            {activeTrip && (
                <TripBrochureModal
                    isOpen={isBrochureOpen}
                    onClose={() => setIsBrochureOpen(false)}
                    trip={activeTrip}
                    dayPlans={dayPlans}
                    places={tripPlaces}
                    reservations={unifiedReservations}
                    packingItems={packingItems}
                    expenses={expenses}
                />
            )}
        </>
    );

    return typeof document !== 'undefined' && document.body ? createPortal(modalContent, document.body) : modalContent;
}
