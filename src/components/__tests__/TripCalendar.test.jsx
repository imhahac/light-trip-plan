import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import TripCalendar, {
    formatCalendarMonthTitle,
    shouldTriggerMonthSwipe,
    pickSmartSelectedDay,
} from '../TripCalendar';
import AccessibleModal from '../common/AccessibleModal';

vi.mock('../../i18n', () => ({
    useI18n: () => ({
        lang: 'zh-TW',
        t: (key) => {
            const dict = {
                'calendar.prevMonth': '◀ 上個月',
                'calendar.nextMonth': '下個月 ▶',
                'calendar.legendFlight': '航班',
                'calendar.legendStay': '住宿中',
                'calendar.legendCheckInOut': 'Check-in/out',
                'calendar.legendActivity': '活動/票券',
                'vacay.weekdays': ['一', '二', '三', '四', '五', '六', '日'],
            };
            return dict[key] || key;
        },
    }),
}));

describe('Mobile UX v2 — TripCalendar & AccessibleModal Bottom Sheet', () => {
    afterEach(() => {
        document.body.style.overflow = '';
    });

    it('formatCalendarMonthTitle formats cleanly without mixed Chinese/English', () => {
        expect(formatCalendarMonthTitle(2026, 11, 'zh-TW')).toBe('2026年 12月');
        expect(formatCalendarMonthTitle(2026, 11, 'ja')).toBe('2026年 12月');
        expect(formatCalendarMonthTitle(2026, 11, 'en')).toBe('Dec 2026');
    });

    it('shouldTriggerMonthSwipe enforces horizontal direction lock to avoid scroll misfires', () => {
        expect(shouldTriggerMonthSwipe(-80, 10, 200)).toBe(1);   // swipe left -> next month
        expect(shouldTriggerMonthSwipe(80, -15, 200)).toBe(-1);  // swipe right -> prev month
        expect(shouldTriggerMonthSwipe(-80, 70, 200)).toBe(0);   // diagonal scroll -> ignore
        expect(shouldTriggerMonthSwipe(-40, 0, 200)).toBe(0);    // too short -> ignore
        expect(shouldTriggerMonthSwipe(-100, 0, 700)).toBe(0);   // too slow -> ignore
    });

    it('pickSmartSelectedDay selects today with events, else first event day, else today/day 1', () => {
        const now = new Date(2026, 11, 17); // 2026-12-17
        expect(pickSmartSelectedDay({ year: 2026, month: 11, daysInMonth: 31, eventDaysSet: new Set([17, 23]), now })).toBe(17);
        expect(pickSmartSelectedDay({ year: 2026, month: 11, daysInMonth: 31, eventDaysSet: new Set([23, 24]), now })).toBe(23);
        expect(pickSmartSelectedDay({ year: 2026, month: 11, daysInMonth: 31, eventDaysSet: new Set(), now })).toBe(17);
        expect(pickSmartSelectedDay({ year: 2027, month: 0, daysInMonth: 31, eventDaysSet: new Set(), now })).toBe(1);
    });

    it('TripCalendar renders mobile dot-grid and switches selected day agenda card on click', () => {
        const now = new Date();
        const yyyy = now.getFullYear();
        const mm = String(now.getMonth() + 1).padStart(2, '0');
        const date15 = `${yyyy}-${mm}-15`;
        const date16 = `${yyyy}-${mm}-16`;

        const mockTrips = [
            {
                id: 'trip_1',
                segments: [
                    { id: 's1', date: date15, time: '18:25', from: 'TSA 台北松山', to: 'HND 東京羽田', flightNo: 'BR190', ticket: { airline: '長榮航空', type: 'normal' } },
                ],
                matchedHotels: [
                    { id: 'h1', name: '東橫INN 東京日本橋馬喰町', checkIn: date15, checkOut: date16 },
                ],
                matchedActivities: [
                    { id: 'a1', title: '六本木聖誕點燈', startDate: date15, time: '20:30', location: '六本木之丘' },
                ],
            },
        ];

        render(<TripCalendar trips={mockTrips} />);

        // 智慧選日應自動選中本月第一個有事件的 15 號
        const agenda = screen.getByTestId('mobile-calendar-agenda');
        expect(agenda.textContent).toContain('長榮航空');
        expect(agenda.textContent).toContain('東橫INN 東京日本橋馬喰町');
        expect(agenda.textContent).toContain('六本木聖誕點燈');

        // 點擊無行程的 1 號 -> 下方詳情卡顯示乾淨空狀態
        fireEvent.click(screen.getByTestId('mobile-cal-day-1'));
        expect(screen.getByTestId('mobile-calendar-agenda').textContent).toContain('當日尚無航班、住宿或活動排程');
    });

    it('AccessibleModal uses mobile Bottom Sheet classes and ref-counted body scroll lock', () => {
        const { rerender } = render(
            <>
                <AccessibleModal isOpen={true} onClose={() => {}} ariaLabel="Outer">
                    <div>Outer</div>
                </AccessibleModal>
                <AccessibleModal isOpen={true} onClose={() => {}} ariaLabel="Inner">
                    <div>Inner</div>
                </AccessibleModal>
            </>
        );
        expect(document.body.style.overflow).toBe('hidden');
        const dialogs = screen.getAllByRole('dialog');
        expect(dialogs[0].className).toContain('rounded-t-3xl');
        expect(dialogs[0].className).toContain('max-h-[92dvh]');

        // 關閉內層 Modal 時，外層仍開著，body overflow 應維持 hidden
        rerender(
            <>
                <AccessibleModal isOpen={true} onClose={() => {}} ariaLabel="Outer">
                    <div>Outer</div>
                </AccessibleModal>
                <AccessibleModal isOpen={false} onClose={() => {}} ariaLabel="Inner">
                    <div>Inner</div>
                </AccessibleModal>
            </>
        );
        expect(document.body.style.overflow).toBe('hidden');

        // 關閉全部 Modal 後恢復
        rerender(
            <>
                <AccessibleModal isOpen={false} onClose={() => {}} ariaLabel="Outer">
                    <div>Outer</div>
                </AccessibleModal>
                <AccessibleModal isOpen={false} onClose={() => {}} ariaLabel="Inner">
                    <div>Inner</div>
                </AccessibleModal>
            </>
        );
        expect(document.body.style.overflow).toBe('');
    });
});
