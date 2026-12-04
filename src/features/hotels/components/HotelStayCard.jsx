/**
 * HotelStayCard.jsx ── Timeline 內的住宿卡片（緊湊樣式）
 *
 * 在 TripTimeline 的每個趟次卡片內，顯示符合日期範圍的飯店住宿。
 *
 * Props:
 *   hotel     {Object}   - 來自 useHotels 的已裝飾飯店物件
 *   onClick   {Function} - 可選，點擊定位地圖
 *   className {string}   - 可選，額外樣式
 */
import React from 'react';
import { Building2, CalendarDays, Hash, MapPin } from 'lucide-react';

export default function HotelStayCard({ hotel, onClick, className = '' }) {
    const {
        name,
        address,
        checkIn,
        checkOut,
        totalNights,
        currency,
        priceTotal,
        priceTWD,
        costPerNight,
        confirmationNo,
    } = hotel;

    const isInteractive = typeof onClick === 'function';

    const handleKeyDown = (e) => {
        if (isInteractive && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            onClick(e);
        }
    };

    return (
        <div
            role={isInteractive ? 'button' : undefined}
            tabIndex={isInteractive ? 0 : undefined}
            onClick={onClick}
            onKeyDown={handleKeyDown}
            className={`flex items-start gap-3 pl-3 pr-4 py-3 bg-teal-50/80 dark:bg-teal-950/40 rounded-xl border border-teal-200 dark:border-teal-800/70 shadow-sm w-full min-w-0 overflow-hidden transition-colors ${
                isInteractive
                    ? 'cursor-pointer hover:bg-teal-100/70 dark:hover:bg-teal-900/50 focus:outline-none focus:ring-2 focus:ring-teal-500/60'
                    : ''
            } ${className}`}
        >
            {/* 圖示 */}
            <div className="w-9 h-9 rounded-full bg-teal-100 dark:bg-teal-900/70 border border-teal-300 dark:border-teal-700 flex items-center justify-center shrink-0 mt-0.5">
                <Building2 className="w-4 h-4 text-teal-600 dark:text-teal-300" />
            </div>

            {/* 內容 */}
            <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-bold text-teal-900 dark:text-teal-100 break-words">
                        {name}
                    </span>
                    {totalNights && (
                        <span className="text-[11px] font-bold bg-teal-200/70 dark:bg-teal-800/80 text-teal-800 dark:text-teal-200 px-2 py-0.5 rounded-full">
                            {totalNights} 晚
                        </span>
                    )}
                </div>

                <div className="flex flex-wrap gap-x-4 gap-y-1 mt-1">
                    {/* 入住-退房 */}
                    <span className="flex items-center text-xs text-teal-700 dark:text-teal-300">
                        <CalendarDays className="w-3 h-3 mr-1 shrink-0" />
                        {checkIn} → {checkOut}
                    </span>
                    {/* 地址 */}
                    {address && (
                        <span className="flex items-center text-xs text-teal-600 dark:text-teal-300/90 truncate max-w-[220px]">
                            <MapPin className="w-3 h-3 mr-1 shrink-0" />
                            {address}
                        </span>
                    )}
                    {/* 確認碼 */}
                    {confirmationNo && (
                        <span className="flex items-center text-xs font-mono text-teal-600 dark:text-teal-300/90">
                            <Hash className="w-3 h-3 mr-1 shrink-0" />
                            {confirmationNo}
                        </span>
                    )}
                </div>
            </div>

            {/* 費用 */}
            {priceTWD > 0 && (
                <div className="text-right shrink-0">
                    <div className="text-sm font-extrabold text-teal-700 dark:text-teal-200">
                        NT$ {Math.round(priceTWD).toLocaleString()}
                    </div>
                    {currency !== 'TWD' && priceTotal > 0 && (
                        <div className="text-[10px] text-teal-600 dark:text-teal-300/80 font-medium">
                            {currency} {priceTotal.toLocaleString()}
                        </div>
                    )}
                    {costPerNight && (
                        <div className="text-[10px] text-teal-500 dark:text-teal-400">
                            {costPerNight.toLocaleString()}/晚
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
