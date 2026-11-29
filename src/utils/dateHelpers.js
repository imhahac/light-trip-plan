/**
 * dateHelpers.js
 * 日期格式化、多語系星期、週末辨識與行程倒數計算工具。
 * 純函式，無副作用，統一以本地時區解析 YYYY-MM-DD（杜絕 UTC 時區跨日漂移）。
 */

const WEEKDAY_LABELS = {
    'zh-TW': ['(日)', '(一)', '(二)', '(三)', '(四)', '(五)', '(六)'],
    ja: ['(日)', '(月)', '(火)', '(水)', '(木)', '(金)', '(土)'],
    en: ['(Sun)', '(Mon)', '(Tue)', '(Wed)', '(Thu)', '(Fri)', '(Sat)'],
};

/**
 * 以本地時區建立日期物件，避免 YYYY-MM-DD 被當作 UTC 解析。
 * @param {string} dateStr - "YYYY-MM-DD"
 * @param {Date} fallbackDate - 無效輸入時回傳的 Date
 * @returns {Date}
 */
export const parseLocalDate = (dateStr, fallbackDate = new Date()) => {
    if (!dateStr) return fallbackDate;
    const clean = getSafeDateFromISO(String(dateStr));
    const parts = clean.split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) return fallbackDate;
    const [y, m, d] = parts;
    return new Date(y, m - 1, d);
};

/**
 * 安全擷取 ISO datetime 的日期部分。
 * @param {string} isoStr - 例如 "2026-04-06T10:20:00"
 * @param {string} fallback - 解析失敗時回傳值
 * @returns {string}
 */
export const getSafeDateFromISO = (isoStr, fallback = '') => {
    if (!isoStr) return fallback;
    const str = String(isoStr).trim();
    if (str.includes('T')) return str.split('T')[0];
    if (str.includes(' ')) return str.split(' ')[0];
    return str;
};

/**
 * 擷取 ISO datetime 的 HH:mm。
 * @param {string} isoStr - 例如 "2026-04-06T10:20:00"
 * @returns {string}
 */
export const getTimeFromISO = (isoStr) => {
    if (!isoStr) return '';
    const str = String(isoStr);
    const timePart = str.includes('T')
        ? str.split('T')[1]
        : (str.includes(' ') ? str.split(' ')[1] : '');
    return timePart ? timePart.substring(0, 5) : '';
};

/**
 * 取得日期的星期中繼資訊（含三語系標籤與週末旗標）。
 * @param {string} dateStr - "YYYY-MM-DD" 或 ISO datetime
 * @param {'zh-TW'|'en'|'ja'} [lang='zh-TW']
 */
export const getWeekdayMeta = (dateStr, lang = 'zh-TW') => {
    if (!dateStr) return null;
    const clean = getSafeDateFromISO(dateStr);
    const parts = clean.split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
    const [y, m, d] = parts;
    const date = new Date(y, m - 1, d);
    if (Number.isNaN(date.getTime())) return null;
    const dayOfWeek = date.getDay();
    const table = WEEKDAY_LABELS[lang] || WEEKDAY_LABELS['zh-TW'];
    return {
        dateStr: clean,
        shortDate: `${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')}`,
        dayOfWeek,
        label: table[dayOfWeek],
        isSaturday: dayOfWeek === 6,
        isSunday: dayOfWeek === 0,
        isWeekend: dayOfWeek === 0 || dayOfWeek === 6,
    };
};

/**
 * 將 ISO 日期字串格式化為含星期的完整顯示字串（支援三語系）。
 * @param {string} dateStr - "YYYY-MM-DD"
 * @param {'zh-TW'|'en'|'ja'} [lang='zh-TW']
 * @returns {string} 例如 "2026-12-23 (三)" / "2026-12-23 (Wed)" / "2026-12-23 (水)"
 */
export const formatDateWithDay = (dateStr, lang = 'zh-TW') => {
    if (!dateStr) return '';
    const meta = getWeekdayMeta(dateStr, lang);
    if (!meta) return dateStr;
    return `${meta.dateStr} ${meta.label}`;
};

/**
 * 別名：語意更明確的多語系日期含星期格式化。
 */
export const formatDateWithWeekday = formatDateWithDay;

/**
 * 將 ISO 日期字串格式化為精簡月/日含星期字串。
 * @param {string} dateStr - "YYYY-MM-DD"
 * @param {'zh-TW'|'en'|'ja'} [lang='zh-TW']
 * @returns {string} 例如 "12/23 (三)"
 */
