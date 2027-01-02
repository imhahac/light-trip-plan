/**
 * preFlightReminder.js
 * F5：登機前 24h（線上報到）與 3h（出發去機場）自動提醒引擎
 * - 內建主要出發機場 IATA 時區偏移表，精準將當地起飛時間轉換為 UTC 比對
 * - 透過既有 D1 `cron_runs` 複合主鍵 (run_date, channel) 嚴格去重，絕不重複推播
 */

import { auditLog, escapeHtml, sanitizeChannel } from "./sharedUtils.js";
import { isCancelledItem } from "./sharedPure.js";
import { d1ListChannels, d1ReadChannel } from "./d1Storage.js";
import { MAX_CRON_CHANNELS_PER_RUN } from "./auth.js";
import { sendLinePushMessage, sendResendEmail } from "./notifyAndDurable.js";
import { dispatchChannelWebhooks } from "./webhookService.js";

export const IATA_TIMEZONE_MAP = {
  // Taiwan / HK / Macau / China
  TPE: "Asia/Taipei", TSA: "Asia/Taipei", KHH: "Asia/Taipei", RMQ: "Asia/Taipei",
  HKG: "Asia/Hong_Kong", MFM: "Asia/Macau",
  PEK: "Asia/Shanghai", PKX: "Asia/Shanghai", PVG: "Asia/Shanghai", SHA: "Asia/Shanghai", CAN: "Asia/Shanghai", SZX: "Asia/Shanghai",
  // Japan / Korea
  NRT: "Asia/Tokyo", HND: "Asia/Tokyo", KIX: "Asia/Tokyo", ITM: "Asia/Tokyo", FUK: "Asia/Tokyo",
  CTS: "Asia/Tokyo", OKA: "Asia/Tokyo", NGO: "Asia/Tokyo", SDJ: "Asia/Tokyo", KOJ: "Asia/Tokyo", KMJ: "Asia/Tokyo",
  ICN: "Asia/Seoul", GMP: "Asia/Seoul", PUS: "Asia/Seoul", CJU: "Asia/Seoul",
  // SE Asia
  SIN: "Asia/Singapore", KUL: "Asia/Kuala_Lumpur", MNL: "Asia/Manila", BKI: "Asia/Kuala_Lumpur", PEN: "Asia/Kuala_Lumpur", DPS: "Asia/Makassar",
  BKK: "Asia/Bangkok", DMK: "Asia/Bangkok", CNX: "Asia/Bangkok", HKT: "Asia/Bangkok",
  SGN: "Asia/Ho_Chi_Minh", HAN: "Asia/Ho_Chi_Minh", DAD: "Asia/Ho_Chi_Minh", CGK: "Asia/Jakarta",
  // Oceania (DST-aware)
  SYD: "Australia/Sydney", MEL: "Australia/Melbourne", BNE: "Australia/Brisbane", PER: "Australia/Perth", AKL: "Pacific/Auckland",
  // Middle East / Europe (DST-aware)
  DXB: "Asia/Dubai", DOH: "Asia/Qatar", IST: "Europe/Istanbul",
  LHR: "Europe/London", LGW: "Europe/London", CDG: "Europe/Paris", FRA: "Europe/Berlin", MUC: "Europe/Berlin",
  AMS: "Europe/Amsterdam", ZRH: "Europe/Zurich", FCO: "Europe/Rome", MXP: "Europe/Rome", MAD: "Europe/Madrid", BCN: "Europe/Madrid", VIE: "Europe/Vienna",
  // North America (DST-aware)
  LAX: "America/Los_Angeles", SFO: "America/Los_Angeles", SEA: "America/Los_Angeles", YVR: "America/Vancouver", LAS: "America/Los_Angeles",
  ORD: "America/Chicago", DFW: "America/Chicago", JFK: "America/New_York", EWR: "America/New_York", BOS: "America/New_York", YYZ: "America/Toronto",
  HNL: "Pacific/Honolulu",
};

/**
 * 透過原生 Intl.DateTimeFormat 取得指定日期於該 IANA 時區的真實 UTC 偏移毫秒數（精準支援歐美／澳紐夏令時間 DST）
 */
function getIanaOffsetMsAtLocal(localAsUtcMs, timeZone) {
  try {
    const parts = new globalThis.Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).formatToParts(new Date(localAsUtcMs));
    const map = {};
    for (const p of parts) {
      if (p.type !== "literal") map[p.type] = Number(p.value);
    }
    const tzWallAsUtc = Date.UTC(
      map.year,
      map.month - 1,
      map.day,
      map.hour === 24 ? 0 : map.hour,
      map.minute,
      map.second
    );
    return tzWallAsUtc - localAsUtcMs;
  } catch {
    return 8 * 3600 * 1000;
  }
}

