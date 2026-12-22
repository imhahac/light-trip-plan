import React, { Suspense, useEffect, useState } from 'react';
import TripTimeline from './TripTimeline';
import TicketList from './TicketList';
import HotelList from '../features/hotels/components/HotelList';
import ActivityList from './ActivityList';
import TripCalendar from './TripCalendar';
import { lazyWithRetry } from '../utils/lazyWithRetry';
import { reservationRepo } from '../services/db';

const TripMap = lazyWithRetry(() => import('./TripMap'));

import {
    useActivityDataContext,
    useHotelDataContext,
    useOverrideDataContext,
    useTicketDataContext,
} from '../contexts/DataContext';
import { useFilterContext } from '../contexts/FilterContext';
import { useUIContext } from '../contexts/UIContext';

export default function TabContent() {
    const { 
        activeTab,
        searchTerm,
        setSearchTerm,
        filterStatus,
        setFilterStatus,
        handleSelectHotelForMap,
        handleSelectTripForMap,
        handleClearSelectedTripForMap,
        selectedHotelIdForMap,
        selectedTripIdForMap
    } = useUIContext();

    const {
        allItinerary = [],
        filteredItinerary,
        filteredTickets,
        filteredHotels,
        filteredActivities,
        itineraryForMap,
        hotelsForMap,
    } = useFilterContext();
    const { tripLabels, setTripLabels, handleDeleteTicket, handleEditTicket } = useTicketDataContext();
    const { handleEditHotel, handleDeleteHotel } = useHotelDataContext();
    const { handleEditActivity, handleDeleteActivity } = useActivityDataContext();
    const { tripOverrides, removeSegment, restoreSegment, moveSegmentToTrip, clearAllOverrides } = useOverrideDataContext();
    const [calendarReservations, setCalendarReservations] = useState([]);

    useEffect(() => {
        if (activeTab !== 'calendar') return;
        let cancelled = false;
        reservationRepo.getAll()
            .then((rows) => { if (!cancelled) setCalendarReservations(Array.isArray(rows) ? rows : []); })
            .catch(() => { if (!cancelled) setCalendarReservations([]); });
        return () => { cancelled = true; };
    }, [activeTab]);

    const hasActiveGlobalFilter = Boolean((filterStatus && filterStatus !== 'all') || (searchTerm && searchTerm.trim()));
    const filterLabelMap = {
        upcoming: '即將出發',
        warning: '僅異常警告',
    };

    if (activeTab === 'timeline') {
        return (
            <div className="space-y-3">
                {hasActiveGlobalFilter && (
                    <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
                        <span className="font-semibold">
                            🔍 目前套用篩選條件：
                            {filterStatus && filterStatus !== 'all' ? `「${filterLabelMap[filterStatus] || filterStatus}」` : ''}
                            {searchTerm?.trim() ? ` 關鍵字「${searchTerm.trim()}」` : ''}
                            （顯示 {filteredItinerary.length} / {allItinerary.length} 筆行程）
                        </span>
                        <button
                            type="button"
                            onClick={() => {
                                setFilterStatus?.('all');
                                setSearchTerm?.('');
                            }}
                            className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold transition shadow-xs"
                        >
                            清除篩選，顯示全部行程
                        </button>
                    </div>
                )}
                <TripTimeline
                    trips={filteredItinerary}
                    tripLabels={tripLabels}
                    onUpdateLabel={(id, val) => setTripLabels(p => ({ ...p, [id]: val }))}
                    overrideState={tripOverrides}
                    onRemoveSegment={removeSegment}
                    onRestoreSegment={restoreSegment}
                    onMoveSegmentToTrip={moveSegmentToTrip}
                    onClearAllOverrides={clearAllOverrides}
                    onSelectHotelForMap={handleSelectHotelForMap}
                    onSelectTripForMap={handleSelectTripForMap}
                />
            </div>
        );
    }

    if (activeTab === 'list') {
        return (
            <TicketList 
                tickets={filteredTickets} 
                onDelete={handleDeleteTicket} 
                onEdit={handleEditTicket} 
            />
        );
    }

    if (activeTab === 'hotels') {
        return (
            <HotelList
                hotels={filteredHotels}
                onEdit={handleEditHotel}
                onDelete={handleDeleteHotel}
            />
        );
    }

    if (activeTab === 'activities') {
        return (
            <ActivityList
                activities={filteredActivities}
                onEdit={handleEditActivity}
                onDelete={handleDeleteActivity}
            />
        );
    }

    if (activeTab === 'calendar') {
        const calendarTrips = selectedTripIdForMap
            ? allItinerary.filter((t) => t.id === selectedTripIdForMap)
            : allItinerary;
        return <TripCalendar trips={calendarTrips} tripLabels={tripLabels} extraReservations={calendarReservations} />;
    }

    if (activeTab === 'map') {
        return (
            <Suspense fallback={<div className="p-8 text-center text-sm text-slate-500">載入航線地圖中...</div>}>
                <TripMap
                    itinerary={itineraryForMap}
                    hotels={hotelsForMap}
                    onClearSelectedTrip={handleClearSelectedTripForMap}
                    selectedHotelId={selectedHotelIdForMap}
                    selectedTripId={selectedTripIdForMap}
                />
            </Suspense>
        );
    }

    return null;
}
