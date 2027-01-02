/**
 * webhookService.js
 * F21：開放自動化 Webhook 中心（LINE 官方帳號 Messaging API / Discord / n8n / 自訂 HTTPS 端點）
 * - 嚴格 SSRF 防護：外部 Webhook 僅允許 https://，封鎖 localhost、私網 CIDR、link-local (169.254.x.x)、IPv6 loopback/ULA
 * - LINE 整合：支援 `line://default`（Worker LINE_USER_ID）與 `line://<U|C|R 32hex>`（每趟旅程指定群組/個人），統一共用 sendLinePushMessage
 * - HMAC-SHA256 簽章：X-LTP-Signature-256
 */

import { sendLinePushMessage } from "./notifyAndDurable.js";

const LINE_TARGET_ID_RE = /^[UCR][0-9a-f]{32}$/i;

export function validateLineTarget(rawTarget) {
  const s = String(rawTarget || "").trim();
  if (!s || s === "default" || s === "line://default") {
    return { ok: true, storedUrl: "line://default", targetTo: null, displayLabel: "default" };
  }
  const cleaned = s.replace(/^line:\/\//i, "").trim();
  if (LINE_TARGET_ID_RE.test(cleaned)) {
    const normalizedId = cleaned[0].toUpperCase() + cleaned.slice(1).toLowerCase();
    return {
      ok: true,
      storedUrl: `line://${normalizedId}`,
      targetTo: normalizedId,
      displayLabel: normalizedId,
    };
  }
  return { ok: false, reason: "invalid_line_target" };
}

export function parseLineTargetUrl(storedUrl) {
  const s = String(storedUrl || "").trim();
  if (!/^line:\/\//i.test(s)) return null;
  const rest = s.replace(/^line:\/\//i, "").trim();
  if (!rest || rest.toLowerCase() === "default") {
    return { isDefault: true, targetTo: null };
  }
  if (LINE_TARGET_ID_RE.test(rest)) {
    const normalizedId = rest[0].toUpperCase() + rest.slice(1).toLowerCase();
    return { isDefault: false, targetTo: normalizedId };
  }
  return null;
}

const PRIVATE_HOST_PATTERNS = [
  /^localhost$/i,
  /\.localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /\.home\.arpa$/i,
  /^127\./,
  /^10\./,
  /^0\./,
  /^0\d+\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^(22[4-9]|23\d|24\d|25[0-5])\./,
  /^::1$/,
  /^::$/,
  /^::ffff:/i,
  /^64:ff9b:/i,
  /^2002:/i,
  /^fc/i,
  /^fd/i,
  /^fe[89ab][0-9a-f]:/i,
  /^\d+$/,
  /^0x[0-9a-f]+$/i,
];

export function validateWebhookUrl(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (!s) return { ok: false, reason: "empty" };
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "https_required" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "credentials_not_allowed" };
  }
  if (parsed.port && parsed.port !== "443") {
    return { ok: false, reason: "invalid_port" };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!host || !host.includes(".") || PRIVATE_HOST_PATTERNS.some((re) => re.test(host))) {
    return { ok: false, reason: "blocked_private_host" };
  }
  return { ok: true, url: parsed.toString() };
}

export async function signWebhookPayload(secret, payloadJson) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(String(secret || "")),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(String(payloadJson || "")));
  const hex = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `sha256=${hex}`;
}

export function formatWebhookPayload(provider = "json", event = "trip.updated", data = {}) {
  const summary = data.summary || `Light Trip Plan 事件：${event}`;
  if (provider === "discord") {
    return { content: `**[Light Trip Plan]** ${summary}` };
  }
  if (provider === "line") {
    return { messages: [{ type: "text", text: `[Light Trip Plan] ${summary}` }] };
  }
  return {
    event,
    timestamp: new Date().toISOString(),
    data,
  };
}

/**
 * 實際派送指定頻道與事件之 Outbound Webhooks（透過 ctx.waitUntil 非同步執行，絕不阻塞主寫入）
 */
export function dispatchChannelWebhooks(env, ctx, channel, event, data = {}, options = {}) {
  if (!env?.TRIPS_DB || !channel || !event) return Promise.resolve({ dispatched: 0 });
  const task = (async () => {
    let rows = [];
    try {
      const res = await env.TRIPS_DB.prepare(
        "SELECT id, provider, url, secret, events_json FROM trip_webhooks WHERE channel = ? AND enabled = 1"
      ).bind(channel).all();
      rows = Array.isArray(res?.results) ? res.results : [];
    } catch {
      return { dispatched: 0 };
    }
    const targets = rows.filter((row) => {
      let events = [];
      try { events = JSON.parse(row.events_json || "[]"); } catch { events = []; }
      if (!Array.isArray(events) || !events.includes(event)) return false;
      if (row.provider === "line" && parseLineTargetUrl(row.url) !== null) return true;
      return validateWebhookUrl(row.url).ok;
    });
    const results = await Promise.allSettled(targets.map(async (row) => {
      const lineParsed = row.provider === "line" ? parseLineTargetUrl(row.url) : null;
      if (lineParsed) {
        const effectiveTo = lineParsed.targetTo || String(env.LINE_USER_ID || "").trim();
        if (
          options.skipDefaultLine &&
          (!lineParsed.targetTo || (env.LINE_USER_ID && effectiveTo === String(env.LINE_USER_ID).trim()))
        ) {
          return { skipped: true, reason: "dedup_default_line" };
        }
        const summaryText = data.summary || `Light Trip Plan 事件：${event}`;
        let status = 502;
        try {
          const lineRes = await sendLinePushMessage(env, `[Light Trip Plan] ${summaryText}`, effectiveTo);
          status = lineRes?.skipped ? 503 : (lineRes?.status || 502);
        } catch {
          status = 502;
        }
        try {
          await env.TRIPS_DB.prepare(
            "UPDATE trip_webhooks SET last_triggered_at = ?, last_status = ? WHERE channel = ? AND id = ?"
          ).bind(Date.now(), status, channel, row.id).run();
        } catch {
          // ignore telemetry update errors
        }
        return { skipped: false, status };
      }

      const urlCheck = validateWebhookUrl(row.url);
      const payloadStr = JSON.stringify(formatWebhookPayload(row.provider, event, { channel, ...data }));
      const headers = { "Content-Type": "application/json" };
      if (row.secret) {
        headers["X-LTP-Signature-256"] = await signWebhookPayload(row.secret, payloadStr);
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      let status = 0;
      let resp = null;
      try {
        resp = await fetch(urlCheck.url, {
          method: "POST",
          headers,
          body: payloadStr,
          redirect: "manual",
          signal: controller.signal,
        });
        status = resp.status;
      } catch {
        status = 502;
      } finally {
        clearTimeout(timer);
        await resp?.body?.cancel?.().catch(() => {});
      }
      try {
        await env.TRIPS_DB.prepare(
          "UPDATE trip_webhooks SET last_triggered_at = ?, last_status = ? WHERE channel = ? AND id = ?"
        ).bind(Date.now(), status, channel, row.id).run();
      } catch {
        // ignore telemetry update errors
      }
      return { skipped: false, status };
    }));
    const dispatched = results.filter((r) => r.status === "fulfilled" && !r.value?.skipped).length;
    return { dispatched };
  })();

  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(task);
  }
  return task;
}
