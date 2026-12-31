/**
 * flightStatusHelper.js
 * F11：起飛當日即時航班動態看板（零月費雙軌：免費 Worker 快取＋深連結降級）
 */

export function normalizeFlightNumber(raw) {
    return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
}

export function getFlightTrackingLinks(flightNumber) {
    const code = normalizeFlightNumber(flightNumber);
    if (!code) return [];
    return [
        {
            id: 'google',
            label: 'Google 航班',
            url: `https://www.google.com/search?q=${encodeURIComponent(`${code} flight status`)}`,
        },
        {
            id: 'flightaware',
            label: 'FlightAware',
            url: `https://www.flightaware.com/live/flight/${encodeURIComponent(code)}`,
        },
        {
            id: 'fr24',
            label: 'Flightradar24',
            url: `https://www.flightradar24.com/${encodeURIComponent(code)}`,
        },
    ];
}

export function isFlightToday(reservation, todayIso = new Date().toISOString().slice(0, 10)) {
    if (!reservation || reservation.type !== 'flight') return false;
    const d = String(reservation.startDate || reservation.flightDetails?.departureTime || '').slice(0, 10);
    return d === todayIso;
}
