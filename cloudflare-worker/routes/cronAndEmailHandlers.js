/**
 * cronAndEmailHandlers.js
 * Cloudflare Cron Triggers (scheduled) 與 Email Workers 防偽收信 (email) 處理器
 */

import { parseRawEmail, resolveEmailTargetChannel } from "../lib/mimeParser.js";
import { checkTripMemberAccess } from "../lib/authGuard.js";
import {
  IDEM_TTL_MS,
  auditLog,
  escapeHtml,
  hasApiStorage,
  getTaipeiDateStr,
  extractWorkersAiText,
  extractJsonObjectFromText,
  sanitizeChannel,
  summarizeIngestPayload,
  mergeIngestPayload,
  uuid,
  nextMonotonicInboxKey,
  API_KV_TTL_SECONDS,
} from "../lib/sharedUtils.js";
import {
  replayChannelInbox,
  d1WriteChannel,
  d1ListChannels,
} from "../lib/d1Storage.js";
import { MAX_CRON_CHANNELS_PER_RUN } from "../lib/auth.js";
import {
  runWorkersAiWithFallback,
  consumeAiDailyQuota,
} from "../lib/mediaAndAi.js";
import {
  sendResendEmail,
  dispatchDailyNotifyForChannel,
  notifyTripRoomRevision,
} from "../lib/notifyAndDurable.js";
import { dispatchPreFlightReminders } from "../lib/preFlightReminder.js";

  // ── Phase CF-1：Cloudflare Cron Triggers 定時排程 ────────────────────────────
  // 1) "15 0 * * *"   (每日 08:15 TW)：專責 LINE + Resend 行程摘要推播（保持 10ms CPU 輕量化）
  // 2) "0 3 * * SUN"  (每週日 11:00 TW)：專責 D1 過期冪等鍵、WS 票券、舊 AI 額度與舊 Cron 紀錄清理
