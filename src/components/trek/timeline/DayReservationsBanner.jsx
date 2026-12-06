/**
 * DayReservationsBanner.jsx
 * 當日交通、住宿與未整合活動頂部深色排程卡片（純 UI 呈現元件）
 */

import React from 'react';
import { Plane, Hotel, Ticket, Sparkles } from 'lucide-react';
import { useI18n } from '../../../i18n';

export default function DayReservationsBanner({
    dayReservations = [],
    unmergedDayActivities = [],
    activeDayDate = '',
    onSyncDayActivities,
    onSyncAllTripActivities,
}) {
    const { t } = useI18n();
    if (!dayReservations || dayReservations.length === 0) return null;

    return (
        <div className="bg-slate-900 text-white rounded-xl p-3.5 shadow-sm space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                    <Plane className="w-3.5 h-3.5 text-indigo-400" />
                    <span>{t('dayBanner.title', { count: dayReservations.length })}</span>
                </span>
                {unmergedDayActivities.length > 0 ? (
                    <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                            type="button"
                            onClick={onSyncDayActivities}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-[11px] font-bold shadow-xs transition cursor-pointer"
                            title={t('dayBanner.syncDayHint')}
                        >
                            <Sparkles className="w-3 h-3 text-amber-200" />
                            <span>{t('dayBanner.syncDayBtn', { count: unmergedDayActivities.length })}</span>
                        </button>
                        <button
                            type="button"
                            onClick={onSyncAllTripActivities}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-700 hover:bg-slate-600 text-slate-100 text-[11px] font-bold border border-slate-600 transition cursor-pointer"
                            title={t('dayBanner.syncAllHint')}
                        >
                            <span>{t('dayBanner.syncAllBtn')}</span>
                        </button>
                    </div>
                ) : (
                    <span className="text-[10px] text-emerald-300 font-medium">✅ {t('dayBanner.syncedBadge')}</span>
                )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {dayReservations.map((res) => {
                    const isFlight = res.type === 'flight';
                    const isHotel = res.type === 'hotel' || res.type === 'accommodation';
                    const checkIn = res.accommodationDetails?.checkInDate?.slice(0, 10);
                    const checkOut = res.accommodationDetails?.checkOutDate?.slice(0, 10);
                    const isCheckInDay = checkIn === activeDayDate;
                    const isCheckOutDay = checkOut === activeDayDate;

                    return (
                        <div
                            key={res.id}
                            className="bg-slate-800/90 border border-slate-700/80 rounded-lg p-2.5 flex items-start gap-2.5 hover:bg-slate-800 transition"
                        >
                            <div className="p-1.5 rounded-md bg-indigo-500/20 text-indigo-300 shrink-0 mt-0.5">
                                {isFlight ? <Plane className="w-4 h-4" /> : isHotel ? <Hotel className="w-4 h-4" /> : <Ticket className="w-4 h-4" />}
                            </div>
                            <div className="flex-1 min-w-0">
                                <div className="flex items-center justify-between gap-1">
                                    <span className="text-xs font-bold text-white truncate">
                                        {isFlight
                                            ? `${res.flightDetails?.airline || ''} ${res.flightDetails?.flightNumber || res.title}`
                                            : isHotel
                                                ? (res.accommodationDetails?.hotelName || res.title)
                                                : res.title
                                        }
                                    </span>
                                    {isHotel && (
                                        <span className={`text-[10px] px-1.5 py-0.2 rounded font-bold shrink-0 ${
                                            isCheckInDay ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30' :
                                            isCheckOutDay ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30' :
                                            'bg-sky-500/20 text-sky-300 border border-sky-500/30'
                                        }`}>
                                            {isCheckInDay ? t('dayBanner.checkIn') : isCheckOutDay ? t('dayBanner.checkOut') : t('dayBanner.staying')}
                                        </span>
                                    )}
                                    {isFlight && res.confirmationCode && (
                                        <span className="text-[10px] font-mono bg-indigo-500/30 text-indigo-200 px-1 rounded shrink-0">
                                            {res.confirmationCode}
                                        </span>
                                    )}
                                </div>

                                {isFlight && (
                                    <div className="text-[11px] text-slate-300 mt-1 flex items-center gap-1.5">
                                        <span className="font-semibold text-indigo-300">
                                            {res.flightDetails?.from || t('dayBanner.originFallback')} ➔ {res.flightDetails?.to || t('dayBanner.destFallback')}
                                        </span>
                                        {(res.flightDetails?.departureTime || res.flightDetails?.arrivalTime) && (
                                            <span className="text-slate-400 text-[10px]">
                                                {res.flightDetails?.departureTime ? res.flightDetails.departureTime.slice(11, 16) : ''}
                                                {res.flightDetails?.arrivalTime ? ` ~ ${res.flightDetails.arrivalTime.slice(11, 16)}` : ''}
                                            </span>
                                        )}
                                    </div>
                                )}

                                {isHotel && (
                                    <div className="text-[11px] text-slate-400 mt-0.5 truncate">
                                        {res.accommodationDetails?.address || res.notes || t('dayBanner.confirmedFallback')}
                                    </div>
                                )}

                                {!isFlight && !isHotel && (
                                    <div className="text-[11px] text-slate-400 mt-0.5">
                                        {res.activityDetails?.location || res.notes || t('dayBanner.ticketFallback')}
                                    </div>
                                )}
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
