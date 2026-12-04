import { describe, it, expect } from 'vitest';
import { computeAtlasStats, countryCodeToFlag } from '../atlasStatsService';

describe('atlasStatsService - Atlas world footprint & flight stats', () => {
    it('computes flight distance, visited countries, and removes visited from bucket list', async () => {
        const stats = await computeAtlasStats({
            trips: [{ id: 't1', startDate: '2026-12-23', endDate: '2027-01-03' }],
            tickets: [{
                id: 'tk1',
                airline: 'China Airlines',
                departRegion: 'TSA (Taipei Songshan)',
                returnRegion: 'HND (Haneda)',
                outboundDate: '2026-12-23',
                inboundDate: '2027-01-03',
                type: 'normal',
                priceTWD: 17823,
            }],
            hotels: [{ id: 'h1', priceTWD: 10000 }],
            manualBucket: [
                { countryCode: 'JP', status: 'bucket' },
                { countryCode: 'IS', status: 'bucket' },
            ],
        });

        expect(stats.totalFlightKm).toBeGreaterThan(3500);
        expect(stats.totalSegments).toBe(2);
        expect(stats.totalTripDays).toBe(12);
        expect(stats.visitedCountries).toContain('TW');
        expect(stats.visitedCountries).toContain('JP');
        expect(stats.bucketCountries).toContain('IS');
        expect(stats.bucketCountries).not.toContain('JP');
        expect(countryCodeToFlag('JP')).toBe('🇯🇵');
    });

    it('excludes auto-derived visited countries when explicitly marked status=excluded', async () => {
        const stats = await computeAtlasStats({
            trips: [],
            tickets: [{
                id: 'tk1',
                airline: 'China Airlines',
                departRegion: 'TSA (Taipei Songshan)',
                returnRegion: 'HND (Haneda)',
                outboundDate: '2026-12-23',
                type: 'oneway',
                priceTWD: 9000,
            }],
            hotels: [],
            manualBucket: [
                { countryCode: 'TW', status: 'excluded' },
            ],
        });

        expect(stats.autoVisitedCountries).toContain('TW');
        expect(stats.visitedCountries).not.toContain('TW');
        expect(stats.visitedCountries).toContain('JP');
    });
});
