/**
 * icsExportService.js
 * RFC 5545 標準 iCalendar (.ics) 行事曆格式產生與匯出服務
 * 支援將旅程、航班、火車、住宿、景點與待辦事項匯出為行事曆事件，
 * 可一鍵匯入 Apple Calendar、Google Calendar、Outlook 或訂閱。
 */

import { ALL_MEMBERS_VALUE, matchesMemberPerspective } from '../../utils/memberFilter';

function nextDayYmd(dateStr) {
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}/.test(dateStr)) return dateStr;
    const d = new Date(`${dateStr.slice(0, 10)}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return dateStr.slice(0, 10);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
}

function parseIsoOrSpaceDateTime(raw) {
    const s = String(raw || '').trim();
    const m = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}:\d{2})/);
    if (m) {
        return { date: m[1], time: m[2].padStart(5, '0') };
    }
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
        return { date: s.slice(0, 10), time: null };
    }
    return { date: '', time: null };
}

function addMinutesClamped(hhmm, minutesToAdd = 60) {
    const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return '10:00';
    const total = Math.min(23 * 60 + 59, Math.max(0, Number(m[1]) * 60 + Number(m[2]) + minutesToAdd));
    const hh = Math.floor(total / 60);
    const mm = total % 60;
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function formatIcsDateTime(dateStr, timeStr = null) {
    if (!dateStr) return null;
    const cleanDate = dateStr.replace(/[-:]/g, '');

    if (!timeStr) {
        // 全天事件 VALUE=DATE
        return `;VALUE=DATE:${cleanDate}`;
    }

    const cleanTime = timeStr.replace(/[-:]/g, '').padEnd(6, '0').slice(0, 6);
    return `:${cleanDate}T${cleanTime}`;
}

function escapeIcsText(text = '') {
    if (!text) return '';
    return text
        .replace(/\\/g, '\\\\')
        .replace(/;/g, '\\;')
        .replace(/,/g, '\\,')
        .replace(/\r?\n/g, '\\n');
}

/**
 * 產出符合 RFC 5545 標準的 iCalendar 字串
 * @param {Object} trip
 * @param {Array<Object>} dayPlans
 * @param {Array<Object>} reservations
 * @param {Array<Object>} todos
 * @returns {string}
 */
export function generateTripIcs(trip, dayPlans = [], reservations = [], todos = [], options = {}) {
    const memberFilter = options?.memberFilter || ALL_MEMBERS_VALUE;
    const isMemberScoped = memberFilter && memberFilter !== ALL_MEMBERS_VALUE;
    const calTitle = isMemberScoped
        ? `${trip?.title || '旅遊行程'} (${memberFilter})`
        : (trip?.title || '旅遊行程');
    const scopedReservations = isMemberScoped
        ? (reservations || []).filter((r) => matchesMemberPerspective(r, memberFilter))
        : (reservations || []);
    const lines = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//TREK//Travel Planner//EN',
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH',
        `X-WR-CALNAME:${escapeIcsText(calTitle)}`,
        'X-WR-TIMEZONE:Asia/Taipei'
    ];

    const nowStamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';

    // 1. 匯出預訂憑證 (航班、火車、住宿、票券)
    scopedReservations.forEach((res, index) => {
        const uid = `res_${res.id || index}@trek.app`;
        const resType = (res.type || '').toLowerCase();

        if (resType === 'flight') {
            // 航班航段
            const fd = res.flightDetails || {};
            const depCode = fd.from || res.departureAirport || 'DEP';
            const arrCode = fd.to || res.arrivalAirport || 'ARR';
            const flightAirline = fd.airline || res.airline || '';
            const flightNum = fd.flightNumber || res.flightNumber || res.title || '';
            const flightNo = `${flightAirline} ${flightNum}`.trim() || '航班';

            const rawDepTime = fd.departureTime || res.departureTime || res.startDate || res.date || '';
            const rawArrTime = fd.arrivalTime || res.arrivalTime || res.endDate || rawDepTime;

            const parsedDep = parseIsoOrSpaceDateTime(rawDepTime);
            const parsedArr = parseIsoOrSpaceDateTime(rawArrTime);
            const depDate = parsedDep.date || res.date;
            const depTime = parsedDep.time;
            const arrDate = parsedArr.date || depDate;
            const arrTime = parsedArr.time || depTime;

            lines.push('BEGIN:VEVENT');
            lines.push(`UID:${uid}`);
            lines.push(`DTSTAMP:${nowStamp}`);
            lines.push(`SUMMARY:✈️ ${escapeIcsText(flightNo)} (${depCode} ➔ ${arrCode})`);
            if (depDate) lines.push(`DTSTART${formatIcsDateTime(depDate, depTime)}`);
            if (arrDate) {
                lines.push(depTime
                    ? `DTEND${formatIcsDateTime(arrDate, arrTime || depTime)}`
                    : `DTEND${formatIcsDateTime(nextDayYmd(arrDate))}`);
            }
            lines.push(`LOCATION:${escapeIcsText(depCode)}`);
            lines.push(`DESCRIPTION:${escapeIcsText(`訂位代碼 (PNR): ${res.confirmationCode || '無'}\n座位: ${res.seatNumber || '未指定'}\n航廈: ${fd.departureTerminal || res.departureTerminal || '-'}`)}`);
            lines.push('STATUS:CONFIRMED');
            lines.push('END:VEVENT');
        } else if (resType === 'hotel' || resType === 'accommodation') {
            // 飯店住宿 (跨日全天事件，RFC 5545 DTEND 為排他日)
            const ad = res.accommodationDetails || {};
            const hotelTitle = ad.name || res.title || res.hotelName || '飯店';
            const checkIn = ad.checkInDate || res.checkInDate || (res.startDate ? res.startDate.slice(0, 10) : res.date);
            const rawCheckOut = ad.checkOutDate || res.checkOutDate || (res.endDate ? res.endDate.slice(0, 10) : checkIn);
            const checkOut = rawCheckOut && checkIn && rawCheckOut <= checkIn ? nextDayYmd(checkIn) : rawCheckOut;
            const address = ad.address || res.address || '';

            lines.push('BEGIN:VEVENT');
            lines.push(`UID:${uid}`);
            lines.push(`DTSTAMP:${nowStamp}`);
            lines.push(`SUMMARY:🏨 住宿: ${escapeIcsText(hotelTitle)}`);
            if (checkIn) lines.push(`DTSTART${formatIcsDateTime(checkIn)}`);
            if (checkOut) lines.push(`DTEND${formatIcsDateTime(checkOut)}`);
            if (address) lines.push(`LOCATION:${escapeIcsText(address)}`);
            lines.push(`DESCRIPTION:${escapeIcsText(`確認號: ${res.confirmationCode || '無'}\n房型: ${res.roomType || '-'}`)}`);
            lines.push('STATUS:CONFIRMED');
            lines.push('END:VEVENT');
        } else {
            // 其他票券或活動（全天 DTEND 為次日）
            const actDate = res.date || (res.startDate ? res.startDate.slice(0, 10) : trip?.startDate);
            lines.push('BEGIN:VEVENT');
            lines.push(`UID:${uid}`);
            lines.push(`DTSTAMP:${nowStamp}`);
            lines.push(`SUMMARY:🎟️ ${escapeIcsText(res.title || '活動預訂')}`);
            if (actDate) lines.push(`DTSTART${formatIcsDateTime(actDate)}`);
            if (actDate) lines.push(`DTEND${formatIcsDateTime(nextDayYmd(actDate))}`);
            lines.push(`DESCRIPTION:${escapeIcsText(`確認號: ${res.confirmationCode || '無'}`)}`);
            lines.push('END:VEVENT');
        }
    });

    // 2. 匯出每日規劃景點（尊重實際 place.time / durationMin，並防超過 23:59 溢出）
    dayPlans.forEach((plan, pIdx) => {
        const rawPlaces = plan.places || [];
        const places = isMemberScoped
            ? rawPlaces.filter((p) => matchesMemberPerspective(p, memberFilter))
            : rawPlaces;
        places.forEach((place, plIdx) => {
            const uid = `place_${plan.id || pIdx}_${place.id || plIdx}@trek.app`;
            const planDate = plan.date;

            lines.push('BEGIN:VEVENT');
            lines.push(`UID:${uid}`);
            lines.push(`DTSTAMP:${nowStamp}`);
            lines.push(`SUMMARY:📍 ${escapeIcsText(place.name || '景點參訪')}`);
            if (planDate) {
                const rawStart = String(place.time || '').trim();
                const startMin = /^\d{1,2}:\d{2}/.test(rawStart)
                    ? Math.min(23 * 60 + 50, Number(rawStart.split(':')[0]) * 60 + Number(rawStart.split(':')[1]))
                    : Math.min(22 * 60, 10 * 60 + plIdx * 90);
                const startHh = String(Math.floor(startMin / 60)).padStart(2, '0');
                const startMm = String(startMin % 60).padStart(2, '0');
                const startTime = `${startHh}:${startMm}`;
                const dwell = Number(place.durationMin) > 0 ? Math.min(720, Number(place.durationMin)) : 60;
                const endTime = addMinutesClamped(startTime, dwell);

                lines.push(`DTSTART${formatIcsDateTime(planDate, startTime)}`);
                lines.push(`DTEND${formatIcsDateTime(planDate, endTime)}`);
            }
            if (place.address) lines.push(`LOCATION:${escapeIcsText(place.address)}`);
            if (place.notes) lines.push(`DESCRIPTION:${escapeIcsText(place.notes)}`);
            lines.push('END:VEVENT');
        });
    });

    // 3. 匯出待辦截止日（全天 DTEND 為排他次日）
    todos.forEach((todo, idx) => {
        if (!todo || !todo.dueDate || todo.completed || todo.isDone || todo.done) return;
        if (memberFilter && todo.assignee && String(todo.assignee).trim() !== String(memberFilter).trim()) return;
        const uid = `todo_${todo.id || idx}@trek.app`;
        lines.push('BEGIN:VEVENT');
        lines.push(`UID:${uid}`);
        lines.push(`DTSTAMP:${nowStamp}`);
        lines.push(`SUMMARY:⏰ 待辦: ${escapeIcsText(todo.title)}`);
        lines.push(`DTSTART${formatIcsDateTime(todo.dueDate)}`);
        lines.push(`DTEND${formatIcsDateTime(nextDayYmd(todo.dueDate))}`);
        lines.push(`DESCRIPTION:${escapeIcsText(`優先級: ${todo.priority} | 負責人: ${todo.assignee || '未指派'}`)}`);
        lines.push('END:VEVENT');
    });

    lines.push('END:VCALENDAR');
    return lines.join('\r\n');
}

/**
 * 將多趟旅程合併匯出為單一 RFC 5545 .ics 行事曆訂閱檔 (Across All Trips ICS)
 * @param {Array<Object>} trips
 * @param {Array<Object>} allDayPlans
 * @param {Array<Object>} allReservations
 * @param {Array<Object>} allTodos
 */
export function generateAllTripsIcs(trips = [], allDayPlans = [], allReservations = [], allTodos = []) {
    const header = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//LightTripPlan//All Trips Calendar//EN',
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH',
        'X-WR-CALNAME:Light Trip Plan (All Trips)',
        'X-WR-TIMEZONE:Asia/Taipei',
    ];

    const eventBlocks = [];
    for (const trip of trips) {
        if (!trip?.id) continue;
        const tripDays = allDayPlans.filter((d) => d.tripId === trip.id);
        const tripRes = allReservations.filter((r) => r.tripId === trip.id);
        const tripTodos = allTodos.filter((t) => t.tripId === trip.id);
        const singleIcs = generateTripIcs(trip, tripDays, tripRes, tripTodos);
        const matches = singleIcs.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g);
        if (matches) {
            eventBlocks.push(...matches);
        }
    }

    return [...header, ...eventBlocks, 'END:VCALENDAR'].join('\r\n');
}

/**
 * 觸發瀏覽器下載 .ics 檔案
 * @param {string} filename
 * @param {string} icsContent
 */
export function downloadIcsFile(filename = 'itinerary.ics', icsContent = '') {
    const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename.endsWith('.ics') ? filename : `${filename}.ics`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
