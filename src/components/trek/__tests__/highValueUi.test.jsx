import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { I18nProvider } from '../../../i18n';
import LiveTripCompanionView from '../companion/LiveTripCompanionView';
import PlaceTicketDrawer from '../timeline/PlaceTicketDrawer';
import { TaxiCardModal } from '../TaxiCardModal';
import { STARTER_TEMPLATES } from '../../../services/trips/starterTemplatesService';

vi.mock('../../../services/db', () => ({
    expenseRepo: { save: vi.fn().mockResolvedValue(true) },
    placeItemRepo: { save: vi.fn().mockResolvedValue(true), saveBatch: vi.fn().mockResolvedValue(true) },
    fileRepo: { getByTrip: vi.fn().mockResolvedValue([]) },
}));

vi.mock('../../../services/costs/currencyService', () => ({
    freezeExchangeRate: vi.fn(async (amount, currency, baseCurrency) => ({
        originalAmount: Number(amount) || 0,
        currency,
        baseCurrency,
        rateToTripBase: 0.21,
        frozenRate: 0.21,
        rateSource: 'live',
        baseAmount: Math.round((Number(amount) || 0) * 0.21 * 100) / 100,
        frozenAt: Date.now(),
    })),
}));

vi.mock('../../../services/weather/weatherService', () => ({
    getDayWeather: vi.fn().mockResolvedValue({ icon: '🌧️', tempMin: 8, tempMax: 15, rainProb: 80 }),
}));

vi.mock('../../../services/offline/offlinePackService', async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...actual,
        readOfflineCachedMediaUrl: vi.fn().mockResolvedValue({
            url: 'blob:offline-qr-mock',
            mimeType: 'image/png',
            size: 1024,
        }),
    };
});

import { expenseRepo, placeItemRepo } from '../../../services/db';

const wrap = (ui) => render(<I18nProvider>{ui}</I18nProvider>);

