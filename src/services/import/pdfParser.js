/**
 * pdfParser.js
 * 純前端 PDF 電子機票與飯店憑證結構化智能解析器
 * - 採用 pdfjs-dist + 本地打包 pdf.worker.min.mjs (?url)，避免跨網域 CDN Worker 載入失敗
 * - 保留換行結構以利精準欄位抽取
 * - 支援中/英/日電子機票、飯店憑證、鐵路票券，並提供 Workers AI 結果標準化
 */

import { logger } from '../../utils/logger';

const AIRLINE_NAMES = {
    CI: '中華航空 China Airlines',
    BR: '長榮航空 EVA Air',
    JX: '星宇航空 STARLUX',
    IT: '台灣虎航 Tigerair Taiwan',
    AE: '華信航空 Mandarin Airlines',
    B7: '立榮航空 UNI Air',
    JL: '日本航空 JAL',
    NH: '全日空 ANA',
    MM: '樂桃航空 Peach',
    GK: '捷星日本 Jetstar Japan',
    BC: '天馬航空 Skymark',
    '7G': '星悅航空 StarFlyer',
    CX: '國泰航空 Cathay Pacific',
    HX: '香港航空 Hong Kong Airlines',
    UO: '香港快運 HK Express',
    HB: '大灣區航空 Greater Bay Airlines',
    SQ: '新加坡航空 Singapore Airlines',
    TR: '酷航 Scoot',
    KE: '大韓航空 Korean Air',
    OZ: '韓亞航空 Asiana Airlines',
    '7C': '濟州航空 Jeju Air',
    LJ: '真航空 Jin Air',
    TW: '德威航空 T\'way Air',
    BX: '釜山航空 Air Busan',
    TG: '泰國國際航空 Thai Airways',
    FD: '泰國亞洲航空 Thai AirAsia',
    XJ: '泰國全亞洲航空 Thai AirAsia X',
    VZ: '泰越捷航空 Thai Vietjet',
    VN: '越南航空 Vietnam Airlines',
    VJ: '越捷航空 VietJet Air',
    PR: '菲律賓航空 Philippine Airlines',
    MH: '馬來西亞航空 Malaysia Airlines',
    AK: '亞洲航空 AirAsia',
    D7: '全亞洲航空 AirAsia X',
    QF: '澳洲航空 Qantas',
    JQ: '捷星航空 Jetstar',
    UA: '聯合航空 United Airlines',
    AA: '美國航空 American Airlines',
    DL: '達美航空 Delta Air Lines',
    AC: '加拿大航空 Air Canada',
    BA: '英國航空 British Airways',
    AF: '法國航空 Air France',
    LH: '漢莎航空 Lufthansa',
    KL: '荷蘭皇家航空 KLM',
    EK: '阿聯酋航空 Emirates',
    QR: '卡達航空 Qatar Airways',
    EY: '阿提哈德航空 Etihad Airways',
    TK: '土耳其航空 Turkish Airlines',
    CA: '中國國際航空 Air China',
    MU: '中國東方航空 China Eastern',
    CZ: '中國南方航空 China Southern',
    NX: '澳門航空 Air Macau',
};

const KNOWN_AIRLINE_CODES = Object.keys(AIRLINE_NAMES);

