import { describe, it, expect } from 'vitest';
import { generateTripIcs } from '../icsExportService';
import { generateTripGpx } from '../gpxExportService';

describe('icsExportService & gpxExportService', () => {
    it('exports RFC 5545 exclusive DTEND, single-escaped newlines, clamped times, deterministic UIDs, and space-separated flight times', () => {
        const trip = { id: 't1', title: 'Tokyo', startDate: '2026-12-23' };
        const places = Array.from({ length: 12 }, (_, i) => ({
            id: `p${i}`,
            name: `Stop ${i + 1}`,
        }));
        const dayPlans = [{ id: 'd1', date: '2026-12-23', places }];
        const reservations = [
            {
                id: 'r1',
                type: 'flight',
                confirmationCode: 'PNR123',
                flightDetails: { from: 'TPE', to: 'NRT', flightNumber: 'BR198', departureTime: '2026-12-23 08:50' },
            },
            {
                id: 'r2',
                type: 'hotel',
                title: 'Toyoko Inn',
                accommodationDetails: { checkInDate: '2026-12-23', checkOutDate: '2026-12-23' },
            },
        ];
        const todos = [{ id: 'td1', title: 'Buy eSIM', dueDate: '2026-12-20', priority: 'high' }];

        const ics1 = generateTripIcs(trip, dayPlans, reservations, todos);
        const ics2 = generateTripIcs(trip, dayPlans, reservations, todos);

        // Deterministic UID across exports
        expect(ics1).toContain('UID:res_r1@trek.app');
        expect(ics1).toContain('UID:place_d1_p0@trek.app');
        expect(ics1.match(/UID:[^\r\n]+/g)).toEqual(ics2.match(/UID:[^\r\n]+/g));

        // Space-separated flight time parsed cleanly
        expect(ics1).toContain('DTSTART:20261223T085000');
        // No double-escaped literal \\n
        expect(ics1).not.toContain('\\\\n');
        // Exclusive all-day DTEND (+1 day)
        expect(ics1).toContain('DTEND;VALUE=DATE:20261224');
        expect(ics1).toContain('DTEND;VALUE=DATE:20261221');
        // No 24:xx or 25:xx hour overflow
        expect(ics1).not.toMatch(/T2[4-9]\d{4}/);
    });

    it('generateTripGpx skips null, empty string, and (0,0) coordinates', () => {
        const gpx = generateTripGpx(
            { title: 'Tokyo' },
            [{
                places: [
                    { name: 'No Lat', lat: null, lng: 139.7 },
                    { name: 'Empty', lat: '', lng: '' },
                    { name: 'Null Island', lat: 0, lng: 0 },
                    { name: 'Sensoji', lat: 35.7148, lng: 139.7967 },
                ],
            }]
        );
        expect(gpx).toContain('Sensoji');
        expect(gpx).not.toContain('No Lat');
        expect(gpx).not.toContain('Empty');
        expect(gpx).not.toContain('Null Island');
    });
});
