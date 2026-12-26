/**
 * mimeParser.js
 * Zero-dependency RFC 5322 / MIME email parser for Cloudflare Email Workers.
 * - Decodes RFC 2047 UTF-8 Base64 (=?UTF-8?B?...?=) and Quoted-Printable (=?UTF-8?Q?...?=) headers
 * - Extracts text/plain or stripped text/html body from single-part or multipart MIME emails
 * - Verifies Authentication-Results header for dkim=pass / spf=pass anti-spoofing
 */

function decodeBase64Utf8(b64) {
  const clean = String(b64 || "").replace(/\s+/g, "");
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

function decodeQuotedPrintableUtf8(input) {
  const unfolded = String(input || "").replace(/=\r?\n/g, "");
  const bytes = [];
  for (let i = 0; i < unfolded.length; i++) {
    if (unfolded[i] === "=" && /^[0-9a-fA-F]{2}$/.test(unfolded.slice(i + 1, i + 3))) {
      bytes.push(parseInt(unfolded.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(unfolded.charCodeAt(i) & 0xff);
    }
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(bytes));
}

export function decodeRfc2047Header(raw) {
  return String(raw || "").replace(
    /=\?([^?]+)\?([BbQq])\?([^?]+)\?=/g,
    (_, _charset, enc, payload) => {
      try {
        if (enc.toUpperCase() === "B") return decodeBase64Utf8(payload);
        return decodeQuotedPrintableUtf8(payload.replace(/_/g, " "));
      } catch {
        return payload;
      }
    }
  );
}

function parseHeadersBlock(headerText) {
  const unfolded = String(headerText || "").replace(/\r?\n[ \t]+/g, " ");
  const headers = new Map();
  let firstAuthResults = "";
  for (const line of unfolded.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    if (key === "authentication-results" && !firstAuthResults) {
      firstAuthResults = val;
    }
    if (!headers.has(key)) headers.set(key, val);
    else headers.set(key, `${headers.get(key)}; ${val}`);
  }
  headers.set("__first_auth_results", firstAuthResults);
  return headers;
}

function stripHtmlTags(html) {
  return String(html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function decodePartBody(body, transferEncoding = "") {
  const enc = String(transferEncoding || "").trim().toLowerCase();
  if (enc === "base64") {
    try { return decodeBase64Utf8(body); } catch { return body; }
  }
  if (enc === "quoted-printable") {
    try { return decodeQuotedPrintableUtf8(body); } catch { return body; }
  }
  return body;
}

function extractBodyFromEntity(rawEntity) {
  const sepMatch = rawEntity.match(/\r?\n\r?\n/);
  if (!sepMatch) return { text: rawEntity.trim(), html: "" };
  const headerText = rawEntity.slice(0, sepMatch.index);
  const bodyText = rawEntity.slice(sepMatch.index + sepMatch[0].length);
  const headers = parseHeadersBlock(headerText);
  const ct = headers.get("content-type") || "text/plain";
  const cte = headers.get("content-transfer-encoding") || "";

  const boundaryMatch = ct.match(/boundary=(?:"([^"]+)"|([^\s;]+))/i);
  if (boundaryMatch) {
    const boundary = boundaryMatch[1] || boundaryMatch[2];
    const parts = bodyText.split(`--${boundary}`);
    let plainText = "";
    let htmlText = "";
    for (const part of parts.slice(1)) {
      if (part.startsWith("--")) break;
      const trimmed = part.replace(/^\r?\n/, "");
      const sub = extractBodyFromEntity(trimmed);
      if (sub.text && !plainText) plainText = sub.text;
      if (sub.html && !htmlText) htmlText = sub.html;
    }
    return { text: plainText || stripHtmlTags(htmlText), html: htmlText };
  }

  const decoded = decodePartBody(bodyText, cte);
  if (/text\/html/i.test(ct)) {
    return { text: stripHtmlTags(decoded), html: decoded };
  }
  if (/text\/plain/i.test(ct) || !ct.includes("/")) {
    return { text: decoded.trim(), html: "" };
  }
  return { text: "", html: "" };
}

/**
 * Parse a raw RFC 5322 email string into headers, subject, auth status, and clean text.
 */
export function parseRawEmail(rawEmail) {
  const raw = String(rawEmail || "");
  const sepMatch = raw.match(/\r?\n\r?\n/);
  const headerText = sepMatch ? raw.slice(0, sepMatch.index) : raw;
  const headers = parseHeadersBlock(headerText);
  const extracted = extractBodyFromEntity(raw);

  const authResults = headers.get("authentication-results") || "";
  const firstAuthResults = headers.get("__first_auth_results") || "";
  const dkimPass = /\bdkim=pass\b/i.test(firstAuthResults || authResults);
  const spfPass = /\bspf=pass\b/i.test(firstAuthResults || authResults);

  return {
    from: headers.get("from") || "",
    to: headers.get("to") || "",
    subject: decodeRfc2047Header(headers.get("subject") || ""),
    date: headers.get("date") || "",
    authResults,
    firstAuthResults,
    dkimPass,
    spfPass,
    text: (extracted.text || "").trim(),
  };
}

/**
 * Extract target channel from sub-address (import+tokyo-2026@trip-in.<domain>)
 * or subject tag ([tokyo-2026]), falling back to defaultChannel.
 */
export function resolveEmailTargetChannel(toAddress, subject, defaultChannel = "default") {
  const toStr = String(toAddress || "");
  const plusMatch = toStr.match(/\+([a-zA-Z0-9_-]{1,64})@/);
  if (plusMatch) return plusMatch[1];

  const subjMatch = String(subject || "").match(/\[([a-zA-Z0-9_-]{1,64})\]/);
  if (subjMatch && !/^pin:/i.test(subjMatch[1])) return subjMatch[1];

  return defaultChannel;
}
