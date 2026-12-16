/**
 * MobileBottomNav.jsx
 * T1-4：行動端單手底部導覽列 (< md 顯示，含 iOS safe-area 底部適配)
 * 5 格快切：⚡ 今日行程 / 🗺️ 地圖 / 🎟️ 票券 / 💰 記帳 / ☰ 更多（整備 / 口袋庫 / 協作）
 */

import React, { useState } from 'react';
import { CalendarDays, Map, Ticket, Wallet, Menu, Backpack, Bookmark, X } from 'lucide-react';
import { useUIContext } from '../../contexts/UIContext';
import { useTrek } from '../../contexts/TrekContext';
import { useI18n } from '../../i18n';

export default function MobileBottomNav() {
    const { activeTab, setActiveTab, mobilePlannerPane, setMobilePlannerPane } = useUIContext();
    const { isSharedView } = useTrek();
    const { t } = useI18n();
    const [moreOpen, setMoreOpen] = useState(false);

    const go = (tab) => {
        setActiveTab(tab);
        setMoreOpen(false);
    };

    const isPlannerWorkspaceTab = activeTab === 'planner' || activeTab === 'timeline' || activeTab === 'reservations';
    const isMobileMapActive = (isPlannerWorkspaceTab && mobilePlannerPane === 'map') || activeTab === 'map';

    const items = [
        {
            key: 'planner',
            label: t('mobileNav.planner'),
            icon: CalendarDays,
            isActive: (activeTab === 'planner' || activeTab === 'timeline') && !isMobileMapActive,
            onClick: () => {
                setMobilePlannerPane('planner');
                go('planner');
            },
        },
        {
            key: 'map',
            label: t('mobileNav.map'),
            icon: Map,
            isActive: isMobileMapActive,
            onClick: () => {
                setMobilePlannerPane('map');
                if (!isPlannerWorkspaceTab) {
                    setActiveTab('planner');
                }
                setMoreOpen(false);
            },
        },
        {
            key: 'reservations',
            label: t('mobileNav.bookings'),
            icon: Ticket,
            isActive: !isMobileMapActive && (activeTab === 'reservations' || activeTab === 'list' || activeTab === 'hotels' || activeTab === 'activities'),
            onClick: () => {
                setMobilePlannerPane('planner');
                go('reservations');
            },
        },
        {
            key: 'costs',
            label: t('mobileNav.costs'),
            icon: Wallet,
            isActive: activeTab === 'costs',
            onClick: () => go('costs'),
        },
    ];

    return (
        <>
            {moreOpen && (
                <div
                    className="md:hidden fixed inset-0 z-[70] bg-black/40 backdrop-blur-xs"
                    onClick={() => setMoreOpen(false)}
                >
                    <div
                        className="absolute bottom-16 left-3 right-3 bg-white rounded-2xl shadow-2xl border border-slate-200 p-3 space-y-2 animate-in slide-in-from-bottom-4 duration-150"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="flex items-center justify-between px-1 pb-1 border-b border-slate-100">
                            <span className="text-xs font-extrabold text-slate-700">{t('mobileNav.moreTitle')}</span>
                            <button type="button" onClick={() => setMoreOpen(false)} className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition">
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            <button
                                type="button"
                                onClick={() => go('packing')}
                                className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 hover:bg-indigo-50 text-xs font-bold text-slate-800"
                            >
                                <Backpack className="w-4 h-4 text-rose-500" />
                                <span>{t('mobileNav.packing')}</span>
                            </button>
                            {!isSharedView && (
                                <>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setMoreOpen(false);
                                            window.dispatchEvent(new CustomEvent('treklite:open-collections'));
                                        }}
                                        className="flex items-center gap-2 p-2.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-xs font-bold text-amber-900"
                                    >
                                        <Bookmark className="w-4 h-4 text-amber-500" />
                                        <span>{t('mobileNav.collections')}</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setMoreOpen(false);
                                            window.dispatchEvent(new CustomEvent('treklite:open-vacay'));
                                        }}
                                        className="flex items-center gap-2 p-2.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-xs font-bold text-emerald-900"
                                    >
                                        <span>{t('mobileNav.vacay')}</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => go('atlas')}
                                        className="flex items-center gap-2 p-2.5 rounded-xl bg-sky-50 hover:bg-sky-100 text-xs font-bold text-sky-900"
                                    >
                                        <span>{t('mobileNav.atlas')}</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => go('journal')}
                                        className="flex items-center gap-2 p-2.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-xs font-bold text-indigo-900"
                                    >
                                        <span>{t('mobileNav.journey')}</span>
                                    </button>
                                </>
                            )}
                            <button
                                type="button"
                                onClick={() => go('calendar')}
                                className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 hover:bg-indigo-50 text-xs font-bold text-slate-800"
                            >
                                <span>{t('mobileNav.calendar')}</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => go('timeline')}
                                className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 hover:bg-indigo-50 text-xs font-bold text-slate-800"
                            >
                                <span>{t('mobileNav.timeline')}</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => go('map')}
                                className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 hover:bg-indigo-50 text-xs font-bold text-slate-800"
                            >
                                <span>✈️ {t('mobileNav.flightMap')}</span>
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <nav
                aria-label="行動端底部導覽列"
                className="md:hidden fixed bottom-0 inset-x-0 z-[65] bg-white/95 backdrop-blur-md border-t border-slate-200 shadow-[0_-4px_16px_rgba(15,23,42,0.08)]"
                style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
            >
                <div className="grid grid-cols-5 h-14">
                    {items.map((it) => {
                        const Icon = it.icon;
                        return (
                            <button
                                key={it.key}
                                type="button"
                                onClick={it.onClick}
                                className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-bold transition ${
                                    it.isActive ? 'text-indigo-600' : 'text-slate-500 active:text-slate-800'
                                }`}
                            >
                                <Icon className={`w-5 h-5 ${it.isActive ? 'stroke-[2.4]' : 'stroke-[1.9]'}`} />
                                <span>{it.label}</span>
                            </button>
                        );
                    })}
                    <button
                        type="button"
                        onClick={() => setMoreOpen((v) => !v)}
                        className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-bold transition ${
                            moreOpen ? 'text-indigo-600' : 'text-slate-500 active:text-slate-800'
                        }`}
                    >
                        <Menu className="w-5 h-5" />
                        <span>{t('mobileNav.more')}</span>
                    </button>
                </div>
            </nav>
        </>
    );
}
