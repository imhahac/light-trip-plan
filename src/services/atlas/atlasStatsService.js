/**
 * atlasStatsService.js
 * T3-1：Atlas 世界足跡與跨旅程統計服務
 * - 利用內建 7,917 全球機場離線庫 (airportService.getAirport) 自動計算總飛行公里數、繞地球圈數、
 *   造訪國家與機場清單、最常搭航空公司、出國總天數與歷年旅費
 */

import { getAirport } from '../airportService';
import { getDistanceFromLatLonInKm } from '../../utils/geoUtils';

const EARTH_CIRCUMFERENCE_KM = 40075;

export const COUNTRY_LABELS = {
    TW: '台灣', JP: '日本', KR: '韓國', TH: '泰國', SG: '新加坡', HK: '香港', MO: '澳門',
    VN: '越南', MY: '馬來西亞', PH: '菲律賓', ID: '印尼', CN: '中國',
    US: '美國', CA: '加拿大', AU: '澳洲', NZ: '紐西蘭',
    GB: '英國', FR: '法國', DE: '德國', IT: '義大利', ES: '西班牙', CH: '瑞士',
    NL: '荷蘭', AT: '奧地利', CZ: '捷克', IS: '冰島', NO: '挪威', SE: '瑞典', FI: '芬蘭',
};

export function countryCodeToFlag(cc) {
    const code = String(cc || '').trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(code)) return '🌍';
    return String.fromCodePoint(...[...code].map((c) => 0x1F1E6 + c.charCodeAt(0) - 65));
}

const regionDisplayCache = new Map();

export function getCountryDisplayName(cc, lang = 'zh-TW') {
    const code = String(cc || '').trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(code)) return COUNTRY_LABELS[code] || code;
    const normalizedLang = lang === 'en' ? 'en' : lang === 'ja' ? 'ja' : 'zh-TW';
    if (normalizedLang === 'zh-TW' && COUNTRY_LABELS[code]) {
        return COUNTRY_LABELS[code];
    }
    try {
        if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
            let dn = regionDisplayCache.get(normalizedLang);
            if (!dn) {
                dn = new Intl.DisplayNames([normalizedLang], { type: 'region' });
                regionDisplayCache.set(normalizedLang, dn);
            }
            const resolved = dn.of(code);
            if (resolved && resolved !== code) return resolved;
        }
    } catch {
        // fallback below
    }
    return COUNTRY_LABELS[code] || code;
}

/**
 * 彙算跨旅程世界足跡與飛行數據
 */
