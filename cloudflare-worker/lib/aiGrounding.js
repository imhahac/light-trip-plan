/**
 * aiGrounding.js
 * Workers AI 事實校準與反幻覺引擎：
 * 1. 從 D1 channel payload 彙整完整 Verified Trip Facts（景點、飯店、航班、活動與成員）
 * 2. 後端直連 Transitous (MOTIS v1) 實查起訖站大眾運輸轉乘與直線距離
 * 3. 回覆後事實驗證（攔截距離與步行時間物理矛盾，標記實查依據）
 */

const TRANSIT_INTENT_RE = /(交通|路線|怎麼去|如何去|搭車|轉乘|地鐵|電車|新幹線|巴士|jr|route|transit|train|subway|metro|->|→|到)/i;

function isValidCoord(item) {
  if (!item || item.lat === null || item.lat === undefined || item.lng === null || item.lng === undefined) return false;
  if (typeof item.lat === "string" && item.lat.trim() === "") return false;
  if (typeof item.lng === "string" && item.lng.trim() === "") return false;
  if (typeof item.lat === "boolean" || typeof item.lng === "boolean") return false;
  const lat = Number(item.lat);
  const lng = Number(item.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return false;
  return !(Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001);
}

export function haversineKm(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function formatDayDate(tripStartDate, dayIndex) {
  const start = String(tripStartDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !Number.isFinite(Number(dayIndex))) return "";
  const [y, m, d] = start.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + Number(dayIndex)));
  return dt.toISOString().slice(0, 10);
}

/**
 * 從 D1 channel payload 建立精實、去敏、可直接做為 LLM Grounding 的旅程事實區塊
 */
