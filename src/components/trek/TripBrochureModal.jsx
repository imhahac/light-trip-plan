/**
 * TripBrochureModal.jsx
 * 專業旅行手冊 (Travel Brochure) 檢視與列印/PDF 匯出組件：
 * 支援原生 @media print 最佳化 A4 排版 (包含封面、交通憑證、住宿、每日詳細行程與行前檢查)
 * 可直接透過瀏覽器一鍵「列印」或「另存為高品質向量 PDF」，亦可一鍵複製 Markdown 手冊文字。
 */

import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { 
    Printer, 
    Copy, 
    X, 
    Plane, 
    Hotel, 
    MapPin, 
    Calendar, 
    Clock, 
    ShieldAlert, 
    CheckSquare,
    DollarSign,
    Ticket
} from 'lucide-react';
import { toast } from 'sonner';
import { copyToClipboard } from '../../utils/clipboard';
import { placeItemRepo, dayPlanRepo, journalRepo } from '../../services/db';
import { assembleTripDays, normalizeReservations } from '../../services/trips/tripExportAssembler';
import { formatDateWithWeekday, formatDateRangeWithWeekday } from '../../utils/dateHelpers';
import { sanitizeImageUrl } from '../../utils/imageSafety';
import { resolvePlaceThumbnail } from '../../services/places/placeThumbnailService';
import {
    ALL_MEMBERS_VALUE,
    collectAvailableMembers,
    matchesMemberPerspective,
} from '../../utils/memberFilter';
import { useI18n } from '../../i18n';
import { useAccessibleDialog } from '../common/AccessibleModal';

