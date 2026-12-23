import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    isManualOfflineMode,
    setManualOfflineMode,
    isEffectivelyOffline,
    subscribeOfflineMode,
} from '../offlineModeService';

describe('offlineModeService', () => {
    beforeEach(() => {
        window.localStorage.clear();
    });

    it('toggles manual offline mode and notifies subscribers cleanly', () => {
        const listener = vi.fn();
        const unsub = subscribeOfflineMode(listener);

        expect(isManualOfflineMode()).toBe(false);
        setManualOfflineMode(true);
        expect(isManualOfflineMode()).toBe(true);
        expect(isEffectivelyOffline()).toBe(true);
        expect(listener).toHaveBeenCalledWith(true, true);

        setManualOfflineMode(false);
        expect(isManualOfflineMode()).toBe(false);
        expect(listener).toHaveBeenCalledTimes(2);

        unsub();
        setManualOfflineMode(true);
        expect(listener).toHaveBeenCalledTimes(2);
    });
});
