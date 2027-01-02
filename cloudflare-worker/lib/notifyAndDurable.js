/**
 * notifyAndDurable.js
 * Cron 每日行程摘要、LINE/Resend 推播、Durable Object (TripRoomDO) 與 Cloudflare Workflows (DailyDigestWorkflow)
 */

import { WorkflowEntrypoint } from "cloudflare:workers";
import {
  auditLog,
  escapeHtml,
  getTaipeiDateStr,
  addDaysToYmd,
  getChineseWeekday,
  sanitizeOpsForViewer,
  fetchWithTimeout,
  sanitizeChannel,
} from "./sharedUtils.js";
import {
  d1ReadChannel,
  d1ListChannels,
  replayChannelInbox,
} from "./d1Storage.js";

export function buildDailyTripDigest(payload = {}, channel = "default", targetDate = getTaipeiDateStr()) {
  const tomorrowDate = addDaysToYmd(targetDate, 1);
  const weekday = getChineseWeekday(targetDate);
  const tripTitle = payload?.trip?.title || channel;

  // 1. 今日與明日航班
  const flights = [];
  for (const t of Array.isArray(payload.tickets) ? payload.tickets : []) {
    const outDate = String(t.outboundDate || "").slice(0, 10);
    const inDate = String(t.inboundDate || "").slice(0, 10);
    if (outDate === targetDate || outDate === tomorrowDate) {
      flights.push({
        when: outDate === targetDate ? "今日去程" : "明日去程",
        date: outDate,
        flightNo: t.outboundFlightNo || t.airline || "航班",
        time: `${t.outboundTime || "--:--"} → ${t.outboundArrivalTime || "--:--"}`,
        route: `${t.departRegion || ""} → ${t.returnRegion || ""}`.trim(),
      });
    }
    if (inDate === targetDate || inDate === tomorrowDate) {
      flights.push({
        when: inDate === targetDate ? "今日返程" : "明日返程",
        date: inDate,
        flightNo: t.inboundFlightNo || t.airline || "航班",
        time: `${t.inboundTime || "--:--"} → ${t.inboundArrivalTime || "--:--"}`,
        route: `${t.returnRegion || ""} → ${t.departRegion || ""}`.trim(),
      });
    }
  }

  // 2. 今日入住 / 換宿 / 退房
  const hotels = Array.isArray(payload.hotels) ? payload.hotels : [];
  const checkoutHotel = hotels.find((h) => String(h.checkOut || "").slice(0, 10) === targetDate) || null;
  const checkinHotel = hotels.find((h) => String(h.checkIn || "").slice(0, 10) === targetDate) || null;
  const stayingHotel = hotels.find((h) => {
    const ci = String(h.checkIn || "").slice(0, 10);
    const co = String(h.checkOut || "").slice(0, 10);
    return ci && co && targetDate >= ci && targetDate < co;
  }) || checkinHotel;

  let hotelSummary = "";
  if (checkoutHotel && checkinHotel && checkoutHotel.id !== checkinHotel.id) {
    hotelSummary = `🧳 今日換宿：退房 ${checkoutHotel.name} ➔ 入住 ${checkinHotel.name}${checkinHotel.confirmationNo ? ` (#${checkinHotel.confirmationNo})` : ""}`;
  } else if (checkinHotel) {
    hotelSummary = `🏨 今日入住：${checkinHotel.name}${checkinHotel.confirmationNo ? ` (#${checkinHotel.confirmationNo})` : ""}`;
  } else if (stayingHotel) {
    hotelSummary = `🏨 今晚續住：${stayingHotel.name}${stayingHotel.confirmationNo ? ` (#${stayingHotel.confirmationNo})` : ""}`;
  } else if (checkoutHotel) {
    hotelSummary = `🧳 今日退房：${checkoutHotel.name}`;
  }

  // 3. 今日行程活動
  const todayActs = (Array.isArray(payload.activities) ? payload.activities : [])
    .filter((a) => String(a.startDate || a.date || "").slice(0, 10) === targetDate)
    .sort((a, b) => String(a.time || "").localeCompare(String(b.time || "")));

  // 4. 今日與明日到期未完成待辦
  const dueTodos = (Array.isArray(payload.todos) ? payload.todos : [])
    .filter((td) => {
      if (td.completed || td.isDone) return false;
      const due = String(td.dueDate || "").slice(0, 10);
      return due === targetDate || due === tomorrowDate;
    });

  const hasContent = flights.length > 0 || Boolean(hotelSummary) || todayActs.length > 0 || dueTodos.length > 0;
  const subject = `🧭 [${tripTitle}] ${targetDate} ${weekday} 每日行程提醒`;

  const lines = [subject, ""];
  if (flights.length > 0) {
    lines.push("✈️ 航班提醒：");
    flights.forEach((f) => lines.push(`• [${f.when}] ${f.flightNo} (${f.time}) ${f.route}`));
    lines.push("");
  }
  if (hotelSummary) {
    lines.push(hotelSummary, "");
  }
  if (todayActs.length > 0) {
    lines.push(`📍 今日行程 (${todayActs.length} 項)：`);
    todayActs.slice(0, 8).forEach((a) => {
      lines.push(`• ${a.time ? `${a.time} ` : ""}${a.title || a.name}`);
    });
    lines.push("");
  }
  if (dueTodos.length > 0) {
    lines.push("⏰ 近期到期待辦：");
    dueTodos.forEach((td) => lines.push(`• [${String(td.dueDate).slice(0, 10)}] ${td.title}`));
  }

  const plainText = lines.join("\n").trim();

  const htmlParts = [
    `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;padding:20px;background:#f8fafc;color:#0f172a;border-radius:16px;">`,
    `<div style="background:linear-gradient(135deg,#312e81,#0f172a);color:#fff;padding:18px 20px;border-radius:12px;margin-bottom:16px;">`,
    `<div style="font-size:12px;opacity:.85;">Light Trip Plan 每日行程簡報</div>`,
    `<h2 style="margin:6px 0 0;font-size:18px;">${escapeHtml(tripTitle)}</h2>`,
    `<div style="font-size:13px;color:#c7d2fe;margin-top:4px;">📅 ${escapeHtml(targetDate)} ${escapeHtml(weekday)}</div>`,
    `</div>`,
  ];

  if (flights.length > 0) {
    htmlParts.push(`<div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:14px;margin-bottom:12px;"><div style="font-weight:700;margin-bottom:8px;color:#4338ca;">✈️ 航班提醒</div>`);
    flights.forEach((f) => {
      htmlParts.push(`<div style="font-size:13px;margin:4px 0;"><strong>[${escapeHtml(f.when)}] ${escapeHtml(f.flightNo)}</strong> · ${escapeHtml(f.time)}<br/><span style="color:#64748b;font-size:12px;">${escapeHtml(f.route)}</span></div>`);
    });
    htmlParts.push(`</div>`);
  }

  if (hotelSummary) {
    htmlParts.push(`<div style="background:#fffbeb;border:1px solid #fde68a;border-radius:12px;padding:12px 14px;margin-bottom:12px;font-size:13px;font-weight:600;color:#92400e;">${escapeHtml(hotelSummary)}</div>`);
  }

  if (todayActs.length > 0) {
    htmlParts.push(`<div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:14px;margin-bottom:12px;"><div style="font-weight:700;margin-bottom:8px;color:#0f172a;">📍 今日行程 (${todayActs.length})</div>`);
    todayActs.slice(0, 10).forEach((a) => {
      htmlParts.push(`<div style="font-size:13px;padding:5px 0;border-bottom:1px solid #f1f5f9;"><span style="font-family:monospace;color:#4f46e5;font-weight:700;">${escapeHtml(a.time || "--:--")}</span> ${escapeHtml(a.title || a.name)}</div>`);
    });
    htmlParts.push(`</div>`);
  }

  if (dueTodos.length > 0) {
    htmlParts.push(`<div style="background:#fef2f2;border:1px solid #fecaca;border-radius:12px;padding:14px;margin-bottom:12px;"><div style="font-weight:700;margin-bottom:6px;color:#b91c1c;">⏰ 到期待辦提醒</div>`);
    dueTodos.forEach((td) => {
      htmlParts.push(`<div style="font-size:13px;margin:3px 0;">• [${escapeHtml(String(td.dueDate).slice(0, 10))}] ${escapeHtml(td.title)}</div>`);
    });
    htmlParts.push(`</div>`);
  }

  htmlParts.push(`<div style="text-align:center;font-size:11px;color:#94a3b8;margin-top:12px;">由 Cloudflare Worker Cron + D1 自動發送 · 頻道：${escapeHtml(channel)}</div></div>`);

  return {
    hasContent,
    dateStr: targetDate,
    weekday,
    subject,
    plainText,
    html: htmlParts.join(""),
    counts: {
      flights: flights.length,
      hasHotel: Boolean(hotelSummary),
      activities: todayActs.length,
      todos: dueTodos.length,
    },
  };
}

async function sendLinePushMessage(env, text, targetTo = null) {
  const to = String(targetTo || env?.LINE_USER_ID || "").trim();
  if (!env?.LINE_CHANNEL_ACCESS_TOKEN || !to) {
    return { skipped: true, reason: "LINE credentials not configured" };
  }
  const resp = await fetchWithTimeout("https://api.line.me/v2/bot/message/push", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}`,
    },
    body: JSON.stringify({
      to,
      messages: [{ type: "text", text: String(text).slice(0, 4900) }],
    }),
  });
  await resp?.body?.cancel?.().catch(() => {});
  return { ok: resp.ok, status: resp.status };
}

async function sendResendEmail(env, { to, subject, html, text }) {
  const recipient = to || env.NOTIFY_EMAIL_TO;
  if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL || !recipient) {
    return { skipped: true, reason: "Resend credentials not configured" };
  }
  const recipients = Array.isArray(recipient)
    ? recipient
    : String(recipient).split(",").map((s) => s.trim()).filter(Boolean);
  const resp = await fetchWithTimeout("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
    },
    body: JSON.stringify({
      from: env.RESEND_FROM_EMAIL,
      to: recipients,
      subject,
      html,
      text,
    }),
  });
  let body = null;
  try { body = await resp.json(); } catch { body = null; }
  return { ok: resp.ok, status: resp.status, id: body?.id || null };
}

async function dispatchDailyNotifyForChannel(env, channel, { targetDate = getTaipeiDateStr(), dryRun = false, force = false } = {}) {
  const state = env.TRIPS_DB
    ? await d1ReadChannel(env, channel)
    : (env.SHARED_TRIPS ? await replayChannelInbox(env.SHARED_TRIPS, channel) : { payload: null, revision: 0 });

  const digest = buildDailyTripDigest(state?.payload || {}, channel, targetDate);

  // D1 當日去重保護（防止 Cloudflare Cron at-least-once 重複觸發）
  if (!dryRun && !force && env.TRIPS_DB) {
    try {
      const existingRun = await env.TRIPS_DB.prepare(
        "SELECT run_date FROM cron_runs WHERE run_date = ? AND channel = ?"
      ).bind(targetDate, channel).first();
      if (existingRun) {
        return { channel, dateStr: targetDate, deduplicated: true, skipped: true, digest };
      }
    } catch {
      // 尚未執行 0002_ops_and_media.sql 時優雅降級
    }
  }

  if (!digest.hasContent && !force) {
    return { channel, dateStr: targetDate, skipped: true, reason: "no_events_today", digest };
  }

  if (dryRun) {
    return {
      channel,
      dateStr: targetDate,
      dryRun: true,
      configuredProviders: {
        line: Boolean(env.LINE_CHANNEL_ACCESS_TOKEN && env.LINE_USER_ID),
        resend: Boolean(env.RESEND_API_KEY && env.RESEND_FROM_EMAIL && env.NOTIFY_EMAIL_TO),
      },
      digest,
    };
  }

  const [lineRes, resendRes] = await Promise.all([
    sendLinePushMessage(env, digest.plainText),
    sendResendEmail(env, {
      subject: digest.subject,
      html: digest.html,
      text: digest.plainText,
    }),
  ]);

  const delivered = [];
  if (lineRes?.ok) delivered.push("line");
  if (resendRes?.ok) delivered.push("resend");

  if (delivered.length > 0 && env.TRIPS_DB) {
    try {
      await env.TRIPS_DB.prepare(
        "INSERT OR REPLACE INTO cron_runs (run_date, channel, sent_at, channels_sent) VALUES (?, ?, ?, ?)"
      ).bind(targetDate, channel, new Date().toISOString(), delivered.join(",")).run();
    } catch {
      // 尚未套用 0002 時優雅略過
    }
  }

  auditLog("daily_notify_dispatched", { channel, dateStr: targetDate, delivered, counts: digest.counts });
  return { channel, dateStr: targetDate, delivered, line: lineRes, resend: resendRes, counts: digest.counts };
}

// ── Phase CF-2：R2 HMAC-SHA256 簽名媒體儲存 ＋ Workers AI 辨識引擎 ─────────────

const WS_TICKET_TTL_MS = 60 * 1000;

/**
 * Phase CF-4：透過 Durable Objects (TripRoomDO) 非同步廣播頻道版本異動
 */
async function notifyTripRoomOps(env, ctx, channel, revision, ops = [], actor = null) {
  if (!env?.TRIP_ROOMS || !channel || !revision) return;
  const doTask = async () => {
    try {
      const id = env.TRIP_ROOMS.idFromName(channel);
      const stub = env.TRIP_ROOMS.get(id);
      await stub.fetch(new Request("https://trip-room.internal/broadcast", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "op_applied",
          channel,
          revision,
          ops,
          actor: actor || null,
          ts: new Date().toISOString(),
        }),
      }));
    } catch (err) {
      auditLog("realtime_ops_broadcast_error", { channel, revision, error: err?.message || String(err) });
    }
  };
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(doTask());
  } else {
    await doTask();
  }
}

// ── v4.0 Phase 2：D1 項目列正規化引擎 (trips + trip_items) 與舊 channels 雙讀懶遷移 ──

async function notifyTripRoomRevision(env, ctx, channel, revision, actor = null) {
  if (!env?.TRIP_ROOMS || !channel || !revision) return;
  const doTask = async () => {
    try {
      const id = env.TRIP_ROOMS.idFromName(channel);
      const stub = env.TRIP_ROOMS.get(id);
      await stub.fetch(new Request("https://trip-room.internal/broadcast", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "revision_bumped",
          channel,
          revision,
          actor: actor || null,
          ts: new Date().toISOString(),
        }),
      }));
    } catch (err) {
      auditLog("realtime_broadcast_error", { channel, revision, error: err?.message || String(err) });
    }
  };

  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(doTask());
  } else {
    await doTask();
  }
}

async function notifyTripRoomMemberRevoked(env, ctx, channel, revokedUserId, { mode = "revoked" } = {}) {
  if (!env?.TRIP_ROOMS || !channel || !revokedUserId) return;
  const doTask = async () => {
    try {
      const id = env.TRIP_ROOMS.idFromName(channel);
      const stub = env.TRIP_ROOMS.get(id);
      await stub.fetch(new Request("https://trip-room.internal/revoke-member", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channel,
          revokedUserId: String(revokedUserId),
          mode,
          ts: new Date().toISOString(),
        }),
      }));
    } catch (err) {
      auditLog("realtime_revoke_broadcast_error", { channel, revokedUserId, error: err?.message || String(err) });
    }
  };
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(doTask());
  } else {
    await doTask();
  }
}

/**
 * Phase CF-4：驗證 Cloudflare Turnstile 權杖
 */

export class TripRoomDO {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    // Phase 3：Edge 自動回應 "ping" -> "pong"，完全不喚醒 DO、0 耗時、0 計費
    if (
      typeof this.ctx?.setWebSocketAutoResponse === "function" &&
      typeof globalThis.WebSocketRequestResponsePair === "function"
    ) {
      try {
        this.ctx.setWebSocketAutoResponse(new globalThis.WebSocketRequestResponsePair("ping", "pong"));
      } catch {
        // ignore in mock/test environments
      }
    }
  }

  _getSocketMeta(ws) {
    try {
      return typeof ws.deserializeAttachment === "function" ? ws.deserializeAttachment() : null;
    } catch {
      return null;
    }
  }

  _broadcastJson(payload, excludeWs = null) {
    const sockets = typeof this.ctx?.getWebSockets === "function" ? this.ctx.getWebSockets() : [];
    const defaultSerialized = JSON.stringify(payload);
    let delivered = 0;
    for (const ws of sockets) {
      if (excludeWs && ws === excludeWs) continue;
      try {
        // Phase 3 + F-02：對未授權金額之 Live 唯讀觀看者，於 DO 端強制過濾費用與價格欄位
        if (payload?.type === "op_applied") {
          const meta = this._getSocketMeta(ws);
          if (meta?.role === "viewer") {
            const filteredOps = sanitizeOpsForViewer(payload.ops, Boolean(meta?.includeCosts));
            if (filteredOps.length === 0) continue;
            ws.send(JSON.stringify({ ...payload, ops: filteredOps }));
            delivered += 1;
            continue;
          }
        }
        ws.send(defaultSerialized);
        delivered += 1;
      } catch {
        // 忽略已斷線的 socket
      }
    }
    return delivered;
  }

  _collectMembers(excludeWs = null) {
    const sockets = typeof this.ctx?.getWebSockets === "function" ? this.ctx.getWebSockets() : [];
    const active = excludeWs ? sockets.filter((s) => s !== excludeWs) : sockets;
    const members = active.slice(0, 50).map((s) => {
      const m = this._getSocketMeta(s) || {};
      return {
        label: String(m.label || "member").slice(0, 40),
        role: m.role === "viewer" ? "viewer" : "editor",
        activeDay: m.activeDay ?? null,
        editingKey: m.editingKey || null,
      };
    });
    return { count: active.length, members };
  }

  _broadcastPresence(channel, excludeWs = null) {
    const { count, members } = this._collectMembers(excludeWs);
    return this._broadcastJson({
      type: "presence",
      channel: channel || "default",
      count,
      members,
      ts: new Date().toISOString(),
    }, excludeWs);
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/presence" && request.method === "GET") {
      const { count, members } = this._collectMembers();
      return new Response(JSON.stringify({ ok: true, count, members }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (url.pathname === "/revoke-member" && request.method === "POST") {
      let body = {};
      try {
        body = await request.json();
      } catch {
        return new Response(JSON.stringify({ error: "Invalid JSON" }), { status: 400 });
      }
      const revokedUserId = String(body.revokedUserId || "").trim();
      const ch = sanitizeChannel(body.channel || "default");
      if (!revokedUserId) {
        return new Response(JSON.stringify({ error: "Missing revokedUserId" }), { status: 400 });
      }
      const isRoleChange = body.mode === "role_changed";
      const sockets = typeof this.ctx?.getWebSockets === "function" ? this.ctx.getWebSockets() : [];
      const payload = JSON.stringify({
        type: isRoleChange ? "member_role_changed" : "member_revoked",
        channel: ch,
        revokedUserId,
        ts: body.ts || new Date().toISOString(),
      });
      let kicked = 0;
      const kickedSockets = new Set();
      for (const ws of sockets) {
        const meta = this._getSocketMeta(ws);
        const rawMetaKeyId = String(meta?.keyId || "");
        const normalizedMetaId = rawMetaKeyId.replace(/^viewer:[01]:/, "");
        if (meta && (meta.userId === revokedUserId || rawMetaKeyId === revokedUserId || normalizedMetaId === revokedUserId)) {
          try {
            ws.send(payload);
          } catch {
            // ignore send failure
          }
          try {
            ws.close(isRoleChange ? 4004 : 4003, isRoleChange ? "member_role_changed" : "member_revoked");
          } catch {
            // ignore close failure
          }
          kickedSockets.add(ws);
          kicked += 1;
        }
      }
      if (kicked > 0) {
        // 廣播最新在線名單給未被踢出的剩餘連線
        const remaining = sockets.filter((s) => !kickedSockets.has(s));
        const members = remaining.slice(0, 50).map((s) => {
          const m = this._getSocketMeta(s) || {};
          return {
            label: String(m.label || "member").slice(0, 40),
            role: m.role === "viewer" ? "viewer" : "editor",
            activeDay: m.activeDay ?? null,
            editingKey: m.editingKey || null,
          };
        });
        const presenceJson = JSON.stringify({
          type: "presence",
          channel: ch,
          count: remaining.length,
          members,
          ts: new Date().toISOString(),
        });
        for (const ws of remaining) {
          try { ws.send(presenceJson); } catch { /* ignore */ }
        }
      }
      return new Response(JSON.stringify({ ok: true, kicked }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (url.pathname === "/broadcast" && request.method === "POST") {
      let body = {};
      try {
        body = await request.json();
      } catch {
        return new Response(JSON.stringify({ error: "Invalid JSON" }), { status: 400 });
      }
      const delivered = this._broadcastJson(body);
      return new Response(JSON.stringify({ ok: true, delivered }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (url.pathname === "/kick-viewers" && request.method === "POST") {
      const ch = sanitizeChannel(url.searchParams.get("channel") || "default");
      const sockets = this.ctx.getWebSockets();
      const kickedSockets = new Set();
      let kicked = 0;
      for (const ws of sockets) {
        const meta = this._getSocketMeta(ws);
        // CR-P1-1：僅踢除匿名 Live Share 觀看者，保留已授權之 trip_members viewer 連線
        const isLive = meta?.isLiveShare === true
          || meta?.keyId === "viewer:0"
          || meta?.keyId === "viewer:1";
        if (meta?.role === "viewer" && isLive) {
          try {
            ws.close(4003, "Live share revoked or rotated");
            kickedSockets.add(ws);
            kicked += 1;
          } catch { /* ignore */ }
        }
      }
      if (kicked > 0) {
        const remaining = sockets.filter((s) => !kickedSockets.has(s));
        const members = remaining.slice(0, 50).map((s) => {
          const m = this._getSocketMeta(s) || {};
          return {
            label: String(m.label || "member").slice(0, 40),
            role: m.role === "viewer" ? "viewer" : "editor",
            activeDay: m.activeDay ?? null,
            editingKey: m.editingKey || null,
          };
        });
        const presenceJson = JSON.stringify({
          type: "presence",
          channel: ch,
          count: remaining.length,
          members,
          ts: new Date().toISOString(),
        });
        for (const ws of remaining) {
          try { ws.send(presenceJson); } catch { /* ignore */ }
        }
      }
      return new Response(JSON.stringify({ ok: true, kicked }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (url.pathname === "/kick-all" && request.method === "POST") {
      const sockets = this.ctx.getWebSockets();
      let kicked = 0;
      for (const ws of sockets) {
        try {
          ws.close(4003, "Channel cleared");
          kicked += 1;
        } catch { /* ignore */ }
      }
      return new Response(JSON.stringify({ ok: true, kicked }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (url.pathname === "/connect") {
      const upgradeHeader = (request.headers.get("Upgrade") || "").toLowerCase();
      if (upgradeHeader !== "websocket") {
        return new Response("Expected Upgrade: websocket", { status: 426 });
      }
      // P1-14：單房最大同時連線數保護（50 連線），防範大量匿名 WebSocket 連線耗盡 DO 記憶體
      if (this.ctx.getWebSockets().length >= 50) {
        return new Response("Room connection limit reached", { status: 429 });
      }
      const channel = sanitizeChannel(url.searchParams.get("channel"));
      const label = (url.searchParams.get("label") || "member").slice(0, 60);
      const keyId = (url.searchParams.get("keyId") || "master").slice(0, 60);
      const userId = (url.searchParams.get("userId") || "").slice(0, 60);
      const role = url.searchParams.get("role") === "viewer" ? "viewer" : "editor";
      const isLiveShare = url.searchParams.get("isLiveShare") === "1" || keyId === "viewer:0" || keyId === "viewer:1";
      const includeCosts = url.searchParams.get("includeCosts") === "1";

      // globalThis.WebSocketPair 為 Cloudflare Workers 內建 API
      const pair = new globalThis.WebSocketPair();
      const [client, server] = Object.values(pair);

      if (typeof server.serializeAttachment === "function") {
        server.serializeAttachment({
          channel,
          label,
          keyId,
          userId,
          role,
          isLiveShare,
          includeCosts,
          activeDay: null,
          editingKey: null,
          connectedAt: Date.now(),
        });
      }
      this.ctx.acceptWebSocket(server);
      this._broadcastPresence(channel);

      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response("Not Found", { status: 404 });
  }

  webSocketMessage(ws, message) {
    try {
      const text = typeof message === "string" ? message : "";
      // P1-14：限制單筆 WebSocket 訊息 ≤ 4KB，防範大封包 JSON.parse CPU/記憶體 DoS
      if (!text || text.length > 4096) return;
      if (text === "ping") {
        ws.send(JSON.stringify({ type: "pong", ts: Date.now() }));
        return;
      }
      const parsed = JSON.parse(text);
      if (parsed?.type === "ping") {
        ws.send(JSON.stringify({ type: "pong", ts: Date.now() }));
        return;
      }
      if (parsed?.type === "focus") {
        const meta = this._getSocketMeta(ws) || { channel: "default", label: "member", role: "editor" };
        // P1-14：唯讀觀看者不可觸發全房 _broadcastPresence 廣播放大，且編輯者每 250ms 節流
        if (meta.role === "viewer") return;
        const now = Date.now();
        if (meta.lastFocusAt && now - Number(meta.lastFocusAt) < 250) return;
        const nextMeta = {
          ...meta,
          activeDay: Number.isInteger(Number(parsed.activeDay)) ? Number(parsed.activeDay) : null,
          editingKey: parsed.editingKey ? String(parsed.editingKey).slice(0, 140) : null,
          lastFocusAt: now,
        };
        if (typeof ws.serializeAttachment === "function") {
          ws.serializeAttachment(nextMeta);
        }
        this._broadcastPresence(nextMeta.channel);
      }
    } catch {
      // 忽略無法解析之心跳或訊息
    }
  }

  webSocketClose(ws) {
    let channel = "default";
    try {
      const meta = typeof ws.deserializeAttachment === "function" ? ws.deserializeAttachment() : null;
      if (meta?.channel) channel = meta.channel;
    } catch {
      // ignore
    }
    this._broadcastPresence(channel, ws);
  }

  webSocketError(ws) {
    try {
      ws.close(1011, "WebSocket error");
    } catch {
      // ignore
    }
    this.webSocketClose(ws);
  }
}

// ── v4.1.0 原生 Rate Limiter 輔助（未綁定時優雅回退，不中斷本地測試） ──────────

const WORKFLOW_CHANNELS_PER_STEP = 5;
const WORKFLOW_MAX_CHANNELS = 200;

export class DailyDigestWorkflow extends WorkflowEntrypoint {
  async run(event, step) {
    const params = event?.payload || {};
    const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(String(params.targetDate || ""))
      ? String(params.targetDate)
      : getTaipeiDateStr();
    const dryRun = Boolean(params.dryRun);
    const force = Boolean(params.force);

    const channels = await step.do("collect-channels", async () => {
      if (Array.isArray(params.channels) && params.channels.length > 0) {
        return params.channels.map((c) => sanitizeChannel(c)).filter(Boolean).slice(0, WORKFLOW_MAX_CHANNELS);
      }
      if (this.env?.CRON_NOTIFY_CHANNELS) {
        return String(this.env.CRON_NOTIFY_CHANNELS)
          .split(",")
          .map((c) => sanitizeChannel(c))
          .filter(Boolean)
          .slice(0, WORKFLOW_MAX_CHANNELS);
      }
      // BE-P0-4：未明確指定頻道白名單時絕不掃描全租戶頻道廣播至全域管理員信箱／LINE
      return [];
    });

    const summary = { targetDate, totalChannels: channels.length, batches: 0, dispatched: 0, errors: 0 };
    for (let i = 0; i < channels.length; i += WORKFLOW_CHANNELS_PER_STEP) {
      const batchIdx = Math.floor(i / WORKFLOW_CHANNELS_PER_STEP);
      const batch = channels.slice(i, i + WORKFLOW_CHANNELS_PER_STEP);
      const batchOut = await step.do(
        `dispatch-batch-${batchIdx}`,
        { retries: { limit: 3, delay: "10 seconds", backoff: "exponential" } },
        async () => {
          let okCount = 0;
          let errCount = 0;
          for (const ch of batch) {
            try {
              await dispatchDailyNotifyForChannel(this.env, ch, { targetDate, dryRun, force });
              okCount += 1;
            } catch (err) {
              errCount += 1;
              auditLog("workflow_notify_channel_error", { channel: ch, targetDate, error: err?.message || String(err) });
            }
          }
          return { okCount, errCount };
        }
      );
      summary.batches += 1;
      summary.dispatched += Number(batchOut?.okCount || 0);
      summary.errors += Number(batchOut?.errCount || 0);
    }

    auditLog("workflow_daily_digest_done", summary);
    return summary;
  }
}


async function notifyTripRoomClear(env, ctx, channel) {
  if (!env?.TRIP_ROOMS) return;
  const doCall = (async () => {
    try {
      const stub = env.TRIP_ROOMS.get(env.TRIP_ROOMS.idFromName(channel));
      await stub.fetch(`https://trip-room.internal/kick-all?channel=${encodeURIComponent(channel)}`, {
        method: "POST",
      });
    } catch {
      // ignore DO error
    }
  })();
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(doCall);
  } else {
    await doCall;
  }
}

export {
  sendLinePushMessage,
  sendResendEmail,
  dispatchDailyNotifyForChannel,
  WS_TICKET_TTL_MS,
  notifyTripRoomOps,
  notifyTripRoomRevision,
  notifyTripRoomMemberRevoked,
  notifyTripRoomClear,
};
