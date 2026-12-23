import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockTripSave = vi.fn().mockResolvedValue(true);
const mockPlanSaveBatch = vi.fn().mockResolvedValue(true);
const mockPlaceSaveBatch = vi.fn().mockResolvedValue(true);
const mockTodoSaveBatch = vi.fn().mockResolvedValue(true);
const mockPackSaveBatch = vi.fn().mockResolvedValue(true);

vi.mock('../../db', () => ({
    tripRepo: { save: (...a) => mockTripSave(...a) },
    dayPlanRepo: { saveBatch: (...a) => mockPlanSaveBatch(...a) },
    placeItemRepo: { saveBatch: (...a) => mockPlaceSaveBatch(...a) },
    todoRepo: { saveBatch: (...a) => mockTodoSaveBatch(...a) },
    packingRepo: { saveBatch: (...a) => mockPackSaveBatch(...a) },
}));

import { createTripFromStarterTemplate, STARTER_TEMPLATES } from '../starterTemplatesService';

describe('starterTemplatesService', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('creates a starter trip across all 5 IndexedDB stores with empty syncChannel', async () => {
        const res = await createTripFromStarterTemplate(STARTER_TEMPLATES[0].id, '2026-12-23');
        expect(res.trip.syncChannel).toBe('');
        expect(res.trip.startDate).toBe('2026-12-23');
        expect(mockTripSave).toHaveBeenCalledTimes(1);
        expect(mockPlanSaveBatch).toHaveBeenCalledTimes(1);
        expect(mockPlaceSaveBatch).toHaveBeenCalledTimes(1);
        expect(mockTodoSaveBatch).toHaveBeenCalledTimes(1);
        expect(mockPackSaveBatch).toHaveBeenCalledTimes(1);
    });
});
