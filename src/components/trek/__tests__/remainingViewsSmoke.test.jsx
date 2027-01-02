import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from '../../../i18n';
import { ThemeProvider } from '../../../contexts/ThemeContext';

const {
    sampleTrip,
    sampleTrips,
    sampleDayPlans,
    sampleReservations,
    EMPTY_ARR,
    EMPTY_OBJ,
    NOOP,
    NOOP_ASYNC,
    NOOP_ARR_ASYNC,
    NOOP_NULL_ASYNC,
} = vi.hoisted(() => {
    const trip = {
        id: 'trip_smoke_1',
        title: 'Tokyo Smoke Trip',
        destination: 'Tokyo',
        startDate: '2026-12-23',
        endDate: '2026-12-25',
        baseCurrency: 'TWD',
        budget: 50000,
        members: ['Alice', 'Bob'],
        syncChannel: 'tokyo-2026',
    };
    const emptyArr = [];
    const noop = () => {};
    return {
        sampleTrip: trip,
        sampleTrips: [trip],
        sampleDayPlans: [
            { id: 'dp_1', tripId: 'trip_smoke_1', dayIndex: 0, date: '2026-12-23', theme: 'Arrival', places: [] },
        ],
        sampleReservations: [
            {
                id: 'res_1',
                tripId: 'trip_smoke_1',
                type: 'flight',
                title: 'CI222 TSA-HND',
                confirmationCode: 'ABC123',
                cost: 12000,
                currency: 'TWD',
                date: '2026-12-23',
            },
        ],
        EMPTY_ARR: emptyArr,
        EMPTY_OBJ: {},
        NOOP: noop,
        NOOP_ASYNC: () => Promise.resolve(undefined),
        NOOP_ARR_ASYNC: () => Promise.resolve(emptyArr),
        NOOP_NULL_ASYNC: () => Promise.resolve(null),
    };
});

let mockIsSharedView = false;

vi.mock('../../../contexts/TrekContext', () => ({
    useTrek: () => ({
        trips: sampleTrips,
        activeTrip: sampleTrip,
        activeTab: 'timeline',
        setActiveTab: NOOP,
        primarySpace: 'trips',
        setPrimarySpace: NOOP,
        dayPlans: sampleDayPlans,
        reservations: sampleReservations,
        dataVersion: 1,
        isSharedView: mockIsSharedView,
        sharedTripData: null,
        isOnline: true,
        createTrip: NOOP,
        updateTrip: NOOP,
        selectTrip: NOOP,
        refreshTrips: NOOP_ASYNC,
        deleteTrip: NOOP,
    }),
}));

vi.mock('../../../contexts/UIContext', () => ({
    useUIContext: () => ({
        activeTab: 'timeline',
        setActiveTab: NOOP,
        workspaceTabs: EMPTY_OBJ,
        configWarnings: EMPTY_ARR,
        activeMemberFilter: 'all',
        setActiveMemberFilter: NOOP,
    }),
}));

vi.mock('../../../contexts/SyncContext', () => ({
    useSyncContext: () => ({
        accessToken: '',
        login: NOOP,
        logout: NOOP,
        isSyncing: false,
        syncHistory: EMPTY_ARR,
        handleSyncToDrive: NOOP,
        handleLoadFromDrive: NOOP,
        handleSyncToCalendar: NOOP,
        handleSyncToTasks: NOOP,
    }),
}));

vi.mock('../../../contexts/FilterContext', () => ({
    useFilterContext: () => ({
        safeTickets: EMPTY_ARR,
        safeHotels: EMPTY_ARR,
        safeActivities: EMPTY_ARR,
        filteredItinerary: EMPTY_ARR,
    }),
}));

vi.mock('../../../contexts/DataContext', () => ({
    useTicketDataContext: () => ({ tickets: EMPTY_ARR, tripBudgets: EMPTY_OBJ }),
    useHotelDataContext: () => ({ rawHotels: EMPTY_ARR, hotels: EMPTY_ARR }),
    useActivityDataContext: () => ({ activities: EMPTY_ARR }),
    useOverrideDataContext: () => ({ overrides: EMPTY_OBJ }),
}));