export async function handleScheduled(event, env, ctx) {
    const runTask = async () => {
      if (!hasApiStorage(env)) return;

      const scheduledDate = new Date(event?.scheduledTime || Date.now());
      const isHourlyCron = event?.cron === "0 * * * *";
      const isWeeklyCleanupWindow =
        event?.cron === "0 3 * * SUN" ||
        (isHourlyCron && scheduledDate.getUTCDay() === 0 && scheduledDate.getUTCHours() === 3);

      // F5：每小時登機前 24h / 3h 提醒（0 * * * *）
      if (isHourlyCron) {
        await dispatchPreFlightReminders(env, scheduledDate.getTime());
        if (!isWeeklyCleanupWindow) return;
      }

      // 週期清理任務（每週日 03:00 UTC，由每小時 Cron 共用觸發以節省帳號 Cron 配額）
      if (isWeeklyCleanupWindow) {
        if (env.TRIPS_DB) {
          try {
            const nowMs = Date.now();
            const aiCutoffDate = new Date(nowMs - 30 * 86400000).toISOString().slice(0, 10);
            const cronCutoffDate = new Date(nowMs - 90 * 86400000).toISOString().slice(0, 10);
            const cleanupStmts = [
              env.TRIPS_DB.prepare("DELETE FROM idempotency_keys WHERE created_at < ?").bind(nowMs - IDEM_TTL_MS),
              env.TRIPS_DB.prepare("DELETE FROM ws_tickets WHERE expires_at < ?").bind(nowMs),
              env.TRIPS_DB.prepare("DELETE FROM ai_daily_usage WHERE usage_date < ?").bind(aiCutoffDate),
              env.TRIPS_DB.prepare("DELETE FROM cron_runs WHERE run_date < ?").bind(cronCutoffDate),
            ];
            await env.TRIPS_DB.batch(cleanupStmts);
            try {
              await env.TRIPS_DB.prepare("DELETE FROM ai_user_daily_usage WHERE usage_date < ?").bind(aiCutoffDate).run();
              await env.TRIPS_DB.prepare("DELETE FROM auth_sessions WHERE expires_at < ?").bind(nowMs).run();
              await env.TRIPS_DB.prepare("DELETE FROM refresh_tokens WHERE expires_at < ? OR (revoked = 1 AND created_at < ?)").bind(nowMs, nowMs - 7 * 86400000).run();
            } catch {
              // 尚未套用 0003/0005/0008 migration 時優雅略過
            }
            // TD-08 + CR-P2-4：每週對帳清理 R2 孤兒物件（支援 cursor 分頁，最多 5 頁防耗盡 CPU）
            let orphanR2Deleted = 0;
            if (env.TRIP_MEDIA && typeof env.TRIP_MEDIA.list === "function" && typeof env.TRIP_MEDIA.delete === "function") {
              try {
                const dbRows = await env.TRIPS_DB.prepare("SELECT r2_key FROM media_files").all();
                const knownKeys = new Set((dbRows?.results || []).map((r) => r.r2_key));
                const safeAgeCutoff = nowMs - 60 * 60 * 1000;
                let cursor;
                for (let page = 0; page < 5; page++) {
                  const listed = await env.TRIP_MEDIA.list({ prefix: "media/", limit: 100, ...(cursor ? { cursor } : {}) });
                  const objects = Array.isArray(listed?.objects) ? listed.objects : [];
                  const orphanKeys = objects
                    .filter((obj) => {
                      if (!obj?.key || knownKeys.has(obj.key)) return false;
                      const uploadedMs = obj.uploaded ? new Date(obj.uploaded).getTime() : 0;
                      return !uploadedMs || uploadedMs < safeAgeCutoff;
                    })
                    .map((obj) => obj.key);
                  if (orphanKeys.length > 0) {
                    await Promise.all(orphanKeys.map((k) => env.TRIP_MEDIA.delete(k)));
                    orphanR2Deleted += orphanKeys.length;
                  }
                  if (!listed?.truncated || !listed?.cursor) break;
                  cursor = listed.cursor;
                }
              } catch {
                // R2 對帳清理不阻斷每週 D1 清理
              }
            }
            auditLog("cron_weekly_cleanup_done", { aiCutoffDate, cronCutoffDate, orphanR2Deleted });
          } catch (err) {
            auditLog("cron_weekly_cleanup_error", { error: err?.message || String(err) });
          }
        }
        return;
      }

      const targetDate = getTaipeiDateStr();

      // v4.1.0 優先派發 Cloudflare Workflows 耐久批次推播（每步 5 頻道 + 自動重試，10405 重複 ID 安全略過）
      if (env.DIGEST_WORKFLOW && typeof env.DIGEST_WORKFLOW.create === "function") {
        const instanceId = `digest-${targetDate}`;
        try {
          await env.DIGEST_WORKFLOW.create({
            id: instanceId,
            params: { targetDate, dryRun: false, force: false },
          });
          auditLog("cron_workflow_dispatched", { instanceId, targetDate });
        } catch (err) {
          const msg = String(err?.message || err || "");
          if (msg.includes("already exists") || err?.code === 10405) {
            auditLog("cron_workflow_already_exists", { instanceId, targetDate });
          } else {
            auditLog("cron_workflow_dispatch_error", { instanceId, targetDate, error: msg });
          }
        }
        return;
      }

      // BE-P0-4：多租戶隔離防護 — 僅針對明確設定於 CRON_NOTIFY_CHANNELS 的白名單頻道發送全域 LINE/Email 摘要，禁止未設定時全表廣播所有租戶資料
      let targetChannels = [];
      if (env.CRON_NOTIFY_CHANNELS) {
        targetChannels = String(env.CRON_NOTIFY_CHANNELS)
          .split(",")
          .map((c) => sanitizeChannel(c))
          .filter(Boolean);
      } else {
        auditLog("cron_notify_skipped_no_allowlist", { targetDate });
        return;
      }

      const batchChannels = targetChannels.slice(0, MAX_CRON_CHANNELS_PER_RUN);
      for (const ch of batchChannels) {
        try {
          await dispatchDailyNotifyForChannel(env, ch, { targetDate, dryRun: false, force: false });
        } catch (err) {
          auditLog("cron_notify_error", { channel: ch, dateStr: targetDate, error: err?.message || String(err) });
        }
      }
    };

    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(runTask());
    } else {
      await runTask();
    }
  }

  // ── Phase CF-3：Cloudflare Email Workers 子網域防偽收信 (trip-in.<domain>) ────
