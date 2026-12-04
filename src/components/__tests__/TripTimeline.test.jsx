/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import TripTimeline from '../TripTimeline';

const mockTripBudgets = {};

vi.mock('../../contexts/DataContext', () => ({
    useTicketDataContext: () => ({
        tripBudgets: mockTripBudgets,
        setTripBudgets: vi.fn(),
    }),
}));

const sampleTrips = [
    {
        id: 'trip-tokyo-1',
        isPast: false,
        isComplete: true,
        isOpenJaw: false,
        tripDays: 4,
        totalCostTWD: 12000,
        totalHotelCostTWD: 8000,
        segments: [
            {
                id: 'seg-1',
                date: '2026-04-01',
                time: '09:00',
                arrivalDate: '2026-04-01',
                arrivalTime: '13:15',
                from: 'TPE (台北桃園)',
                to: 'NRT (東京成田)',
                flightNo: 'JX800',
                ticket: { airline: 'STARLUX', type: 'roundtrip', priceTWD: 12000 },
            },
            {
                id: 'seg-2',
                date: '2026-04-01',
                time: '15:00',
                from: 'NRT (東京成田)',
                to: 'CTS (札幌新千歲)',
                flightNo: 'JL3049',
                ticket: { airline: 'JAL', type: 'oneway', priceTWD: 3000 },
            },
            {
                id: 'seg-3',
                date: '2026-04-04',
                time: '16:00',
                arrivalDate: '2026-04-05',
                arrivalTime: '00:30',
                from: 'CTS (札幌新千歲)',
                to: 'TPE (台北桃園)',
                flightNo: 'JX851',
                ticket: { airline: 'STARLUX', type: 'roundtrip', priceTWD: 12000 },
            },
        ],
        matchedHotels: [
            {
                id: 'hotel-1',
                name: 'Sapporo Grand Hotel',
                checkIn: '2026-04-01',
                checkOut: '2026-04-04',
                totalNights: 3,
                priceTWD: 8000,
                lat: 43.062,
                lng: 141.354,
            },
        ],
        matchedActivities: [],
    },
];