vi.mock('../../../services/db', async (importOriginal) => {
    const actual = await importOriginal();
    const emptyRepo = () => ({
        getAll: NOOP_ARR_ASYNC,
        getByTrip: NOOP_ARR_ASYNC,
        getByYear: NOOP_ARR_ASYNC,
        getById: NOOP_NULL_ASYNC,
        save: NOOP_ASYNC,
        put: NOOP_ASYNC,
        delete: NOOP_ASYNC,
    });
    return {
        ...actual,
        tripRepo: emptyRepo(),
        dayPlanRepo: emptyRepo(),
        placeItemRepo: emptyRepo(),
        dayNoteRepo: emptyRepo(),
        reservationRepo: emptyRepo(),
        expenseRepo: emptyRepo(),
        packingRepo: emptyRepo(),
        todoRepo: emptyRepo(),
        fileRepo: emptyRepo(),
        backupRepo: emptyRepo(),
        fileTrashRepo: emptyRepo(),
        syncOutboxRepo: emptyRepo(),
        collabItemRepo: emptyRepo(),
        savedTourRepo: emptyRepo(),
        shoppingRepo: emptyRepo(),
        journalRepo: emptyRepo(),
        vacayLeaveRepo: emptyRepo(),
        collectionRepo: emptyRepo(),
        atlasBucketRepo: emptyRepo(),
        settlementLogRepo: emptyRepo(),
        aiChatRepo: emptyRepo(),
        mediaCacheRepo: emptyRepo(),
        settingsRepo: {
            get: vi.fn().mockResolvedValue(null),
            set: vi.fn().mockResolvedValue(undefined),
        },
        ticketRepo: emptyRepo(),
        hotelRepo: emptyRepo(),
        exportAllIndexedDBData: vi.fn().mockResolvedValue({ stores: {} }),
    };
});

vi.mock('../../../services/auth/teamAuthService', () => ({
    resolveSyncAuthContext: () => ({ endpointUrl: '', apiToken: '', hasAuth: false, mode: 'none' }),
    resolveTeamApiBaseUrl: () => '',
    getStoredTeamJwt: () => '',
    getStoredTeamUser: () => null,
    fetchWithTeamAuthRetry: vi.fn(),
    listTripMembers: vi.fn().mockResolvedValue([]),
    upsertTripMember: vi.fn(),
    removeTripMember: vi.fn(),
    createTripInviteLink: vi.fn(),
}));

vi.mock('../../../services/api/globalSyncService', () => ({
    pushGlobalSpaces: vi.fn().mockResolvedValue({ ok: true }),
    pullGlobalSpaces: vi.fn().mockResolvedValue({ ok: true }),
    recordGlobalDeletion: vi.fn(),
}));

vi.mock('../../../services/sync/offlineModeService', async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...actual,
        isEffectivelyOffline: () => false,
        isManualOfflineMode: () => false,
        isManualOfflineEnabled: () => false,
        setManualOfflineEnabled: vi.fn(),
        subscribeOfflineMode: () => () => {},
    };
});

vi.mock('maplibre-gl', () => {
    function MockMap() {
        this.on = vi.fn();
        this.off = vi.fn();
        this.remove = vi.fn();
        this.addControl = vi.fn();
        this.setStyle = vi.fn();
        this.resize = vi.fn();
        this.fitBounds = vi.fn();
        this.flyTo = vi.fn();
        this.getSource = vi.fn(() => null);
        this.addSource = vi.fn();
        this.addLayer = vi.fn();
        this.getLayer = vi.fn(() => null);
        this.removeLayer = vi.fn();
        this.removeSource = vi.fn();
        this.loaded = () => true;
        this.isStyleLoaded = () => true;
        this.getCanvas = () => ({ style: {} });
    }
    function MockNavigationControl() {}
    function MockMarker() {
        this.setLngLat = vi.fn().mockReturnThis();
        this.setPopup = vi.fn().mockReturnThis();
        this.addTo = vi.fn().mockReturnThis();
        this.remove = vi.fn();
    }
    function MockPopup() {
        this.setHTML = vi.fn().mockReturnThis();
        this.setText = vi.fn().mockReturnThis();
    }
    function MockLngLatBounds() {
        this.extend = vi.fn().mockReturnThis();
        this.isEmpty = () => true;
    }
    const ml = {
        setWorkerUrl: vi.fn(),
        Map: MockMap,
        NavigationControl: MockNavigationControl,
        Marker: MockMarker,
        Popup: MockPopup,
        LngLatBounds: MockLngLatBounds,
    };
    return { default: ml, ...ml };
});

