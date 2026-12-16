/**
 * ExportTabPanel.jsx
 * U4 模組化拆分：自 ExportImportModal.jsx 抽離的「資料匯出」分頁（JSON 備份、離線包、個人 ICS、GPX/複製、診斷包）
 */

import React, { Suspense } from 'react';
import { FileJson, Download, Calendar, Compass, Copy, Bug } from 'lucide-react';
import { toast } from 'sonner';
import { tripRepo, dayPlanRepo, reservationRepo, todoRepo } from '../../services/db';
import { generateAllTripsIcs, downloadIcsFile } from '../../services/export/icsExportService';
import { duplicateTrip } from '../../services/trips/tripDuplicateService';
import { ALL_MEMBERS_VALUE } from '../../utils/memberFilter';
import { useI18n } from '../../i18n';
import { lazyWithRetry } from '../../utils/lazyWithRetry';

const OfflinePackCard = lazyWithRetry(() => import('./OfflinePackCard'));

export default function ExportTabPanel({
    activeTrip,
    rawHotels = [],
    unifiedReservations = [],
    tripMembersForExport = [],
    icsMemberFilter = ALL_MEMBERS_VALUE,
    onChangeIcsMemberFilter,
    onExportFullJson,
    onExportIcs,
    onExportGpx,
    onExportDiagnostic,
    refreshTrips,
    onClose,
}) {
    const { t } = useI18n();

    return (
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
                    onClick={onExportFullJson}
                    className="w-full py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 shadow-sm"
                >
                    <Download className="w-4 h-4" />
                    <span>{t('exportModal.downloadBackupBtn')}</span>
                </button>
            </div>

            {activeTrip && (
                <Suspense fallback={<div className="h-24 rounded-2xl bg-slate-100 animate-pulse" />}>
                    <OfflinePackCard
                        trip={activeTrip}
                        hotels={rawHotels}
                        reservations={unifiedReservations}
                    />
                </Suspense>
            )}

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
                        {tripMembersForExport.length > 0 && (
                            <select
                                value={icsMemberFilter}
                                onChange={(e) => onChangeIcsMemberFilter(e.target.value)}
                                className="w-full px-2.5 py-1.5 rounded-xl border border-indigo-200 bg-white text-xs font-bold text-slate-700"
                            >
                                <option value={ALL_MEMBERS_VALUE}>{t('exportModal.icsAllMembers')}</option>
                                {tripMembersForExport.map((m) => (
                                    <option key={m} value={m}>{t('exportModal.icsMemberOnly', { member: m })}</option>
                                ))}
                            </select>
                        )}
                        <button
                            onClick={onExportIcs}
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
                            onClick={onExportGpx}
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
                    onClick={onExportDiagnostic}
                    className="w-full py-2 bg-amber-600 hover:bg-amber-500 text-white rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 shadow-sm"
                >
                    <Download className="w-4 h-4" />
                    <span>{t('exportModal.downloadDiagBtn')}</span>
                </button>
            </div>
        </div>
    );
}
