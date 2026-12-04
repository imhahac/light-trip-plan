/**
 * DayReservationsBanner.jsx
 * 當日交通、住宿與未整合活動頂部深色排程卡片（純 UI 呈現元件）
 */

import React from 'react';
import { Plane, Hotel, Ticket, Sparkles } from 'lucide-react';

export default function DayReservationsBanner({
    dayReservations = [],
    unmergedDayActivities = [],
    activeDayDate = '',
    onSyncDayActivities,
    onSyncAllTripActivities,
}) {
    if (!dayReservations || dayReservations.length === 0) return null;

    return (
        <div className="bg-slate-900 text-white rounded-xl p-3.5 shadow-sm space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                    <Plane className="w-3.5 h-3.5 text-indigo-400" />
                    <span>當日交通與住宿排程 ({dayReservations.length})</span>
                </span>
                {unmergedDayActivities.length > 0 ? (
                    <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                            type="button"
                            onClick={onSyncDayActivities}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-[11px] font-bold shadow-xs transition cursor-pointer"
                            title="將當日這些活動正式匯入下方互動時間軸，即可使用停留重算、Plan B、營業預警與路線繪製"
                        >
                            <Sparkles className="w-3 h-3 text-amber-200" />
                            <span>同步本日 ({unmergedDayActivities.length}) 至時間軸</span>
                        </button>
                        <button
                            type="button"
                            onClick={onSyncAllTripActivities}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-700 hover:bg-slate-600 text-slate-100 text-[11px] font-bold border border-slate-600 transition cursor-pointer"
                            title="一次將整趟旅程所有天數的未整合活動全部同步至對應日期時間軸"
                        >
                            <span>整趟全部同步</span>
                        </button>
                    </div>
                ) : (
                    <span className="text-[10px] text-emerald-300 font-medium">✅ 已整合至時間表</span>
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
                                            {isCheckInDay ? '辦理入住' : isCheckOutDay ? '辦理退房' : '住宿中'}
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
                                            {res.flightDetails?.from || '出發站'} ➔ {res.flightDetails?.to || '抵達站'}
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
                                        {res.accommodationDetails?.address || res.notes || '已確認預約'}
                                    </div>
                                )}

                                {!isFlight && !isHotel && (
                                    <div className="text-[11px] text-slate-400 mt-0.5">
                                        {res.activityDetails?.location || res.notes || '票券憑證'}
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