export async function computeAtlasStats({ trips = [], tickets = [], hotels = [], reservations = [], manualBucket = [] }) {
    const visitedCountries = new Set();
    const visitedAirports = new Map();
    const airlineCounts = new Map();
    let totalFlightKm = 0;
    let totalSegments = 0;
    let totalSpendTWD = 0;
    const seenFlightKeys = new Set();

    for (const t of Array.isArray(tickets) ? tickets : []) {
        if (!t) continue;
        totalSpendTWD += Number(t.priceTWD) || 0;
        const airline = String(t.airline || '').trim();
        if (airline) airlineCounts.set(airline, (airlineCounts.get(airline) || 0) + 1);

        const fromAp = await getAirport(t.departRegion).catch(() => null);
        const toAp = await getAirport(t.returnRegion).catch(() => null);

        if (fromAp?.country) visitedCountries.add(fromAp.country.toUpperCase());
        if (toAp?.country) visitedCountries.add(toAp.country.toUpperCase());
        if (fromAp?.iata) visitedAirports.set(fromAp.iata, fromAp);
        if (toAp?.iata) visitedAirports.set(toAp.iata, toAp);

        if (fromAp && toAp) {
            const legKm = getDistanceFromLatLonInKm(fromAp.lat, fromAp.lng, toAp.lat, toAp.lng) || 0;
            if (t.outboundDate) {
                seenFlightKeys.add(`${fromAp.iata}-${toAp.iata}-${String(t.outboundDate).slice(0, 10)}`);
                totalFlightKm += legKm;
                totalSegments += 1;
            }
            if (t.inboundDate && t.type !== 'oneway') {
                seenFlightKeys.add(`${toAp.iata}-${fromAp.iata}-${String(t.inboundDate).slice(0, 10)}`);
                totalFlightKm += legKm;
                totalSegments += 1;
            }
        }
    }

    // PO-02：納入 STORES.RESERVATIONS 中透過 PDF/PKPass 匯入之航班（依航段＋日期去重，避免與舊機票重複計數）
    for (const r of Array.isArray(reservations) ? reservations : []) {
        if (!r || String(r.type || '').toLowerCase() !== 'flight') continue;
        const fd = r.flightDetails || {};
        const dep = fd.from || r.departureAirport || '';
        const arr = fd.to || r.arrivalAirport || '';
        const depDate = String(fd.departureTime || r.departureTime || r.startDate || r.date || '').slice(0, 10);
        const fromAp = await getAirport(dep).catch(() => null);
        const toAp = await getAirport(arr).catch(() => null);
        if (fromAp?.country) visitedCountries.add(fromAp.country.toUpperCase());
        if (toAp?.country) visitedCountries.add(toAp.country.toUpperCase());
        if (fromAp?.iata) visitedAirports.set(fromAp.iata, fromAp);
        if (toAp?.iata) visitedAirports.set(toAp.iata, toAp);
        if (fromAp && toAp) {
            const key = `${fromAp.iata}-${toAp.iata}-${depDate}`;
            if (!seenFlightKeys.has(key)) {
                seenFlightKeys.add(key);
                const legKm = getDistanceFromLatLonInKm(fromAp.lat, fromAp.lng, toAp.lat, toAp.lng) || 0;
                totalFlightKm += legKm;
                totalSegments += 1;
                const airline = String(fd.airline || r.airline || '').trim();
                if (airline) airlineCounts.set(airline, (airlineCounts.get(airline) || 0) + 1);
            }
        }
    }

    for (const h of Array.isArray(hotels) ? hotels : []) {
        totalSpendTWD += Number(h?.priceTWD) || 0;
    }

    let totalTripDays = 0;
    for (const trip of Array.isArray(trips) ? trips : []) {
        if (trip?.startDate && trip?.endDate) {
            const s = new Date(trip.startDate);
            const e = new Date(trip.endDate);
            if (!isNaN(s) && !isNaN(e) && e >= s) {
                totalTripDays += Math.round((e - s) / 86400000) + 1;
            }
        }
    }

    const autoVisitedCountries = new Set(visitedCountries);
    const bucketCountries = new Set();
    const excludedCountries = new Set();
    for (const m of Array.isArray(manualBucket) ? manualBucket : []) {
        const cc = String(m?.countryCode || m?.id || '').trim().toUpperCase();
        if (!/^[A-Z]{2}$/.test(cc)) continue;
        if (m.status === 'visited') {
            visitedCountries.add(cc);
        } else if (m.status === 'excluded') {
            excludedCountries.add(cc);
        } else {
            bucketCountries.add(cc);
        }
    }
    // 排除使用者手動移除的國家（含機票自動推導者）
    for (const cc of excludedCountries) {
        visitedCountries.delete(cc);
    }
    // 已造訪自動移出願望清單（訂票後自動畢業）
    for (const cc of visitedCountries) bucketCountries.delete(cc);

    let topAirline = '—';
    let topAirlineCount = 0;
    for (const [name, count] of airlineCounts.entries()) {
        if (count > topAirlineCount) {
            topAirline = name;
            topAirlineCount = count;
        }
    }

    const roundedKm = Math.round(totalFlightKm);
    return {
        totalFlightKm: roundedKm,
        earthLaps: Math.round((roundedKm / EARTH_CIRCUMFERENCE_KM) * 100) / 100,
        totalSegments,
        totalTrips: Array.isArray(trips) ? trips.length : 0,
        totalTripDays,
        totalSpendTWD: Math.round(totalSpendTWD),
        topAirline,
        visitedCountries: Array.from(visitedCountries).sort(),
        autoVisitedCountries: Array.from(autoVisitedCountries).sort(),
        bucketCountries: Array.from(bucketCountries).sort(),
        visitedAirports: Array.from(visitedAirports.values()),
    };
}
