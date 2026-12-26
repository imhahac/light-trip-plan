/**
 * MobileBottomNav.jsx
 * T1-4：行動端單手底部導覽列 (< md 顯示，含 iOS safe-area 底部適配)
 * 5 格快切：⚡ 今日行程 / 🗺️ 地圖 / 🎟️ 票券 / 💰 記帳 / ☰ 更多（整備 / 口袋庫 / 協作）
 */

import React, { useState, Suspense } from 'react';
import { CalendarDays, Map, Ticket, Wallet, Menu, Backpack, Bookmark, X, ShieldAlert, Plus } from 'lucide-react';
import { useUIContext } from '../../contexts/UIContext';
import { useTrek } from '../../contexts/TrekContext';
import { useI18n } from '../../i18n';
import { useAccessibleDialog } from '../common/AccessibleModal';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
const OfflineEmergencyCardModal = lazyWithRetry(() => import('./companion/OfflineEmergencyCardModal'));

export default function MobileBottomNav() {
    const { activeTab, setActiveTab, mobilePlannerPane, setMobilePlannerPane, isCompanionMode } = useUIContext();
    const { activeTrip, isSharedView } = useTrek();
    const { t } = useI18n();
    const [moreOpen, setMoreOpen] = useState(false);
    const [sosOpen, setSosOpen] = useState(false);
    const { dialogProps: moreDialogProps } = useAccessibleDialog({
        isOpen: moreOpen,
        onClose: () => setMoreOpen(false),
    });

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
                        {...moreDialogProps}
                        aria-label={t('mobileNav.moreTitle')}
                        data-testid="mobile-more-drawer"
                        className="absolute bottom-[calc(4.25rem+env(safe-area-inset-bottom,0px))] left-3 right-3 bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-700 p-3 space-y-2 animate-in slide-in-from-bottom-4 duration-150"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="flex items-center justify-between px-1 pb-1 border-b border-slate-100 dark:border-slate-800">
                            <span className="text-xs font-extrabold text-slate-700 dark:text-slate-200">{t('mobileNav.moreTitle')}</span>
                            <button type="button" onClick={() => setMoreOpen(false)} aria-label={t('common.close')} className="touch-target inline-flex items-center justify-center p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition">
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            <button
                                type="button"
                                onClick={() => go('packing')}
                                className="min-h-[44px] flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-slate-700 text-xs font-bold text-slate-800 dark:text-slate-100"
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
                                        className="min-h-[44px] flex items-center gap-2 p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-xs font-bold text-amber-900 dark:text-amber-200"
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
                                        className="min-h-[44px] flex items-center gap-2 p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-xs font-bold text-emerald-900 dark:text-emerald-200"
                                    >
                                        <span>{t('mobileNav.vacay')}</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => go('atlas')}
                                        className="min-h-[44px] flex items-center gap-2 p-2.5 rounded-xl bg-sky-50 dark:bg-sky-950/40 hover:bg-sky-100 dark:hover:bg-sky-900/50 text-xs font-bold text-sky-900 dark:text-sky-200"
                                    >
                                        <span>{t('mobileNav.atlas')}</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => go('journal')}
                                        className="min-h-[44px] flex items-center gap-2 p-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 text-xs font-bold text-indigo-900 dark:text-indigo-200"
                                    >
                                        <span>{t('mobileNav.journey')}</span>
                                    </button>
                                </>
                            )}
                            <button
                                type="button"
                                onClick={() => go('calendar')}
                                className="min-h-[44px] flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-slate-700 text-xs font-bold text-slate-800 dark:text-slate-100"
                            >
                                <span>{t('mobileNav.calendar')}</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => go('timeline')}
                                className="min-h-[44px] flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-slate-700 text-xs font-bold text-slate-800 dark:text-slate-100"
                            >
                                <span>{t('mobileNav.timeline')}</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => go('map')}
                                className="min-h-[44px] flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-slate-700 text-xs font-bold text-slate-800 dark:text-slate-100"
                            >
                                <span>✈️ {t('mobileNav.flightMap')}</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    setMoreOpen(false);
                                    setSosOpen(true);
                                }}
                                className="col-span-2 min-h-[44px] flex items-center justify-center gap-2 p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs font-extrabold text-rose-700 dark:text-rose-200"
                            >
                                <ShieldAlert className="w-4 h-4" />
                                <span>{t('sos.quickBtn')}</span>
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {sosOpen && (
                <Suspense fallback={null}>
                    <OfflineEmergencyCardModal
                        isOpen={sosOpen}
                        onClose={() => setSosOpen(false)}
                        activeTrip={activeTrip}
                    />
                </Suspense>
            )}

            {/* 情境感知主動作 FAB（黃金拇指區 48px 高，AI 已移至頂部 Header 釋放此處） */}
            {!isSharedView && !isMobileMapActive && !moreOpen && (() => {
                let fabConfig = null;
                if (activeTab === 'planner' && !isCompanionMode) {
                    fabConfig = { tab: 'planner', label: t('timeline.addPlace', '加入景點') };
                } else if (activeTab === 'costs') {
                    fabConfig = { tab: 'costs', label: t('mobileNav.fabAddExpense', '記一筆支出') };
                } else if (activeTab === 'reservations') {
                    fabConfig = { tab: 'reservations', label: t('reservations.addManualBtn', '新增預訂') };
                } else if (activeTab === 'packing') {
                    fabConfig = { tab: 'packing', label: t('mobileNav.fabAddItem', '新增項目') };
                }
                if (!fabConfig) return null;
                return (
                    <button
                        type="button"
                        onClick={() => window.dispatchEvent(new CustomEvent('treklite:mobile-fab-add', { detail: { tab: fabConfig.tab } }))}
                        className="md:hidden fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] right-3.5 z-[60] h-12 px-4 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white shadow-lg shadow-indigo-600/35 flex items-center gap-1.5 text-xs font-extrabold active:scale-95 transition"
                    >
                        <Plus className="w-4 h-4 stroke-[2.6]" />
                        <span>{fabConfig.label}</span>
                    </button>
                );
            })()}

            <nav
                aria-label="行動端底部導覽列"
                className="md:hidden fixed bottom-0 inset-x-0 z-[65] bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 shadow-[0_-4px_16px_rgba(15,23,42,0.08)] pb-safe"
            >
                <div className="grid grid-cols-5 h-14">
                    {items.map((it) => {
                        const Icon = it.icon;
                        return (
                            <button
                                key={it.key}
                                type="button"
                                onClick={it.onClick}
                                aria-current={it.isActive ? 'page' : undefined}
                                className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-bold transition ${
                                    it.isActive ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-500 dark:text-slate-400 active:text-slate-800 dark:active:text-slate-200'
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
                        className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-bold transition ${
                            moreOpen ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-500 dark:text-slate-400 active:text-slate-800 dark:active:text-slate-200'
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
