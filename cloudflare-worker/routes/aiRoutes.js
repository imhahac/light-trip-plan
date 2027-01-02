/**
 * aiRoutes.js
 * Workers AI 收據解析、訂票萃取、文章/URL 批次抽景點（防 SSRF）、對話助手與 AI Search 路由
 */

import { checkKeyAuthorization, checkTripMemberAccess } from "../lib/authGuard.js";
import {
  MAX_PAYLOAD_BYTES,
  auditLog,
  getClientIp,
  recordAuthFailure,
  getTaipeiDateStr,
  base64ToUint8Array,
  sanitizeAiChatHistory,
  extractWorkersAiText,
  extractJsonObjectFromText,
  cleanAiChatReply,
  trackMetric,
  sanitizeChannel,
  checkNativeRateLimit,
  validateSafePublicUrl,
  readJsonBodyWithLimit,
} from "../lib/sharedUtils.js";
import { d1ReadChannel, replayChannelInbox } from "../lib/d1Storage.js";
import { authenticateApiRequest } from "../lib/auth.js";
import {
  detectImageMimeFromBytes,
  runWorkersAiWithFallback,
  consumeAiDailyQuota,
  searchChannelR2Docs,
} from "../lib/mediaAndAi.js";
import {
  buildServerTripFacts,
  resolveServerTransitGrounding,
  verifyAndRefineAiReply,
} from "../lib/aiGrounding.js";

