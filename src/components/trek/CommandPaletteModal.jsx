/**
 * CommandPaletteModal.jsx
 * Commercial keyboard-first Command Palette (⌘K / Ctrl+K)
 * Quick-jump across active trip days, places, trips, workspaces, theme & actions.
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
    Search, CalendarDays, MapPin, Briefcase, Wallet, Backpack,
    Ticket, Globe, Bookmark, BookOpen, Moon, Sun, Sparkles,
    Plus, HelpCircle, Share2, X, CornerDownLeft,
} from 'lucide-react';
import { useTrek } from '../../contexts/TrekContext';
import { useUIContext } from '../../contexts/UIContext';
import { useTheme } from '../../contexts/ThemeContext';
import { useI18n } from '../../i18n';
import { placeItemRepo } from '../../services/db';
import { useAccessibleDialog } from '../common/AccessibleModal';
import { STORAGE_KEYS } from '../../constants/storageKeys';

export default function CommandPaletteModal() {
    const { t } = useI18n();
    const { trips = [], activeTrip, selectTrip, isSharedView } = useTrek();
    const { setActiveTab } = useUIContext();
    const { resolvedTheme, updatePrefs } = useTheme();

    const [isOpen, setIsOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [activeIndex, setActiveIndex] = useState(0);
    const [places, setPlaces] = useState([]);
    const inputRef = useRef(null);

    const { dialogProps } = useAccessibleDialog({
        isOpen,
        onClose: () => setIsOpen(false),
    });

    useEffect(() => {
        const onOpen = () => {
            setQuery('');
            setActiveIndex(0);
            setIsOpen(true);
        };
        window.addEventListener('treklite:open-command-palette', onOpen);
        return () => window.removeEventListener('treklite:open-command-palette', onOpen);
    }, []);

    useEffect(() => {
        if (!isOpen) return undefined;
        const timer = setTimeout(() => inputRef.current?.focus(), 20);
        if (activeTrip?.id) {
            placeItemRepo.getByTrip(activeTrip.id)
                .then((rows) => setPlaces(Array.isArray(rows) ? rows : []))
                .catch(() => setPlaces([]));
        } else {
            setPlaces([]);
        }
        return () => clearTimeout(timer);
    }, [isOpen, activeTrip?.id]);

    const allItems = useMemo(() => {
        const list = [];

        // 1. Quick Actions
        list.push({
            id: 'act-theme',
            group: t('command.groupActions'),
            label: resolvedTheme === 'dark' ? t('command.switchLight') : t('command.switchDark'),
            icon: resolvedTheme === 'dark' ? Sun : Moon,
            keywords: 'theme dark light mode 主題 深色 淺色',
            run: () => updatePrefs({ mode: resolvedTheme === 'dark' ? 'light' : 'dark' }),
        });
        if (!isSharedView) {
            list.push({
                id: 'act-ai',
                group: t('command.groupActions'),
                label: t('command.openAi'),
                icon: Sparkles,
                keywords: 'ai assistant 助手 規劃',
                shortcut: '⌘J',
                run: () => window.dispatchEvent(new CustomEvent('treklite:open-ai-assistant')),
            });
            list.push({
                id: 'act-new-trip',
                group: t('command.groupActions'),
                label: t('command.createTrip'),
                icon: Plus,
                keywords: 'new create trip 新增旅程',
                run: () => window.dispatchEvent(new CustomEvent('treklite:open-create-trip')),
            });
        }
        list.push({
            id: 'act-export',
            group: t('command.groupActions'),
            label: t('command.openExport'),
            icon: Share2,
            keywords: 'export import pdf backup 匯入 匯出 手冊 備份',
            run: () => window.dispatchEvent(new CustomEvent('treklite:open-export-import')),
        });
        list.push({
            id: 'act-help',
            group: t('command.groupActions'),
            label: t('command.openHelp'),
            icon: HelpCircle,
            keywords: 'help shortcuts guide 說明 快捷鍵',
            shortcut: '?',
            run: () => window.dispatchEvent(new CustomEvent('treklite:open-quick-help')),
        });

        // 2. Views / Workspaces
        const views = [
            { id: 'planner', label: t('tab.planner'), icon: CalendarDays, kw: 'planner daily schedule 行程 排程' },
            { id: 'reservations', label: t('tab.reservations'), icon: Ticket, kw: 'reservations bookings 預訂 票券' },
            { id: 'costs', label: t('tab.costs'), icon: Wallet, kw: 'costs finance budget expense 財務 記帳 費用 預算' },
            { id: 'packing', label: t('tab.packing'), icon: Backpack, kw: 'packing todo luggage 行李 待辦 整備' },
            ...(isSharedView ? [] : [
                { id: 'vacay', label: t('nav.vacay'), icon: Briefcase, kw: 'vacay leave holiday 特休 連假' },
                { id: 'atlas', label: t('nav.atlas'), icon: Globe, kw: 'atlas world map 足跡 世界地圖' },
                { id: 'collections', label: t('nav.collections'), icon: Bookmark, kw: 'collections saved 口袋庫 收藏' },
                { id: 'journal', label: t('nav.journey'), icon: BookOpen, kw: 'journal diary blog 日誌' },
            ]),
        ];
        views.forEach((v) => {
            list.push({
                id: `nav-${v.id}`,
                group: t('command.groupViews'),
                label: v.label,
                icon: v.icon,
                keywords: v.kw,
                run: () => setActiveTab(v.id),
            });
        });

        // 3. Trips
        (trips || []).forEach((tr) => {
            if (!tr?.id) return;
            list.push({
                id: `trip-${tr.id}`,
                group: t('command.groupTrips'),
                label: tr.title || tr.id,
                subtitle: tr.startDate ? `${tr.startDate} → ${tr.endDate || ''}` : '',
                icon: CalendarDays,
                keywords: `${tr.title || ''} ${tr.startDate || ''}`,
                run: () => {
                    selectTrip(tr.id);
                    setActiveTab('planner');
                },
            });
        });

        // 4. Active Trip Places
        (places || []).slice(0, 60).forEach((pl) => {
            if (!pl?.name) return;
            const dIdx = Number.isInteger(pl.dayIndex) ? pl.dayIndex : 0;
            list.push({
                id: `place-${pl.id}`,
                group: t('command.groupPlaces'),
                label: pl.name,
                subtitle: `Day ${dIdx + 1}${pl.time ? ` · ${pl.time}` : ''}`,
                icon: MapPin,
                keywords: `${pl.name} ${pl.address || ''} day ${dIdx + 1}`,
                run: () => {
                    if (activeTrip?.id) {
                        try {
                            const raw = window.localStorage.getItem(STORAGE_KEYS.PLANNER_SELECTED_DAY_BY_TRIP);
                            const map = raw ? JSON.parse(raw) : {};
                            map[activeTrip.id] = dIdx;
                            window.localStorage.setItem(STORAGE_KEYS.PLANNER_SELECTED_DAY_BY_TRIP, JSON.stringify(map));
                        } catch { /* ignore */ }
                    }
                    setActiveTab('planner');
                },
            });
        });

        return list;
    }, [t, resolvedTheme, updatePrefs, isSharedView, setActiveTab, trips, selectTrip, places, activeTrip?.id]);

    const filtered = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q) return allItems.slice(0, 18);
        return allItems.filter(
            (item) =>
                item.label.toLowerCase().includes(q) ||
                (item.subtitle || '').toLowerCase().includes(q) ||
                (item.keywords || '').toLowerCase().includes(q) ||
                (item.group || '').toLowerCase().includes(q)
        ).slice(0, 20);
    }, [allItems, query]);

    useEffect(() => {
        setActiveIndex(0);
    }, [query]);

    const handleSelect = (item) => {
        setIsOpen(false);
        item.run?.();
    };

    const handleKeyDown = (e) => {
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActiveIndex((prev) => (filtered.length ? (prev + 1) % filtered.length : 0));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActiveIndex((prev) => (filtered.length ? (prev - 1 + filtered.length) % filtered.length : 0));
        } else if (e.key === 'Enter' && filtered[activeIndex]) {
            e.preventDefault();
            handleSelect(filtered[activeIndex]);
        }
    };

    if (!isOpen || typeof document === 'undefined' || !document.body) return null;

    return createPortal(
        <div
            className="fixed inset-0 z-[100] bg-black/55 backdrop-blur-xs flex items-start justify-center pt-[12vh] p-3 sm:p-4 animate-in fade-in"
            onClick={() => setIsOpen(false)}
        >
            <div
                {...dialogProps}
                aria-label={t('command.title')}
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden animate-in zoom-in-95"
            >
                <div className="flex items-center gap-2.5 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
                    <Search className="w-4 h-4 text-slate-400 shrink-0" />
                    <input
                        ref={inputRef}
                        type="text"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        onKeyDown={handleKeyDown}
                        placeholder={t('command.placeholder')}
                        className="flex-1 bg-transparent border-0 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-0"
                    />
                    <button
                        type="button"
                        onClick={() => setIsOpen(false)}
                        aria-label={t('common.close', 'Close')}
                        className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                    >
                        <X className="w-4 h-4" />
                    </button>
                </div>

                <div className="max-h-[55vh] overflow-y-auto p-2 space-y-0.5">
                    {filtered.length === 0 ? (
                        <div className="py-10 text-center text-xs text-slate-400">
                            {t('command.empty')}
                        </div>
                    ) : (
                        filtered.map((item, idx) => {
                            const Icon = item.icon;
                            const isSelected = idx === activeIndex;
                            const showGroup = idx === 0 || filtered[idx - 1].group !== item.group;
                            return (
                                <React.Fragment key={item.id}>
                                    {showGroup && (
                                        <div className="px-2.5 pt-2.5 pb-1 text-[10px] font-extrabold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                                            {item.group}
                                        </div>
                                    )}
                                    <button
                                        type="button"
                                        onMouseEnter={() => setActiveIndex(idx)}
                                        onClick={() => handleSelect(item)}
                                        className={`w-full px-3 py-2 rounded-xl text-left flex items-center justify-between gap-2 transition ${
                                            isSelected
                                                ? 'bg-indigo-600 text-white shadow-xs'
                                                : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                                        }`}
                                    >
                                        <div className="flex items-center gap-2.5 min-w-0">
                                            <Icon className={`w-4 h-4 shrink-0 ${isSelected ? 'text-white' : 'text-slate-400'}`} />
                                            <div className="min-w-0">
                                                <div className="text-xs font-bold truncate">{item.label}</div>
                                                {item.subtitle && (
                                                    <div className={`text-[10px] truncate tabular-nums ${isSelected ? 'text-indigo-100' : 'text-slate-400'}`}>
                                                        {item.subtitle}
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                        {item.shortcut ? (
                                            <kbd className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold shrink-0 ${
                                                isSelected ? 'bg-white/20 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                                            }`}>
                                                {item.shortcut}
                                            </kbd>
                                        ) : isSelected ? (
                                            <CornerDownLeft className="w-3.5 h-3.5 text-indigo-100 shrink-0" />
                                        ) : null}
                                    </button>
                                </React.Fragment>
                            );
                        })
                    )}
                </div>

                <div className="px-4 py-2 border-t border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/80 flex items-center justify-between text-[10px] text-slate-400 font-medium">
                    <span>{t('command.hintNavigate')}</span>
                    <span className="font-mono">⌘K / Ctrl+K</span>
                </div>
            </div>
        </div>,
        document.body
    );
}