/**
 * 將出發機場當地起飛日期/時間 (YYYY-MM-DD, HH:mm) 依 IANA 真實時區（含 DST）轉換為 UTC 毫秒數；
 * 若傳入之 rawIso 已包含明確時區 (Z 或 ±HH:mm)，直接解析該真實 UTC 時間戳。
 */
function extractKnownIataCode(raw) {
  const s = String(raw || "").trim().toUpperCase();
  if (!s) return "";
  const paren = s.match(/\(([A-Z]{3})\)/);
  if (paren && IATA_TIMEZONE_MAP[paren[1]]) return paren[1];
  for (const m of s.matchAll(/\b([A-Z]{3})\b/g)) {
    if (IATA_TIMEZONE_MAP[m[1]]) return m[1];
  }
  return paren ? paren[1] : s.slice(0, 3);
}

function parseClockTime(rawTime) {
  const s = String(rawTime || "").trim();
  const ampm = s.match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
  if (!ampm) return null;
  let hh = Number(ampm[1]);
  const mm = Number(ampm[2]);
  if (mm < 0 || mm > 59) return null;
  const suffix = ampm[3] ? ampm[3].toUpperCase() : "";
  if (suffix === "PM" && hh < 12) hh += 12;
  if (suffix === "AM" && hh === 12) hh = 0;
  if (hh < 0 || hh > 23) return null;
  return { hh, mm, hhmm: `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}` };
}

function formatUtcInTimeZone(utcMs, timeZone) {
  try {
    const parts = new globalThis.Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(new Date(utcMs));
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    const hh = map.hour === "24" ? "00" : map.hour;
    return { date: `${map.year}-${map.month}-${map.day}`, time: `${hh}:${map.minute}` };
  } catch {
    return null;
  }
}

export function parseFlightDepartureUtcMs(dateStr, timeStr, iataCode = "", rawIso = "") {
  const isoStr = String(rawIso || "").trim();
  if (isoStr && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(isoStr)) {
    const parsedMs = Date.parse(isoStr);
    if (Number.isFinite(parsedMs)) return parsedMs;
  }
  const cleanDate = String(dateStr || "").trim().slice(0, 10);
  const dm = cleanDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const parsedClock = parseClockTime(timeStr);
  if (!dm || !parsedClock) return null;
  const code = extractKnownIataCode(iataCode);
  const timeZone = IATA_TIMEZONE_MAP[code] || "Asia/Taipei";
  const localAsUtc = Date.UTC(
    Number(dm[1]),
    Number(dm[2]) - 1,
    Number(dm[3]),
    parsedClock.hh,
    parsedClock.mm,
    0
  );
  // 兩次收斂修正 DST 切換邊界小時誤差
  const offset1 = getIanaOffsetMsAtLocal(localAsUtc, timeZone);
  const approxUtc = localAsUtc - offset1;
  const offset2 = getIanaOffsetMsAtLocal(approxUtc, timeZone);
  return localAsUtc - offset2;
}

/**
 * 掃描單一行程的 tickets 與 reservations，找出落於 24h (23-25h) 或 3h (2-4h) 視窗內的航班
 */
