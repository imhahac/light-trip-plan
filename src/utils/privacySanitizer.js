/**
 * privacySanitizer.js
 * F19：公開路線範本市集強制去個資脫敏器（Privacy Sanitizer）
 * - 自動剝離：成員姓名/Email、訂位代號 (PNR)、帳務/費用、私人 R2 URL、電話/護照格式、集合點
 */

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_RE = /(?:\+?\d[\d\s\-()]{7,}\d)/g;
const PASSPORT_RE = /\b[A-Z]{1,2}\d{7,9}\b/g;
const PNR_INLINE_RE = /\b(?:PNR|CONF(?:IRMATION)?|REF|確認碼|訂位代號|予約番号)[:：\s#]*[A-Z0-9]{5,12}\b/gi;

export function sanitizePublicNotes(rawText) {
    return String(rawText || '')
        .replace(EMAIL_RE, '[已隱蔽 Email]')
        .replace(PNR_INLINE_RE, '[已隱蔽代號]')
        .replace(PHONE_RE, '[已隱蔽電話]')
        .replace(PASSPORT_RE, '[已隱蔽證號]')
        .trim();
}

export function sanitizeTripForPublicTemplate(bundle = {}) {
    const srcTrip = bundle.trip || {};
    const safeDays = (Array.isArray(bundle.days) ? bundle.days : []).map((day, dIdx) => ({
        dayIndex: Number.isInteger(day.dayIndex) ? day.dayIndex : dIdx,
        theme: sanitizePublicNotes(day.theme || ''),
        places: (Array.isArray(day.places) ? day.places : []).map((p, pIdx) => ({
            name: sanitizePublicNotes(p.name || ''),
            time: String(p.time || '').slice(0, 5),
            durationMin: Number(p.durationMin) > 0 ? Number(p.durationMin) : 60,
            category: String(p.category || ''),
            lat: p.lat ?? null,
            lng: p.lng ?? null,
            address: sanitizePublicNotes(p.address || ''),
            notes: sanitizePublicNotes(p.notes || ''),
            orderIndex: p.orderIndex ?? pIdx,
        })),
    }));

    return {
        schemaVersion: 2,
        isPublicTemplate: true,
        sanitizedAt: new Date().toISOString(),
        trip: {
            title: sanitizePublicNotes(srcTrip.title || '精選公開路線'),
            destination: sanitizePublicNotes(srcTrip.destination || ''),
            baseCurrency: String(srcTrip.baseCurrency || 'JPY').toUpperCase(),
            totalDays: Math.max(1, safeDays.length),
            // 嚴格移除：members, memberProfiles, meetingPoints, shoppingList, budget, syncChannel
        },
        days: safeDays,
        // 嚴格移除：reservations, expenses, settlementLogs, tickets, hotels, media/R2 links
    };
}
