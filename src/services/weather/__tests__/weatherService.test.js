import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getDayWeather } from '../weatherService';

vi.mock('../../sync/offlineModeService', () => ({
    isEffectivelyOffline: vi.fn(() => false),
}));

import { isEffectivelyOffline } from '../../sync/offlineModeService';

describe('weatherService', () => {
    const origFetch = globalThis.fetch;

    beforeEach(() => {
        vi.clearAllMocks();
        isEffectivelyOffline.mockReturnValue(false);
    });

    afterEach(() => {
        globalThis.fetch = origFetch;
    });

    it('requests forecast_days=16 and accepts equator/prime-meridian zero coordinate', async () => {
        const today = new Date().toISOString().slice(0, 10);
        globalThis.fetch = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                daily: {
                    time: [today],
                    weather_code: [0],
                    temperature_2m_max: [28.4],
                    temperature_2m_min: [21.6],
                    precipitation_probability_max: [10],
                },
            }),
        });

        const res = await getDayWeather(0, 10, today);
        expect(res).toMatchObject({ tempMax: 28, tempMin: 22, rainProb: 10, isHistoricalEstimate: false });
        expect(globalThis.fetch.mock.calls[0][0]).toContain('forecast_days=16');
        expect(await getDayWeather(0, 0, today)).toBeNull();
        expect(await getDayWeather(null, 139.7, today)).toBeNull();
    });

    it('short-circuits when offline and handles leap-day historical archive', async () => {
        isEffectivelyOffline.mockReturnValue(true);
        globalThis.fetch = vi.fn();
        expect(await getDayWeather(35.68, 139.76, '2026-12-24')).toBeNull();
        expect(globalThis.fetch).not.toHaveBeenCalled();

        isEffectivelyOffline.mockReturnValue(false);
        globalThis.fetch = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                daily: {
                    weather_code: [2],
                    temperature_2m_max: [12.1],
                    temperature_2m_min: [4.2],
                },
            }),
        });
        const hist = await getDayWeather(35.68, 139.76, '2028-02-29');
        expect(hist?.isHistoricalEstimate).toBe(true);
        expect(globalThis.fetch.mock.calls[0][0]).toContain('start_date=2027-02-28');
    });
});