export async function handleEmail(message, env, ctx) {
    const sender = String(message?.from || "").trim().toLowerCase();
    const recipient = String(message?.to || "").trim();

    // 1. 嚴格寄件人白名單 (Fail-Closed：未設定白名單一律拒收)
    const allowedSenders = String(env.ALLOWED_EMAIL_SENDERS || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const senderDomain = sender.includes("@") ? sender.split("@")[1] : "";
    if (allowedSenders.length === 0 || !allowedSenders.includes(sender)) {
      auditLog("email_rejected_sender", { senderDomain });
      if (typeof message?.setReject === "function") {
        message.setReject("Sender not authorized for trip email ingestion");
      }
      return;
    }

    // 2. 讀取原始 RFC 5322 信件內容（限制 2MB 防 Workers OOM / CPU 超限）
    const MAX_EMAIL_RAW_BYTES = 2 * 1024 * 1024;
    if (Number(message?.rawSize || 0) > MAX_EMAIL_RAW_BYTES) {
      auditLog("email_rejected_oversize", { senderDomain, rawSize: Number(message.rawSize) });
      if (typeof message?.setReject === "function") {
        message.setReject("Email size exceeds 2MB limit");
      }
      return;
    }
    let rawEmail = "";
    try {
      rawEmail = typeof message.raw === "string"
        ? message.raw
        : await new Response(message.raw).text();
    } catch (err) {
      auditLog("email_read_error", { senderDomain, error: err?.message || String(err) });
      return;
    }
    if (new TextEncoder().encode(rawEmail).byteLength > MAX_EMAIL_RAW_BYTES) {
      auditLog("email_rejected_oversize", { senderDomain });
      if (typeof message?.setReject === "function") {
        message.setReject("Email size exceeds 2MB limit");
      }
      return;
    }

    const parsedEmail = parseRawEmail(rawEmail);

    // 3. 防偽驗證：僅採信最頂端（Cloudflare Email Routing 附加）的單一 Authentication-Results 標頭，防止偽造下層標頭繞過
    const headerAuthRaw = typeof message?.headers?.get === "function"
      ? (message.headers.get("authentication-results") || "")
      : "";
    const topAuthHeader = String(parsedEmail.firstAuthResults || headerAuthRaw.split(",")[0] || "").trim();
    const hasHardFail = /\b(dmarc|dkim|spf)=(fail|softfail|temperror|permerror)\b/i.test(topAuthHeader);
    const hasDmarcPass = /\bdmarc=pass\b/i.test(topAuthHeader);
    const hasSpfPass = /\bspf=pass\b/i.test(topAuthHeader);
    const dkimAlignMatch = topAuthHeader.match(/\bdkim=pass\b[^;]*\bheader\.d=([^\s;]+)/i);
    const dkimDomain = dkimAlignMatch ? dkimAlignMatch[1].toLowerCase().replace(/^@|\.+$/g, "") : "";
    const dkimAligned = Boolean(
      dkimDomain &&
      senderDomain &&
      (dkimDomain === senderDomain || senderDomain.endsWith(`.${dkimDomain}`) || dkimDomain.endsWith(`.${senderDomain}`))
    );
    const passedAuth = Boolean(topAuthHeader) && !hasHardFail && (hasDmarcPass || hasSpfPass || dkimAligned);
    if (!passedAuth) {
      auditLog("email_rejected_auth", { senderDomain, subjectLen: parsedEmail.subject.length });
      if (typeof message?.setReject === "function") {
        message.setReject("Email failed DKIM/SPF verification");
      }
      return;
    }

    // 4. 選配 PIN 碼驗證 (若設定 EMAIL_INGEST_PIN，主旨或內文須含該 PIN)
    if (env.EMAIL_INGEST_PIN) {
      const pin = String(env.EMAIL_INGEST_PIN).trim();
      if (pin && !parsedEmail.subject.includes(pin) && !parsedEmail.text.includes(pin)) {
        auditLog("email_rejected_pin", { senderDomain, subjectLen: parsedEmail.subject.length });
        if (typeof message?.setReject === "function") {
          message.setReject("Missing required ingestion PIN");
        }
        return;
      }
    }

    const defaultChannel = sanitizeChannel(env.CRON_DEFAULT_CHANNEL || "default");
    const targetChannel = sanitizeChannel(resolveEmailTargetChannel(recipient, parsedEmail.subject, defaultChannel));

    // M1：多租戶 Email 所有權驗證 — 若 D1 已啟用多租戶 users 表，驗證寄件人對目標頻道具有寫入權限，杜絕跨租戶注入
    if (env.TRIPS_DB) {
      try {
        const senderUser = await env.TRIPS_DB.prepare(
          "SELECT id, role FROM users WHERE LOWER(email) = ?"
        ).bind(sender).first();
        if (senderUser?.id) {
          const emailAccess = await checkTripMemberAccess(
            env,
            { ok: true, role: senderUser.role === "admin" ? "admin" : "user", userId: senderUser.id },
            targetChannel,
            "write"
          );
          if (!emailAccess.allowed) {
            auditLog("email_rejected_rbac", { targetChannel, userId: senderUser.id });
            if (typeof message?.setReject === "function") {
              message.setReject("Sender does not have write permission for target channel");
            }
            return;
          }
        } else {
          // CR-P2-4：若目標頻道已存在且擁有 owner_id，未註冊之寄件者必須 Fail-Closed 拒絕寫入
          const existingTrip = await env.TRIPS_DB.prepare(
            "SELECT owner_id FROM trips WHERE id = ? OR legacy_channel = ?"
          ).bind(targetChannel, targetChannel).first();
          if (existingTrip?.owner_id) {
            auditLog("email_rejected_unregistered_owner_channel", { senderDomain, targetChannel });
            if (typeof message?.setReject === "function") {
              message.setReject("Sender is not authorized for this trip channel");
            }
            return;
          }
        }
      } catch {
        // 忽略尚未套用多租戶 migration 的舊資料庫
      }
    }

    const processEmail = async () => {
      if (!env.AI || !hasApiStorage(env)) {
        auditLog("email_ingest_skipped_missing_bindings", { targetChannel, hasAI: Boolean(env.AI), hasStorage: hasApiStorage(env) });
        return;
      }

      const quota = await consumeAiDailyQuota(env, `email:${sender}`, false);
      if (!quota.allowed) {
        await sendResendEmail(env, {
          to: sender,
          subject: `⚠️ [Light Trip Plan] 今日 AI 額度已滿，信件未匯入 (${parsedEmail.subject})`,
          text: `收到您的轉寄信件「${parsedEmail.subject}」，但今日 Workers AI 免費保護額度已達上限 (${quota.used}/${quota.limit})，請明日再試或手動匯入。`,
          html: `<p>收到您的轉寄信件「<strong>${escapeHtml(parsedEmail.subject)}</strong>」，但今日 Workers AI 免費保護額度已達上限 (${quota.used}/${quota.limit})。</p>`,
        });
        return;
      }

      const { resp: aiResp } = await runWorkersAiWithFallback(env, {
        kind: "text",
        skipCache: true,
        payload: {
          messages: [
            {
              role: "system",
              content: "Extract travel booking details from this forwarded email into strict JSON ONLY (no markdown). Allowed top-level arrays: tickets, hotels, activities. Hotels: {name, address, checkIn, checkOut, confirmationNo, currency, priceTotal}. Tickets: {airline, outboundFlightNo, outboundDate, outboundTime, departRegion, returnRegion}. Activities: {title, startDate, time, location, notes}.",
            },
            {
              role: "user",
              content: `Subject: ${parsedEmail.subject}\n\n${parsedEmail.text.slice(0, 12000)}`,
            },
          ],
          max_tokens: 768,
        },
      });

      const rawAiText = extractWorkersAiText(aiResp);
      const extracted = extractJsonObjectFromText(rawAiText);
      const hasAnyItems = extracted && (
        (Array.isArray(extracted.tickets) && extracted.tickets.length > 0) ||
        (Array.isArray(extracted.hotels) && extracted.hotels.length > 0) ||
        (Array.isArray(extracted.activities) && extracted.activities.length > 0)
      );

      if (!hasAnyItems) {
        auditLog("email_ingest_unparseable", { senderDomain, targetChannel, subjectLen: parsedEmail.subject.length });
        await sendResendEmail(env, {
          to: sender,
          subject: `⚠️ [Light Trip Plan] 無法解析轉寄信件：${parsedEmail.subject}`,
          text: `系統已收到您轉寄至 ${targetChannel} 的信件「${parsedEmail.subject}」，但無法萃取出機票、飯店或活動資訊。`,
          html: `<p>系統已收到您轉寄至 <code>${escapeHtml(targetChannel)}</code> 的信件「<strong>${escapeHtml(parsedEmail.subject)}</strong>」，但無法萃取出機票、飯店或活動資訊。</p>`,
        });
        return;
      }

      const updatedAt = new Date().toISOString();
      let newRevision = 1;
      if (env.TRIPS_DB) {
        let wRes = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          wRes = await d1WriteChannel(env, {
            channel: targetChannel,
            normalizedInput: extracted,
            mode: "merge",
            idempotencyKey: null,
            snapshotId: null,
            updatedAt,
            baseRevision: null,
          });
          if (!wRes?.conflict) break;
        }
        if (wRes?.conflict) {
          auditLog("email_ingest_conflict", { senderDomain, targetChannel, currentRevision: wRes.currentRevision });
          return;
        }
        newRevision = wRes.nextRevision || 1;
      } else if (env.SHARED_TRIPS) {
        const eventId = uuid();
        await env.SHARED_TRIPS.put(nextMonotonicInboxKey(targetChannel, eventId), JSON.stringify({
          id: eventId,
          channel: targetChannel,
          mode: "merge",
          createdAt: updatedAt,
          author: `email:${sender}`,
          payload: extracted,
        }), { expirationTtl: API_KV_TTL_SECONDS });
        const replayed = await replayChannelInbox(env.SHARED_TRIPS, targetChannel);
        newRevision = replayed.revision || 1;
      }

      const summary = summarizeIngestPayload(extracted);
      auditLog("email_ingest_success", { senderDomain, targetChannel, revision: newRevision, summary });
      await notifyTripRoomRevision(env, ctx, targetChannel, newRevision, `email:${sender}`);

      await sendResendEmail(env, {
        to: sender,
        subject: `✅ [Light Trip Plan] 已自動匯入至 ${targetChannel} (v${newRevision})`,
        text: `已成功解析信件「${parsedEmail.subject}」並合併寫入頻道 ${targetChannel}（版本 v${newRevision}）：機票 ${summary.tickets} 筆、飯店 ${summary.hotels} 筆、活動 ${summary.activities} 筆。`,
        html: `<div style="font-family:sans-serif;max-width:520px;padding:16px;border:1px solid #e2e8f0;border-radius:12px;">
          <h3 style="margin:0 0 8px;color:#059669;">✅ 轉寄信件已自動寫入行程</h3>
          <p style="font-size:13px;color:#334155;">主旨：<strong>${escapeHtml(parsedEmail.subject)}</strong></p>
          <p style="font-size:13px;color:#334155;">目標頻道：<code>${escapeHtml(targetChannel)}</code> · 最新版本：<strong>v${newRevision}</strong></p>
          <p style="font-size:13px;color:#334155;">本次新增：機票 ${summary.tickets} 筆 · 飯店 ${summary.hotels} 筆 · 活動 ${summary.activities} 筆</p>
        </div>`,
      });
    };

    const safeProcessEmail = async () => {
      try {
        await processEmail();
      } catch (err) {
        auditLog("email_ingest_error", {
          senderDomain,
          targetChannel,
          error: String(err?.message || err || "").slice(0, 200),
        });
      }
    };

    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(safeProcessEmail());
    } else {
      await safeProcessEmail();
    }
}
