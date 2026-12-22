/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import TripRecapView from '../TripRecapView';

vi.mock('../../../constants/config', () => ({
    CONFIG: { flightProxyUrl: 'https://trip-api.example.com' },
}));

describe('TripRecapView (?recap= public route)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('renders revoked/expired state cleanly when API returns HTTP 410', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({
            ok: false,
            status: 410,
            json: async () => ({ error: '此回顧連結已由擁有者撤銷' }),
        }));

        render(<TripRecapView token="tok_revoked_123" onExit={vi.fn()} />);

        await waitFor(() => {
            expect(screen.getByText(/撤銷|無法載入|revoked/i)).toBeTruthy();
        });
    });

    it('renders public recap title and itinerary stops when API returns 200', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({
            ok: true,
            status: 200,
            json: async () => ({
                recap: {
                    title: '2026 東京聖誕回憶錄',
                    startDate: '2026-12-23',
                    endDate: '2026-12-28',
                    places: [{ id: 'p1', name: '淺草寺雷門', dayIndex: 0, time: '14:00' }],
                    journals: [{ id: 'j1', title: '平安夜六本木點燈', date: '2026-12-24', bodyMarkdown: '超美！', photos: [] }],
                },
            }),
        }));

        render(<TripRecapView token="tok_valid_123" onExit={vi.fn()} />);

        await waitFor(() => {
            expect(screen.getByText('2026 東京聖誕回憶錄')).toBeTruthy();
            expect(screen.getByText(/淺草寺雷門|平安夜六本木點燈/)).toBeTruthy();
        });
    });
});