const MAJOR_IATA_CODES = new Set([
    // Taiwan
    'TPE', 'TSA', 'KHH', 'RMQ', 'TNN', 'KNH', 'MZG', 'TTT', 'HUN',
    // Japan
    'NRT', 'HND', 'KIX', 'ITM', 'UKB', 'NGO', 'FUK', 'CTS', 'OKA', 'SDJ', 'HIJ', 'KOJ', 'KMJ', 'NGS', 'OIT', 'TAK', 'MYJ', 'OKJ', 'KMQ', 'TOY', 'AOJ', 'AXT', 'HKD', 'AKJ', 'MMB', 'KUH', 'OBO', 'ISG', 'MMY', 'FSZ', 'IBR', 'KIJ',
    // Korea
    'ICN', 'GMP', 'PUS', 'CJU', 'TAE', 'CJJ',
    // Hong Kong / Macau / China
    'HKG', 'MFM', 'PVG', 'SHA', 'PEK', 'PKX', 'CAN', 'SZX', 'CTU', 'TFU', 'CKG', 'XMN', 'HGH', 'NKG', 'XIY', 'WUH', 'KMG', 'CSX', 'TAO', 'DLC',
    // Southeast Asia
    'SIN', 'BKK', 'DMK', 'CNX', 'HKT', 'KBV', 'USM', 'KUL', 'PEN', 'BKI', 'LGK', 'SGN', 'HAN', 'DAD', 'PQC', 'CXR', 'MNL', 'CEB', 'CRK', 'CGK', 'DPS', 'SUB', 'RGN', 'PNH', 'REP', 'VTE', 'BWN',
    // Europe
    'LHR', 'LGW', 'STN', 'MAN', 'EDI', 'CDG', 'ORY', 'NCE', 'FRA', 'MUC', 'BER', 'DUS', 'HAM', 'AMS', 'BRU', 'ZRH', 'GVA', 'VIE', 'PRG', 'WAW', 'BUD', 'FCO', 'MXP', 'VCE', 'NAP', 'BCN', 'MAD', 'LIS', 'OPO', 'ATH', 'IST', 'SAW', 'CPH', 'ARN', 'OSL', 'HEL', 'DUB', 'KEF',
    // North America
    'LAX', 'SFO', 'SEA', 'JFK', 'EWR', 'LGA', 'ORD', 'DFW', 'ATL', 'MIA', 'BOS', 'IAD', 'DCA', 'LAS', 'PHX', 'DEN', 'MSP', 'DTW', 'IAH', 'HNL', 'OGG', 'ANC', 'ONT', 'YVR', 'YYZ', 'YUL', 'YYC', 'MEX', 'CUN',
    // Oceania & Middle East
    'SYD', 'MEL', 'BNE', 'PER', 'ADL', 'OOL', 'CNS', 'AKL', 'CHC', 'ZQN', 'WLG', 'DXB', 'AUH', 'DOH', 'RUH', 'JED', 'TLV', 'CAI',
]);

const NON_IATA_WORDS = new Set([
    'THE', 'AND', 'FOR', 'NOT', 'TAX', 'FEE', 'USD', 'TWD', 'JPY', 'EUR', 'HKD', 'KRW', 'SGD', 'THB', 'GBP', 'AUD', 'CAD', 'CNY', 'RMB',
    'PNR', 'EST', 'UTC', 'GMT', 'JST', 'CST', 'PST', 'PDT', 'EDT', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN',
    'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC',
    'AIR', 'FLY', 'JET', 'ALL', 'ONE', 'WAY', 'BAG', 'MAX', 'MIN', 'STD', 'ETA', 'ETD', 'SEQ', 'REF', 'PDF', 'URL', 'WWW', 'COM', 'NET', 'ORG',
    'INC', 'LTD', 'TEL', 'FAX', 'EXT', 'MRS', 'CHD', 'INF', 'ADT', 'PAX', 'VIP', 'ECO', 'BIZ', 'YES', 'NON', 'PER', 'DAY', 'HRS', 'MIN', 'SEC',
    'DEP', 'ARR', 'FLT', 'TKT', 'SSR', 'OSI', 'DOC', 'IDN', 'PIN', 'APP', 'WEB', 'MAP', 'BUS', 'CAR', 'TAX', 'VAT', 'NET', 'DUE', 'PAY',
]);

const MONTH_MAP = {
    JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06',
    JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12',
};

function pad2(n) {
    return String(n).padStart(2, '0');
}

/**
 * 解析各種電子機票 / 訂房常見日期格式，回傳 YYYY-MM-DD
 */
