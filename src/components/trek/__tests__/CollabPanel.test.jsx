/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import CollabPanel from '../CollabPanel';

const mockItems = [];
vi.mock('../../../services/db', () => ({
    collabItemRepo: {
        getByTrip: vi.fn(async (tripId) => mockItems.filter((i) => i.tripId === tripId)),
        save: vi.fn(async (item) => {
            const idx = mockItems.findIndex((i) => i.id === item.id);
            if (idx >= 0) mockItems[idx] = item;
            else mockItems.push(item);
            return item;
        }),
        delete: vi.fn(async (id) => {
            const idx = mockItems.findIndex((i) => i.id === id);
            if (idx >= 0) mockItems.splice(idx, 1);
        }),
    },
}));

vi.mock('../../../contexts/TrekContext', () => ({
    useTrek: () => ({ dataVersion: 0 }),
}));

vi.mock('sonner', () => ({
    toast: { success: vi.fn(), error: vi.fn() },
}));

describe('CollabPanel', () => {
    beforeEach(() => {
        mockItems.length = 0;
        localStorage.clear();
    });

    it('adds a collab note and isolates remote sync activity feed per tripId', async () => {
        render(<CollabPanel tripId="trip_alpha" />);

        const input = screen.getByPlaceholderText(/標題|輸入|Title/i);
        fireEvent.change(input, { target: { value: '備用集合點' } });
        fireEvent.click(screen.getByRole('button', { name: /新增|Add/i }));

        await waitFor(() => {
            expect(screen.getByText('備用集合點')).toBeTruthy();
        });

        // Cross-trip sync event must NOT pollute trip_alpha's activity feed
        await act(async () => {
            window.dispatchEvent(new CustomEvent('treklite:remote-sync-applied', {
                detail: { tripId: 'trip_other', actor: 'Stranger', count: 3 },
            }));
            window.dispatchEvent(new CustomEvent('treklite:remote-sync-applied', {
                detail: { tripId: 'trip_alpha', actor: 'Alice', count: 2 },
            }));
        });

        const feedKey = JSON.parse(localStorage.getItem('ltp-collab-activity-feed') || '{}');
        expect(feedKey.trip_alpha.some((e) => e.actor === 'Alice')).toBe(true);
        expect(feedKey.trip_alpha.some((e) => e.actor === 'Stranger')).toBe(false);
    });
});