export function findPreFlightAlertsForPayload(payload = {}, channel = "default", nowMs = Date.now()) {
  const alerts = [];
  const tripTitle = payload?.trip?.title || channel;
  const seenKey = new Set();

  const evaluateLeg = ({ legId, flightNo, from, to, depDate, depTime, rawIso = "", terminal, pnr }) => {
    const depUtcMs = parseFlightDepartureUtcMs(depDate, depTime, from, rawIso);
    if (depUtcMs === null) return;
    const hoursUntil = (depUtcMs - nowMs) / (3600 * 1000);

    let windowType = null;
    if (hoursUntil >= 23 && hoursUntil <= 25) {
      windowType = "24h";
    } else if (hoursUntil >= 2 && hoursUntil <= 4) {
      windowType = "3h";
    }
    if (!windowType) return;

    const dedupKey = `preflight:${sanitizeChannel(channel)}:${legId}:${windowType}`;
    if (seenKey.has(dedupKey)) return;
    seenKey.add(dedupKey);

    const code = extractKnownIataCode(from);
    const timeZone = IATA_TIMEZONE_MAP[code] || "Asia/Taipei";
    const hasExplicitTz = Boolean(rawIso && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(String(rawIso).trim()));
    const localDisplay = hasExplicitTz ? formatUtcInTimeZone(depUtcMs, timeZone) : null;
    const parsedClock = parseClockTime(depTime);

    alerts.push({
      dedupKey,
      depDate: localDisplay?.date || String(depDate).slice(0, 10),
      depTime: localDisplay?.time || parsedClock?.hhmm || String(depTime).slice(0, 5),
      windowType,
      hoursUntil: Math.round(hoursUntil * 10) / 10,
      tripTitle,
      flightNo: String(flightNo || "航班").trim(),
      from: code || String(from || "").toUpperCase(),
      to: extractKnownIataCode(to) || String(to || "").toUpperCase(),
      terminal: String(terminal || "").trim(),
      pnr: String(pnr || "").trim(),
    });
  };

  for (const t of Array.isArray(payload.tickets) ? payload.tickets : []) {
    if (!t || isCancelledItem(t)) continue;
    const baseId = String(t.id || t.outboundFlightNo || "tk");
    if (t.outboundDate && t.outboundTime) {
      evaluateLeg({
        legId: `${baseId}_out`,
        flightNo: t.outboundFlightNo || t.airline,
        from: t.departAirport || t.departRegion || t.from,
        to: t.returnAirport || t.returnRegion || t.to,
        depDate: t.outboundDate,
        depTime: t.outboundTime,
        terminal: t.outboundTerminal || t.terminal,
        pnr: t.bookingCode || t.confirmationNo || t.pnr,
      });
    }
    if (t.inboundDate && t.inboundTime) {
      evaluateLeg({
        legId: `${baseId}_in`,
        flightNo: t.inboundFlightNo || t.airline,
        from: t.returnAirport || t.returnRegion || t.to,
        to: t.departAirport || t.departRegion || t.from,
        depDate: t.inboundDate,
        depTime: t.inboundTime,
        terminal: t.inboundTerminal || t.terminal,
        pnr: t.bookingCode || t.confirmationNo || t.pnr,
      });
    }
  }

  for (const r of Array.isArray(payload.reservations) ? payload.reservations : []) {
    if (!r || isCancelledItem(r) || String(r.type || "").toLowerCase() !== "flight") continue;
    const fd = r.flightDetails || {};
    const rawDep = String(fd.departureTime || r.departureTime || "").trim();
    const depMatch = rawDep.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}:\d{2})/);
    const depDate = depMatch ? depMatch[1] : (r.date || r.startDate || "").slice(0, 10);
    const depTime = depMatch ? depMatch[2] : (fd.time || r.time || "");
    if (depDate && depTime) {
      evaluateLeg({
        legId: `res_${r.id || "fl"}`,
        flightNo: `${fd.airline || r.airline || ""} ${fd.flightNumber || r.flightNumber || r.title || ""}`.trim(),
        from: fd.from || r.departureAirport,
        to: fd.to || r.arrivalAirport,
        depDate,
        depTime,
        rawIso: rawDep,
        terminal: fd.departureTerminal || r.departureTerminal,
        pnr: r.confirmationCode,
      });
    }
  }

  return alerts;
}

/**
 * 執行每小時登機前 24h/3h 提醒（透過 D1 cron_runs 嚴格去重）
 */
