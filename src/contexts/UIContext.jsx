import React, { createContext, useContext, useState, useRef, useCallback, useMemo } from 'react';
import { validateConfig } from '../constants/config';
import { STORAGE_KEYS } from '../constants/storageKeys';
import { useLocalStorage } from '../hooks/useLocalStorage';

const UIContext = createContext();

const VALID_TABS = new Set([
    'planner',
    'timeline',
    'reservations',
    'calendar',
    'map',
    'journal',
    'vacay',
    'atlas',
    'collections',
    'costs',
    'analytics',
    'packing',
    'list',
    'hotels',
    'activities',
]);

const WORKSPACE_BY_TAB = {
    planner: 'planning',
    timeline: 'planning',
    reservations: 'planning',
    calendar: 'planning',
    map: 'planning',
    journal: 'journal',
    vacay: 'vacay',
    atlas: 'atlas',
    collections: 'collections',
    costs: 'finance',
    analytics: 'finance',
    packing: 'prep',
    list: 'tickets',
    hotels: 'tickets',
    activities: 'tickets',
};

export function UIProvider({ children }) {
    const [storedActiveTab, setStoredActiveTab] = useLocalStorage(STORAGE_KEYS.UI_ACTIVE_TAB, 'timeline');
    const [workspaceTabs, setWorkspaceTabs] = useLocalStorage(STORAGE_KEYS.UI_WORKSPACE_TABS, {});
    const [searchTerm, setSearchTerm] = useState('');
    const [filterStatus, setFilterStatus] = useLocalStorage(STORAGE_KEYS.UI_FILTER_STATUS, 'all');
    const [ticketScope, setTicketScope] = useLocalStorage(STORAGE_KEYS.UI_TICKET_SCOPE, 'trip'); // 'trip' | 'all'
    const [activeMemberFilter, setActiveMemberFilter] = useState('all'); // 'all' | memberName
    const [mobilePlannerPane, setMobilePlannerPane] = useState('planner'); // 'planner' | 'map'
    const [isCompanionMode, setIsCompanionMode] = useState(false); // 旅途進行中隨身模式（不持久化）
    const [configWarnings, setConfigWarnings] = useState([]);
    
    // Map selection states
    const [selectedHotelIdForMap, setSelectedHotelIdForMap] = useState(null);
    const [selectedTripIdForMap, setSelectedTripIdForMap] = useState(null);

    const fileInputRef = useRef(null);

    const activeTab = VALID_TABS.has(storedActiveTab) ? storedActiveTab : 'timeline';
    const activeTabRef = useRef(activeTab);
    activeTabRef.current = activeTab;

    const setActiveTab = useCallback((nextTabOrUpdater) => {
        const current = activeTabRef.current;
        const resolved = typeof nextTabOrUpdater === 'function' ? nextTabOrUpdater(current) : nextTabOrUpdater;
        const validNext = VALID_TABS.has(resolved) ? resolved : 'timeline';
        activeTabRef.current = validNext;
        setStoredActiveTab(validNext);
        const wsId = WORKSPACE_BY_TAB[validNext];
        if (wsId) {
            setWorkspaceTabs((prevWs) => ({
                ...(prevWs || {}),
                [wsId]: validNext,
            }));
        }
    }, [setStoredActiveTab, setWorkspaceTabs]);

    React.useEffect(() => {
        const warnings = validateConfig();
        setConfigWarnings(warnings);
    }, []);

    const handleSelectTripForMap = useCallback((tripId) => {
        setSelectedHotelIdForMap(null);
        setSelectedTripIdForMap(tripId);
        setActiveTab('map');
    }, [setActiveTab]);
    
    const handleSelectHotelForMap = useCallback((hotelId, tripId) => {
        setSelectedHotelIdForMap(hotelId);
        handleSelectTripForMap(tripId);
    }, [handleSelectTripForMap]);

    const handleClearSelectedTripForMap = useCallback(() => {
        setSelectedTripIdForMap(null);
    }, []);

    const value = useMemo(() => ({
        activeTab, setActiveTab,
        workspaceTabs, setWorkspaceTabs,
        searchTerm, setSearchTerm,
        filterStatus, setFilterStatus,
        ticketScope, setTicketScope,
        activeMemberFilter, setActiveMemberFilter,
        mobilePlannerPane, setMobilePlannerPane,
        isCompanionMode, setIsCompanionMode,
        configWarnings, setConfigWarnings,
        selectedHotelIdForMap, setSelectedHotelIdForMap,
        selectedTripIdForMap, setSelectedTripIdForMap,
        handleSelectTripForMap, handleSelectHotelForMap, handleClearSelectedTripForMap,
        fileInputRef
    }), [
        activeTab, setActiveTab,
        workspaceTabs, setWorkspaceTabs,
        searchTerm,
        filterStatus, setFilterStatus,
        ticketScope, setTicketScope,
        activeMemberFilter,
        mobilePlannerPane,
        isCompanionMode,
        configWarnings,
        selectedHotelIdForMap,
        selectedTripIdForMap,
        handleSelectTripForMap, handleSelectHotelForMap, handleClearSelectedTripForMap,
    ]);

    return <UIContext.Provider value={value}>{children}</UIContext.Provider>;
}

export function useUIContext() {
    return useContext(UIContext);
}