describe('TripTimeline UI & Interaction Regressions', () => {
    beforeEach(() => {
        window.localStorage.clear();
        Object.keys(mockTripBudgets).forEach((k) => delete mockTripBudgets[k]);
    });

    it('passes string hotel.id (not full object) to onSelectHotelForMap and tripId to onSelectTripForMap', () => {
        const onSelectHotelForMap = vi.fn();
        const onSelectTripForMap = vi.fn();

        render(
            <TripTimeline
                trips={sampleTrips}
                tripLabels={{ 'trip-tokyo-1': '東京北海道賞櫻' }}
                onUpdateLabel={vi.fn()}
                onSelectHotelForMap={onSelectHotelForMap}
                onSelectTripForMap={onSelectTripForMap}
            />
        );

        // 點擊飯店定位按鈕應傳入字串 ID 與 comboKey
        fireEvent.click(screen.getByText('定位地圖'));
        expect(onSelectHotelForMap).toHaveBeenCalledWith('hotel-1', 'trip-tokyo-1');

        // 點擊航段地圖按鈕應觸發 onSelectTripForMap
        const mapButtons = screen.getAllByTitle('在地圖上查看此趟次');
        fireEvent.click(mapButtons[0]);
        expect(onSelectTripForMap).toHaveBeenCalledWith('trip-tokyo-1');
    });

    it('renders real timezone-adjusted flight duration, +1 day delta, layover pill, and never fabricates 2h when arrivalTime missing', () => {
        render(
            <TripTimeline
                trips={sampleTrips}
                tripLabels={{ 'trip-tokyo-1': '東京北海道賞櫻' }}
                onUpdateLabel={vi.fn()}
            />
        );

        // TPE(UTC+8) 09:00 -> NRT(UTC+9) 13:15 = 3 小時 15 分
        expect(screen.getByText('3 小時 15 分')).toBeTruthy();
        // seg-2 無 arrivalTime，應顯示「抵達時間未填」而非假造「2 小時」
        expect(screen.getByText('抵達時間未填')).toBeTruthy();
        expect(screen.queryByText('2 小時')).toBeNull();
        // seg-3 跨日抵達應顯示 +1
        expect(screen.getByText('+1')).toBeTruthy();
        // seg-1 -> seg-2 轉機 1 小時 45 分
        expect(screen.getByText(/轉機停留 1 小時 45 分/)).toBeTruthy();
    });

    it('shows readable tripLabels in inline ⋯ flight action bar and supports placesByDateMap jump', () => {
        const onJumpToDay = vi.fn();
        const placesByDateMap = {
            '2026-04-02': {
                dayIndex: 1,
                places: [{ id: 'p1', name: '大通公園', startTime: '10:00' }],
            },
        };

        render(
            <TripTimeline
                trips={sampleTrips}
                tripLabels={{ 'trip-tokyo-1': '東京北海道賞櫻' }}
                onUpdateLabel={vi.fn()}
                onMoveSegmentToTrip={vi.fn()}
                onRemoveSegment={vi.fn()}
                placesByDateMap={placesByDateMap}
                onJumpToDay={onJumpToDay}
                showLocalSearch={true}
            />
        );

        // 展開第一段航班的 ⋯ 管理列
        const moreBtns = screen.getAllByLabelText('航段管理選項');
        fireEvent.click(moreBtns[0]);
        const select = screen.getByLabelText('搬移航段至其他趟次');
        expect(select.textContent).toContain('東京北海道賞櫻');

        // 驗證 2026-04-02 顯示當日景點摘要並可跳轉至每日行程
        expect(screen.getByText('大通公園')).toBeTruthy();
        fireEvent.click(screen.getByText('編輯行程 →'));
        expect(onJumpToDay).toHaveBeenCalledWith(1);

        // 驗證「票券」錯別字已修正
        expect(screen.getByText('票券')).toBeTruthy();
        expect(screen.queryByText('票卷')).toBeNull();
    });

    it('supports collapse/expand all and distinguishes local search empty result from empty trips CTA', () => {
        const onGoToReservations = vi.fn();
        const { rerender } = render(
            <TripTimeline
                trips={[]}
                onGoToReservations={onGoToReservations}
                showLocalSearch={true}
            />
        );

        fireEvent.click(screen.getByText('前往預訂憑證新增'));
        expect(onGoToReservations).toHaveBeenCalledTimes(1);

        rerender(
            <TripTimeline
                trips={sampleTrips}
                tripLabels={{ 'trip-tokyo-1': '東京北海道賞櫻' }}
                showLocalSearch={true}
            />
        );

        // 全部收合
        fireEvent.click(screen.getByText('全部收合'));
        expect(screen.queryByText('JX800 ↗')).toBeNull();
        fireEvent.click(screen.getByText('全部展開'));
        expect(screen.getByText('JX800 ↗')).toBeTruthy();

        // 本地搜尋無結果
        const searchInput = screen.getByPlaceholderText('搜尋航司、機場、飯店、票券或景點...');
        fireEvent.change(searchInput, { target: { value: '不存在的關鍵字XYZ' } });
        expect(screen.getByText(/找不到符合「不存在的關鍵字XYZ」/)).toBeTruthy();
        fireEvent.click(screen.getByText('清除搜尋條件'));
        expect(screen.getByText('JX800 ↗')).toBeTruthy();
    });

    it('B-01 & B-03 & B-04: toggles legacy localStorage places filter on first click, shows filtered-out hint instead of 自由日, and searches placesByDateMap', () => {
        // B-01: 模擬舊版 localStorage 沒有 places 欄位
        window.localStorage.setItem(
            'timelineDisplayOptions',
            JSON.stringify({ flights: true, hotels: true, activities: true })
        );
        const placesByDateMap = {
            '2026-04-02': {
                dayIndex: 1,
                places: [{ id: 'p1', name: '小樽運河', startTime: '14:00' }],
            },
        };

        render(
            <TripTimeline
                trips={sampleTrips}
                tripLabels={{ 'trip-tokyo-1': '東京北海道賞櫻' }}
                placesByDateMap={placesByDateMap}
                showLocalSearch={true}
            />
        );

        // B-04: 搜尋景點名稱「小樽運河」應可命中該趟次
        const searchInput = screen.getByPlaceholderText('搜尋航司、機場、飯店、票券或景點...');
        fireEvent.change(searchInput, { target: { value: '小樽運河' } });
        expect(screen.getByText('小樽運河')).toBeTruthy();
        fireEvent.change(searchInput, { target: { value: '' } });

        // B-01: 首次點擊「景點」即應關閉景點顯示（不需點兩次）
        fireEvent.click(screen.getByText('景點'));
        expect(screen.queryByText('小樽運河')).toBeNull();

        // B-03: Day 2 原本有「小樽運河」，關閉景點篩選後應顯示「此日項目已篩選隱藏」而非誤標為「自由日」
        expect(screen.getByText('此日項目已篩選隱藏')).toBeTruthy();
    });

    it('B-02 & B-06: handles overnight red-eye flight without arrivalDate and displays real over-budget percentage with Escape cancel', () => {
        mockTripBudgets['trip-redeye'] = 10000;
        const redeyeTrips = [
            {
                id: 'trip-redeye',
                isPast: false,
                isComplete: true,
                tripDays: 2,
                totalCostTWD: 15000,
                totalHotelCostTWD: 0,
                segments: [
                    {
                        id: 'seg-redeye',
                        date: '2026-05-01',
                        time: '23:30',
                        // 刻意不填 arrivalDate，測試跨夜自動 +1 天推算
                        arrivalTime: '03:45',
                        from: 'TPE (台北桃園)',
                        to: 'NRT (東京成田)',
                        flightNo: 'MM860',
                        ticket: { airline: 'Peach', type: 'oneway', priceTWD: 15000 },
                    },
                ],
                matchedHotels: [],
                matchedActivities: [],
            },
        ];

        render(
            <TripTimeline
                trips={redeyeTrips}
                tripLabels={{ 'trip-redeye': '東京紅眼快閃' }}
                onUpdateLabel={vi.fn()}
            />
        );

        // B-02: TPE(UTC+8) 23:30 -> 次日 NRT(UTC+9) 03:45 = 3 小時 15 分，且應顯示 +1
        expect(screen.getByText('3 小時 15 分')).toBeTruthy();
        expect(screen.getByText('+1')).toBeTruthy();

        // B-06: 15,000 / 10,000 應顯示真實 150% · 超支，而非被截斷成 100%
        const budgetBtn = screen.getByText(/趟次預算 NT\$ 10,000 \(150% · 超支\)/);
        expect(budgetBtn).toBeTruthy();

        // 按 Escape 應取消預算編輯
        fireEvent.click(budgetBtn);
        const budgetInput = screen.getByPlaceholderText('趟次預算...');
        fireEvent.keyDown(budgetInput, { key: 'Escape' });
        expect(screen.queryByPlaceholderText('趟次預算...')).toBeNull();
    });
});