export function buildServerTripFacts(payload = {}, userMessage = "") {
  if (!payload || typeof payload !== "object") return { text: "", hasFacts: false };

  const lines = [];
  const trip = payload.trip;
  if (trip && typeof trip === "object") {
    const members = Array.isArray(trip.members) && trip.members.length > 0 ? ` | 成員: ${trip.members.join("、")}` : "";
    lines.push(`旅程: ${trip.title || "未命名"} (${trip.startDate || "?"} ~ ${trip.endDate || "?"})${members}`);
  }

  const tickets = Array.isArray(payload.tickets) ? payload.tickets : [];
  if (tickets.length > 0) {
    lines.push("航班:");
    for (const tk of tickets.slice(0, 10)) {
      const m = Array.isArray(tk.members) && tk.members.length > 0 ? ` [${tk.members.join(",")}]` : "";
      if (tk.outboundDate) {
        lines.push(`- ${tk.outboundDate} ${tk.outboundTime || ""} ${tk.airline || ""} ${tk.outboundFlightNo || ""} ${tk.departRegion || ""}→${tk.returnRegion || ""}${m}`.trim());
      }
      if (tk.type !== "oneway" && tk.inboundDate) {
        lines.push(`- ${tk.inboundDate} ${tk.inboundTime || ""} ${tk.airline || ""} ${tk.inboundFlightNo || ""} ${tk.returnRegion || ""}→${tk.departRegion || ""}${m}`.trim());
      }
    }
  }

  const hotels = Array.isArray(payload.hotels) ? payload.hotels : [];
  if (hotels.length > 0) {
    lines.push("住宿:");
    for (const h of hotels.slice(0, 10)) {
      const addr = h.address ? ` (${String(h.address).slice(0, 60)})` : "";
      const m = Array.isArray(h.members) && h.members.length > 0 ? ` [${h.members.join(",")}]` : "";
      lines.push(`- ${h.checkIn || "?"}~${h.checkOut || "?"}: ${h.name || "飯店"}${addr}${m}`);
    }
  }

  const todos = Array.isArray(payload.todos) ? payload.todos : [];
  lines.push(`行前待辦事項 (共 ${todos.length} 筆):`);
  if (todos.length > 0) {
    for (const td of todos.slice(0, 20)) {
      const status = (td.completed ?? td.isDone) ? "已完成" : "未完成";
      const due = td.dueDate ? ` | 截止:${String(td.dueDate).slice(0, 10)}` : "";
      const owner = td.assignee ? ` | 負責:${td.assignee}` : "";
      lines.push(`- [${status}] ${td.title || "未命名待辦"}${due}${owner}`);
    }
  }

  const packingItems = Array.isArray(payload.packingItems) && payload.packingItems.length > 0
    ? payload.packingItems
    : (Array.isArray(payload.packing) ? payload.packing : []);
  if (packingItems.length > 0) {
    const packed = packingItems.filter((x) => x?.isPacked).length;
    const unpackedNames = packingItems
      .filter((x) => !x?.isPacked)
      .slice(0, 12)
      .map((x) => x.itemName || x.name)
      .filter(Boolean);
    lines.push(`行李清單: 已打包 ${packed}/${packingItems.length} 項${unpackedNames.length > 0 ? ` | 待打包: ${unpackedNames.join("、")}` : ""}`);
  }

  const activities = Array.isArray(payload.activities) ? payload.activities : [];
  if (activities.length > 0) {
    lines.push("票券與活動:");
    for (const act of activities.slice(0, 15)) {
      const loc = act.location ? ` (${String(act.location).slice(0, 50)})` : "";
      lines.push(`- ${act.startDate || "?"} ${act.time || ""} ${act.title || "活動"}${loc}`.trim());
    }
  }

  const expenses = Array.isArray(payload.expenses) ? payload.expenses : [];
  if (expenses.length > 0) {
    const totalTwd = Math.round(expenses.reduce((s, e) => s + (Number(e.baseAmount ?? e.amountTWD ?? e.amount) || 0), 0));
    lines.push(`記帳明細: 共 ${expenses.length} 筆，累計約 NT$ ${totalTwd.toLocaleString()}`);
  }

  const places = Array.isArray(payload.places) ? payload.places : [];
  if (places.length > 0) {
    // 若使用者提到特定日期 (MM/DD) 或 Day N，優先置頂該日景點
    const msg = String(userMessage || "");
    const md = msg.match(/(\d{1,2})\/(\d{1,2})/);
    const dayNum = msg.match(/day\s*(\d+)/i);
    const targetMmDd = md ? `${md[1].padStart(2, "0")}-${md[2].padStart(2, "0")}` : null;
    const targetDayIdx = dayNum ? Number(dayNum[1]) - 1 : null;

    const byDay = new Map();
    for (const p of places) {
      const dIdx = Number.isFinite(Number(p?.dayIndex)) ? Number(p.dayIndex) : 0;
      if (!byDay.has(dIdx)) byDay.set(dIdx, []);
      byDay.get(dIdx).push(p);
    }

    const sortedDayKeys = Array.from(byDay.keys()).sort((a, b) => {
      const aDate = formatDayDate(trip?.startDate, a);
      const bDate = formatDayDate(trip?.startDate, b);
      const aMatch = (targetMmDd && aDate.endsWith(targetMmDd)) || (targetDayIdx !== null && a === targetDayIdx);
      const bMatch = (targetMmDd && bDate.endsWith(targetMmDd)) || (targetDayIdx !== null && b === targetDayIdx);
      if (aMatch !== bMatch) return aMatch ? -1 : 1;
      return a - b;
    });

    lines.push("每日景點:");
    for (const dIdx of sortedDayKeys.slice(0, 14)) {
      const dateLabel = formatDayDate(trip?.startDate, dIdx);
      const dayList = byDay
        .get(dIdx)
        .slice()
        .sort((a, b) => (Number(a?.orderIndex) || 0) - (Number(b?.orderIndex) || 0));
      const itemsText = dayList
        .map((p) => {
          const head = `${p.time ? `${p.time} ` : ""}${p.name || "景點"}`;
          const meta = [];
          if (p.address) meta.push(`地址:${String(p.address).slice(0, 50)}`);
          if (p.notes) meta.push(`備註:${String(p.notes).replace(/\s+/g, " ").slice(0, 90)}`);
          if (Array.isArray(p.members) && p.members.length > 0) meta.push(`成員:${p.members.join(",")}`);
          return meta.length > 0 ? `${head}(${meta.join("；")})` : head;
        })
        .join(" → ");
      lines.push(`- Day ${dIdx + 1}${dateLabel ? ` (${dateLabel})` : ""}: ${itemsText}`);
    }
  }

  const text = lines.join("\n").slice(0, 6500);
  return {
    text,
    hasFacts: lines.length > 1 || places.length > 0 || hotels.length > 0 || tickets.length > 0 || todos.length > 0 || activities.length > 0,
  };
}