export default function TripBrochureModal({ 
    isOpen, 
    onClose, 
    trip, 
    dayPlans = [], 
    reservations = [], 
    places = null,
    packingItems = [], 
    expenses = [] 
}) {
    const { lang, t } = useI18n();
    const { dialogProps } = useAccessibleDialog({ isOpen, onClose });
    const [internalDays, setInternalDays] = useState(null);
    // Phase 2: PDF 手冊客製化開關（封面 / 景點照片 / 每日自動分頁 / 費用總表）
    const [includeCover, setIncludeCover] = useState(true);
    const [includePhotos, setIncludePhotos] = useState(true);
    const [pageBreakPerDay, setPageBreakPerDay] = useState(false);
    const [includeCosts, setIncludeCosts] = useState(true);
    const [includeJournal, setIncludeJournal] = useState(true);
    const [layoutMode, setLayoutMode] = useState('standard'); // 'standard' | 'magazine' (F14)
    const [memberFilter, setMemberFilter] = useState(ALL_MEMBERS_VALUE);
    const [journalEntries, setJournalEntries] = useState([]);

    // 檢查外部是否已傳入自帶 places 的 dayPlans
    const hasExternalPlaces = useMemo(() => {
        return Array.isArray(dayPlans) && dayPlans.some(dp => Array.isArray(dp.places) && dp.places.length > 0);
    }, [dayPlans]);

    // 當 Modal 開啟且缺乏完整景點資料時，非同步載入 placeItemRepo 與 dayPlanRepo
    useEffect(() => {
        if (!isOpen || !trip) return;

        // 若外部已傳入 places 清單，直接進行組裝
        if (Array.isArray(places)) {
            const assembled = assembleTripDays({ trip, dayPlans, places });
            setInternalDays(assembled);
            return;
        }

        // 若外部 dayPlans 內已組裝好 places，直接採用
        if (hasExternalPlaces) {
            setInternalDays(dayPlans);
            return;
        }

        let isMounted = true;
        async function loadAndAssemble() {
            try {
                const [dbPlaces, dbDayPlans] = await Promise.all([
                    placeItemRepo.getByTrip(trip.id).catch(() => []),
                    dayPlanRepo.getByTrip(trip.id).catch(() => [])
                ]);
                if (!isMounted) return;
                const mergedPlans = dayPlans.length > 0 ? dayPlans : dbDayPlans;
                const assembled = assembleTripDays({ trip, dayPlans: mergedPlans, places: dbPlaces });
                setInternalDays(assembled);
            } catch {
                if (isMounted) {
                    setInternalDays(assembleTripDays({ trip, dayPlans, places: [] }));
                }
            }
        }

        loadAndAssemble();
        return () => { isMounted = false; };
    }, [isOpen, trip?.id, trip?.startDate, trip?.endDate, dayPlans, places, hasExternalPlaces]);

    useEffect(() => {
        if (!isOpen || !trip?.id) return;
        let active = true;
        journalRepo.getByTrip(trip.id)
            .then((list) => {
                if (active) {
                    setJournalEntries((list || []).sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))));
                }
            })
            .catch(() => { if (active) setJournalEntries([]); });
        return () => { active = false; };
    }, [isOpen, trip?.id]);

    // 取得最終有效的每日行程規劃清單（含個人視角過濾）
    const rawDayPlans = useMemo(() => {
        if (internalDays) return internalDays;
        if (hasExternalPlaces) return dayPlans;
        return assembleTripDays({ trip, dayPlans, places: [] });
    }, [internalDays, hasExternalPlaces, dayPlans, trip]);

    const availableMembers = useMemo(() => {
        const allPlaces = rawDayPlans.flatMap((dp) => dp.places || []);
        return collectAvailableMembers({ trip, places: allPlaces, reservations });
    }, [trip, rawDayPlans, reservations]);

    const isMemberScoped = memberFilter && memberFilter !== ALL_MEMBERS_VALUE;

    const effectiveDayPlans = useMemo(() => {
        if (!isMemberScoped) return rawDayPlans;
        return rawDayPlans.map((dp) => ({
            ...dp,
            places: (dp.places || []).filter((p) => matchesMemberPerspective(p, memberFilter)),
        }));
    }, [rawDayPlans, isMemberScoped, memberFilter]);

    const scopedReservations = useMemo(() => {
        if (!isMemberScoped) return reservations;
        return (reservations || []).filter((r) => matchesMemberPerspective(r, memberFilter));
    }, [reservations, isMemberScoped, memberFilter]);

    const scopedExpenses = useMemo(() => {
        if (!isMemberScoped) return expenses;
        return (expenses || []).filter((e) => {
            if (e?.paidBy === memberFilter) return true;
            if (Array.isArray(e?.participants) && e.participants.length > 0) {
                return e.participants.includes(memberFilter);
            }
            return matchesMemberPerspective(e, memberFilter);
        });
    }, [expenses, isMemberScoped, memberFilter]);

    // 標準化預訂項目 (包含統一機票、住宿與其他活動)
    const { flights, hotels, others: otherReservations } = useMemo(() => {
        return normalizeReservations(scopedReservations);
    }, [scopedReservations]);

    if (!isOpen || !trip) return null;

    const totalExpense = scopedExpenses.reduce((sum, e) => sum + (Number(e.baseAmount) || Number(e.amountTwd) || Number(e.amount) || 0), 0);

    const handlePrint = () => {
        window.print();
    };

    const handleCopyMarkdown = async () => {
        let md = `# 📖 ${trip.title}${isMemberScoped ? `（${memberFilter} 個人行程手冊）` : ''}\n\n`;
        md += `**日期**：${formatDateRangeWithWeekday(trip.startDate, trip.endDate, lang) || '未定'}\n`;
        md += `**天數**：共 ${effectiveDayPlans.length} 天 | **幣別**：${trip.baseCurrency || 'TWD'} | **總費用**：約 $${totalExpense.toLocaleString()}\n\n`;

        if (flights.length > 0) {
            md += `## ✈️ 航班交通\n`;
            flights.forEach(f => {
                const route = (f.departureAirport || f.arrivalAirport) ? ` (${f.departureAirport || '-'} ➔ ${f.arrivalAirport || '-'})` : '';
                md += `- **${f.airline || ''} ${f.flightNumber || ''}**${route}\n`;
                md += `  起飛: ${f.departureTime || '-'} | 抵達: ${f.arrivalTime || '-'}\n`;
                md += `  PNR: \`${f.confirmationCode || '無'}\` | 座位: ${f.seatNumber || '未指定'}${f.departureTerminal ? ` | 航廈: ${f.departureTerminal}` : ''}\n`;
            });
            md += `\n`;
        }

        if (hotels.length > 0) {
            md += `## 🏨 住宿安排\n`;
            hotels.forEach(h => {
                md += `- **${h.title || h.hotelName}** (${formatDateRangeWithWeekday(h.checkInDate, h.checkOutDate, lang) || '-'})\n`;
                if (h.address) md += `  地址: ${h.address}\n`;
                if (h.confirmationCode) md += `  確認代碼: \`${h.confirmationCode}\`\n`;
            });
            md += `\n`;
        }

        if (otherReservations.length > 0) {
            md += `## 🎟️ 其他票券與預訂\n`;
            otherReservations.forEach(r => {
                md += `- **${r.title || '票券預訂'}** (${r.type || '其他'})\n`;
                if (r.confirmationCode) md += `  確認代碼: \`${r.confirmationCode}\`\n`;
                if (r.notes) md += `  備註: ${r.notes}\n`;
            });
            md += `\n`;
        }

        md += `## 📍 每日行程\n`;
        effectiveDayPlans.forEach((plan, idx) => {
            md += `### Day ${idx + 1} (${plan.date ? formatDateWithWeekday(plan.date, lang) : '未定日期'})${plan.theme ? ` - ${plan.theme}` : ''}\n`;
            if (plan.notes) md += `> 💡 ${plan.notes}\n\n`;
            const planPlaces = plan.places || [];
            if (planPlaces.length === 0) {
                md += `*今日自由安排活動*\n`;
            } else {
                planPlaces.forEach((p, pIdx) => {
                    md += `${pIdx + 1}. **${p.name}** ${p.address ? `(${p.address})` : ''}\n`;
                    if (p.notes) md += `   - 備忘: ${p.notes}\n`;
                });
            }
            md += `\n`;
        });

        if (packingItems.length > 0) {
            md += `## 🎒 重要行前檢查\n`;
            packingItems.forEach(item => {
                md += `- [ ] ${item.itemName}\n`;
            });
            md += `\n`;
        }

        const ok = await copyToClipboard(md, '完整 Markdown 手冊內容');
        if (!ok) {
            toast.error('無法自動複製，請確認瀏覽器剪貼簿權限');
        }
    };

    const brochureContent = (
        <div className="fixed inset-0 z-[80] overflow-y-auto bg-slate-900/70 backdrop-blur-sm flex justify-center p-2 sm:p-6 print:p-0 print:bg-white print:static">
            <div {...dialogProps} aria-label={t('brochure.title', 'A4 旅遊手冊排版')} className="force-light bg-white rounded-3xl shadow-2xl max-w-4xl w-full overflow-hidden flex flex-col my-auto border border-gray-200 print:border-none print:shadow-none print:w-full print:max-w-none">
                
                {/* 頂部操作列 (列印時隱藏) */}
                <div className="p-4 bg-slate-900 text-white space-y-2.5 no-print sticky top-0 z-10 shadow-md">
                    <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                            <span className="text-sm font-bold bg-indigo-500/20 text-indigo-300 px-2.5 py-1 rounded-lg border border-indigo-500/30">
                                {t('brochure.title', 'A4 旅遊手冊排版')}
                            </span>
                            <span className="text-xs text-slate-400 hidden sm:inline">{t('brochure.subtitle', '可直接列印或另存為向量 PDF')}</span>
                        </div>

                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                onClick={handleCopyMarkdown}
                                className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition"
                            >
                                <Copy className="w-3.5 h-3.5" />
                                <span>{t('brochure.copyMarkdown', '複製 Markdown')}</span>
                            </button>
                            <button
                                type="button"
                                onClick={handlePrint}
                                className="px-4 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-sm transition"
                            >
                                <Printer className="w-3.5 h-3.5" />
                                <span>{t('brochure.printPdf', '列印 / 匯存 PDF')}</span>
                            </button>
                            <button
                                type="button"
                                onClick={onClose}
                                aria-label={t('brochure.closeAria', '關閉旅遊手冊視窗')}
                                className="p-1.5 text-slate-400 hover:text-white rounded-lg transition ml-2"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-300 border-t border-slate-800 pt-2">
                        <label className="flex items-center gap-1.5 cursor-pointer">
                            <input type="checkbox" checked={includeCover} onChange={(e) => setIncludeCover(e.target.checked)} className="rounded text-indigo-500" />
                            <span>顯示封面頁</span>
                        </label>
                        <label className="flex items-center gap-1.5 cursor-pointer">
                            <input type="checkbox" checked={includePhotos} onChange={(e) => setIncludePhotos(e.target.checked)} className="rounded text-indigo-500" />
                            <span>顯示景點照片</span>
                        </label>
                        <label className="flex items-center gap-1.5 cursor-pointer">
                            <input type="checkbox" checked={pageBreakPerDay} onChange={(e) => setPageBreakPerDay(e.target.checked)} className="rounded text-indigo-500" />
                            <span>每日自動分頁</span>
                        </label>
                        <label className="flex items-center gap-1.5 cursor-pointer">
                            <input type="checkbox" checked={includeCosts} onChange={(e) => setIncludeCosts(e.target.checked)} className="rounded text-indigo-500" />
                            <span>包含費用總表</span>
                        </label>
                        <label className="flex items-center gap-1.5 cursor-pointer">
                            <input type="checkbox" checked={includeJournal} onChange={(e) => setIncludeJournal(e.target.checked)} className="rounded text-indigo-500" />
                            <span>📔 包含旅途日誌</span>
                        </label>
                        <div className="inline-flex items-center rounded-lg bg-slate-800 border border-slate-700 p-0.5">
                            <button
                                type="button"
                                onClick={() => setLayoutMode('standard')}
                                className={`px-2 py-0.5 rounded-md font-bold transition ${layoutMode === 'standard' ? 'bg-indigo-600 text-white' : 'text-slate-300'}`}
                            >
                                實用清單
                            </button>
                            <button
                                type="button"
                                onClick={() => setLayoutMode('magazine')}
                                className={`px-2 py-0.5 rounded-md font-bold transition ${layoutMode === 'magazine' ? 'bg-amber-500 text-slate-950' : 'text-slate-300'}`}
                            >
                                雜誌風 Travel Book
                            </button>
                        </div>
                        {availableMembers.length > 0 && (
                            <label className="flex items-center gap-1.5 ml-auto">
                                <span className="text-slate-400">👤 {t('brochure.memberVersion')}</span>
                                <select
                                    value={memberFilter}
                                    onChange={(e) => setMemberFilter(e.target.value)}
                                    className="px-2 py-0.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-[11px] font-bold"
                                >
                                    <option value={ALL_MEMBERS_VALUE}>{t('brochure.allMembers')}</option>
                                    {availableMembers.map((m) => (
                                        <option key={m} value={m}>{t('brochure.memberOnly', { member: m })}</option>
                                    ))}
                                </select>
                            </label>
                        )}
                    </div>
                </div>

                {/* 手冊主要內容區域 (可捲動，列印時一頁頁呈現) */}
                <div className="p-8 sm:p-12 space-y-10 text-slate-800 font-sans print:p-6">
                    
                    {/* ── 1. 封面區塊 (Cover Page) ────────────────────────── */}
                    {includeCover && (
                    <div className="border-b-2 border-indigo-600 pb-8 print:break-after-page">
                        <div className="flex items-center justify-between text-xs text-slate-400 font-mono tracking-widest uppercase mb-3">
                            <span>TREK TRAVEL BROCHURE</span>
                            <span>OFFICIAL ITINERARY</span>
                        </div>
                        <h1 className="text-3xl sm:text-4xl font-black text-slate-900 tracking-tight mb-3">
                            {trip.title}
                        </h1>
                        <div className="flex flex-wrap items-center gap-4 text-sm text-slate-600 font-medium">
                            <span className="flex items-center gap-1.5 bg-indigo-50 text-indigo-700 px-3 py-1 rounded-lg font-bold">
                                <Calendar className="w-4 h-4 text-indigo-600" />
                                {formatDateRangeWithWeekday(trip.startDate, trip.endDate, lang) || '未定日期'}
                            </span>
                            <span className="flex items-center gap-1 bg-slate-100 text-slate-700 px-3 py-1 rounded-lg">
                                <Clock className="w-4 h-4 text-slate-500" />
                                共 {effectiveDayPlans.length} 天行程
                            </span>
                            <span className="flex items-center gap-1 bg-slate-100 text-slate-700 px-3 py-1 rounded-lg">
                                <DollarSign className="w-4 h-4 text-slate-500" />
                                基準幣別: {trip.baseCurrency || 'TWD'}
                            </span>
                        </div>

                        {/* 緊急聯絡資訊小卡 */}
                        <div className="mt-6 p-4 rounded-2xl bg-amber-50/60 border border-amber-200/80 flex items-start gap-3 text-xs text-amber-900">
                            <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                            <div>
                                <span className="font-bold">重要提醒與緊急聯絡：</span>
                                <span> 外交部緊急聯絡專線 +886-800-085-095 · 海外急難救助電話：當地國碼撥外館聯絡電話 · 妥善保存護照與證件影本。</span>
                            </div>
                        </div>
                    </div>
                    )}

                    {/* ── 2. 交通憑證 (航班與接駁) ────────────────────────── */}
                    {flights.length > 0 && (
                        <div className="space-y-3">
                            <div className="flex items-center gap-2 border-b border-gray-200 pb-2">
                                <Plane className="w-4 h-4 text-indigo-600" />
                                <h2 className="text-base font-bold text-slate-900 uppercase tracking-wider">航班與交通憑證</h2>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                {flights.map((flight, idx) => (
                                    <div key={flight.id || idx} className="p-3.5 rounded-xl border border-gray-200 bg-slate-50/50 text-xs space-y-1.5">
                                        <div className="flex items-center justify-between font-bold">
                                            <span className="text-indigo-700">{flight.airline || ''} {flight.flightNumber || ''}</span>
                                            <span className="font-mono bg-white px-2 py-0.5 rounded border border-gray-200">
                                                PNR: {flight.confirmationCode || '無'}
                                            </span>
                                        </div>
                                        {(flight.departureAirport || flight.arrivalAirport) && (
                                            <div className="text-slate-700 font-semibold flex items-center gap-2">
                                                <span>{flight.departureAirport || '-'}</span>
                                                <span>➔</span>
                                                <span>{flight.arrivalAirport || '-'}</span>
                                            </div>
                                        )}
                                        <div className="text-[11px] text-slate-500 flex justify-between">
                                            <span>起: {flight.departureTime || '-'}</span>
                                            <span>抵: {flight.arrivalTime || '-'}</span>
                                        </div>
                                        {(flight.seatNumber || flight.departureTerminal) && (
                                            <div className="text-[11px] text-slate-500">
                                                {flight.seatNumber && <>座位: <strong>{flight.seatNumber}</strong></>}
                                                {flight.seatNumber && flight.departureTerminal && ' | '}
                                                {flight.departureTerminal && <>航廈: {flight.departureTerminal}</>}
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* ── 3. 住宿資訊 ────────────────────────────────────────── */}
                    {hotels.length > 0 && (
                        <div className="space-y-3">
                            <div className="flex items-center gap-2 border-b border-gray-200 pb-2">
                                <Hotel className="w-4 h-4 text-indigo-600" />
                                <h2 className="text-base font-bold text-slate-900 uppercase tracking-wider">住宿安排</h2>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                {hotels.map((hotel, idx) => (
                                    <div key={hotel.id || idx} className="p-3.5 rounded-xl border border-gray-200 bg-slate-50/50 text-xs space-y-1">
                                        <div className="flex items-center justify-between font-bold">
                                            <span className="text-slate-900">{hotel.title || hotel.hotelName}</span>
                                            <span className="font-mono text-slate-500 text-[10px]">
                                                代碼: {hotel.confirmationCode || '-'}
                                            </span>
                                        </div>
                                        <div className="text-slate-500 text-[11px]">
                                            入住: {hotel.checkInDate ? formatDateWithWeekday(hotel.checkInDate, lang) : '-'} ➔ 退房: {hotel.checkOutDate ? formatDateWithWeekday(hotel.checkOutDate, lang) : '-'}
                                        </div>
                                        {hotel.address && (
                                            <div className="text-slate-500 text-[11px] truncate">
                                                地址: {hotel.address}
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* ── 3.1 其他預訂憑證 ─────────────────────────────────── */}
                    {otherReservations.length > 0 && (
                        <div className="space-y-3">
                            <div className="flex items-center gap-2 border-b border-gray-200 pb-2">
                                <Ticket className="w-4 h-4 text-indigo-600" />
                                <h2 className="text-base font-bold text-slate-900 uppercase tracking-wider">活動與票券預訂</h2>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                {otherReservations.map((res, idx) => (
                                    <div key={res.id || idx} className="p-3.5 rounded-xl border border-gray-200 bg-slate-50/50 text-xs space-y-1">
                                        <div className="flex items-center justify-between font-bold">
                                            <span className="text-slate-900">{res.title || '票券項目'}</span>
                                            {res.confirmationCode && (
                                                <span className="font-mono text-slate-500 text-[10px]">
                                                    代碼: {res.confirmationCode}
                                                </span>
                                            )}
                                        </div>
                                        {res.notes && (
                                            <div className="text-slate-500 text-[11px]">
                                                {res.notes}
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* ── 4. 每日詳細行程時間軸 (Day-by-Day) ───────────────── */}
                    <div className="space-y-6">
                        <div className="flex items-center gap-2 border-b border-gray-200 pb-2">
                            <MapPin className="w-4 h-4 text-indigo-600" />
                            <h2 className="text-base font-bold text-slate-900 uppercase tracking-wider">每日行程規劃</h2>
                        </div>

                        {effectiveDayPlans.map((plan, pIdx) => {
                            const planPlaces = plan.places || [];
                            const isMagazine = layoutMode === 'magazine';
                            return (
                                <div key={plan.id || pIdx} className={`space-y-3 print:break-inside-avoid ${pageBreakPerDay && pIdx > 0 ? 'print:break-before-page' : ''}`}>
                                    <div className={`p-2.5 rounded-xl flex items-center justify-between text-xs font-bold ${isMagazine ? 'bg-slate-900 text-white border-l-4 border-amber-400' : 'bg-slate-100 text-slate-800'}`}>
                                        <span className="flex items-center gap-2">
                                            <span>Day {pIdx + 1} · {plan.date ? formatDateWithWeekday(plan.date, lang) : '未排定'}</span>
                                            {plan.theme && (
                                                <span className={`px-2 py-0.5 rounded-md text-[10px] font-semibold ${isMagazine ? 'bg-amber-400 text-slate-950' : 'bg-indigo-100 text-indigo-700'}`}>
                                                    {plan.theme}
                                                </span>
                                            )}
                                        </span>
                                        <span className={isMagazine ? 'text-slate-300 font-normal' : 'text-slate-500 font-normal'}>景點數量: {planPlaces.length} 個</span>
                                    </div>

                                    {plan.notes && (
                                        <p className="text-xs text-slate-600 bg-indigo-50/40 border border-indigo-100/60 rounded-xl p-2.5">
                                            💡 {plan.notes}
                                        </p>
                                    )}

                                    {planPlaces.length === 0 ? (
                                        <p className="text-xs text-slate-400 italic pl-3">今日無指定景點，自由安排探索活動。</p>
                                    ) : (
                                        <div className={isMagazine ? 'grid grid-cols-1 sm:grid-cols-2 gap-3' : 'pl-3 border-l-2 border-indigo-200 space-y-3'}>
                                            {planPlaces.map((place, plIdx) => {
                                                const thumb = resolvePlaceThumbnail(place);
                                                const safePhoto = sanitizeImageUrl(place.customPhotoUrl || place.enrichment?.thumbnailUrl || place.photoUrl);
                                                return (
                                                <div key={place.id || plIdx} className={`text-xs ${isMagazine ? 'rounded-xl border border-slate-200 bg-white p-3 space-y-1.5 print:break-inside-avoid' : 'space-y-0.5'}`}>
                                                    <div className="flex items-center gap-2">
                                                        <span className={`w-5 h-5 rounded-full font-bold flex items-center justify-center text-[10px] shrink-0 ${isMagazine ? 'bg-amber-500 text-slate-950' : 'bg-indigo-600 text-white'}`}>
                                                            {plIdx + 1}
                                                        </span>
                                                        <span className="font-bold text-slate-900 text-sm">{place.name}</span>
                                                        {Number(place.rating) > 0 && (
                                                            <span className="text-[11px] text-amber-500 font-bold">
                                                                {'★'.repeat(Math.min(5, Math.round(Number(place.rating))))}
                                                            </span>
                                                        )}
                                                    </div>
                                                    {includePhotos && safePhoto ? (
                                                        <div className={isMagazine ? 'pt-0.5' : 'pl-7 pt-1'}>
                                                            <img
                                                                src={safePhoto}
                                                                alt={place.name}
                                                                className={isMagazine ? 'w-full h-28 object-cover rounded-lg border border-slate-200' : 'w-28 h-20 object-cover rounded-lg border border-slate-200'}
                                                            />
                                                        </div>
                                                    ) : (isMagazine && thumb.visual && (
                                                        <div className={`w-full h-14 rounded-lg bg-gradient-to-r ${thumb.visual.gradient} flex items-center justify-center text-white font-bold gap-1.5`}>
                                                            <span className="text-lg">{thumb.visual.emoji}</span>
                                                            <span className="text-[11px]">{thumb.visual.label}</span>
                                                        </div>
                                                    ))}
                                                    {place.address && (
                                                        <p className={`text-slate-500 text-[11px] ${isMagazine ? '' : 'pl-7'}`}>{place.address}</p>
                                                    )}
                                                    {place.notes && (
                                                        <p className={`text-indigo-700 bg-indigo-50/60 p-2 rounded-lg text-[11px] mt-1 ${isMagazine ? '' : 'pl-7'}`}>
                                                            備忘: {place.notes}
                                                        </p>
                                                    )}
                                                </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>

                    {/* ── 4.5 費用總表 (可選開關，依成員視角同步過濾) ───────── */}
                    {includeCosts && scopedExpenses.length > 0 && (
                        <div className="space-y-3 print:break-inside-avoid">
                            <div className="flex items-center justify-between border-b border-gray-200 pb-2">
                                <div className="flex items-center gap-2">
                                    <DollarSign className="w-4 h-4 text-indigo-600" />
                                    <h2 className="text-base font-bold text-slate-900 uppercase tracking-wider">費用總表</h2>
                                </div>
                                <span className="text-xs font-black text-indigo-700 font-mono">
                                    合計約 {trip.baseCurrency || 'TWD'} {totalExpense.toLocaleString()}
                                </span>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                                {scopedExpenses.slice(0, 20).map((exp, ei) => (
                                    <div key={exp.id || ei} className="flex items-center justify-between p-2 rounded-lg bg-slate-50 border border-slate-200/70">
                                        <span className="font-semibold text-slate-800 truncate pr-2">{exp.title || '支出項目'}</span>
                                        <span className="font-mono font-bold text-slate-700 shrink-0">
                                            {exp.currency || trip.baseCurrency || 'TWD'} {(Number(exp.amount) || Number(exp.baseAmount) || 0).toLocaleString()}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* ── 5. 行李清單與重點待辦 ────────────────────────────── */}
                    {packingItems.length > 0 && (
                        <div className="space-y-3 print:break-inside-avoid">
                            <div className="flex items-center gap-2 border-b border-gray-200 pb-2">
                                <CheckSquare className="w-4 h-4 text-indigo-600" />
                                <h2 className="text-base font-bold text-slate-900 uppercase tracking-wider">重要行前檢查</h2>
                            </div>
                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                                {packingItems.slice(0, 15).map(item => (
                                    <div key={item.id} className="flex items-center gap-2 p-1.5 rounded bg-slate-50">
                                        <span className="w-3.5 h-3.5 border border-slate-300 rounded inline-block" />
                                        <span className="truncate">{item.itemName}</span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* ── 6. 旅途日誌與回憶錄 (T3-2) ────────────────────────── */}
                    {includeJournal && journalEntries.length > 0 && (
                        <div className="space-y-4 print:break-before-page">
                            <div className="flex items-center gap-2 border-b border-gray-200 pb-2">
                                <span className="text-base">📔</span>
                                <h2 className="text-base font-bold text-slate-900 uppercase tracking-wider">旅途日誌回憶錄</h2>
                            </div>
                            <div className="space-y-4">
                                {journalEntries.map((entry) => (
                                    <div key={entry.id} className="p-4 rounded-xl bg-slate-50 border border-slate-200/80 space-y-2 print:break-inside-avoid">
                                        <div className="flex items-center justify-between text-xs text-slate-500 font-mono">
                                            <span>{entry.date}</span>
                                            <span>{entry.mood || ''}</span>
                                        </div>
                                        <h3 className="text-sm font-extrabold text-slate-900">{entry.title}</h3>
                                        {entry.bodyMarkdown && (
                                            <p className="text-xs text-slate-700 whitespace-pre-wrap leading-relaxed">{entry.bodyMarkdown}</p>
                                        )}
                                        {includePhotos && Array.isArray(entry.photos) && entry.photos.length > 0 && (
                                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1">
                                                {entry.photos.filter((p) => sanitizeImageUrl(p?.url)).map((ph) => (
                                                    <img key={ph.id} src={sanitizeImageUrl(ph.url)} alt={ph.caption || 'journal'} className="w-full h-28 object-cover rounded-lg border border-slate-200" />
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );

    return typeof document !== 'undefined' && document.body ? createPortal(brochureContent, document.body) : brochureContent;
}
