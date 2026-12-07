import { describe, it, expect } from 'vitest';
import {
    addAlternativeToPlace,
    removeAlternativeFromPlace,
    toggleAlternativeVote,
    swapPlaceWithAlternative,
    pickRecommendedAlternative,
    buildRainyDaySwapPlan,
    applyBatchPlanBSwap,
} from '../placeAlternatives';

describe('placeAlternatives', () => {
    const basePlace = {
        id: 'place_1',
        tripId: 'trip_1',
        dayIndex: 1,
        name: '上野恩賜公園',
        lat: 35.7148,
        lng: 139.7731,
        address: '東京都台東區',
        category: 'nature',
        notes: '晴天散步',
        time: '10:30',
        durationMin: 90,
        isLocked: true,
        orderIndex: 2,
        alternatives: [],
    };

    it('adds and removes Plan B alternatives cleanly', () => {
        const withAlt = addAlternativeToPlace(basePlace, {
            id: 'alt_1',
            name: '國立西洋美術館',
            lat: 35.7154,
            lng: 139.7758,
            notes: '雨天室內備案',
        });
        expect(withAlt.alternatives).toHaveLength(1);
        expect(withAlt.alternatives[0].name).toBe('國立西洋美術館');

        const removed = removeAlternativeFromPlace(withAlt, 'alt_1');
        expect(removed.alternatives).toHaveLength(0);
    });

    it('toggles deduplicated votes per voter without overwriting other voters', () => {
        let place = addAlternativeToPlace(basePlace, { id: 'alt_1', name: '美術館' });
        place = toggleAlternativeVote(place, 'alt_1', 'user:alice@example.com');
        place = toggleAlternativeVote(place, 'alt_1', 'user:bob@example.com');
        expect(place.alternatives[0].votes).toEqual(['user:alice@example.com', 'user:bob@example.com']);

        // Alice clicks again -> removes only Alice's vote
        place = toggleAlternativeVote(place, 'alt_1', 'user:alice@example.com');
        expect(place.alternatives[0].votes).toEqual(['user:bob@example.com']);
    });

    it('swaps Plan B into main stop while preserving time, durationMin, isLocked, and demoting original', () => {
        const withAlts = addAlternativeToPlace(
            addAlternativeToPlace(basePlace, {
                id: 'alt_rain',
                name: '國立科學博物館',
                lat: 35.7163,
                lng: 139.7765,
                address: '上野公園內',
                notes: '室內恐龍展',
            }),
            { id: 'alt_2', name: '阿美橫丁商店街' }
        );

        const swapped = swapPlaceWithAlternative(withAlts, 'alt_rain');
        expect(swapped.id).toBe('place_1');
        expect(swapped.name).toBe('國立科學博物館');
        expect(swapped.lat).toBe(35.7163);
        expect(swapped.time).toBe('10:30');
        expect(swapped.durationMin).toBe(90);
        expect(swapped.isLocked).toBe(true);
        expect(swapped.orderIndex).toBe(2);
        expect(swapped.alternatives).toHaveLength(2);
        expect(swapped.alternatives[0].name).toBe('上野恩賜公園');
        expect(swapped.alternatives[1].name).toBe('阿美橫丁商店街');
    });

    it('never turns null coordinates into (0, 0) Null Island when swapping (BUG-01)', () => {
        const noCoordPlace = { ...basePlace, lat: null, lng: null };
        const withAlt = addAlternativeToPlace(noCoordPlace, { id: 'alt_no_coord', name: '室內備案' });
        const swapped = swapPlaceWithAlternative(withAlt, 'alt_no_coord');
        expect(swapped.lat).toBeNull();
        expect(swapped.lng).toBeNull();
        expect(swapped.alternatives[0].lat).toBeNull();
        expect(swapped.alternatives[0].lng).toBeNull();
    });

    it('F2: builds rainy day Plan B swap plan (rainProb >= 60%), picks highest-voted alt, and batch swaps atomically', () => {
        const p1 = {
            ...basePlace,
            id: 'p1',
            name: '上野公園',
            alternatives: [
                { id: 'a1', name: '美術館', votes: ['u1'] },
                { id: 'a2', name: '國立科學博物館', votes: ['u1', 'u2'] },
            ],
        };
        const p2 = { ...basePlace, id: 'p2', name: '淺草寺', alternatives: [] };

        expect(pickRecommendedAlternative(p1).id).toBe('a2');
        expect(buildRainyDaySwapPlan([p1, p2], { rainProb: 40 }).isRainy).toBe(false);

        const plan = buildRainyDaySwapPlan([p1, p2], { rainProb: 75 });
        expect(plan.isRainy).toBe(true);
        expect(plan.candidates).toHaveLength(1);
        expect(plan.candidates[0].recommendedAlt.id).toBe('a2');

        const { nextPlaces, changedItems } = applyBatchPlanBSwap([p1, p2], [{ placeId: 'p1', altId: 'a2' }]);
        expect(changedItems).toHaveLength(1);
        expect(changedItems[0].before.name).toBe('上野公園');
        expect(changedItems[0].after.name).toBe('國立科學博物館');
        expect(nextPlaces[0].name).toBe('國立科學博物館');
        expect(nextPlaces[1].name).toBe('淺草寺');
    });
});
