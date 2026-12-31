/**
 * sharedPure.js
 * U5：前後端共用純函式 ESM 模組（零 Node/Browser/Cloudflare 專屬依賴）
 * - 置於 cloudflare-worker/lib/ 下以確保 Wrangler 打包完全不跨根目錄 (R4)
 * - 前端透過 vite.config.js 的 `@shared` 別名直接引用同一份單一真相來源
 */

export const ALL_MEMBERS_VALUE = "all";

/**
 * 將成員清單標準化（去除空白、去重、最多 20 人）
 */
export function normalizeMembers(raw) {
  if (!raw) return [];
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[,，、\n]/)
      : [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const clean = String(item || "").trim().slice(0, 24);
    if (!clean || clean === ALL_MEMBERS_VALUE || clean === "全體") continue;
    if (seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 20) break;
  }
  return out;
}

/**
 * 取得單筆項目（place / ticket / activity / reservation）的成員標籤清單
 */
export function getItemMembers(item) {
  if (!item || typeof item !== "object") return [];
  return normalizeMembers(item.members ?? item.travellers);
}

/**
 * 判斷單筆項目是否應顯示於指定成員視角
 */
export function matchesMemberPerspective(item, activeMember = ALL_MEMBERS_VALUE) {
  const target = String(activeMember || ALL_MEMBERS_VALUE).trim();
  if (!target || target === ALL_MEMBERS_VALUE) return true;
  const tags = getItemMembers(item);
  if (tags.length === 0) return true;
  return tags.includes(target);
}

/**
 * 移除思考型模型（Qwen3 / Gemma 4）輸出的 <think>...</think> 推理標籤
 */
export function stripAiThinkingTags(rawText) {
  if (typeof rawText !== "string") return "";
  return rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/i, "")
    .trim();
}

/**
 * 從 AI 回覆文字中萃取第一個 JSON 物件（支援 ```json fence 與非法單引號修復）
 */
export function extractJsonObjectFromText(rawText) {
  if (rawText && typeof rawText === "object" && !Array.isArray(rawText)) {
    return rawText;
  }
  const str = stripAiThinkingTags(String(rawText || ""));
  const fenced = str.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : str;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  const slice = candidate.slice(start, end + 1);
  try {
    return JSON.parse(slice);
  } catch {
    try {
      return JSON.parse(slice.replace(/\\'/g, "'"));
    } catch {
      return null;
    }
  }
}

/**
 * 當 AI 輸出因達到 max_tokens 被截斷時，以字元狀態機搶救 `"reply": "..."` 內容
 */
export function extractPartialReplyFromText(rawText) {
  if (typeof rawText !== "string") return "";
  const stripped = stripAiThinkingTags(rawText).replace(/^```(?:json)?\s*/i, "").trim();
  const keyMatch = stripped.match(/"reply"\s*:\s*"/);
  if (!keyMatch || keyMatch.index === undefined) return "";
  const startIdx = keyMatch.index + keyMatch[0].length;
  let out = "";
  let escaped = false;
  for (let i = startIdx; i < stripped.length; i++) {
    const ch = stripped[i];
    if (escaped) {
      if (ch === "n") out += "\n";
      else if (ch === "r") out += "\r";
      else if (ch === "t") out += "\t";
      else out += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"') break;
    out += ch;
  }
  return out.trim();
}

/**
 * 雙重防護清理 AI 對話回覆：剝除 JSON 外殼、還原跳脫換行並截斷跳針重複列舉
 */
export function cleanAiChatReply(rawText, parsed = null) {
  let reply = "";
  if (parsed && typeof parsed === "object" && parsed.reply !== undefined && parsed.reply !== null) {
    reply = typeof parsed.reply === "string" ? parsed.reply : JSON.stringify(parsed.reply);
  } else if (typeof rawText === "string") {
    const cleanRaw = stripAiThinkingTags(rawText);
    const nested = extractJsonObjectFromText(cleanRaw);
    if (nested?.reply !== undefined && nested?.reply !== null) {
      reply = typeof nested.reply === "string" ? nested.reply : JSON.stringify(nested.reply);
    } else {
      reply = extractPartialReplyFromText(cleanRaw) || cleanRaw;
    }
  } else if (rawText !== undefined && rawText !== null) {
    reply = JSON.stringify(rawText);
  }

  reply = stripAiThinkingTags(reply)
    .replace(/\\n/g, "\n")
    .replace(/^\s*summary\s*[:：]\s*/gim, "")
    .trim();
  if (!reply) return "";

  const lines = reply.split(/\r?\n/);
  const deduped = [];
  const seenNormalized = new Set();
  let numberedCount = 0;
  let truncatedByLoop = false;

  for (const line of lines) {
    const trimmed = line.trim();
    const isNumbered = /^\d+[.)、]\s*/.test(trimmed);
    const norm = trimmed
      .replace(/^\d+[.)、]\s*/, "")
      .replace(/\s+/g, " ")
      .toLowerCase();

    if (norm && norm.length >= 8 && seenNormalized.has(norm)) {
      truncatedByLoop = true;
      break;
    }
    if (isNumbered) {
      numberedCount += 1;
      if (numberedCount > 8) {
        truncatedByLoop = true;
        break;
      }
    }
    if (norm) seenNormalized.add(norm);
    deduped.push(line);
  }

  let result = deduped.join("\n").trim();
  if (truncatedByLoop && result) {
    result += "\n\n（已自動精簡重複／過多列舉方案）";
  }
  return result;
}

export {
  FALLBACK_RATES_TO_TWD,
  DECIMAL_CURRENCIES,
  SAFE_GOOGLE_MAPS_URI_RE,
  isCancelledItem,
  roundForCurrency,
  splitEqualScaled,
  buildBalancedShares,
  parseOptionalDayIndex,
  haversineMeters,
  computeDailyBudgetPace,
} from "./sharedFinance.js";
