/**
 * sharedFinance.js
 * 前後端共用財務／地理／安全純函式 SSOT（零瀏覽器／Node／Cloudflare 專屬依賴）
 * - 置於 cloudflare-worker/lib/ 下確保 Wrangler 不跨根目錄打包
 * - 由 sharedPure.js 統一 re-export，前端透過 `@shared` 引用
 */

export const FALLBACK_RATES_TO_TWD = {
  TWD: 1,
  JPY: 0.21,
  USD: 32.2,
  EUR: 34.8,
  KRW: 0.024,
  THB: 0.92,
  HKD: 4.12,
  SGD: 24.1,
  GBP: 41.5,
  CNY: 4.45,
  AUD: 21.3,
  CAD: 23.5,
};

export const DECIMAL_CURRENCIES = new Set([
  "USD",
  "EUR",
  "GBP",
  "SGD",
  "AUD",
  "CAD",
  "HKD",
  "CNY",
  "THB",
]);

export const SAFE_GOOGLE_MAPS_URI_RE =
  /^https:\/\/(maps\.google\.com|www\.google\.com\/maps|maps\.app\.goo\.gl)\//i;

const CANCELLED_LABEL_RE = /^(已取消|取消\s*[:：]|\[已取消\]|cancelled\b)/i;

/**
 * 統一判別行程／票券／預訂／支出項目是否為已取消狀態
 */
export function isCancelledItem(item) {
  if (!item || typeof item !== "object") return true;
  if (item.cancelled === true) return true;
  const status = String(item.status || "").toLowerCase();
  if (status === "cancelled" || status === "canceled") return true;
  const label = String(item.title || item.name || "").trim();
  return CANCELLED_LABEL_RE.test(label);
}

/**
 * 依幣別精度四捨五入（整數幣別 TWD/JPY/KRW 取整，小數幣別保留 2 位）
 */
export function roundForCurrency(val, currencyCode = "TWD") {
  const num = Number(val) || 0;
  const cur = String(currencyCode || "TWD").toUpperCase();
  return DECIMAL_CURRENCIES.has(cur)
    ? Math.round(num * 100) / 100
    : Math.round(num);
}

/**
 * 最大餘數法（Hamilton-Hare）整數等額分攤，保證總和精確等於 totalUnits
 */
export function splitEqualScaled(totalUnits, participantIds) {
  if (!Array.isArray(participantIds) || participantIds.length === 0) return {};
  const n = participantIds.length;
  const intTotal = Math.round(totalUnits);
  const baseShare = Math.floor(intTotal / n);
  const remainder = intTotal - baseShare * n;
  const out = {};
  for (let i = 0; i < n; i++) {
    out[participantIds[i]] = baseShare + (i < remainder ? 1 : 0);
  }
  return out;
}

/**
 * 依基準幣別建立零差額平衡之等額分攤 map（自動去重防止重複成員破壞總和）
 */
export function buildBalancedShares(baseAmount, participants, baseCurrency = "TWD") {
  const unique = Array.isArray(participants)
    ? Array.from(new Set(participants.map((p) => String(p || "").trim()).filter(Boolean)))
    : [];
  const safeParticipants = unique.length > 0 ? unique : ["我"];
  const cur = String(baseCurrency || "TWD").toUpperCase();
  const scale = DECIMAL_CURRENCIES.has(cur) ? 100 : 1;
  const scaledTotal = Math.round((Number(baseAmount) || 0) * scale);
  const raw = splitEqualScaled(scaledTotal, safeParticipants);
  const shares = {};
  Object.entries(raw).forEach(([member, val]) => {
    shares[member] = scale === 1 ? val : val / scale;
  });
  return shares;
}

/**
 * 嚴格解析選填 dayIndex（排除 null/""/boolean/非整數/越界，杜絕 Number(null)===0 誤入 Day 0）
 */
export function parseOptionalDayIndex(val) {
  if (val === undefined || val === null || val === "" || typeof val === "boolean") return null;
  if (typeof val === "string" && val.trim() === "") return null;
  const n = Number(val);
  return Number.isInteger(n) && n >= 0 && n <= 3650 ? n : null;
}

/**
 * 計算兩組經緯度間之球面直線距離（公尺）
 */
export function haversineMeters(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
