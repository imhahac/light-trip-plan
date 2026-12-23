/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import AddPlaceModal from '../AddPlaceModal';

vi.mock('../../../../services/sync/offlineModeService', () => ({
    isEffectivelyOffline: () => false,
}));

vi.mock('../../../../services/map/googleMapsProxyService', () => ({
    checkGoogleMapsProxyAvailable: vi.fn().mockResolvedValue(false),
    searchPlacesWithGoogle: vi.fn().mockResolvedValue([]),
}));

const tripDays = [
    { dayIndex: 1, date: '2026-12-23' },
    { dayIndex: 2, date: '2026-12-24' },
];

const sampleResults = [
    {
        id: 'photon_N_999',
        name: '東京駅',
        cleanAddress: '千代田区, 東京都, 日本',
        address: '東京駅, 千代田区, 東京都, 日本',
        lat: 35.6812,
        lng: 139.7671,
        categoryIcon: '🚉',
        categoryLabel: '車站',
        distanceKm: 1.2,
    },
];

describe('AddPlaceModal (3 Tabs, Continuous Add, Day-Scoped Added State)', () => {
    beforeEach(() => {
        window.localStorage.clear();
    });

    it('supports continuous multi-add with ✓ 已加入 and resets added state when switching target day (P-08)', () => {
        const onSelectResult = vi.fn();
        const onTargetDayChange = vi.fn();

        const { rerender } = render(
            <AddPlaceModal
                isOpen={true}
                onClose={vi.fn()}
                tripDays={tripDays}
                targetDayIndex={0}
                onTargetDayChange={onTargetDayChange}
                searchQuery="東京車站"
                onSearchQueryChange={vi.fn()}
                isSearching={false}
                searchResults={sampleResults}
                onSearchSubmit={vi.fn()}
                onSelectResult={onSelectResult}
            />
        );

        // 顯示分類徽章與距離膠囊
        expect(screen.getByText('車站')).toBeTruthy();
        expect(screen.getByText('1.2 km')).toBeTruthy();

        // 點擊加入後顯示 ✓ 已加入（保留彈窗方便連加）
        fireEvent.click(screen.getByText('加入'));
        expect(onSelectResult).toHaveBeenCalledTimes(1);
        expect(screen.getByText('已加入')).toBeTruthy();

        // 切換目標日程至 Day 2 後，該景點在 Day 2 應可再次加入
        rerender(
            <AddPlaceModal
                isOpen={true}
                onClose={vi.fn()}
                tripDays={tripDays}
                targetDayIndex={1}
                onTargetDayChange={onTargetDayChange}
                searchQuery="東京車站"
                onSearchQueryChange={vi.fn()}
                isSearching={false}
                searchResults={sampleResults}
                onSearchSubmit={vi.fn()}
                onSelectResult={onSelectResult}
            />
        );
        expect(screen.getByText('加入')).toBeTruthy();
    });

    it('supports picking from Collections tab, Manual tab submission, and Esc to close', async () => {
        const onClose = vi.fn();
        const onSelectResult = vi.fn();
        const onAddManualPlace = vi.fn();

        render(
            <AddPlaceModal
                isOpen={true}
                onClose={onClose}
                tripDays={tripDays}
                targetDayIndex={0}
                onTargetDayChange={vi.fn()}
                searchQuery=""
                onSearchQueryChange={vi.fn()}
                isSearching={false}
                searchResults={[]}
                onSearchSubmit={vi.fn()}
                onSelectResult={onSelectResult}
                collections={[{ id: 'col-1', name: '藍瓶咖啡 清澄白河', city: '東京' }]}
                onAddManualPlace={onAddManualPlace}
            />
        );

        // 切換口袋庫並加入
        fireEvent.click(screen.getByText('口袋庫'));
        expect(screen.getByText(/藍瓶咖啡 清澄白河/)).toBeTruthy();
        await act(async () => {
            fireEvent.click(screen.getByText('加入'));
        });
        expect(onSelectResult).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'col-1', name: '藍瓶咖啡 清澄白河' })
        );

        // 切換手動自訂並送出
        fireEvent.click(screen.getByText('手動自訂'));
        fireEvent.change(screen.getByPlaceholderText('例如：銀座秘密拉麵小店'), {
            target: { value: '銀座秘密拉麵' },
        });
        await act(async () => {
            fireEvent.click(screen.getByText('+ 手動加入至行程'));
        });
        expect(onAddManualPlace).toHaveBeenCalledWith(
            expect.objectContaining({ name: '銀座秘密拉麵' })
        );

        // 按 Esc 關閉彈窗
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('V-06: rolls back added state if onSelectResult rejects', async () => {
        const onSelectResult = vi.fn().mockRejectedValue(new Error('DB write failed'));

        render(
            <AddPlaceModal
                isOpen={true}
                onClose={vi.fn()}
                tripDays={tripDays}
                targetDayIndex={0}
                onTargetDayChange={vi.fn()}
                searchQuery="東京車站"
                onSearchQueryChange={vi.fn()}
                isSearching={false}
                searchResults={sampleResults}
                onSearchSubmit={vi.fn()}
                onSelectResult={onSelectResult}
            />
        );

        await act(async () => {
            fireEvent.click(screen.getByText('加入'));
        });
        // 等待非同步 rejection 回滾後，按鈕應恢復為「加入」而非假顯示「已加入」
        await vi.waitFor(() => {
            expect(screen.getByText('加入')).toBeTruthy();
        });
    });
});
