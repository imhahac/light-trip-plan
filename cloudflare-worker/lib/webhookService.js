/**
 * webhookService.js
 * F21：開放自動化 Webhook 中心（LINE / Discord / n8n / 自訂 HTTPS 端點）
 * - 嚴格 SSRF 防護：僅允許 https://，封鎖 localhost、私網 CIDR、link-local (169.254.x.x)、IPv6 loopback/ULA
 * - HMAC-SHA256 簽章：X-LTP-Signature-256
 */

const PRIVATE_HOST_PATTERNS = [
  /^localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /^127\./,
  /^10\./,
  /^0\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^\[::1\]$/,
  /^\[::\]$/,
  /^\[::ffff:/i,
  /^\[fc/i,
  /^\[fd/i,
  /^\[fe80:/i,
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
  const host = parsed.hostname.toLowerCase();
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
    return { type: "text", text: `[Light Trip Plan] ${summary}` };
  }
  return {
    event,
    timestamp: new Date().toISOString(),
    data,
  };
}
