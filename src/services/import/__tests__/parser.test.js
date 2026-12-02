import { describe, it, expect } from 'vitest';
import { extractReservationFromText, normalizeAiBookingResult, parseFlexibleDate } from '../pdfParser';

describe('Booking Import Parsers', () => {
    it('should extract flight reservation from airline e-ticket text', () => {
        const sampleETicketText = `
            CHINA AIRLINES ELECTRONIC TICKET PASSENGER ITINERARY RECEIPT
            BOOKING REFERENCE: WF89KJ
            PASSENGER NAME: CHOU / HAHA MR
            FLIGHT: CI 100
            DATE: 2025-04-01
            FROM: TPE TAIPEI TAOYUAN TERMINAL 2
            TO: NRT TOKYO NARITA TERMINAL 2
            SEAT: 18A
            CLASS: ECONOMY
        `;

        const result = extractReservationFromText(sampleETicketText, 'eticket.pdf');

        expect(result.success).toBe(true);
        expect(result.type).toBe('flight');
        expect(result.confirmationCode).toBe('WF89KJ');
        expect(result.flightDetails.flightNumber).toBe('CI100');
        expect(result.flightDetails.from).toBe('TPE');
        expect(result.flightDetails.to).toBe('NRT');
    });

    it('should NOT misclassify airline e-ticket containing "Check-in" as a hotel', () => {
        const sampleEvaTicket = `
            EVA AIR Electronic Ticket Itinerary Receipt
            Online Check-in opens 48 hours before departure.
            Check-in Counter: Terminal 2, Taipei Taoyuan (TPE)
            Booking Reference: 7XK9LM
            Passenger Name: WANG/XIAOMING MR
            BR 198  23DEC2026  Departure 08:50  Taipei (TPE) -> Tokyo Narita (NRT)
            BR 197  03JAN2027  Departure 14:15  Tokyo Narita (NRT) -> Taipei (TPE)
            Total Fare: TWD 18,500
        `;

        const result = extractReservationFromText(sampleEvaTicket, 'eva_eticket.pdf');

        expect(result.success).toBe(true);
        expect(result.type).toBe('flight');
        expect(result.confirmationCode).toBe('7XK9LM');
        expect(result.flightDetails.flightNumber).toBe('BR198');
        expect(result.flightDetails.from).toBe('TPE');
        expect(result.flightDetails.to).toBe('NRT');
        expect(result.flightDetails.departureTime).toBe('2026-12-23 08:50');
        expect(result.cost).toBe(18500);
        expect(result.currency).toBe('TWD');
        expect(result.notes).toContain('BR197');
    });

    it('should extract hotel reservation from Booking.com confirmation text', () => {
        const sampleHotelText = `
            Booking.com Confirmation Number: 489201934
            Hotel: Shinjuku Prince Hotel Tokyo
            Check-in: 2025-04-01
            Check-out: 2025-04-06
            Guest Name: Haha Chou
            Total Price: TWD 24,000
        `;

        const result = extractReservationFromText(sampleHotelText, 'booking_confirmation.pdf');

        expect(result.success).toBe(true);
        expect(result.type).toBe('accommodation');
        expect(result.confirmationCode).toBe('489201934');
        expect(result.accommodationDetails.name).toContain('Shinjuku Prince Hotel');
        expect(result.accommodationDetails.checkInDate).toBe('2025-04-01');
        expect(result.accommodationDetails.checkOutDate).toBe('2025-04-06');
        expect(result.cost).toBe(24000);
        expect(result.currency).toBe('TWD');
    });

    it('should return clear error for empty or image-only PDF text', () => {
        const result = extractReservationFromText('   ', 'scan_ticket.pdf');
        expect(result.success).toBe(false);
        expect(result.error).toContain('文字層');
    });

    it('should parse flexible airline and hotel date formats', () => {
        expect(parseFlexibleDate('23DEC2026')).toBe('2026-12-23');
        expect(parseFlexibleDate('23 Dec 2026')).toBe('2026-12-23');
        expect(parseFlexibleDate('Dec 23, 2026')).toBe('2026-12-23');
        expect(parseFlexibleDate('2026年12月23日')).toBe('2026-12-23');
    });

    it('should normalize Workers AI multi-segment flight JSON', () => {
        const aiResult = normalizeAiBookingResult({
            tickets: [
                {
                    category: 'flight',
                    airline: 'STARLUX Airlines',
                    flightNumber: 'JX 800',
                    from: 'TPE',
                    to: 'NRT',
                    departureDate: '2026-12-23',
                    departureTime: '08:30',
                    arrivalDate: '2026-12-23',
                    arrivalTime: '12:30',
                    confirmationNo: 'ABC123',
                    passengerName: 'LIN/MING',
                    currency: 'TWD',
                    priceTotal: 19200,
                },
                {
                    category: 'flight',
                    airline: 'STARLUX Airlines',
                    flightNumber: 'JX 801',
                    from: 'NRT',
                    to: 'TPE',
                    departureDate: '2027-01-03',
                    departureTime: '13:40',
                },
            ],
        }, 'starlux.pdf');

        expect(aiResult.success).toBe(true);
        expect(aiResult.parsedBy).toBe('workers-ai');
        expect(aiResult.type).toBe('flight');
        expect(aiResult.title).toBe('JX800 (TPE → NRT)');
        expect(aiResult.confirmationCode).toBe('ABC123');
        expect(aiResult.cost).toBe(19200);
        expect(aiResult.flightDetails.departureTime).toBe('2026-12-23 08:30');
        expect(aiResult.notes).toContain('JX801');
    });
});
