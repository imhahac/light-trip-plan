import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useGoogleSync } from '../useGoogleSync';

const { mockLoadFromDrive, mockSyncToDrive, mockRestoreAll, mockToast } = vi.hoisted(() => ({
    mockLoadFromDrive: vi.fn(),
    mockSyncToDrive: vi.fn(),
    mockRestoreAll: vi.fn(async () => {}),
    mockToast: Object.assign(vi.fn(), {
        success: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
        loading: vi.fn(() => 'toast_1'),
        dismiss: vi.fn(),
    }),
}));

vi.mock('sonner', () => ({ toast: mockToast }));

vi.mock('../../utils/googleSync', () => ({
    syncToDrive: (...args) => mockSyncToDrive(...args),
    loadFromDrive: (...args) => mockLoadFromDrive(...args),
    syncToCalendar: vi.fn(),
    syncTodosToGoogleTasks: vi.fn(),
    loadGoogleSyncHistory: () => [],
    appendGoogleSyncHistory: vi.fn((entry) => [entry]),
}));

vi.mock('../../services/db', () => ({
    tripRepo: { getAll: vi.fn(async () => []) },
    todoRepo: { getAll: vi.fn(async () => []) },
    restoreAllIndexedDBData: (...args) => mockRestoreAll(...args),
}));

describe('useGoogleSync', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('does not overwrite IndexedDB or state until user confirms Drive restore', async () => {
        mockLoadFromDrive.mockResolvedValueOnce({
            success: true,
            tickets: [{ id: 't1' }],
            tripLabels: { t1: 'Tokyo' },
            hotels: [{ id: 'h1' }],
            activities: [],
            tripBudgets: { t1: 80000 },
            tripOverrides: {},
            trekData: { trips: [{ id: 'trip_1' }] },
            foundFilesLog: 'reverse-tickets.json',
        });

        const setTickets = vi.fn();
        const setTripLabels = vi.fn();
        const setHotels = vi.fn();
        const setActivities = vi.fn();
        const setTripBudgets = vi.fn();
        const setTripOverrides = vi.fn();

        const { result } = renderHook(() => useGoogleSync({
            accessToken: 'tok_valid',
            accessTokenState: 'tok_valid',
            trySilentRefresh: vi.fn(async () => false),
            logout: vi.fn(),
            tickets: [],
            tripLabels: {},
            setTickets,
            setTripLabels,
            tripBudgets: {},
            setTripBudgets,
            setHotels,
            setActivities,
            setTripOverrides,
        }));

        await act(async () => {
            await result.current.handleLoadFromDrive();
        });

        // Must NOT overwrite before confirmation click
        expect(setTickets).not.toHaveBeenCalled();
        expect(mockRestoreAll).not.toHaveBeenCalled();
        expect(mockToast).toHaveBeenCalledTimes(1);

        const confirmAction = mockToast.mock.calls[0][1]?.action;
        expect(confirmAction?.label).toBe('確認覆寫');

        await act(async () => {
            await confirmAction.onClick();
        });

        expect(setTickets).toHaveBeenCalledWith([{ id: 't1' }]);
        expect(setTripLabels).toHaveBeenCalledWith({ t1: 'Tokyo' });
        expect(mockRestoreAll).toHaveBeenCalledWith({ trips: [{ id: 'trip_1' }] });
    });

    it('guards against concurrent sync calls via syncInFlightRef', async () => {
        let resolveFirst;
        mockSyncToDrive.mockImplementationOnce(
            () => new Promise((r) => { resolveFirst = r; })
        );

        const { result } = renderHook(() => useGoogleSync({
            accessToken: 'tok_valid',
            accessTokenState: 'tok_valid',
            trySilentRefresh: vi.fn(async () => false),
            logout: vi.fn(),
            tickets: [],
            tripLabels: {},
            setTickets: vi.fn(),
            setTripLabels: vi.fn(),
            tripBudgets: {},
            setTripBudgets: vi.fn(),
        }));

        let firstPromise;
        await act(async () => {
            firstPromise = result.current.handleSyncToDrive();
            await result.current.handleSyncToDrive();
        });

        expect(mockSyncToDrive).toHaveBeenCalledTimes(1);
        expect(mockToast.info).toHaveBeenCalled();

        await act(async () => {
            resolveFirst({ success: true, fileId: 'f1' });
            await firstPromise;
        });
    });
});
