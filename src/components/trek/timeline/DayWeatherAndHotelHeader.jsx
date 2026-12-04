/**
 * DayWeatherAndHotelHeader.jsx
 * 當日頂部卡片：日期含星期、天氣預報徽章、點擊展開的穿搭建議＋一鍵加入行李面板，以及當晚住宿／換宿日提示條（純 UI 元件）
 */

import React from 'react';
import { MapPin, Shirt, ChevronUp, ChevronDown, Check, Plus, Copy } from 'lucide-react';
import { getOutfitAdvice, isPackingItemDuplicate } from '../../../services/weather/outfitAdvisorService';
import { copyToClipboard } from '../../../utils/clipboard';

export default function DayWeatherAndHotelHeader({
    activeDayInfo,
    activeDayMeta,
    placesCount = 0,
    routeStats = null,
    currentWeather = null,
    currentDayLocation = {},
    showOutfitAdvice = false,
    onToggleOutfitAdvice,
    onCloseOutfitAdvice,
    existingPackingItems = [],
    addingPackingName = null,
    onAddOutfitPackingItem,
    hotelSwitchInfo = null,
    onOpenTaxiCard,
    t,
}) {
    return (
        <div className="bg-white dark:bg-slate-900 rounded-xl p-4 border border-gray-200 dark:border-slate-700/80 shadow-sm space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h3 className="text-base font-black text-slate-800 dark:text-slate-100 flex items-center gap-2 flex-wrap">
                        <span>Day {activeDayInfo.dayIndex} 行程</span>
                        <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                            {activeDayInfo.date}
                        </span>
                        {activeDayMeta && (
                            <span className={`text-xs font-extrabold px-1.5 py-0.5 rounded-md ${
                                activeDayMeta.isSunday
                                    ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-300'
                                    : activeDayMeta.isSaturday
                                        ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-600 dark:text-sky-300'
                                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                            }`}>
                                {activeDayMeta.label}
                            </span>
                        )}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        共 {placesCount} 個行程停靠點
                        {routeStats && (
                            <span className="ml-2 font-bold text-indigo-600 dark:text-indigo-400">
                                · 全程約 {routeStats.distanceKm} km (約 {routeStats.durationMinutes} 分鐘)
                            </span>
                        )}
                    </p>
                </div>

                {/* 天氣預報 Badge (含 v0.5.0 點擊展開穿搭建議) */}
                {currentWeather ? (() => {
                    const cleanDesc = (currentWeather.condition || currentWeather.desc || '晴朗').replace(/\s*\(歷年氣候預估\)/, '');
                    return (
                        <button
                            type="button"
                            onClick={onToggleOutfitAdvice}
                            className="text-left flex items-center gap-3 bg-gradient-to-br from-sky-50/90 via-sky-50/50 to-blue-50/30 dark:from-sky-950/50 dark:via-slate-800/80 dark:to-slate-900 hover:border-sky-300 dark:hover:border-sky-600 border border-sky-100/90 dark:border-sky-800/60 px-3.5 py-2 rounded-2xl shadow-2xs transition cursor-pointer"
                            title={t('outfit.toggleHint', '點擊查看當日穿搭建議並加入行李清單')}
                        >
                            <span className="text-2xl shrink-0 select-none filter drop-shadow-xs">{currentWeather.icon}</span>
                            <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap leading-tight">
                                    <span className="text-xs font-black text-slate-800 dark:text-slate-100 tracking-tight">
                                        {cleanDesc}
                                    </span>
                                    {currentWeather.isHistoricalEstimate ? (
                                        <span className="text-[10px] font-semibold bg-amber-100/80 dark:bg-amber-900/50 text-amber-700 dark:text-amber-300 px-1.5 py-0.2 rounded border border-amber-200/50 dark:border-amber-700/50 shrink-0">
                                            歷年預估
                                        </span>
                                    ) : (
                                        <span className="text-[10px] font-semibold bg-emerald-100/80 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 px-1.5 py-0.2 rounded border border-emerald-200/50 dark:border-emerald-700/50 shrink-0">
                                            即時預報
                                        </span>
                                    )}
                                    {currentDayLocation.label && (
                                        <span className="text-[10px] font-bold bg-white dark:bg-slate-800 text-sky-700 dark:text-sky-300 px-1.5 py-0.2 rounded border border-sky-200/60 dark:border-sky-800 shadow-2xs flex items-center gap-0.5 shrink-0">
                                            <MapPin className="w-2.5 h-2.5 shrink-0 text-sky-500" />
                                            <span>{currentDayLocation.label}</span>
                                        </span>
                                    )}
                                    <span className="text-[10px] font-bold bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 px-1.5 py-0.2 rounded border border-indigo-200/70 dark:border-indigo-800 flex items-center gap-0.5 shrink-0">
                                        <Shirt className="w-2.5 h-2.5" />
                                        <span>{t('outfit.btnLabel', '穿搭')}</span>
                                        {showOutfitAdvice ? <ChevronUp className="w-2.5 h-2.5" /> : <ChevronDown className="w-2.5 h-2.5" />}
                                    </span>
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 flex items-center gap-2 font-mono">
                                    <span className="font-semibold text-slate-700 dark:text-slate-200">
                                        {currentWeather.tempMin}°C ~ {currentWeather.tempMax}°C
                                    </span>
                                    <span className="text-slate-300 dark:text-slate-600">·</span>
                                    <span className={currentWeather.rainProb >= 40 ? 'text-blue-600 dark:text-blue-400 font-bold' : 'text-slate-500 dark:text-slate-400'}>
                                        💧 降雨 {currentWeather.rainProb}%
                                    </span>
                                </div>
                            </div>
                        </button>
                    );
                })() : (
                    <div className="text-xs text-slate-400 bg-slate-50 dark:bg-slate-800 px-3 py-2 rounded-xl border border-dashed border-slate-200 dark:border-slate-700">
                        載入天氣中...
                    </div>
                )}
            </div>

            {/* v0.5.0 功能 #8：Inline 天氣穿搭建議與一鍵加入行李清單面板 */}
            {showOutfitAdvice && currentWeather && (() => {
                const outfit = getOutfitAdvice(currentWeather);
                if (!outfit) return null;
                return (
                    <div className="rounded-xl p-3 bg-gradient-to-br from-indigo-50/70 via-sky-50/40 to-white dark:from-slate-800/90 dark:via-slate-800/70 dark:to-slate-900 border border-sky-200/80 dark:border-sky-800/60 space-y-2.5 animate-in fade-in duration-150">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-xs font-black text-slate-800 dark:text-slate-100">{outfit.badge}</span>
                                {outfit.isHistoricalEstimate && (
                                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100/90 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200 border border-amber-200/70 dark:border-amber-700/60">
                                        {t('outfit.historicalNotice', '歷年同期氣候參考（出發前 16 天自動切換即時預報）')}
                                    </span>
                                )}
                            </div>
                            <button
                                type="button"
                                onClick={onCloseOutfitAdvice}
                                className="text-[11px] font-bold text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 px-1.5 py-0.5 rounded"
                            >
                                {t('common.close', '關閉')}
                            </button>
                        </div>
                        <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">{outfit.summary}</p>
                        <div className="flex flex-wrap gap-1.5">
                            {outfit.layers.map((layer, i) => (
                                <span key={i} className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-white/90 dark:bg-slate-800 border border-sky-200/70 dark:border-slate-700 text-slate-700 dark:text-slate-200">
                                    {layer}
                                </span>
                            ))}
                        </div>
                        {outfit.suggestedPacking.length > 0 && (
                            <div className="pt-2 border-t border-sky-200/60 dark:border-slate-700/70 flex items-center gap-1.5 flex-wrap">
                                <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mr-1">
                                    🎒 {t('outfit.quickPacking', '一鍵加入行李：')}
                                </span>
                                {outfit.suggestedPacking.map((item) => {
                                    const alreadyInPacking = isPackingItemDuplicate(existingPackingItems, item.itemName);
                                    return (
                                        <button
                                            key={item.itemName}
                                            type="button"
                                            disabled={alreadyInPacking || addingPackingName === item.itemName}
                                            onClick={() => onAddOutfitPackingItem(item)}
                                            className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-bold transition ${
                                                alreadyInPacking
                                                    ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 cursor-default'
                                                    : 'bg-white dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-900/50 border-indigo-200/80 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 disabled:opacity-50'
                                            }`}
                                            title={alreadyInPacking ? '已在行李清單中' : item.notes}
                                        >
                                            {alreadyInPacking ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                                            <span>{item.itemName}{alreadyInPacking ? ' (已在行李)' : ''}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                );
            })()}

            {/* 當晚住宿 & 換宿日貼心提示條 */}
            {hotelSwitchInfo && (() => {
                const targetHotel = hotelSwitchInfo.type === 'switch' ? hotelSwitchInfo.checkinHotel : hotelSwitchInfo.hotel;
                const hotelAddr = targetHotel?.accommodationDetails?.address || targetHotel?.address || '';
                const hotelConf = targetHotel?.confirmationCode || targetHotel?.confirmationNo || '';
                return (
                    <div className={`rounded-xl px-3 py-2 border flex flex-wrap items-center justify-between gap-2 text-xs ${
                        hotelSwitchInfo.type === 'switch'
                            ? 'bg-amber-50/90 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200'
                            : hotelSwitchInfo.type === 'checkout'
                                ? 'bg-slate-50 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                                : 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200/80 dark:border-emerald-800/50 text-emerald-900 dark:text-emerald-200'
                    }`}>
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                            <span className="shrink-0 font-black">
                                {hotelSwitchInfo.type === 'switch'
                                    ? '🧳 今日換宿'
                                    : hotelSwitchInfo.type === 'checkout'
                                        ? '🧳 今日退房'
                                        : hotelSwitchInfo.type === 'checkin'
                                            ? '🏨 今日入住'
                                            : '🏨 今晚入住'}
                            </span>
                            <span className="truncate font-semibold">
                                {hotelSwitchInfo.type === 'switch'
                                    ? `退房 ${hotelSwitchInfo.checkoutHotel.title} ➔ 入住 ${hotelSwitchInfo.checkinHotel.title}`
                                    : targetHotel?.title}
                            </span>
                            {hotelConf && (
                                <button
                                    type="button"
                                    onClick={() => copyToClipboard(hotelConf, '訂房確認號')}
                                    className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-800 border border-current/20 font-mono text-[10px] font-bold hover:opacity-80 transition"
                                    title="一鍵複製訂房確認號"
                                >
                                    <span>#{hotelConf}</span>
                                    <Copy className="w-2.5 h-2.5" />
                                </button>
                            )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                            {hotelAddr && (
                                <button
                                    type="button"
                                    onClick={() => copyToClipboard(hotelAddr, '飯店地址')}
                                    className="px-2 py-0.5 rounded-lg bg-white/80 dark:bg-slate-800 hover:bg-white border border-current/15 text-[11px] font-bold flex items-center gap-1 transition"
                                    title="複製飯店地址"
                                >
                                    <Copy className="w-3 h-3" />
                                    <span className="hidden sm:inline">複製地址</span>
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => onOpenTaxiCard({
                                    title: targetHotel?.title,
                                    address: hotelAddr,
                                    confirmationNo: hotelConf,
                                    subtitle: hotelSwitchInfo.type === 'switch' ? '今日入住飯店' : undefined,
                                })}
                                className="px-2 py-0.5 rounded-lg bg-amber-400/90 hover:bg-amber-400 text-slate-950 text-[11px] font-black flex items-center gap-1 shadow-2xs transition"
                                title="開啟大字地址卡，方便直接出示給計程車司機或飯店櫃檯"
                            >
                                <span>🚕 大字卡</span>
                            </button>
                        </div>
                    </div>
                );
            })()}
        </div>
    );
}