vi.mock('sonner', () => ({
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock('recharts', () => ({
    ResponsiveContainer: ({ children }) => <div data-testid="recharts-container">{children}</div>,
    AreaChart: () => <div data-testid="recharts-area" />,
    Area: () => null,
    XAxis: () => null,
    YAxis: () => null,
    Tooltip: () => null,
    CartesianGrid: () => null,
    PieChart: () => <div data-testid="recharts-pie" />,
    Pie: () => null,
    Cell: () => null,
    BarChart: () => <div data-testid="recharts-bar" />,
    Bar: () => null,
}));

import ElevationProfileChart from '../ElevationProfileChart';
import SettleUpModal from '../costs/SettleUpModal';
import TripBrochureModal from '../TripBrochureModal';
import OfflinePackCard from '../OfflinePackCard';
import TripMembersModal from '../TripMembersModal';
import VacayView from '../VacayView';
import AtlasView from '../AtlasView';
import CollectionsView from '../CollectionsView';
import JourneyView from '../JourneyView';
import TrekHeader from '../TrekHeader';
import CostManager from '../CostManager';
import PackingAndTodoManager from '../PackingAndTodoManager';
import AiAssistantDrawer from '../AiAssistantDrawer';
import ExportImportModal from '../ExportImportModal';
import ReservationManager from '../ReservationManager';

function wrap(ui) {
    return render(
        <I18nProvider>
            <ThemeProvider>{ui}</ThemeProvider>
        </I18nProvider>
    );
}

describe('Remaining views & polished modals smoke tests', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockIsSharedView = false;
    });

    it('ElevationProfileChart renders dark-mode-safe chart & close aria-label', () => {
        const onClear = vi.fn();
        wrap(
            <ElevationProfileChart
                plannedTrack={{
                    name: 'Mt. Takao',
                    totalDistanceKm: 4.2,
                    totalAscentM: 320,
                    totalDescentM: 320,
                    durationMin: 120,
                    minEleM: 200,
                    maxEleM: 599,
                    sampledPoints: [
                        { lat: 35.63, lng: 139.24, ele: 200, distKm: 0 },
                        { lat: 35.62, lng: 139.24, ele: 599, distKm: 4.2 },
                    ],
                }}
                onClearPlanned={onClear}
            />
        );
        expect(screen.getByText('4.2 km')).toBeTruthy();
        expect(screen.getByLabelText('關閉剖面圖')).toBeTruthy();
    });

    it('SettleUpModal hides mark-all-settled button when readOnly=true', () => {
        const common = {
            isOpen: true,
            dialogProps: { role: 'dialog', 'aria-modal': true },
            onClose: vi.fn(),
            settleReport: { hasUnresolvedImbalance: false, imbalance: 0 },
            settleTransactions: [{ from: 'Bob', to: 'Alice', amount: 1500 }],
            settlementLogs: [],
            baseCurrency: 'TWD',
            onSettleAll: vi.fn(),
        };
        const { unmount } = wrap(<SettleUpModal {...common} readOnly={false} />);
        expect(screen.getByRole('button', { name: /一鍵標記全部結清/ })).toBeTruthy();
        unmount();

        wrap(<SettleUpModal {...common} readOnly={true} />);
        expect(screen.queryByRole('button', { name: /一鍵標記全部結清/ })).toBeNull();
    });

    it('ReservationManager hides delete button in shared read-only view', async () => {
        mockIsSharedView = true;
        wrap(<ReservationManager unifiedReservations={sampleReservations} />);
        await waitFor(() => {
            expect(screen.getByText('CI222 TSA-HND')).toBeTruthy();
        });
        expect(screen.queryByLabelText('刪除預訂')).toBeNull();
        expect(screen.queryByLabelText('查看全域關聯提示')).toBeNull();
    });

    it.each([
        ['VacayView', () => <VacayView />],
        ['AtlasView', () => <AtlasView />],
        ['CollectionsView', () => <CollectionsView />],
        ['JourneyView', () => <JourneyView />],
        ['TrekHeader', () => <TrekHeader />],
        ['OfflinePackCard', () => <OfflinePackCard trip={sampleTrip} hotels={EMPTY_ARR} reservations={sampleReservations} />],
        ['TripMembersModal', () => <TripMembersModal isOpen={true} onClose={vi.fn()} trip={sampleTrip} onSaveMembers={vi.fn()} />],
        ['TripBrochureModal', () => <TripBrochureModal isOpen={true} onClose={vi.fn()} trip={sampleTrip} dayPlans={sampleDayPlans} reservations={sampleReservations} />],
        ['CostManager', () => <CostManager />],
        ['PackingAndTodoManager', () => <PackingAndTodoManager />],
        ['AiAssistantDrawer', () => <AiAssistantDrawer />],
        ['ExportImportModal', () => <ExportImportModal isOpen={true} onClose={vi.fn()} />],
    ])('renders %s without throwing', async (_name, renderEl) => {
        const { unmount, container } = wrap(renderEl());
        expect(container).toBeTruthy();
        await waitFor(() => {
            expect(document.body).toBeTruthy();
        });
        unmount();
    });
});