function matchNodeInQuery(node, queryLower) {
  const name = String(node?.name || "").toLowerCase();
  const addr = String(node?.address || "").toLowerCase();
  const notes = String(node?.notes || "").toLowerCase();
  if (!name && !addr) return { score: -1, firstHitIndex: -1 };
  if (name && queryLower.includes(name)) {
    return { score: 100 + name.length, firstHitIndex: queryLower.indexOf(name) };
  }
  const tokens = `${name} ${addr} ${notes}`
    .split(/[\s,，、()（）/・|]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  let score = 0;
  let firstHitIndex = Infinity;
  for (const tok of tokens) {
    const idx = queryLower.indexOf(tok);
    if (idx !== -1) {
      score += tok.length;
      if (idx < firstHitIndex) firstHitIndex = idx;
    }
    // 支援 2~3 字中文簡稱命中（例如「秋葉原電器街」命中「秋葉原」）
    if (tok.length > 3) {
      const sub3 = tok.slice(0, 3);
      const subIdx = queryLower.indexOf(sub3);
      if (subIdx !== -1 && idx === -1) {
        score += 3;
        if (subIdx < firstHitIndex) firstHitIndex = subIdx;
      }
    }
  }
  return score > 0 ? { score, firstHitIndex } : { score: -1, firstHitIndex: -1 };
}

/**
 * 後端直連 Transitous 實查起訖交通與距離，防止純 LLM 編造路線或步行時間
 */
export async function resolveServerTransitGrounding(payload = {}, userMessage = "", { fetchImpl = fetch } = {}) {
  const msg = String(userMessage || "").trim();
  if (!msg || !TRANSIT_INTENT_RE.test(msg)) {
    return { text: "", distKm: null, transitousVerified: false };
  }

  const candidates = [
    ...(Array.isArray(payload.places) ? payload.places : []),
    ...(Array.isArray(payload.hotels) ? payload.hotels : []),
  ].filter((x) => x && (x.name || x.address));

  if (candidates.length < 2) {
    return { text: "", distKm: null, transitousVerified: false };
  }

  const queryLower = msg.toLowerCase();
  const scored = candidates
    .map((node) => ({ node, ...matchNodeInQuery(node, queryLower) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  let fromNode = null;
  let toNode = null;
  if (scored.length >= 2) {
    const first = scored[0];
    const second = scored.find((x) => x.node.id !== first.node.id && x.node.name !== first.node.name);
    if (first && second) {
      if (first.firstHitIndex !== -1 && second.firstHitIndex !== -1 && second.firstHitIndex < first.firstHitIndex) {
        fromNode = second.node;
        toNode = first.node;
      } else {
        fromNode = first.node;
        toNode = second.node;
      }
    }
  }

  if (!fromNode || !toNode || !isValidCoord(fromNode) || !isValidCoord(toNode)) {
    return { text: "", distKm: null, transitousVerified: false };
  }

  const distKm = haversineKm(Number(fromNode.lat), Number(fromNode.lng), Number(toNode.lat), Number(toNode.lng));
  const lines = [
    `[Worker 實查交通] ${fromNode.name} → ${toNode.name}`,
    `直線距離：約 ${distKm.toFixed(1)} km${distKm >= 2 ? "（非步行距離，請搭乘大眾運輸）" : ""}`,
  ];

  let transitousVerified = false;
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 3500) : null;
  try {
    const params = new URLSearchParams({
      fromPlace: `${Number(fromNode.lat)},${Number(fromNode.lng)}`,
      toPlace: `${Number(toNode.lat)},${Number(toNode.lng)}`,
      numItineraries: "2",
    });
    const res = await fetchImpl(`https://api.transitous.org/api/v1/plan?${params.toString()}`, {
      signal: controller?.signal,
      headers: { Accept: "application/json" },
    });
    if (res?.ok) {
      const data = await res.json().catch(() => null);
      const rawItineraries = Array.isArray(data?.itineraries) ? data.itineraries : [];
      const sortedItineraries = [...rawItineraries].sort((a, b) => (Number(a?.duration) || Infinity) - (Number(b?.duration) || Infinity));
      const fastestSec = Number(sortedItineraries[0]?.duration) || 0;
      const itineraries = (sortedItineraries.length > 1 && fastestSec > 0 && fastestSec < 7200)
        ? sortedItineraries.filter((it, idx) => {
            const d = Number(it?.duration) || 0;
            return idx === 0 || !(d > fastestSec * 3 && d > fastestSec + 5400);
          })
        : sortedItineraries;
      if (itineraries.length > 0) {
        transitousVerified = true;
        itineraries.slice(0, 2).forEach((it, idx) => {
          const durationMin = Math.round((Number(it.duration) || 0) / 60);
          const transfers = Number(it.transfers) || 0;
          const transferLabel = transfers === 0 ? "直達（無需轉乘）" : `轉乘 ${transfers} 次`;
          const legsText = (Array.isArray(it.legs) ? it.legs : [])
            .map((l) => {
              const fromN = l.from?.name ? `${l.from.name}→` : "";
              const toN = l.to?.name ? `${l.to.name}` : "";
              const segStops = fromN || toN ? `[${fromN}${toN}] ` : "";
              return `${segStops}${l.mode || "TRANSIT"}${l.routeShortName ? ` ${l.routeShortName}` : ""}(${Math.round((Number(l.duration) || 0) / 60)}m)`;
            })
            .join(" → ");
          lines.push(`Transitous 實查方案 ${idx + 1}（僅限上述兩點，勿混用其他景點備註）：約 ${durationMin} 分鐘（${transferLabel}）：${legsText}`);
        });
      }
    }
  } catch {
    // 外部轉乘 API 逾時或失敗時仍保留距離事實，絕不阻塞對話
  } finally {
    if (timer) clearTimeout(timer);
  }

  return { text: lines.join("\n"), distKm, transitousVerified, fromName: fromNode.name, toName: toNode.name };
}

/**
 * 事後事實驗證：
 * 1. 剝除偶發的 `summary:` 英文標籤前綴
 * 2. 攔截明顯的距離與步行時間矛盾（例如相距 >= 2km 卻宣稱全程步行 15 分鐘）
 * 3. 當 Transitous 實查為「0 次轉乘直達」時，若模型仍幻覺出「請在 ○○站轉乘」則補上直達提醒
 */
export function verifyAndRefineAiReply(replyText, { distKm = null, transitousDirect = false } = {}) {
  let text = String(replyText || "")
    .replace(/^\s*summary\s*[:：]\s*/gim, "")
    .trim();
  if (!text) return text;
  if (Number.isFinite(distKm) && distKm >= 2.0) {
    const hasTransitMention = /(?:搭乘|乘坐|轉乘|直達|地鐵|電車|新幹線|巴士|公車|jr|線|rail|subway|train|bus)/i.test(text);
    const claimsWalk = /(?:步行|走路|散步)[^\n。]{0,12}(?:\d{1,2})\s*(?:分鐘|分|mins?)/i.test(text);
    if (claimsWalk && !hasTransitMention && !text.includes("無法短程步行")) {
      text = `${text}\n\n⚠️ 距離校準提醒：兩地直線距離約 ${distKm.toFixed(1)} km，無法短程步行抵達，建議依行程實查大眾運輸或 Google Maps 導航。`;
    }
  }
  if (transitousDirect && /轉乘/.test(text) && !/無需轉乘|免轉乘|0\s*次轉乘/.test(text)) {
    text = `${text}\n\nℹ️ 實查路線校準：Transitous 顯示此段有直達班次（無需轉乘同路線），請點擊行程卡片「轉乘詳情」確認最新班次。`;
  }
  return text;
}
