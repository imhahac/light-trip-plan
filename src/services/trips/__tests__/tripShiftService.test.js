import { describe, it, expect, vi, beforeEach } from 'vitest';
import { shiftDateString, calculateDayDifference } from '../tripShiftService';

describe('tripShiftService', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('shifts pure dates, ISO T datetimes, and space-separated datetimes safely', () => {
        expect(calculateDayDifference('2026-12-20', '2026-12-23')).toBe(3);
        expect(shiftDateString('2026-12-20', 3)).toBe('2026-12-23');
        expect(shiftDateString('2026-12-20T08:50:00Z', 3)).toBe('2026-12-23T08:50:00Z');
        expect(shiftDateString('2026-12-20 08:50', 3)).toBe('2026-12-23 08:50');
        // Invalid calendar string does not throw RangeError
        expect(shiftDateString('invalid-date', 3)).toBe('invalid-date');
        expect(shiftDateString(null, 3)).toBeNull();
    });
});