export function parseFlexibleDate(str) {
    if (!str) return '';
    const s = String(str).trim();

    // 1. YYYY-MM-DD or YYYY/MM/DD or YYYY.MM.DD
    let m = s.match(/\b(20[2-3]\d)[\/\-.\s年](0?[1-9]|1[0-2])[\/\-.\s月](0?[1-9]|[12]\d|3[01])日?\b/);
    if (m) return `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`;

    // 2. DD MMM YYYY or DDMMMYYYY or DD MMM YY (e.g. 23 DEC 2026, 23DEC2026, 01APR25)
    m = s.match(/\b(0?[1-9]|[12]\d|3[01])\s*[-]?\s*(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\s*[-]?\s*(20[2-3]\d|[2-3]\d)\b/i);
    if (m) {
        const year = m[3].length === 2 ? `20${m[3]}` : m[3];
        const month = MONTH_MAP[m[2].slice(0, 3).toUpperCase()];
        if (month) return `${year}-${month}-${pad2(m[1])}`;
    }

    // 3. MMM DD, YYYY (e.g. Dec 23, 2026)
    m = s.match(/\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\.?\s+(0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?[,\s]+(20[2-3]\d)\b/i);
    if (m) {
        const month = MONTH_MAP[m[1].slice(0, 3).toUpperCase()];
        if (month) return `${m[3]}-${month}-${pad2(m[2])}`;
    }

    return '';
}

function extractAllDates(text) {
    const found = [];
    const seen = new Set();
    const patterns = [
        /\b(20[2-3]\d)[\/\-.年](0?[1-9]|1[0-2])[\/\-.月](0?[1-9]|[12]\d|3[01])日?\b/g,
        /\b(0?[1-9]|[12]\d|3[01])\s*[-]?\s*(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\s*[-]?\s*(20[2-3]\d|[2-3]\d)\b/gi,
        /\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\.?\s+(0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?[,\s]+(20[2-3]\d)\b/gi,
    ];
    for (const re of patterns) {
        let m;
        while ((m = re.exec(text)) !== null) {
            const iso = parseFlexibleDate(m[0]);
            if (iso && !seen.has(iso)) {
                seen.add(iso);
                found.push(iso);
            }
        }
    }
    return found;
}

function extractPriceAndCurrency(text) {
    // 優先找 Total / 總計 / 金額 / Fare 附近的數字與幣別
    const anchored = text.match(
        /(?:Total(?:\s+(?:Price|Fare|Amount|Payment))?|Grand\s+Total|Amount\s+Paid|總金額|總計|應付金額|實付金額|合計|総額)[^\n\r0-9]{0,20}?(TWD|NT\$|JPY|USD|US\$|EUR|HKD|KRW|SGD|THB|GBP|¥|￥|\$)?\s*([0-9]{1,3}(?:,[0-9]{3})+(?:\.\d{1,2})?|[0-9]{2,7}(?:\.\d{1,2})?)\s*(TWD|JPY|USD|EUR|HKD|KRW|SGD|THB|GBP|元|円)?/i
    );
    if (anchored) {
        const rawCur = (anchored[1] || anchored[3] || '').toUpperCase();
        const amount = Number(String(anchored[2]).replace(/,/g, ''));
        if (Number.isFinite(amount) && amount > 0) {
            return { cost: amount, currency: normalizeCurrency(rawCur) };
        }
    }
    // 次要：找明確幣別代碼 + 金額
    const generic = text.match(/\b(TWD|NT\$|JPY|USD|US\$|EUR|HKD|KRW|SGD|THB)\s*([0-9]{1,3}(?:,[0-9]{3})+(?:\.\d{1,2})?|[0-9]{3,7}(?:\.\d{1,2})?)/i);
    if (generic) {
        const amount = Number(String(generic[2]).replace(/,/g, ''));
        if (Number.isFinite(amount) && amount > 0) {
            return { cost: amount, currency: normalizeCurrency(generic[1]) };
        }
    }
    return { cost: 0, currency: '' };
}

function normalizeCurrency(raw) {
    const c = String(raw || '').trim().toUpperCase();
    if (!c) return '';
    if (c === 'NT$' || c === '元' || c === 'NTD') return 'TWD';
    if (c === '¥' || c === '￥' || c === '円') return 'JPY';
    if (c === 'US$' || c === '$') return 'USD';
    if (['TWD', 'JPY', 'USD', 'EUR', 'HKD', 'KRW', 'SGD', 'THB', 'GBP', 'AUD', 'CAD'].includes(c)) return c;
    return '';
}

function extractFlightNumbers(text) {
    const flights = [];
    const seen = new Set();

    // 1. 關鍵字錨定：Flight: CI 100 / 航班編號：BR198 / 便名 JX800
    const anchoredRe = /(?:Flight(?:\s*(?:No\.?|Number))?|航班(?:編號|號碼)?|便名)\s*[:#：]?\s*([A-Z]{2}|[A-Z]\d|\d[A-Z])\s*-?\s*(\d{1,4})\b/gi;
    let m;
    while ((m = anchoredRe.exec(text)) !== null) {
        const airline = m[1].toUpperCase();
        const num = `${airline}${m[2]}`;
        if (!seen.has(num)) {
            seen.add(num);
            flights.push({ airline, flightNumber: num });
        }
    }

    // 2. 已知航空公司 2 碼 IATA 代碼 + 1~4 位數字
    const knownRe = new RegExp(`\\b(${KNOWN_AIRLINE_CODES.join('|')})\\s*-?\\s*(\\d{1,4})\\b`, 'g');
    while ((m = knownRe.exec(text)) !== null) {
        const airline = m[1].toUpperCase();
        const num = `${airline}${m[2]}`;
        if (!seen.has(num)) {
            seen.add(num);
            flights.push({ airline, flightNumber: num });
        }
    }

    return flights;
}

function extractIataAirports(text) {
    const airports = [];
    const pushAirport = (code) => {
        const c = String(code || '').toUpperCase();
        if (c.length === 3 && !NON_IATA_WORDS.has(c) && !airports.includes(c)) {
            airports.push(c);
        }
    };

    // 1. 明確航線箭頭：TPE → NRT / TPE -> NRT / TPE - NRT / TPE to NRT
    const routeRe = /\b([A-Z]{3})\s*(?:→|->|➔|✈|=>|–|—|to)\s*([A-Z]{3})\b/g;
    let m;
    while ((m = routeRe.exec(text)) !== null) {
        if (MAJOR_IATA_CODES.has(m[1]) || MAJOR_IATA_CODES.has(m[2])) {
            pushAirport(m[1]);
            pushAirport(m[2]);
        }
    }

    // 2. 括號內 3 碼機場代碼：Taipei (TPE) / 成田國際機場 (NRT)
    const parenRe = /[\(（]([A-Z]{3})[\)）]/g;
    while ((m = parenRe.exec(text)) !== null) {
        if (!NON_IATA_WORDS.has(m[1])) {
            pushAirport(m[1]);
        }
    }

    // 3. 常見全球機場 3 碼清單比對
    const wordRe = /\b([A-Z]{3})\b/g;
    while ((m = wordRe.exec(text)) !== null) {
        if (MAJOR_IATA_CODES.has(m[1])) {
            pushAirport(m[1]);
        }
    }

    return airports;
}

function extractPnr(text, mode = 'flight') {
    const patterns = mode === 'hotel'
        ? [
            /(?:Confirmation\s*(?:Number|No\.?|Code|ID)|Booking\s*(?:Number|ID|Ref(?:erence)?)|PIN\s*code|預訂編號|訂房編號|預約編號|確認碼|確認編號|予約番号|確認番号)\s*[:#：]?\s*([A-Z0-9][A-Z0-9.\-]{3,20})/i,
        ]
        : [
            /(?:Booking\s*Ref(?:erence)?|Record\s*Locator|Confirmation\s*(?:Code|Number|No\.?)|Reservation\s*(?:Code|Number)|PNR|訂位代碼|訂位代號|訂位編號|預約編號|予約番号|確認番号)\s*[\(\)（）:#：]*\s*([A-Z0-9]{5,10})\b/i,
        ];

    for (const re of patterns) {
        const m = text.match(re);
        if (m && m[1]) {
            const candidate = m[1].trim().toUpperCase();
            // 排除純英文一般單字（如 NUMBER / CODE / STATUS）
            if (!['NUMBER', 'STATUS', 'FLIGHT', 'TICKET', 'ISSUED', 'ONLINE'].includes(candidate)) {
                return candidate;
            }
        }
    }
    return '';
}

function extractPassengers(text) {
    const passengers = [];
    const re = /(?:Passenger(?:\s*Name)?|Traveller|Guest\s*Name|旅客姓名|乘客姓名|宿泊者名)\s*[:：]?\s*([A-Z][A-Z\s\/\-]{2,40}|[\u4e00-\u9fff]{2,6})/gi;
    let m;
    while ((m = re.exec(text)) !== null) {
        const name = m[1].trim().replace(/\s+/g, ' ');
        if (name && !passengers.includes(name) && passengers.length < 6) {
            passengers.push(name);
        }
    }
    return passengers;
}

/**
 * 純前端從 PDF 抽出前 10 頁純文字（保留換行）
 */
export async function extractTextFromPDF(file) {
    try {
        const arrayBuffer = await file.arrayBuffer();
        const pdfjs = await import('pdfjs-dist');

        // 優先使用 Vite 本地打包的 Worker URL，徹底避免跨網域 CDN ES Module Worker 被瀏覽器/CSP 封鎖
        if (!pdfjs.GlobalWorkerOptions.workerSrc) {
            const workerMod = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
            if (workerMod?.default) {
                pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default;
            } else {
                throw new Error('PDF Worker 模組載入失敗，請重新整理頁面後再試');
            }
        }

        const loadingTask = pdfjs.getDocument({ data: arrayBuffer });
        const pdfDoc = await loadingTask.promise;

        let fullText = '';
        let pageCount = 0;
        try {
            pageCount = pdfDoc.numPages;
            const maxPages = Math.min(pageCount, 10);
            const pages = [];
            for (let i = 1; i <= maxPages; i++) {
                const page = await pdfDoc.getPage(i);
                try {
                    const textContent = await page.getTextContent();
                    let pageStr = '';
                    for (const item of textContent.items) {
                        const str = item.str || '';
                        pageStr += str + (item.hasEOL ? '\n' : ' ');
                    }
                    pages.push(pageStr.trim());
                } finally {
                    if (typeof page.cleanup === 'function') page.cleanup();
                }
            }
            fullText = pages.join('\n\n').trim();
            logger.info(`Extracted ${fullText.length} characters from PDF (${maxPages}/${pageCount} pages)`);
        } finally {
            if (typeof pdfDoc.destroy === 'function') {
                await pdfDoc.destroy().catch(() => {});
            }
        }
        return { ok: true, text: fullText, pageCount };
    } catch (err) {
        logger.error('PDF text extraction failed:', err);
        const msg = err?.name === 'PasswordException'
            ? '此 PDF 設有密碼保護，無法自動讀取，請先解除密碼或手動輸入'
            : (err?.message || 'PDF 讀取失敗');
        return { ok: false, error: msg };
    }
}

export async function parsePDFDocument(file) {
    const extracted = await extractTextFromPDF(file);
    if (!extracted.ok) {
        return { success: false, error: extracted.error };
    }
    return extractReservationFromText(extracted.text, file.name);
}

/**
 * 將 Cloudflare Workers AI (/api/v1/ai/parse-booking) 回傳的 JSON 標準化為 Reservation 草稿
 */
export function normalizeAiBookingResult(parsed, fallbackFileName = '') {
    if (!parsed || typeof parsed !== 'object') return null;

    const cleanName = fallbackFileName.replace(/\.(pdf|eml|html?|txt)$/i, '').trim();
    const tickets = Array.isArray(parsed.tickets) ? parsed.tickets.filter(Boolean) : [];
    const hotels = Array.isArray(parsed.hotels) ? parsed.hotels.filter(Boolean) : [];
    const activities = Array.isArray(parsed.activities) ? parsed.activities.filter(Boolean) : [];

    if (tickets.length > 0) {
        const primary = tickets[0];
        const category = String(primary.category || 'flight').toLowerCase();
        const isTrain = category === 'train';
        const flightNo = String(primary.flightNumber || '').replace(/\s+/g, '').toUpperCase();
        const from = String(primary.from || '').trim().toUpperCase();
        const to = String(primary.to || '').trim().toUpperCase();
        const routeStr = from && to ? `(${from} → ${to})` : '';

        // 若有多段去回程航班，整理在 notes 中方便檢視
        const extraLegs = tickets.slice(1).map((leg) => {
            const lf = String(leg.flightNumber || '').replace(/\s+/g, '');
            const lRoute = leg.from && leg.to ? `${leg.from}→${leg.to}` : '';
            const lDate = [leg.departureDate, leg.departureTime].filter(Boolean).join(' ');
            return [lf, lRoute, lDate].filter(Boolean).join(' · ');
        }).filter(Boolean);

        const baseNotes = String(primary.notes || '').trim();
        const legNotes = extraLegs.length > 0 ? `其他航段：${extraLegs.join(' / ')}` : '';
        const notes = [baseNotes, legNotes].filter(Boolean).join('\n');

        const departureDate = parseFlexibleDate(primary.departureDate) || String(primary.departureDate || '').trim();
        const depTimeStr = departureDate && primary.departureTime
            ? `${departureDate}T${String(primary.departureTime).trim()}`
            : (departureDate || String(primary.departureTime || '').trim());
        const arrDate = parseFlexibleDate(primary.arrivalDate) || String(primary.arrivalDate || '').trim();
        const arrTimeStr = arrDate && primary.arrivalTime
            ? `${arrDate}T${String(primary.arrivalTime).trim()}`
            : (arrDate || String(primary.arrivalTime || '').trim());

        const title = isTrain
            ? ([primary.airline || '鐵路票券', routeStr].filter(Boolean).join(' ') || cleanName || '鐵路預訂')
            : ([flightNo || primary.airline, routeStr].filter(Boolean).join(' ') || cleanName || '機票預訂');

        return {
            success: true,
            parsedBy: 'workers-ai',
            type: isTrain ? 'train' : 'flight',
            title,
            confirmationCode: String(primary.confirmationNo || '').trim().toUpperCase(),
            cost: Number(primary.priceTotal) || 0,
            currency: normalizeCurrency(primary.currency) || '',
            notes,
            travellers: primary.passengerName ? [String(primary.passengerName).trim()] : [],
            flightDetails: isTrain ? null : {
                airline: String(primary.airline || AIRLINE_NAMES[flightNo.slice(0, 2)] || '').trim(),
                flightNumber: flightNo,
                from,
                to,
                departureTime: depTimeStr,
                arrivalTime: arrTimeStr,
                seat: String(primary.seat || '').trim(),
                terminal: String(primary.terminal || '').trim(),
            },
            trainDetails: isTrain ? {
                operator: String(primary.airline || '').trim(),
                trainNumber: flightNo,
                from,
                to,
                departureTime: depTimeStr,
                arrivalTime: arrTimeStr,
            } : null,
        };
    }

    if (hotels.length > 0) {
        const h = hotels[0];
        const hotelName = String(h.name || '').trim() || cleanName || '飯店預訂';
        return {
            success: true,
            parsedBy: 'workers-ai',
            type: 'accommodation',
            title: hotelName,
            confirmationCode: String(h.confirmationNo || '').trim(),
            cost: Number(h.priceTotal) || 0,
            currency: normalizeCurrency(h.currency) || '',
            notes: String(h.notes || '').trim(),
            accommodationDetails: {
                name: hotelName,
                address: String(h.address || '').trim(),
                checkInDate: parseFlexibleDate(h.checkIn) || String(h.checkIn || '').trim(),
                checkOutDate: parseFlexibleDate(h.checkOut) || String(h.checkOut || '').trim(),
            },
        };
    }

    if (activities.length > 0) {
        const a = activities[0];
        return {
            success: true,
            parsedBy: 'workers-ai',
            type: 'activity',
            title: String(a.title || '').trim() || cleanName || '活動票券',
            confirmationCode: String(a.confirmationNo || '').trim(),
            cost: Number(a.priceTotal) || 0,
            currency: normalizeCurrency(a.currency) || '',
            notes: String(a.notes || '').trim(),
            activityDetails: {
                name: String(a.title || '').trim(),
                date: parseFlexibleDate(a.startDate) || String(a.startDate || '').trim(),
                time: String(a.time || '').trim(),
                location: String(a.location || '').trim(),
            },
        };
    }

    return null;
}

/**
 * 依據文字內容特徵結構化提取航班、飯店或鐵路資訊（純前端離線引擎）
 */
export function extractReservationFromText(text, fallbackFileName = '') {
    const cleanText = String(text || '').trim();
    if (cleanText.length < 15) {
        return {
            success: false,
            error: 'PDF 未包含可讀取的文字層（可能是掃描檔或圖片型 PDF），請改用文字版電子機票 PDF 或手動新增',
        };
    }

    const cleanFileName = fallbackFileName.replace(/\.(pdf|eml|html?|txt)$/i, '').trim();

    // 1. 計算類別權重（修正：不再因為機票含 "check-in" 而誤判成飯店）
    const flights = extractFlightNumbers(cleanText);
    const airports = extractIataAirports(cleanText);

    let flightScore = 0;
    if (/e-?ticket|electronic\s+ticket|boarding\s+pass|itinerary\s+receipt|電子機票|登機證|行程單/i.test(cleanText)) flightScore += 4;
    if (/\b(?:airline|airways|air\s+lines|flight|pnr|record\s+locator|baggage|terminal)\b|航空公司|航班|航廈|起飛|降落|託運行李/i.test(cleanText)) flightScore += 2;
    if (flights.length > 0) flightScore += 3;
    if (airports.length >= 2) flightScore += 2;

    let hotelScore = 0;
    if (/booking\.com|agoda|airbnb|expedia|hotels\.com|東橫\s*inn|toyoko\s*inn|apa\s*hotel|dormy\s*inn|jalan|rakuten\s*travel/i.test(cleanText)) hotelScore += 4;
    if (/check-?out|room\s*type|nights?\s*stay|退房|入住日期|房型|宿泊|旅館|飯店|民宿|ホテル/i.test(cleanText)) hotelScore += 3;
    if (/\bhotel\b/i.test(cleanText)) hotelScore += 2;

    let trainScore = 0;
    if (/shinkansen|新幹線|高鐵|thsr|jr\s*(?:east|west|central|kyushu)|台鐵|eurostar|tgv|特急|指定席/i.test(cleanText)) trainScore += 4;

    const { cost, currency } = extractPriceAndCurrency(cleanText);
    const travellers = extractPassengers(cleanText);
    const allDates = extractAllDates(cleanText);

    // 2. 飯店憑證解析
    if (hotelScore > flightScore && hotelScore >= 2) {
        const confirmationCode = extractPnr(cleanText, 'hotel');
        const checkInRaw = cleanText.match(/(?:Check-?in|入住(?:日期)?|Arrival|チェックイン)\s*[:：]?\s*([^\n\r]{4,30})/i);
        const checkOutRaw = cleanText.match(/(?:Check-?out|退房(?:日期)?|Departure|チェックアウト)\s*[:：]?\s*([^\n\r]{4,30})/i);
        const checkInDate = parseFlexibleDate(checkInRaw?.[1]) || allDates[0] || '';
        const checkOutDate = parseFlexibleDate(checkOutRaw?.[1]) || allDates[1] || '';

        const hotelNameMatch = cleanText.match(/(?:Hotel(?:\s*Name)?|Property(?:\s*Name)?|Accommodation|飯店名稱|旅館名稱|住宿名稱|施設名)\s*[:：]\s*([^\n\r,]{2,80})/i);
        const addressMatch = cleanText.match(/(?:Address|地址|住所)\s*[:：]\s*([^\n\r]{4,120})/i);
        const hotelName = hotelNameMatch ? hotelNameMatch[1].trim() : (cleanFileName || '飯店預訂');

        return {
            success: true,
            parsedBy: 'local-regex',
            type: 'accommodation',
            title: hotelName,
            confirmationCode,
            cost,
            currency,
            travellers,
            accommodationDetails: {
                name: hotelName,
                address: addressMatch ? addressMatch[1].trim() : '',
                checkInDate,
                checkOutDate,
            },
            rawTextSnippet: cleanText.slice(0, 300),
        };
    }

    // 3. 鐵路票券解析
    if (trainScore > flightScore && trainScore >= 4) {
        const confirmationCode = extractPnr(cleanText, 'flight');
        return {
            success: true,
            parsedBy: 'local-regex',
            type: 'train',
            title: cleanFileName || '鐵路票券',
            confirmationCode,
            cost,
            currency,
            travellers,
            trainDetails: {
                departureTime: allDates[0] || '',
            },
            rawTextSnippet: cleanText.slice(0, 300),
        };
    }

    // 4. 機票解析（不捏造假機場代碼）
    const primaryFlight = flights[0] || null;
    const flightNo = primaryFlight?.flightNumber || '';
    const airlineCode = primaryFlight?.airline || '';
    const airlineName = AIRLINE_NAMES[airlineCode] || airlineCode;
    const confirmation = extractPnr(cleanText, 'flight');
    const fromIata = airports[0] || '';
    const toIata = airports[1] || '';

    // 擷取起飛時間 HH:mm（嚴格限制 00:00–23:59 並輸出 ISO T 分隔符）
    const timeMatch = cleanText.match(/(?:Dep(?:arture)?|起飛|出發)[^\n\r0-9]{0,20}(\b(?:[01]\d|2[0-3]):[0-5]\d\b)/i)
        || cleanText.match(/\b((?:[01]\d|2[0-3]):[0-5]\d)\b/);
    const depDate = allDates[0] || '';
    const departureTime = depDate && timeMatch?.[1]
        ? `${depDate}T${timeMatch[1]}`
        : (depDate || timeMatch?.[1] || '');

    const extraLegs = flights.slice(1).map((f) => f.flightNumber);
    const notes = extraLegs.length > 0 ? `偵測到其他航段：${extraLegs.join(', ')}` : '';

    const routeLabel = fromIata && toIata ? `(${fromIata} → ${toIata})` : '';
    const title = flightNo
        ? `${flightNo}${routeLabel ? ` ${routeLabel}` : ''}`
        : (routeLabel ? `機票 ${routeLabel}` : (cleanFileName || '機票預訂'));

    return {
        success: true,
        parsedBy: 'local-regex',
        type: 'flight',
        title,
        confirmationCode: confirmation,
        cost,
        currency,
        notes,
        travellers,
        flightDetails: {
            airline: airlineName,
            flightNumber: flightNo,
            from: fromIata,
            to: toIata,
            departureTime,
        },
        rawTextSnippet: cleanText.slice(0, 300),
    };
}