describe('Real UI Tests for High-Value Features (Phase A & B)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        if (!URL.revokeObjectURL) {
            URL.revokeObjectURL = vi.fn();
        }
    });

    it('⭐1 LiveTripCompanionView renders NOW/NEXT stops, navigates stops, and saves 3-second quick expense', async () => {
        const places = [
            {
                id: 'p1',
                name: '淺草寺',
                time: '09:00',
                address: '東京都台東區淺草 2-3-1',
                lat: 35.71,
                lng: 139.79,
                openingHours: { open: '09:00', close: '17:00', closedDays: [4] }, // 2026-12-24 is Thursday (4)
            },
            { id: 'p2', name: '一蘭拉麵 淺草店', time: '12:00', address: '東京都台東區淺草 1-1-16', lat: 35.71, lng: 139.79 },
        ];
        wrap(
            <LiveTripCompanionView
                activeTrip={{ id: 't1', title: '2026 東京', startDate: '2026-12-23', endDate: '2026-12-28' }}
                dayDate="2026-12-24"
                dayIndex={1}
                places={places}
                isOngoing
                onExit={() => {}}
            />
        );

        expect(screen.getByText('今日隨身模式')).toBeTruthy();
        expect(screen.getByText('旅途進行中')).toBeTruthy();
        await waitFor(() => {
            expect(screen.getByText('降雨機率 80%')).toBeTruthy();
        });
        const closedBadge = screen.getByText(/公休/);
        expect(closedBadge.className).toContain('bg-rose-100');

        const amountInput = screen.getByPlaceholderText('金額');
        fireEvent.change(amountInput, { target: { value: '1200' } });
        fireEvent.click(screen.getByText('記一筆'));

        await waitFor(() => {
            expect(expenseRepo.save).toHaveBeenCalledTimes(1);
        });
        const savedArg = expenseRepo.save.mock.calls[0][0];
        expect(savedArg.amount).toBe(1200);
        expect(savedArg.currency).toBe('JPY');
        expect(savedArg.rateToTripBase).toBe(0.21);
        expect(savedArg.shares).toEqual({ '我': 252 });
        expect(['food', 'transport', 'shopping', 'ticket', 'lodging', 'other']).toContain(savedArg.category);

        // 驗證延誤順延按鈕 (+30m) 與 SOS 離線緊急小卡按鈕
        const delayBtn = screen.getByRole('button', { name: /\+30\s*分|\+30m/i });
        fireEvent.click(delayBtn);
        await waitFor(() => {
            expect(placeItemRepo.saveBatch).toHaveBeenCalledTimes(1);
        });
        const shifted = placeItemRepo.saveBatch.mock.calls[0][0];
        expect(shifted[0].time).toBe('09:30');

        fireEvent.click(screen.getByRole('button', { name: /SOS/i }));
        await waitFor(() => {
            expect(screen.getByText('離線緊急救援 ＆ 旅平險小卡')).toBeTruthy();
        });
    });

    it('⭐2 PlaceTicketDrawer displays linked confirmation code, offline cached QR image, and revokes blob URL on unmount', async () => {
        const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        const { unmount } = wrap(
            <PlaceTicketDrawer
                isOpen
                onClose={() => {}}
                place={{
                    id: 'p_sky',
                    tripId: 't1',
                    name: '東京晴空塔',
                    linkedReservationIds: ['res_1'],
                    linkedMediaIds: ['med_qr_1'],
                }}
                reservations={[
                    { id: 'res_1', title: '晴空塔展望台門票', confirmationCode: 'SKY-8899', type: 'activity' },
                ]}
                mediaFiles={[{ id: 'med_qr_1', fileName: 'skytree_qr.png', mimeType: 'image/png' }]}
            />
        );

        expect(screen.getByText('SKY-8899')).toBeTruthy();
        await waitFor(() => {
            expect(screen.getByAltText('skytree_qr.png')).toBeTruthy();
        });
        expect(screen.getByText('離線快取秒開')).toBeTruthy();

        unmount();
        expect(revokeSpy).toHaveBeenCalledWith('blob:offline-qr-mock');
        revokeSpy.mockRestore();
    });

    it('⭐6.2 TaxiCardModal switches to 旅遊指指通, supports English/romaji/favorites/Thai gender, and syncs destination & UI locale', () => {
        window.localStorage.clear();
        const { rerender } = wrap(
            <TaxiCardModal
                isOpen
                onClose={() => {}}
                title="東橫INN 東京日本橋"
                address="東京都中央区日本橋富沢町"
                trip={{ id: 't-seoul', title: '2026 首爾賞楓', syncChannel: 'seoul-2026' }}
            />
        );

        expect(screen.getByText('東橫INN 東京日本橋')).toBeTruthy();
        fireEvent.click(screen.getByText('旅遊指指通'));
        // Auto-detected Korean from trip title '2026 首爾賞楓' + romaji visible by default
        expect(screen.getByText(/안녕하세요/)).toBeTruthy();
        expect(screen.getByText(/Annyeonghaseyo/)).toBeTruthy();

        // Switch to 🇯🇵 日本語 and verify Japanese + romaji
        fireEvent.click(screen.getByText('🇯🇵 日本語'));
        expect(screen.getByText(/こんにちは/)).toBeTruthy();
        expect(screen.getByText(/Konnichiwa/)).toBeTruthy();

        // Switch to 餐廳 category and check ja / ko / th (female) / en
        fireEvent.click(screen.getByText('餐廳'));
        expect(screen.getByText(/2名です/)).toBeTruthy();

        fireEvent.click(screen.getByText('🇰🇷 한국어'));
        expect(screen.getByText(/2명입니다/)).toBeTruthy();

        fireEvent.click(screen.getByText('🇹🇭 ภาษาไทย'));
        expect(screen.getByText(/2 คนครับ/)).toBeTruthy();
        fireEvent.click(screen.getByText('♀ ค่ะ'));
        expect(screen.getByText(/2 คนค่ะ/)).toBeTruthy();

        fireEvent.click(screen.getByText('🇺🇸 English'));
        expect(screen.getByText(/Table for 2, please/)).toBeTruthy();

        // Background trip re-render while modal stays open must NOT overwrite manual language selection
        rerender(
            <I18nProvider>
                <TaxiCardModal
                    isOpen
                    onClose={() => {}}
                    title="東橫INN 東京日本橋"
                    address="東京都中央区日本橋富沢町"
                    trip={{ id: 't-tokyo', title: '2026 Tokyo', syncChannel: 'tokyo-2026' }}
                />
            </I18nProvider>
        );
        expect(screen.getByText(/Table for 2, please/)).toBeTruthy();

        // Pin to favorites and verify Favorites tab
        fireEvent.click(screen.getByLabelText('加入常用收藏'));
        fireEvent.click(screen.getByText('常用'));
        expect(screen.getByText(/Table for 2, please/)).toBeTruthy();
    });

    it('STARTER_TEMPLATES includes 4 diverse commercial templates with coordinates and accent gradients', () => {
        expect(STARTER_TEMPLATES.length).toBeGreaterThanOrEqual(4);
        const ids = STARTER_TEMPLATES.map((t) => t.id);
        expect(ids).toContain('tokyo-classic-5d');
        expect(ids).toContain('seoul-4d');
        for (const tpl of STARTER_TEMPLATES) {
            expect(tpl.accentGradient).toBeTruthy();
            expect(tpl.days.length).toBeGreaterThanOrEqual(2);
            expect(tpl.days[0].places.length).toBeGreaterThanOrEqual(1);
            expect(Number.isFinite(tpl.days[0].places[0].lat)).toBe(true);
            expect(Number.isFinite(tpl.days[0].places[0].lng)).toBe(true);
        }
    });
});
