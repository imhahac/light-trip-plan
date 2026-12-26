import React, { createContext, useContext, useMemo } from 'react';
import { useGoogleAuth } from '../hooks/useGoogleAuth';
import { useGoogleSync } from '../hooks/useGoogleSync';
import { useActivityDataContext, useHotelDataContext, useTicketDataContext, useOverrideDataContext } from './DataContext';

export const SyncContext = createContext();

export function SyncProvider({ children }) {
    const { accessToken, accessTokenState, getLatestAccessToken, login, logout, isTokenExpired, trySilentRefresh } = useGoogleAuth();
    
    // 從 DataContext 取得同步所需之狀態與 setters
    const { tickets, tripLabels, setTickets, setTripLabels, tripBudgets, setTripBudgets, segments } = useTicketDataContext();
    const { hotels, rawHotels, setHotels, updateHotelCalendarIds } = useHotelDataContext();
    const { activities, setActivities, updateActivityCalendarId } = useActivityDataContext();
    const { tripOverrides, setOverrides: setTripOverrides } = useOverrideDataContext();

    const {
        isSyncing,
        syncHistory,
        handleSyncToDrive,
        handleLoadFromDrive,
        handleSyncToCalendar,
        handleSyncToTasks,
    } = useGoogleSync({
        accessToken, accessTokenState, getLatestAccessToken, trySilentRefresh, isTokenExpired, login, logout,
        tickets, tripLabels, setTickets, setTripLabels,
        tripBudgets, setTripBudgets,
        hotels, rawHotels,
        activities,
        segments,
        setHotels,
        setActivities,
        updateHotelCalendarIds,
        updateActivityCalendarId,
        tripOverrides,
        setTripOverrides,
    });

    const value = useMemo(() => ({
        accessToken, accessTokenState, login, logout, isTokenExpired, trySilentRefresh,
        isSyncing, syncHistory, handleSyncToDrive, handleLoadFromDrive, handleSyncToCalendar, handleSyncToTasks
    }), [
        accessToken, accessTokenState, login, logout, isTokenExpired, trySilentRefresh,
        isSyncing, syncHistory, handleSyncToDrive, handleLoadFromDrive, handleSyncToCalendar, handleSyncToTasks,
    ]);

    return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

export function useSyncContext() {
    return useContext(SyncContext);
}