export async function dispatchPreFlightReminders(env, nowMs = Date.now(), deps = {}) {
  if (!env?.TRIPS_DB) {
    return { checkedChannels: 0, alertsSent: 0, deduplicated: 0 };
  }
  // BE-P0-4：多租戶隔離防護 — 全域 LINE/Email 提醒僅限明確列於 CRON_NOTIFY_CHANNELS 白名單之頻道，嚴禁全表掃描跨租戶廣播 PNR
  let channels = [];
  if (typeof deps.listChannels === "function") {
    channels = (await deps.listChannels(env)).slice(0, MAX_CRON_CHANNELS_PER_RUN);
  } else if (env?.CRON_NOTIFY_CHANNELS) {
    channels = String(env.CRON_NOTIFY_CHANNELS)
      .split(",")
      .map((c) => String(c || "").trim())
      .filter(Boolean)
      .slice(0, MAX_CRON_CHANNELS_PER_RUN);
  } else {
    return { checkedChannels: 0, alertsSent: 0, deduplicated: 0, skippedReason: "CRON_NOTIFY_CHANNELS_NOT_CONFIGURED" };
  }
  const readChannelFn = deps.readChannel || d1ReadChannel;
  let alertsSent = 0;
  let deduplicated = 0;

  for (const chObj of channels) {
    const channel = typeof chObj === "string" ? chObj : chObj?.channel;
    if (!channel || channel.startsWith("_")) continue;
    try {
      const state = await readChannelFn(env, channel);
      if (!state?.payload) continue;

      const alerts = findPreFlightAlertsForPayload(state.payload, channel, nowMs);
      for (const alert of alerts) {
        // D1 cron_runs 去重檢查
        const existing = await env.TRIPS_DB.prepare(
          "SELECT run_date FROM cron_runs WHERE run_date = ? AND channel = ?"
        ).bind(alert.depDate, alert.dedupKey).first();
        if (existing) {
          deduplicated += 1;
          continue;
        }

        const is3h = alert.windowType === "3h";
        const headline = is3h
          ? `🛫 登機前 3 小時提醒：${alert.flightNo} (${alert.from} → ${alert.to})`
          : `✈️ 登機前 24 小時報到提醒：${alert.flightNo} (${alert.from} → ${alert.to})`;
        const tip = is3h
          ? "建議立即出發前往機場，確認航廈、護照與登機門資訊。"
          : "多數航空公司已開放線上報到 (Online Check-in)，請確認護照、簽證與托運行李額度。";
        const textBody = [
          headline,
          `旅程：${alert.tripTitle}`,
          `起飛時間：${alert.depDate} ${alert.depTime}${alert.terminal ? ` · 航廈 ${alert.terminal}` : ""}`,
          alert.pnr ? `訂位代號 (PNR)：${alert.pnr}` : "",
          `💡 ${tip}`,
        ].filter(Boolean).join("\n");

        const hasLine = Boolean(env.LINE_CHANNEL_ACCESS_TOKEN && env.LINE_USER_ID);
        const hasEmail = Boolean(env.RESEND_API_KEY && env.RESEND_FROM_EMAIL && env.NOTIFY_EMAIL_TO);
        const hasAnyNotifier = hasLine || hasEmail;
        const sentChannels = [];
        if (hasLine) {
          try {
            const lineRes = await sendLinePushMessage(env, textBody);
            if (lineRes?.ok) sentChannels.push("line");
          } catch (err) {
            auditLog("preflight_line_error", { channel, dedupKey: alert.dedupKey, error: err?.message || String(err) });
          }
        }
        if (hasEmail) {
          try {
            const html = `<h3>${escapeHtml(headline)}</h3><p><b>旅程：</b>${escapeHtml(alert.tripTitle)}<br/><b>起飛：</b>${escapeHtml(alert.depDate)} ${escapeHtml(alert.depTime)}${alert.terminal ? ` (${escapeHtml(alert.terminal)})` : ""}${alert.pnr ? `<br/><b>PNR：</b><code>${escapeHtml(alert.pnr)}</code>` : ""}</p><p>${escapeHtml(tip)}</p>`;
            const emailRes = await sendResendEmail(env, {
              to: env.NOTIFY_EMAIL_TO,
              subject: headline,
              html,
            });
            if (emailRes?.ok) sentChannels.push("email");
          } catch (err) {
            auditLog("preflight_email_error", { channel, dedupKey: alert.dedupKey, error: err?.message || String(err) });
          }
        }

        // 同步觸發該頻道的 flight.alert Webhook（嚴格排除 PNR 敏感個資；若已透過預設 LINE_USER_ID 推播則避免重複）
        try {
          const whRes = await dispatchChannelWebhooks(
            env,
            null,
            channel,
            "flight.alert",
            {
              flightNo: alert.flightNo,
              from: alert.from,
              to: alert.to,
              depDate: alert.depDate,
              depTime: alert.depTime,
              windowType: alert.windowType,
              summary: headline,
            },
            { skipDefaultLine: sentChannels.includes("line") }
          );
          if (whRes?.dispatched > 0) sentChannels.push("webhook");
        } catch {
          // 優雅降級，不影響 LINE / Email 主流程
        }

        // 若已設定推播通道但當次全數發送失敗，不寫入 cron_runs，保留下一小時 Cron 自動重試機會
        if (hasAnyNotifier && sentChannels.length === 0) {
          continue;
        }

        await env.TRIPS_DB.prepare(
          "INSERT OR REPLACE INTO cron_runs (run_date, channel, sent_at, channels_sent) VALUES (?, ?, ?, ?)"
        ).bind(alert.depDate, alert.dedupKey, new Date(nowMs).toISOString(), sentChannels.join(",") || "recorded").run();
        alertsSent += 1;
      }
    } catch (err) {
      auditLog("preflight_channel_error", { channel, error: String(err?.message || err || "").slice(0, 200) });
    }
  }

  auditLog("cron_preflight_reminders_done", { checkedChannels: channels.length, alertsSent, deduplicated });
  return { checkedChannels: channels.length, alertsSent, deduplicated };
}
