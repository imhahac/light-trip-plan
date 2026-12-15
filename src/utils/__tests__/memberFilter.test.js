import { describe, it, expect } from 'vitest';
import {
    ALL_MEMBERS_VALUE,
    normalizeMembers,
    filterItemsForTrip,
    collectAvailableMembers,
    matchesMemberPerspective,
    filterItemsByMember,
    areDisjointMemberGroups,
    mergeFilteredDayPlaces,
} from '../memberFilter';

describe('memberFilter (Member Tags & Perspective Filter)', () => {
    it('normalizes, trims, deduplicates, and ignores "all" / "全體" tokens', () => {
        expect(normalizeMembers([' 小明 ', '小華', '小明', '全體', 'all', ''])).toEqual(['小明', '小華']);
        expect(normalizeMembers('Alice, Bob，Alice、Charlie')).toEqual(['Alice', 'Bob', 'Charlie']);
        expect(normalizeMembers(null)).toEqual([]);
    });

    it('collects unique members across trip, places, tickets, activities, and reservations', () => {
        const list = collectAvailableMembers({
            trip: { members: ['我', '小明'] },
            places: [{ id: 'p1', members: ['小華'] }],
            tickets: [{ id: 't1', members: ['小明', '阿美'] }],
            reservations: [{ id: 'r1', travellers: ['阿美', '大雄'] }],
        });
        expect(list).toEqual(['我', '小明', '小華', '阿美', '大雄']);
    });

    it('treats untagged items as shared (visible in all perspectives) and filters tagged items strictly', () => {
        const shared = { id: 'p1', name: '築地市場' };
        const mingOnly = { id: 'p2', name: '秋葉原', members: ['小明'] };
        const huaOnly = { id: 'p3', name: '美術館', members: ['小華'] };
        const both = { id: 'p4', name: '居酒屋', members: ['小明', '小華'] };
        const items = [shared, mingOnly, huaOnly, both];

        expect(filterItemsByMember(items, ALL_MEMBERS_VALUE).map((x) => x.id)).toEqual(['p1', 'p2', 'p3', 'p4']);
        expect(filterItemsByMember(items, '小明').map((x) => x.id)).toEqual(['p1', 'p2', 'p4']);
        expect(filterItemsByMember(items, '小華').map((x) => x.id)).toEqual(['p1', 'p3', 'p4']);
        expect(matchesMemberPerspective({ id: 'r1', travellers: ['小明'] }, '小明')).toBe(true);
        expect(matchesMemberPerspective({ id: 'r1', travellers: ['小明'] }, '小華')).toBe(false);
    });

    it('detects disjoint member groups so parallel group schedules do not trigger false time conflicts', () => {
        const shared = { id: 'p1' };
        const groupA = { id: 'p2', members: ['小明'] };
        const groupB = { id: 'p3', members: ['小華'] };
        const overlap = { id: 'p4', members: ['小明', '小華'] };

        expect(areDisjointMemberGroups(groupA, groupB)).toBe(true);
        expect(areDisjointMemberGroups(groupA, overlap)).toBe(false);
        expect(areDisjointMemberGroups(shared, groupA)).toBe(false);
    });

    it('preserves hidden other-member places losslessly when reordering/sorting under a filtered perspective', () => {
        const full = [
            { id: 'p1', name: '共同早餐', orderIndex: 0 },
            { id: 'p2', name: '小明-秋葉原', members: ['小明'], orderIndex: 1 },
            { id: 'p3', name: '小華-美術館', members: ['小華'], orderIndex: 2 },
            { id: 'p4', name: '小明-澀谷', members: ['小明'], orderIndex: 3 },
        ];
        // Under 小明 perspective, user swaps p4 before p2
        const reorderedVisible = [
            { id: 'p1', name: '共同早餐', orderIndex: 0 },
            { id: 'p4', name: '小明-澀谷', members: ['小明'], orderIndex: 1 },
            { id: 'p2', name: '小明-秋葉原', members: ['小明'], orderIndex: 2 },
        ];
        const merged = mergeFilteredDayPlaces(full, reorderedVisible, '小明');
        expect(merged.map((p) => p.id)).toEqual(['p1', 'p4', 'p2', 'p3']);
        expect(merged.map((p) => p.orderIndex)).toEqual([0, 1, 2, 3]);
    });

    it('filters tickets and activities to the active trip so past/other trip members do not leak into current trip', () => {
        const activeTrip = { id: 'trip-tokyo', startDate: '2026-12-23', endDate: '2027-01-03', members: ['Haha Chou', 'Haha C'] };
        const tickets = [
            { id: 't-cur', date: '2026-12-23', members: ['Haha C'] },
            { id: 't-past', date: '2025-05-01', members: ['Haha'] },
            { id: 't-other-id', tripId: 'trip-osaka', date: '2026-12-25', members: ['Ghost'] },
        ];
        const activities = [
            { id: 'a-cur', startDate: '2026-12-28', members: ['Haha Chou'] },
            { id: 'a-past', startDate: '2025-05-02', members: ['OldUser'] },
        ];

        const scopedTickets = filterItemsForTrip(tickets, activeTrip);
        const scopedActivities = filterItemsForTrip(activities, activeTrip);

        expect(scopedTickets.map((t) => t.id)).toEqual(['t-cur']);
        expect(scopedActivities.map((a) => a.id)).toEqual(['a-cur']);
        expect(collectAvailableMembers({
            trip: activeTrip,
            tickets: scopedTickets,
            activities: scopedActivities,
        })).toEqual(['Haha Chou', 'Haha C']);
    });
});