export const formatShortDateWithWeekday = (dateStr, lang = 'zh-TW') => {
    if (!dateStr) return '';
    const meta = getWeekdayMeta(dateStr, lang);
    if (!meta) return dateStr;
    return `${meta.shortDate} ${meta.label}`;
};

/**
 * 格式化日期區間（皆含星期）。
 * @param {string} startDate
 * @param {string} endDate
 * @param {'zh-TW'|'en'|'ja'} [lang='zh-TW']
 * @param {boolean} [shortEnd=false]
 */
export const formatDateRangeWithWeekday = (startDate, endDate, lang = 'zh-TW', shortEnd = false) => {
    const start = formatDateWithDay(startDate, lang);
    const end = shortEnd ? formatShortDateWithWeekday(endDate, lang) : formatDateWithDay(endDate, lang);
    if (start && end) return `${start} ~ ${end}`;
    return start || end || '';
};

/**
 * 計算兩個日期之間的「含頭含尾」天數。
 * 例如：5/1 ~ 5/3 = 3 天。
 * @param {string} outboundDate - 出發日期 "YYYY-MM-DD"
 * @param {string} inboundDate  - 返回日期 "YYYY-MM-DD"
 * @returns {number|null} 天數；若任一日期無效或 inbound < outbound 則回傳 null
 */
export const calculateTripDays = (outboundDate, inboundDate) => {
    if (!outboundDate || !inboundDate) return null;
    const start = parseLocalDate(outboundDate);
    const end = parseLocalDate(inboundDate);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;

    start.setHours(0, 0, 0, 0);
    end.setHours(0, 0, 0, 0);

    const diffTime = end.getTime() - start.getTime();
    if (diffTime < 0) return null;

    return Math.round(diffTime / (1000 * 60 * 60 * 24)) + 1;
};

/**
 * 計算旅程天數／晚數與出發倒數狀態（貼心提示用）。
 * @param {string} startDate
 * @param {string} endDate
 * @param {'zh-TW'|'en'|'ja'} [lang='zh-TW']
 * @param {Date} [now=new Date()]
 */
export const getTripCountdown = (startDate, endDate, lang = 'zh-TW', now = new Date()) => {
    const totalDays = calculateTripDays(startDate, endDate);
    if (!totalDays) return null;
    const totalNights = Math.max(0, totalDays - 1);

    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const start = parseLocalDate(startDate);
    const end = parseLocalDate(endDate);
    start.setHours(0, 0, 0, 0);
    end.setHours(0, 0, 0, 0);

    const diffToStart = Math.round((start.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
    const diffToEnd = Math.round((end.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

    const durationLabel = lang === 'en'
        ? `${totalDays}D ${totalNights}N`
        : lang === 'ja'
            ? `${totalDays}日間・${totalNights}泊`
            : `${totalDays}天${totalNights}夜`;

    if (diffToStart > 0) {
        const countdownLabel = lang === 'en'
            ? `in ${diffToStart}d`
            : lang === 'ja'
                ? `出発まであと${diffToStart}日`
                : `還有 ${diffToStart} 天出發`;
        return { status: 'upcoming', totalDays, totalNights, daysUntil: diffToStart, durationLabel, countdownLabel };
    }
    if (diffToEnd >= 0) {
        const currentDay = Math.abs(diffToStart) + 1;
        const countdownLabel = lang === 'en'
            ? `Day ${currentDay}/${totalDays}`
            : lang === 'ja'
                ? `旅の ${currentDay} 日目`
                : `旅途第 ${currentDay}/${totalDays} 天`;
        return { status: 'ongoing', totalDays, totalNights, currentDay, durationLabel, countdownLabel };
    }
    const countdownLabel = lang === 'en' ? 'Completed' : lang === 'ja' ? '終了' : '已結束';
    return { status: 'completed', totalDays, totalNights, durationLabel, countdownLabel };
};

/**
 * 將 HH:mm 轉為自 00:00 起的分鐘數，供時間衝突預警計算。
 * @param {string} timeStr
 * @returns {number|null}
 */
export const parseTimeToMinutes = (timeStr) => {
    if (!timeStr || typeof timeStr !== 'string') return null;
    const match = timeStr.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!match) return null;
    const h = Number(match[1]);
    const m = Number(match[2]);
    if (h < 0 || h > 23 || m < 0 || m > 59) return null;
    return h * 60 + m;
};