export async function handleAiRoutes({ request, env, url, json }) {
    // ── F07：一鍵貼上多日 AI／部落格文字行程 → 結構化拆日 JSON（嚴守 readJsonBodyWithLimit） ──
    if (url.pathname === "/api/v1/ai/parse-itinerary" && request.method === "POST") {
      if (!env.AI) {
        return json({ error: "Workers AI (env.AI) 尚未綁定啟用，請使用離線智慧拆日模式" }, 503);
      }
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      if (auth.role === "subkey" && !(Array.isArray(auth.permissions) && (auth.permissions.includes("write") || auth.permissions.includes("admin")))) {
        return json({ error: "Forbidden: write permission required" }, 403);
      }
      const rlItin = await checkNativeRateLimit(env, "API_RATE_LIMITER", `ai:${auth.userId || auth.keyId || getClientIp(request)}`);
      if (!rlItin.allowed) {
        return json({ error: "AI 請求過於頻繁，請稍後再試 (429)" }, 429, { "Retry-After": "60" });
      }
      const parsedBody = await readJsonBodyWithLimit(request, 128 * 1024);
      if (!parsedBody.ok) {
        return json({ error: parsedBody.status === 413 ? "文字內容超過上限 (413)" : "請以 JSON 傳入 { text }" }, parsedBody.status);
      }
      const text = String(parsedBody.data?.text || "").trim();
      if (text.length < 10) {
        return json({ error: "請提供至少 10 個字的多日行程內容" }, 400);
      }
      const quota = await consumeAiDailyQuota(env, auth.userId || auth.keyId || "master", auth.role === "admin");
      if (!quota.allowed) {
        return json({ error: `今日 Workers AI 額度已達上限 (${quota.used}/${quota.limit})`, quota }, 429);
      }
      let aiResp;
      try {
        ({ resp: aiResp } = await runWorkersAiWithFallback(env, {
          kind: "text",
          skipCache: true,
          payload: {
            messages: [
              {
                role: "system",
                content:
                  "Parse the multi-day travel itinerary text into strict JSON ONLY (no markdown). " +
                  "Format: {\"days\":[{\"dayIndex\":0,\"theme\":\"\",\"places\":[{\"name\":\"\",\"time\":\"HH:mm\",\"durationMin\":60,\"address\":\"\",\"notes\":\"\"}]}]}. " +
                  "Keep dayIndex 0-based sequentially. Use empty string if time/address/notes unknown.",
              },
              { role: "user", content: text.slice(0, 12000) },
            ],
            max_tokens: 2048,
            temperature: 0.1,
          },
        }));
      } catch (err) {
        return json({ error: `Workers AI 暫時無法回應：${err?.message || String(err)}` }, 502);
      }
      const parsedJson = extractJsonObjectFromText(extractWorkersAiText(aiResp));
      if (!parsedJson || !Array.isArray(parsedJson.days)) {
        return json({ error: "AI 無法解析多日行程結構，請改用離線智慧拆日" }, 422);
      }
      return json({ success: true, provider: "workers-ai", days: parsedJson.days, remainingToday: quota.remaining });
    }

    // ── Phase CF-2 路由：Workers AI 收據辨識與訂房信解析 (/api/v1/ai/*) ─────────
    if (url.pathname === "/api/v1/ai/parse-receipt" && request.method === "POST") {
      if (!env.AI) {
        return json({ error: "Workers AI (env.AI) 尚未綁定啟用，請改用 BYOK 模式" }, 503);
      }
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      const access = await checkTripMemberAccess(env, auth, sanitizeChannel(url.searchParams.get("channel")), "write");
      if (!access.allowed) return json({ error: access.error }, access.status);

      const rlReceipt = await checkNativeRateLimit(env, "API_RATE_LIMITER", `ai:${auth.userId || auth.keyId || getClientIp(request)}`);
      if (!rlReceipt.allowed) {
        return json({ error: "AI 辨識請求過於頻繁，請稍後再試 (429)" }, 429, { "Retry-After": "60" });
      }
      const parsedReceipt = await readJsonBodyWithLimit(request, 4 * 1024 * 1024);
      if (!parsedReceipt.ok) {
        return json({ error: parsedReceipt.status === 413 ? "圖片請求超過上限 (413)" : "請以 JSON 傳入 { imageBase64 }" }, parsedReceipt.status);
      }
      const body = parsedReceipt.data;
      if (!body.imageBase64 || String(body.imageBase64).length > MAX_PAYLOAD_BYTES) {
        return json({ error: "缺少 imageBase64 或圖片壓縮後仍超過 900KB 上限" }, 400);
      }

      const imageBytes = base64ToUint8Array(body.imageBase64);
      if (!imageBytes || imageBytes.byteLength === 0) {
        return json({ error: "無效的 Base64 圖片資料" }, 400);
      }

      const quota = await consumeAiDailyQuota(env, auth.userId || auth.keyId || "master", auth.role === "admin");
      if (!quota.allowed) {
        trackMetric(env, { event: "ai_quota_exceeded", route: url.pathname, method: "POST", status: 429, subjectId: auth.userId || auth.keyId || "master", extra: quota.scope });
        return json({
          error: `今日 Workers AI 免費保護額度已達上限 (${quota.used}/${quota.limit} 次)，請改用 BYOK 或明日再試`,
          quota,
        }, 429);
      }

      const receiptPrompt =
        "Extract receipt fields and return ONLY valid JSON (no markdown) with keys: " +
        "title (string, merchant or store name), " +
        "amount (number, final total paid), " +
        "currency (3-letter ISO like JPY/TWD/USD/KRW/EUR), " +
        "date (YYYY-MM-DD or empty string), " +
        "category (one of food/transport/shopping/lodging/ticket/other), " +
        "notes (optional concise string <= 150 chars summarizing top 3-5 purchased items and tax-free/tax-included tag if visible, e.g. '抹茶拿鐵×2、伴手禮盒（免稅）').";

      const cleanBase64 = String(body.imageBase64).replace(/^data:[^;]+;base64,/i, "").replace(/\s+/g, "");
      const mimeType = detectImageMimeFromBytes(imageBytes);
      const dataUri = `data:${mimeType};base64,${cleanBase64}`;

      let aiResp;
      let aiModelUsed = null;
      const aiStart = Date.now();
      try {
        ({ resp: aiResp, model: aiModelUsed } = await runWorkersAiWithFallback(env, {
          kind: "multimodal",
          skipCache: true,
          payload: {
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: receiptPrompt },
                  { type: "image_url", image_url: { url: dataUri } },
                ],
              },
            ],
            max_tokens: 512,
            temperature: 0.1,
          },
        }));
      } catch (mmErr) {
        auditLog("ai_parse_receipt_multimodal_fallback", {
          keyId: auth.keyId,
          error: mmErr?.message || String(mmErr),
        });
        try {
          ({ resp: aiResp, model: aiModelUsed } = await runWorkersAiWithFallback(env, {
            kind: "vision",
            skipCache: true,
            payload: {
              prompt: receiptPrompt,
              image: Array.from(imageBytes),
              max_tokens: 384,
            },
          }));
        } catch (err) {
          auditLog("ai_parse_receipt_error", { keyId: auth.keyId, error: err?.message || String(err) });
          return json({ error: `Workers AI 暫時無法回應：${err?.message || String(err)}` }, 502);
        }
      }

      const rawText = extractWorkersAiText(aiResp);
      const parsed = extractJsonObjectFromText(rawText) || {};
      const receipt = {
        title: String(parsed.title || "收據消費").trim().slice(0, 80),
        amount: Number(parsed.amount) > 0 ? Number(parsed.amount) : 0,
        currency: /^[A-Z]{3}$/.test(String(parsed.currency || "").toUpperCase())
          ? String(parsed.currency).toUpperCase()
          : "JPY",
        date: /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.date || "")) ? String(parsed.date) : getTaipeiDateStr(),
        category: ["food", "transport", "shopping", "lodging", "ticket", "other"].includes(String(parsed.category || "").toLowerCase())
          ? String(parsed.category).toLowerCase()
          : "other",
        notes: String(parsed.notes || "").trim().slice(0, 160),
      };

      auditLog("ai_parse_receipt", { keyId: auth.keyId, model: aiModelUsed, currency: receipt.currency, amount: receipt.amount, remaining: quota.remaining });
      trackMetric(env, { event: "ai_parse_receipt", route: url.pathname, method: "POST", status: 200, latencyMs: Date.now() - aiStart, subjectId: auth.userId || auth.keyId || "master", extra: aiModelUsed || "" });
      return json({
        success: true,
        provider: "workers-ai",
        model: aiModelUsed,
        receipt,
        remainingToday: quota.remaining,
      });
    }

    if (url.pathname === "/api/v1/ai/parse-booking" && request.method === "POST") {
      if (!env.AI) {
        return json({ error: "Workers AI (env.AI) 尚未綁定啟用" }, 503);
      }
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      const channel = sanitizeChannel(url.searchParams.get("channel"));
      const access = await checkTripMemberAccess(env, auth, channel, "write");
      if (!access.allowed) return json({ error: access.error }, access.status);

      const rlBooking = await checkNativeRateLimit(env, "API_RATE_LIMITER", `ai:${auth.userId || auth.keyId || getClientIp(request)}`);
      if (!rlBooking.allowed) {
        return json({ error: "AI 辨識請求過於頻繁，請稍後再試 (429)" }, 429, { "Retry-After": "60" });
      }
      const parsedBooking = await readJsonBodyWithLimit(request, 128 * 1024);
      if (!parsedBooking.ok) {
        return json({ error: parsedBooking.error }, parsedBooking.status);
      }
      const body = parsedBooking.data;
      const text = String(body.text || "").trim();
      if (!text || text.length > 64 * 1024) {
        return json({ error: "text 內容不可為空且上限為 64KB" }, 400);
      }

      const quota = await consumeAiDailyQuota(env, auth.userId || auth.keyId || "master", auth.role === "admin");
      if (!quota.allowed) {
        trackMetric(env, { event: "ai_quota_exceeded", route: url.pathname, method: "POST", status: 429, subjectId: auth.userId || auth.keyId || "master", extra: quota.scope });
        return json({ error: `今日 Workers AI 免費保護額度已達上限 (${quota.used}/${quota.limit} 次)`, quota }, 429);
      }

      let aiResp;
      let aiModelUsed = null;
      const aiStart = Date.now();
      try {
        ({ resp: aiResp, model: aiModelUsed } = await runWorkersAiWithFallback(env, {
          kind: "text",
          skipCache: true,
          payload: {
            messages: [
              {
                role: "system",
                content:
                  "You extract travel bookings (flights, hotels, trains, activities) from e-ticket PDFs or confirmation emails into strict JSON ONLY (no markdown, no explanation). " +
                  "Return an object with optional arrays: tickets, hotels, activities. " +
                  "Each item in tickets uses: {category: 'flight'|'train'|'bus'|'ferry', airline, flightNumber, from, to, departureDate, departureTime, arrivalDate, arrivalTime, confirmationNo, passengerName, seat, terminal, currency, priceTotal, notes} where dates are YYYY-MM-DD, times are HH:mm, and from/to are 3-letter IATA airport codes or station names. " +
                  "Each item in hotels uses: {name, address, checkIn, checkOut, confirmationNo, currency, priceTotal, notes}. " +
                  "Each item in activities uses: {title, startDate, time, location, confirmationNo, currency, priceTotal, notes}. " +
                  "Omit unknown fields or set them to empty string. Never invent airport codes or dates.",
              },
              { role: "user", content: text.slice(0, 12000) },
            ],
            max_tokens: 1024,
            temperature: 0.1,
            repetition_penalty: 1.1,
          },
        }));
      } catch (err) {
        auditLog("ai_parse_booking_error", { keyId: auth.keyId, channel, error: err?.message || String(err) });
        return json({ error: `Workers AI 暫時無法回應：${err?.message || String(err)}` }, 502);
      }

      const rawText = extractWorkersAiText(aiResp);
      const parsed = extractJsonObjectFromText(rawText);
      if (!parsed || typeof parsed !== "object") {
        return json({ error: "AI 無法從文字中萃取出結構化預訂資料", rawPreview: String(rawText).slice(0, 200) }, 422);
      }

      auditLog("ai_parse_booking", { keyId: auth.keyId, channel, model: aiModelUsed, remaining: quota.remaining });
      trackMetric(env, { event: "ai_parse_booking", route: url.pathname, method: "POST", status: 200, latencyMs: Date.now() - aiStart, subjectId: auth.userId || auth.keyId || "master", extra: aiModelUsed || channel });
      return json({
        success: true,
        provider: "workers-ai",
        channel,
        parsed,
        remainingToday: quota.remaining,
      });
    }

    // ── v0.5.0 功能 #3：貼文章 / 公開 URL AI 批次抽景點（防 SSRF 逐跳校驗 + 200KB 串流截斷） ──
    if (url.pathname === "/api/v1/ai/extract-places" && request.method === "POST") {
      if (!env.AI) {
        return json({ error: "Workers AI (env.AI) 尚未綁定啟用" }, 503);
      }
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      const rawChannel = url.searchParams.get("channel");
      const channel = rawChannel ? sanitizeChannel(rawChannel) : "";
      if (auth.role === "subkey") {
        if (channel) {
          const readAccess = checkKeyAuthorization(auth, "read", channel);
          const writeAccess = checkKeyAuthorization(auth, "write", channel);
          if (!readAccess.allowed && !writeAccess.allowed) {
            return json({ error: readAccess.error }, readAccess.status);
          }
        } else {
          const perms = Array.isArray(auth.permissions) ? auth.permissions : [];
          if (!perms.includes("read") && !perms.includes("write")) {
            return json({ error: "權限不足：子金鑰缺少 read/write 權限 (403)" }, 403);
          }
        }
      }

      const aiRlKey = auth.userId || auth.keyId || getClientIp(request);
      const aiRl = await checkNativeRateLimit(env, "API_RATE_LIMITER", `ai:${aiRlKey}`);
      if (!aiRl.allowed) {
        trackMetric(env, { event: "rate_limited", route: url.pathname, method: "POST", status: 429, subjectId: aiRlKey });
        return json({ error: "AI 請求頻率過高，請稍後再試 (429)" }, 429, { "Retry-After": "60" });
      }

      const parsedExtract = await readJsonBodyWithLimit(request, 1024 * 1024);
      if (!parsedExtract.ok) {
        return json({ error: parsedExtract.error }, parsedExtract.status);
      }
      const body = parsedExtract.data;

      const rawTextInput = String(body.text || "").trim();
      const rawUrlInput = String(body.url || "").trim();
      const rawImages = Array.isArray(body.images) ? body.images : [];
      if (!rawTextInput && !rawUrlInput && rawImages.length === 0) {
        return json({ error: "請提供文章文字 (text)、公開網址 (url) 或截圖 (images)" }, 400);
      }
      if (rawTextInput.length > 64 * 1024) {
        return json({ error: "文章內容上限為 64KB，請精簡後再試" }, 400);
      }
      if (rawImages.length > 3) {
        return json({ error: "單次最多上傳 3 張截圖，請分批辨識" }, 400);
      }
      const validImages = [];
      let totalImageChars = 0;
      for (const img of rawImages) {
        const s = String(img || "").trim();
        if (!/^data:image\/(webp|jpeg|jpg|png);base64,[A-Za-z0-9+/=]+$/i.test(s)) {
          return json({ error: "截圖格式不支援，僅接受壓縮後的 JPEG / PNG / WebP Data URL" }, 400);
        }
        if (s.length > 320 * 1024) {
          return json({ error: "單張截圖過大（上限約 220KB），請先壓縮後再送出" }, 400);
        }
        totalImageChars += s.length;
        validImages.push(s);
      }
      if (totalImageChars > 900 * 1024) {
        return json({ error: "截圖總大小超過上限（約 650KB），請減少張數或重新壓縮" }, 400);
      }

      let sourceText = rawTextInput;
      let fetchedTitle = "";
      if (!sourceText && rawUrlInput) {
        let currentUrl = rawUrlInput;
        let finalResponse = null;
        for (let hop = 0; hop <= 3; hop++) {
          const check = validateSafePublicUrl(currentUrl);
          if (!check.safe) {
            return json({ error: check.error }, check.status || 400);
          }
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 6000);
          let res;
          try {
            res = await fetch(check.url, {
              method: "GET",
              redirect: "manual",
              headers: {
                "User-Agent": "LightTripPlanBot/0.5 (+https://trip.imcloud.dev)",
                "Accept": "text/html,text/plain;q=0.9,*/*;q=0.1",
              },
              signal: controller.signal,
            });
          } catch (err) {
            clearTimeout(timer);
            return json({ error: `無法連線至目標網頁（${err?.name === "AbortError" ? "連線逾時" : "網路錯誤"}），建議直接複製文章內文貼上` }, 422);
          } finally {
            clearTimeout(timer);
          }

          if (res.status >= 300 && res.status < 400) {
            const loc = res.headers.get("location");
            try { await res.body?.cancel(); } catch { /* ignore */ }
            if (!loc || hop === 3) {
              return json({ error: "網頁重導向次數過多或無效，請直接複製文章內文貼上" }, 422);
            }
            try {
              currentUrl = new URL(loc, check.url).toString();
            } catch {
              return json({ error: "無效的重導向網址" }, 400);
            }
            continue;
          }
          finalResponse = res;
          break;
        }

        if (!finalResponse) {
          return json({ error: "無法取得網頁內容，請改直接貼上文章文字" }, 422);
        }
        if (finalResponse.status === 403 || finalResponse.status === 429 || finalResponse.status === 503) {
          return json({ error: `該網站啟用了防爬蟲保護 (HTTP ${finalResponse.status})，請直接複製文章內文貼上進行萃取` }, 422);
        }
        if (!finalResponse.ok) {
          return json({ error: `目標網頁回傳錯誤 (HTTP ${finalResponse.status})，請直接複製文章內文貼上` }, 422);
        }
        const contentType = String(finalResponse.headers.get("content-type") || "").toLowerCase();
        if (contentType && !contentType.startsWith("text/") && !contentType.includes("xhtml") && !contentType.includes("json")) {
          return json({ error: "目標網址為非文字檔案（例如圖片、PDF 或壓縮檔），請改貼文章網頁連結或直接貼上文字" }, 422);
        }

        // 以串流讀取上限 200KB，避免超大回應耗盡 Worker 記憶體 (R-05)
        const MAX_BYTES = 200 * 1024;
        let htmlText = "";
        if (finalResponse.body && typeof finalResponse.body.getReader === "function") {
          const reader = finalResponse.body.getReader();
          const decoder = new TextDecoder("utf-8", { fatal: false });
          let totalBytes = 0;
          try {
            while (totalBytes < MAX_BYTES) {
              const { value, done } = await reader.read();
              if (done) break;
              if (value) {
                const remain = MAX_BYTES - totalBytes;
                const chunk = value.byteLength > remain ? value.subarray(0, remain) : value;
                totalBytes += chunk.byteLength;
                htmlText += decoder.decode(chunk, { stream: true });
              }
            }
            htmlText += decoder.decode();
          } finally {
            try { await reader.cancel(); } catch { /* ignore */ }
          }
        } else {
          htmlText = (await finalResponse.text()).slice(0, MAX_BYTES);
        }

        const titleMatch = htmlText.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        fetchedTitle = titleMatch ? titleMatch[1].replace(/\s+/g, " ").trim().slice(0, 120) : "";
        sourceText = htmlText
          .replace(/<script[\s\S]*?<\/script>/gi, " ")
          .replace(/<style[\s\S]*?<\/style>/gi, " ")
          .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
          .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
          .replace(/<[^>]+>/g, " ")
          .replace(/&nbsp;/gi, " ")
          .replace(/&amp;/gi, "&")
          .replace(/\s+/g, " ")
          .trim();

        if (sourceText.length < 20) {
          return json({ error: "該網頁內容可能為前端動態載入或受限，無法抽出足夠文字，請直接複製文章內文貼上" }, 422);
        }
      }

      const quota = await consumeAiDailyQuota(env, auth.userId || auth.keyId || "master", auth.role === "admin");
      if (!quota.allowed) {
        trackMetric(env, { event: "ai_quota_exceeded", route: url.pathname, method: "POST", status: 429, subjectId: auth.userId || auth.keyId || "master", extra: quota.scope });
        return json({ error: `今日 Workers AI 免費保護額度已達上限 (${quota.used}/${quota.limit} 次)`, quota }, 429);
      }

      let aiResp;
      let aiModelUsed = null;
      const aiStart = Date.now();
      const systemPrompt =
        "You extract concrete travel places (attractions, restaurants, cafes, shops, parks, hotels) from travel articles, notes, or screenshots into strict JSON ONLY (no markdown, no explanation). " +
        "Return an object: {\"places\": [{\"name\": \"\", \"city\": \"\", \"category\": \"attraction|restaurant|cafe|shopping|nature|hotel\", \"suggestedDurationMin\": 60, \"note\": \"\"}]}. " +
        "Extract at most 25 distinct, real places that are EXPLICITLY visible or mentioned in the provided input; NEVER invent, guess, or add places not present. Keep name concise and searchable on OpenStreetMap/Google Maps, include city/region for accurate geocoding, and keep note under 60 chars.";
      try {
        if (validImages.length > 0) {
          // ⭐3 多圖截圖 Vision 萃取：主模型 Gemma 4 單次多圖；若失敗且有多張，自動逐張降級後合併
          try {
            ({ resp: aiResp, model: aiModelUsed } = await runWorkersAiWithFallback(env, {
              kind: "multimodal",
              skipCache: true,
              payload: {
                messages: [
                  { role: "system", content: systemPrompt },
                  {
                    role: "user",
                    content: [
                      {
                        type: "text",
                        text: sourceText
                          ? `Extract all travel places shown in these screenshots and accompanying note:\n${sourceText.slice(0, 2000)}`
                          : "Extract all travel places, restaurants, cafes, or shops shown in these screenshots.",
                      },
                      ...validImages.map((imgUrl) => ({
                        type: "image_url",
                        image_url: { url: imgUrl },
                      })),
                    ],
                  },
                ],
                max_tokens: 1536,
                temperature: 0.2,
              },
            }));
          } catch (multiErr) {
            if (validImages.length <= 1) throw multiErr;
            const mergedPlaces = [];
            for (const singleImg of validImages) {
              const singleRes = await runWorkersAiWithFallback(env, {
                kind: "multimodal",
                skipCache: true,
                payload: {
                  messages: [
                    { role: "system", content: systemPrompt },
                    {
                      role: "user",
                      content: [
                        { type: "text", text: "Extract all travel places, restaurants, cafes, or shops shown in this screenshot." },
                        { type: "image_url", image_url: { url: singleImg } },
                      ],
                    },
                  ],
                  max_tokens: 1024,
                  temperature: 0.2,
                },
              });
              aiModelUsed = singleRes.model;
              const chunkParsed = extractJsonObjectFromText(extractWorkersAiText(singleRes.resp));
              const chunkList = Array.isArray(chunkParsed?.places) ? chunkParsed.places : (Array.isArray(chunkParsed) ? chunkParsed : []);
              mergedPlaces.push(...chunkList);
            }
            aiResp = { response: JSON.stringify({ places: mergedPlaces }) };
          }
        } else {
          ({ resp: aiResp, model: aiModelUsed } = await runWorkersAiWithFallback(env, {
            kind: "text",
            skipCache: true,
            payload: {
              messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: sourceText.slice(0, 12000) },
              ],
              max_tokens: 1536,
              temperature: 0.2,
              repetition_penalty: 1.1,
            },
          }));
        }
      } catch (err) {
        auditLog("ai_extract_places_error", { keyId: auth.keyId, channel, error: err?.message || String(err) });
        return json({ error: `Workers AI 暫時無法回應：${err?.message || String(err)}` }, 502);
      }

      const rawAiText = extractWorkersAiText(aiResp);
      const parsed = extractJsonObjectFromText(rawAiText);
      const rawList = Array.isArray(parsed?.places) ? parsed.places : (Array.isArray(parsed) ? parsed : []);
      const allowedCats = new Set(["attraction", "restaurant", "cafe", "shopping", "nature", "hotel"]);
      const seenNames = new Set();
      const places = [];
      for (const item of rawList) {
        if (!item || typeof item !== "object") continue;
        const name = String(item.name || item.title || "").trim().slice(0, 100);
        if (!name) continue;
        const normKey = name.toLowerCase();
        if (seenNames.has(normKey)) continue;
        seenNames.add(normKey);
        const rawCat = String(item.category || "attraction").toLowerCase();
        const dur = Number(item.suggestedDurationMin);
        places.push({
          name,
          city: String(item.city || "").trim().slice(0, 60),
          category: allowedCats.has(rawCat) ? rawCat : "attraction",
          suggestedDurationMin: Number.isFinite(dur) && dur >= 15 && dur <= 600 ? Math.round(dur) : 60,
          note: String(item.note || item.notes || "").trim().slice(0, 120),
        });
        if (places.length >= 25) break;
      }

      auditLog("ai_extract_places", { keyId: auth.keyId, channel, model: aiModelUsed, count: places.length, remaining: quota.remaining });
      trackMetric(env, { event: "ai_extract_places", route: url.pathname, method: "POST", status: 200, latencyMs: Date.now() - aiStart, subjectId: auth.userId || auth.keyId || "master", extra: aiModelUsed || channel });
      return json({
        success: true,
        provider: "workers-ai",
        fetchedTitle,
        places,
        remainingToday: quota.remaining,
      });
    }

    // ── T2-1 路由：Workers AI 旅遊規劃對話助手 (/api/v1/ai/chat，回傳結構化變更提案) ──
    if (url.pathname === "/api/v1/ai/chat" && request.method === "POST") {
      if (!env.AI) {
        return json({ error: "Workers AI (env.AI) 尚未綁定啟用，請改用 BYOK 模式" }, 503);
      }
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      const channel = sanitizeChannel(url.searchParams.get("channel"));
      const access = await checkTripMemberAccess(env, auth, channel, "read");
      if (!access.allowed) return json({ error: access.error }, access.status);

      const aiRlKey = auth.userId || auth.keyId || getClientIp(request);
      const aiRl = await checkNativeRateLimit(env, "API_RATE_LIMITER", `ai:${aiRlKey}`);
      if (!aiRl.allowed) {
        trackMetric(env, { event: "rate_limited", route: url.pathname, method: "POST", status: 429, subjectId: aiRlKey });
        return json({ error: "AI 請求頻率過高，請稍後再試 (429)" }, 429, { "Retry-After": "60" });
      }

      const parsedChat = await readJsonBodyWithLimit(request, 64 * 1024);
      if (!parsedChat.ok) {
        return json({ error: parsedChat.error }, parsedChat.status);
      }
      const body = parsedChat.data;
      const userMessage = String(body.message || "").trim();
      if (!userMessage || userMessage.length > 8000) {
        return json({ error: "message 不可為空且上限為 8KB" }, 400);
      }
      const tripContext = String(body.tripContext || "").slice(0, 10000);
      const includeDocs = body.includeDocs === true;
      const safeHistory = sanitizeAiChatHistory(body.history);

      const quota = await consumeAiDailyQuota(env, auth.userId || auth.keyId || "master", auth.role === "admin");
      if (!quota.allowed) {
        trackMetric(env, { event: "ai_quota_exceeded", route: url.pathname, method: "POST", status: 429, subjectId: auth.userId || auth.keyId || "master", extra: quota.scope });
        return json({ error: `今日 Workers AI 免費保護額度已達上限 (${quota.used}/${quota.limit} 次)，請改用 BYOK`, quota }, 429);
      }

      // v4.1.0 選配 AI Search：若開啟 includeDocs 且已綁定 TRIP_SEARCH，先以強制 folder 過濾檢索 R2 憑證
      let docSources = [];
      let docContextBlock = "";
      if (includeDocs && env.TRIP_SEARCH) {
        try {
          const docRes = await searchChannelR2Docs(env, channel, userMessage, 3);
          docSources = (docRes.results || []).filter((d) => d && String(d.snippet || "").trim().length >= 15);
          if (docSources.length > 0) {
            docContextBlock = "\n\nUploaded Trip Documents (from R2):\n" + docSources
              .map((d, idx) => `[Doc ${idx + 1}: ${d.filename}]\n${d.snippet}`)
              .join("\n---\n");
          }
        } catch (err) {
          auditLog("ai_search_rag_warn", { channel, error: err?.message || String(err) });
        }
      }

      // v0.5.0 Server-Side Grounding：從 D1 讀取最新行程事實 + 後端 Transitous 實查交通
      let serverFacts = { text: "", hasFacts: false };
      let serverTransit = { text: "", distKm: null, transitousVerified: false };
      try {
        const d1State = await d1ReadChannel(env, channel);
        if (d1State?.payload) {
          serverFacts = buildServerTripFacts(d1State.payload, userMessage);
          if (!tripContext.includes("[實查交通參考]")) {
            serverTransit = await resolveServerTransitGrounding(d1State.payload, userMessage);
          }
        }
      } catch (err) {
        auditLog("ai_grounding_warn", { channel, error: err?.message || String(err) });
      }

      const clientDistMatch = tripContext.match(/直線距離：約\s*([\d.]+)\s*km/);
      const effectiveDistKm = serverTransit.distKm ?? (clientDistMatch ? Number(clientDistMatch[1]) : null);
      const effectiveTransitousVerified = Boolean(
        serverTransit.transitousVerified || tripContext.includes("Transitous 實查方案")
      );
      const transitousDirect = Boolean(
        (serverTransit.text && serverTransit.text.includes("直達（無需轉乘）"))
        || tripContext.includes("轉乘 0 次")
      );
      const serverFactsBlock = serverFacts.hasFacts ? `\n\n[Verified D1 Trip Facts]\n${serverFacts.text}` : "";
      const serverTransitBlock = serverTransit.text ? `\n\n${serverTransit.text}` : "";

      let aiResp;
      let aiModelUsed = null;
      let viaGateway = false;
      const aiStart = Date.now();
      try {
        ({ resp: aiResp, model: aiModelUsed, viaGateway } = await runWorkersAiWithFallback(env, {
          kind: "text",
          skipCache: true,
          payload: {
            messages: [
              {
                role: "system",
                content:
                  "You are a concise, well-organized Traditional Chinese travel planning assistant for Light Trip Plan. " +
                  "STRICT FACTUALITY: Base route, transit, todos, packing, bookings, address, and walking time answers ONLY on the Trip Context (Verified D1 Trip Facts, addresses, notes, and Transitous Verified Transit Route data). " +
                  "When planning a NEW itinerary or proposing add_place, ONLY suggest real, well-known, searchable landmarks/stations/restaurants with accurate district/city names; group same-day stops geographically to avoid long-distance zigzags, and NEVER invent fake store names, exact prices, or unverified train departure times. " +
                  "NEVER invent or guess subway/train lines, transfers (NEVER claim transferring to the SAME line at an intermediate station when a route is direct), or walking times. " +
                  "Format \"reply\" clearly using short paragraphs, bullet points, or at most 3 numbered options (<= 500 Chinese characters total; NEVER repeat route permutations), and end with one natural Traditional Chinese sentence of advice (DO NOT output literal prefixes like 'summary:' or 'note:'). " +
                  "Return ONLY valid JSON with shape: {\"reply\": string, \"proposals\": Array}. " +
                  "Only include proposals when the user asks to add/modify something. Allowed proposal actions: " +
                  "\"add_place\" (payload: {dayIndex: number, name: string, time?: string, address?: string, notes?: string}), " +
                  "\"add_todo\" (payload: {title: string, dueDate?: string, priority?: 'low'|'medium'|'high'}), " +
                  "\"add_expense\" (payload: {title: string, amount: number, currency: string, category?: string}), " +
                  "\"add_collection\" (payload: {name: string, listName?: string, address?: string, notes?: string}). " +
                  "Each proposal MUST have {id, action, summary, payload}.",
              },
              ...safeHistory,
              {
                role: "user",
                content: `Trip Context:\n${tripContext || "(none)"}${serverFactsBlock}${serverTransitBlock}${docContextBlock}\n\nUser Request:\n${userMessage}`,
              },
            ],
            max_tokens: 1024,
            temperature: 0.15,
            repetition_penalty: 1.15,
          },
        }));
      } catch (err) {
        auditLog("ai_chat_error", { keyId: auth.keyId, channel, error: err?.message || String(err) });
        return json({ error: `Workers AI 暫時無法回應：${err?.message || String(err)}` }, 502);
      }

      const rawText = extractWorkersAiText(aiResp);
      const parsed = extractJsonObjectFromText(rawText);
      const reply = verifyAndRefineAiReply(cleanAiChatReply(rawText, parsed), {
        distKm: effectiveDistKm,
        transitousDirect,
      });
      const proposals = Array.isArray(parsed?.proposals) ? parsed.proposals : [];

      auditLog("ai_chat", { keyId: auth.keyId, channel, model: aiModelUsed, viaGateway, proposalCount: proposals.length, d1Facts: serverFacts.hasFacts, transitousVerified: effectiveTransitousVerified, remaining: quota.remaining });
      trackMetric(env, { event: "ai_chat", route: url.pathname, method: "POST", status: 200, latencyMs: Date.now() - aiStart, subjectId: auth.userId || auth.keyId || "master", extra: aiModelUsed || "" });
      return json({
        success: true,
        provider: "workers-ai",
        model: aiModelUsed,
        viaGateway,
        reply,
        proposals,
        docSources,
        grounding: {
          d1Facts: serverFacts.hasFacts,
          transitousVerified: effectiveTransitousVerified,
          distKm: Number.isFinite(effectiveDistKm) ? Number(effectiveDistKm.toFixed(1)) : null,
          docSourcesCount: docSources.length,
        },
        remainingToday: quota.remaining,
      });
    }

    // ── v4.1.0 路由：Cloudflare AI Search 單頻道 R2 憑證與日誌語意檢索 (/api/v1/ai/search) ──
    if (url.pathname === "/api/v1/ai/search" && request.method === "POST") {
      if (!env.TRIP_SEARCH) {
        return json({ error: "Cloudflare AI Search (TRIP_SEARCH) 尚未綁定啟用" }, 503);
      }
      const auth = await authenticateApiRequest(request, env);
      if (!auth.ok) {
        if (auth.status === 401) recordAuthFailure(request);
        return json({ error: auth.error }, auth.status);
      }
      const parsedSearch = await readJsonBodyWithLimit(request, 16 * 1024);
      if (!parsedSearch.ok) return json({ error: parsedSearch.error }, parsedSearch.status);
      const body = parsedSearch.data;
      const channel = sanitizeChannel(body.channel || url.searchParams.get("channel"));
      const access = await checkTripMemberAccess(env, auth, channel, "read");
      if (!access.allowed) return json({ error: access.error }, access.status);

      const rlKey = auth.userId || auth.keyId || getClientIp(request);
      const rl = await checkNativeRateLimit(env, "API_RATE_LIMITER", `ai_search:${rlKey}`);
      if (!rl.allowed) {
        trackMetric(env, { event: "rate_limited", route: url.pathname, method: "POST", status: 429, subjectId: rlKey });
        return json({ error: "搜尋請求頻率過高，請稍後再試 (429)" }, 429, { "Retry-After": "60" });
      }

      const query = String(body.query || "").trim();
      if (!query || query.length > 2000) {
        return json({ error: "query 不可為空且上限為 2000 字元" }, 400);
      }
      const quota = await consumeAiDailyQuota(env, auth.userId || auth.keyId || "master", auth.role === "admin");
      if (!quota.allowed) {
        return json({ error: `今日 AI 免費保護額度已達上限 (${quota.used}/${quota.limit} 次)`, quota }, 429);
      }

      const startedAt = Date.now();
      const searchRes = await searchChannelR2Docs(env, channel, query, Number(body.maxResults) || 5);
      let answer = null;
      if (body.generateAnswer !== false && env.AI && searchRes.results.length > 0) {
        try {
          const contextText = searchRes.results
            .map((r, i) => `[${i + 1}] (${r.filename}): ${r.snippet}`)
            .join("\n");
          const aiOut = await runWorkersAiWithFallback(env, {
            kind: "text",
            skipCache: false,
            cacheTtl: 180,
            payload: {
              messages: [
                { role: "system", content: "You are a concise travel document assistant. Answer ONLY based on the provided snippets from the user's trip documents; NEVER invent dates, booking codes, or transit routes." },
                { role: "user", content: `Documents:\n${contextText}\n\nQuestion: ${query}` },
              ],
              max_tokens: 400,
              temperature: 0.2,
              repetition_penalty: 1.1,
            },
          });
          const extractedAnswer = cleanAiChatReply(extractWorkersAiText(aiOut.resp), null);
          answer = extractedAnswer || null;
        } catch {
          // 檢索結果仍正常回傳
        }
      }
      trackMetric(env, { event: "ai_search", route: url.pathname, method: "POST", status: 200, latencyMs: Date.now() - startedAt, subjectId: rlKey, extra: channel });
      return json({
        success: true,
        channel,
        folder: searchRes.folder,
        answer,
        sources: searchRes.results,
        remainingToday: quota.remaining,
      });
    }


  return null;
}
