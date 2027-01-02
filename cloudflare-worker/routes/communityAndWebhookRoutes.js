/**
 * communityAndWebhookRoutes.js
 * F19: /api/v1/templates (D1 anonymized public template marketplace)
 * F21: /api/v1/trips/:channel/webhooks (SSRF-safe, HMAC-SHA256 outbound automation hooks)
 */

import { authenticateApiRequest } from "../lib/auth.js";
import { checkTripMemberAccess } from "../lib/authGuard.js";
import {
  sanitizeChannel,
  recordAuthFailure,
  checkNativeRateLimit,
  getClientIp,
  readJsonBodyWithLimit,
  auditLog,
} from "../lib/sharedUtils.js";
import {
  validateWebhookUrl,
  validateLineTarget,
  parseLineTargetUrl,
  signWebhookPayload,
  formatWebhookPayload,
} from "../lib/webhookService.js";
import { sendLinePushMessage } from "../lib/notifyAndDurable.js";

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PNR_RE = /\b(?:PNR|CONF(?:IRMATION)?|REF|確認碼|訂位代號|予約番号)[:：\s#]*[A-Z0-9]{5,12}\b/gi;
const PHONE_RE = /(?:\+?\d[\d\s\-()]{7,}\d)/g;
const PASSPORT_RE = /\b[A-Z]{1,2}\d{7,9}\b/g;

function cleanPublicText(raw) {
  return String(raw || "")
    .replace(EMAIL_RE, "[redacted]")
    .replace(PNR_RE, "[redacted]")
    .replace(PHONE_RE, "[redacted]")
    .replace(PASSPORT_RE, "[redacted]")
    .trim();
}

function serverSanitizeTemplatePayload(input = {}) {
  const srcTrip = input?.trip && typeof input.trip === "object" ? input.trip : {};
  const srcDays = Array.isArray(input?.days) ? input.days : [];
  const safeDays = srcDays.slice(0, 30).map((d, dIdx) => ({
    dayIndex: Number.isInteger(d?.dayIndex) ? d.dayIndex : dIdx,
    theme: cleanPublicText(d?.theme || "").slice(0, 80),
    places: (Array.isArray(d?.places) ? d.places : []).slice(0, 40).map((p, pIdx) => {
      const lat = p?.lat !== null && p?.lat !== undefined && p?.lat !== "" && Number.isFinite(Number(p.lat))
        ? Number(p.lat)
        : null;
      const lng = p?.lng !== null && p?.lng !== undefined && p?.lng !== "" && Number.isFinite(Number(p.lng))
        ? Number(p.lng)
        : null;
      const validPair = lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001);
      return {
        name: cleanPublicText(p?.name || "").slice(0, 120),
        time: String(p?.time || "").slice(0, 5),
        durationMin: Number(p?.durationMin) > 0 ? Math.min(480, Math.round(Number(p.durationMin))) : 60,
        category: String(p?.category || "").slice(0, 40),
        lat: validPair ? lat : null,
        lng: validPair ? lng : null,
        address: cleanPublicText(p?.address || "").slice(0, 180),
        notes: cleanPublicText(p?.notes || "").slice(0, 300),
        orderIndex: p?.orderIndex !== null && p?.orderIndex !== undefined && p?.orderIndex !== "" && Number.isFinite(Number(p.orderIndex))
          ? Number(p.orderIndex)
          : pIdx,
      };
    }).filter((p) => p.name.length > 0),
  }));

  return {
    schemaVersion: 2,
    isPublicTemplate: true,
    trip: {
      title: cleanPublicText(srcTrip.title || "Community Trip").slice(0, 100),
      destination: cleanPublicText(srcTrip.destination || "").slice(0, 80),
      baseCurrency: String(srcTrip.baseCurrency || "JPY").toUpperCase().slice(0, 3),
      totalDays: Math.max(1, safeDays.length),
    },
    days: safeDays,
  };
}

const ALLOWED_EVENTS = new Set([
  "trip.updated",
  "expense.added",
  "meeting_point.shared",
  "booking.countdown",
  "flight.alert",
]);

export async function handleCommunityAndWebhookRoutes({ request, env, url, json }) {
  // ── F19: Public Template Market (/api/v1/templates) ──────────────────────────
  if (url.pathname === "/api/v1/templates" && request.method === "GET") {
    if (!env.TRIPS_DB) {
      return json({ templates: [], count: 0, d1Available: false });
    }
    const region = String(url.searchParams.get("region") || "all").toLowerCase();
    const season = String(url.searchParams.get("season") || "all").toLowerCase();
    const maxDays = Number(url.searchParams.get("maxDays")) || 0;
    const q = String(url.searchParams.get("q") || "").trim().toLowerCase();

    try {
      const clauses = ["status = 'active'"];
      const binds = [];
      if (region && region !== "all") {
        clauses.push("region = ?");
        binds.push(region);
      }
      if (season && season !== "all") {
        clauses.push("(season = 'all' OR season = ?)");
        binds.push(season);
      }
      if (maxDays > 0) {
        clauses.push("days <= ?");
        binds.push(maxDays);
      }
      let callerAuth = null;
      const hasCallerCred = Boolean(
        request.headers.get("Authorization") ||
        (request.headers.get("Cookie") || "").includes("ltp_session=")
      );
      if (hasCallerCred) {
        try {
          const maybe = await authenticateApiRequest(request, env);
          if (maybe?.ok) callerAuth = maybe;
        } catch {
          callerAuth = null;
        }
      }
      const callerActor = callerAuth ? String(callerAuth.userId || callerAuth.keyId || "") : "";

      const stmt = env.TRIPS_DB.prepare(
        `SELECT id, title, destination, region, season, days, tags_json, payload_json, author_user_id, clone_count, created_at FROM public_templates WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC LIMIT 60`
      );
      const { results = [] } = binds.length > 0 ? await stmt.bind(...binds).all() : await stmt.all();

      const templates = results
        .map((row) => {
          let tags = [];
          let payload = null;
          try { tags = JSON.parse(row.tags_json || "[]"); } catch { tags = []; }
          try { payload = JSON.parse(row.payload_json || "null"); } catch { payload = null; }
          const canDelete = Boolean(
            callerAuth &&
            (callerAuth.role === "admin" ||
              (callerActor && row.author_user_id && row.author_user_id === callerActor))
          );
          return {
            id: row.id,
            title: row.title,
            destination: row.destination || "",
            region: row.region || "japan",
            season: row.season || "all",
            days: Number(row.days) || 1,
            tags: Array.isArray(tags) ? tags : [],
            payload,
            cloneCount: Number(row.clone_count) || 0,
            createdAt: row.created_at,
            isCommunity: true,
            canDelete,
          };
        })
        .filter((tpl) => {
          if (!q) return true;
          const hay = `${tpl.title} ${tpl.destination} ${tpl.tags.join(" ")}`.toLowerCase();
          return hay.includes(q);
        });

      return json({ templates, count: templates.length, d1Available: true });
    } catch {
      return json({ templates: [], count: 0, d1Available: false });
    }
  }

  if (url.pathname === "/api/v1/templates" && request.method === "POST") {
    const auth = await authenticateApiRequest(request, env);
    if (!auth.ok) {
      if (auth.status === 401) recordAuthFailure(request);
      return json({ error: auth.error }, auth.status);
    }
    if (auth.role === "subkey" && !(Array.isArray(auth.permissions) && (auth.permissions.includes("write") || auth.permissions.includes("admin")))) {
      return json({ error: "Forbidden: write permission required" }, 403);
    }
    if (!env.TRIPS_DB) {
      return json({ error: "D1 database (TRIPS_DB) is not configured" }, 503);
    }
    const rl = await checkNativeRateLimit(env, "API_RATE_LIMITER", `tpl:${auth.userId || auth.keyId || getClientIp(request)}`);
    if (!rl.allowed) {
      return json({ error: "Too many template submissions (429)" }, 429, { "Retry-After": "60" });
    }
    const parsed = await readJsonBodyWithLimit(request, 256 * 1024);
    if (!parsed.ok) {
      return json({ error: parsed.status === 413 ? "Template payload exceeds 256KB limit (413)" : "Invalid JSON" }, parsed.status);
    }
    const body = parsed.data || {};
    const sanitized = serverSanitizeTemplatePayload(body.payload || body);
    const title = cleanPublicText(body.title || sanitized.trip.title || "").slice(0, 100);
    if (!title || sanitized.days.length === 0) {
      return json({ error: "Template requires non-empty title and at least 1 day" }, 400);
    }
    const region = ["japan", "korea", "sea", "taiwan", "europe", "other"].includes(String(body.region || "").toLowerCase())
      ? String(body.region).toLowerCase()
      : "japan";
    const season = ["all", "spring", "summer", "autumn", "winter"].includes(String(body.season || "").toLowerCase())
      ? String(body.season).toLowerCase()
      : "all";
    const tags = Array.isArray(body.tags)
      ? body.tags.map((t) => cleanPublicText(t).slice(0, 20)).filter(Boolean).slice(0, 6)
      : [];
    const id = `tpl_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    const now = Date.now();
    await env.TRIPS_DB.prepare(
      "INSERT INTO public_templates (id, title, destination, region, season, days, tags_json, payload_json, author_user_id, clone_count, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'active', ?)"
    ).bind(
      id,
      title,
      sanitized.trip.destination || "",
      region,
      season,
      sanitized.days.length,
      JSON.stringify(tags),
      JSON.stringify(sanitized),
      String(auth.userId || auth.keyId || ""),
      now
    ).run();

    auditLog("public_template_created", { id, region, days: sanitized.days.length });
    return json({ success: true, id, template: { id, title, destination: sanitized.trip.destination, region, season, days: sanitized.days.length, tags, createdAt: now, isCommunity: true, payload: sanitized } }, 201);
  }

  const tplCloneMatch = url.pathname.match(/^\/api\/v1\/templates\/([A-Za-z0-9_-]{4,80})\/clone$/);
  if (tplCloneMatch && request.method === "POST") {
    if (!env.TRIPS_DB) return json({ error: "D1 database (TRIPS_DB) is not configured" }, 503);
    const rl = await checkNativeRateLimit(env, "API_RATE_LIMITER", `tpl_clone:${getClientIp(request)}`);
    if (!rl.allowed) {
      return json({ error: "Too many clone requests (429)" }, 429, { "Retry-After": "60" });
    }
    const tplId = tplCloneMatch[1];
    const updated = await env.TRIPS_DB.prepare(
      "UPDATE public_templates SET clone_count = COALESCE(clone_count, 0) + 1 WHERE id = ? AND status = 'active' RETURNING clone_count"
    ).bind(tplId).first();
    if (!updated) return json({ error: "Template not found" }, 404);
    return json({ success: true, id: tplId, cloneCount: Number(updated.clone_count) || 1 });
  }

  const tplDelMatch = url.pathname.match(/^\/api\/v1\/templates\/([A-Za-z0-9_-]{4,80})$/);
  if (tplDelMatch && request.method === "DELETE") {
    const auth = await authenticateApiRequest(request, env);
    if (!auth.ok) {
      if (auth.status === 401) recordAuthFailure(request);
      return json({ error: auth.error }, auth.status);
    }
    if (auth.role === "subkey" && !(Array.isArray(auth.permissions) && (auth.permissions.includes("delete") || auth.permissions.includes("admin")))) {
      return json({ error: "Forbidden: delete permission required" }, 403);
    }
    if (!env.TRIPS_DB) return json({ error: "D1 database (TRIPS_DB) is not configured" }, 503);
    const tplId = tplDelMatch[1];
    const row = await env.TRIPS_DB.prepare("SELECT id, author_user_id FROM public_templates WHERE id = ? AND status = 'active'").bind(tplId).first();
    if (!row) return json({ error: "Template not found" }, 404);
    const actor = String(auth.userId || auth.keyId || "");
    if (auth.role !== "admin" && (!actor || row.author_user_id !== actor)) {
      return json({ error: "Forbidden" }, 403);
    }
    await env.TRIPS_DB.prepare("UPDATE public_templates SET status = 'removed' WHERE id = ?").bind(tplId).run();
    return json({ success: true, id: tplId });
  }

  // ── F21: Outbound Webhooks (/api/v1/trips/:channel/webhooks) ─────────────────
  const hookListMatch = url.pathname.match(/^\/api\/v1\/trips\/([^/]+)\/webhooks$/);
  if (hookListMatch && (request.method === "GET" || request.method === "POST")) {
    const channel = sanitizeChannel(decodeURIComponent(hookListMatch[1]));
    const auth = await authenticateApiRequest(request, env);
    if (!auth.ok) {
      if (auth.status === 401) recordAuthFailure(request);
      return json({ error: auth.error }, auth.status);
    }
    const access = await checkTripMemberAccess(env, auth, channel, "admin");
    if (!access.allowed) return json({ error: access.error }, access.status);
    if (!env.TRIPS_DB) return json({ error: "D1 database (TRIPS_DB) is not configured" }, 503);

    if (request.method === "GET") {
      try {
        const { results = [] } = await env.TRIPS_DB.prepare(
          "SELECT id, channel, provider, url, secret, events_json, enabled, created_at, last_triggered_at, last_status FROM trip_webhooks WHERE channel = ? ORDER BY created_at DESC"
        ).bind(channel).all();
        const webhooks = results.map((r) => {
          let events = [];
          try { events = JSON.parse(r.events_json || "[]"); } catch { events = []; }
          const parsedLine = r.provider === "line" ? parseLineTargetUrl(r.url) : null;
          return {
            id: r.id,
            channel: r.channel,
            provider: r.provider,
            url: r.url,
            lineTarget: parsedLine ? (parsedLine.isDefault ? "default" : parsedLine.targetTo) : null,
            hasSecret: Boolean(r.secret),
            events: Array.isArray(events) ? events : [],
            enabled: Boolean(r.enabled),
            createdAt: r.created_at,
            lastTriggeredAt: r.last_triggered_at,
            lastStatus: r.last_status,
          };
        });
        return json({
          channel,
          lineConfigured: Boolean(env.LINE_CHANNEL_ACCESS_TOKEN),
          lineDefaultUserConfigured: Boolean(env.LINE_USER_ID),
          webhooks,
        });
      } catch {
        return json({
          channel,
          lineConfigured: Boolean(env.LINE_CHANNEL_ACCESS_TOKEN),
          lineDefaultUserConfigured: Boolean(env.LINE_USER_ID),
          webhooks: [],
        });
      }
    }

    const rlHook = await checkNativeRateLimit(env, "API_RATE_LIMITER", `wh:${auth.userId || auth.keyId || getClientIp(request)}`);
    if (!rlHook.allowed) {
      return json({ error: "Too many webhook requests (429)" }, 429, { "Retry-After": "60" });
    }
    const parsed = await readJsonBodyWithLimit(request, 16 * 1024);
    if (!parsed.ok) {
      return json({ error: parsed.status === 413 ? "Payload too large (413)" : "Invalid JSON" }, parsed.status);
    }
    const body = parsed.data || {};
    const provider = ["discord", "line", "json"].includes(String(body.provider || "").toLowerCase())
      ? String(body.provider).toLowerCase()
      : "json";

    let storedUrl = "";
    let storedSecret = "";
    let lineTargetOut = null;

    if (provider === "line") {
      if (!env.LINE_CHANNEL_ACCESS_TOKEN) {
        return json({ error: "LINE Messaging API (LINE_CHANNEL_ACCESS_TOKEN) 尚未設定" }, 503);
      }
      const targetCheck = validateLineTarget(body.lineTarget ?? body.url ?? "default");
      if (!targetCheck.ok) {
        return json({ error: `Invalid LINE target ID (${targetCheck.reason})` }, 400);
      }
      if (targetCheck.targetTo === null && !env.LINE_USER_ID) {
        return json({ error: "尚未設定預設 LINE_USER_ID，請填入 LINE 群組 ID (C...) 或個人 ID (U...)" }, 400);
      }
      storedUrl = targetCheck.storedUrl;
      lineTargetOut = targetCheck.displayLabel;
    } else {
      const urlCheck = validateWebhookUrl(body.url);
      if (!urlCheck.ok) {
        return json({ error: `Invalid or blocked webhook URL (${urlCheck.reason})` }, 400);
      }
      storedUrl = urlCheck.url;
      storedSecret = String(body.secret || "").trim().slice(0, 128);
    }

    const existingCountRow = await env.TRIPS_DB.prepare(
      "SELECT COUNT(*) AS cnt FROM trip_webhooks WHERE channel = ?"
    ).bind(channel).first();
    if (Number(existingCountRow?.cnt || 0) >= 3) {
      return json({ error: "Maximum 3 webhooks allowed per channel (409)" }, 409);
    }

    const events = Array.isArray(body.events)
      ? body.events.filter((e) => ALLOWED_EVENTS.has(String(e)))
      : ["trip.updated"];
    const id = `wh_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    const now = Date.now();

    await env.TRIPS_DB.prepare(
      "INSERT INTO trip_webhooks (id, channel, provider, url, secret, events_json, enabled, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)"
    ).bind(
      id,
      channel,
      provider,
      storedUrl,
      storedSecret,
      JSON.stringify(events.length > 0 ? events : ["trip.updated"]),
      String(auth.userId || auth.keyId || ""),
      now
    ).run();

    return json({
      success: true,
      webhook: {
        id,
        channel,
        provider,
        url: storedUrl,
        lineTarget: lineTargetOut,
        hasSecret: Boolean(storedSecret),
        events: events.length > 0 ? events : ["trip.updated"],
        enabled: true,
        createdAt: now,
      },
    }, 201);
  }

  const hookItemMatch = url.pathname.match(/^\/api\/v1\/trips\/([^/]+)\/webhooks\/([A-Za-z0-9_-]{4,80})(\/test)?$/);
  if (hookItemMatch && (request.method === "DELETE" || (request.method === "POST" && hookItemMatch[3] === "/test"))) {
    const channel = sanitizeChannel(decodeURIComponent(hookItemMatch[1]));
    const hookId = hookItemMatch[2];
    const auth = await authenticateApiRequest(request, env);
    if (!auth.ok) {
      if (auth.status === 401) recordAuthFailure(request);
      return json({ error: auth.error }, auth.status);
    }
    const access = await checkTripMemberAccess(env, auth, channel, "admin");
    if (!access.allowed) return json({ error: access.error }, access.status);
    if (!env.TRIPS_DB) return json({ error: "D1 database (TRIPS_DB) is not configured" }, 503);

    if (request.method === "DELETE") {
      const delRes = await env.TRIPS_DB.prepare("DELETE FROM trip_webhooks WHERE channel = ? AND id = ?").bind(channel, hookId).run();
      if (delRes?.meta && typeof delRes.meta.changes === "number" && delRes.meta.changes === 0) {
        return json({ error: "Webhook not found" }, 404);
      }
      return json({ success: true, id: hookId });
    }

    const rlTest = await checkNativeRateLimit(env, "API_RATE_LIMITER", `wh_test:${auth.userId || auth.keyId || getClientIp(request)}`);
    if (!rlTest.allowed) {
      return json({ error: "Too many webhook test requests (429)" }, 429, { "Retry-After": "60" });
    }
    const row = await env.TRIPS_DB.prepare("SELECT * FROM trip_webhooks WHERE channel = ? AND id = ?").bind(channel, hookId).first();
    if (!row) return json({ error: "Webhook not found" }, 404);

    const parsedLine = row.provider === "line" ? parseLineTargetUrl(row.url) : null;
    if (parsedLine) {
      let status = 502;
      let ok = false;
      try {
        const lineRes = await sendLinePushMessage(
          env,
          `[Light Trip Plan] 測試推播 — 頻道「${channel}」已成功整合 LINE 官方帳號推播！`,
          parsedLine.targetTo
        );
        status = lineRes?.skipped ? 503 : (lineRes?.status || 502);
        ok = Boolean(lineRes?.ok);
      } catch {
        status = 502;
        ok = false;
      }
      await env.TRIPS_DB.prepare(
        "UPDATE trip_webhooks SET last_triggered_at = ?, last_status = ? WHERE channel = ? AND id = ?"
      ).bind(Date.now(), status, channel, hookId).run();
      return json({ ok, status, id: hookId, provider: "line" });
    }

    const urlCheck = validateWebhookUrl(row.url);
    if (!urlCheck.ok) return json({ error: "Stored webhook URL rejected by SSRF guard" }, 400);

    const payloadObj = formatWebhookPayload(row.provider, "trip.updated", {
      channel,
      summary: `Test ping from Light Trip Plan channel "${channel}"`,
      test: true,
    });
    const payloadStr = JSON.stringify(payloadObj);
    const headers = { "Content-Type": "application/json" };
    if (row.secret) {
      headers["X-LTP-Signature-256"] = await signWebhookPayload(row.secret, payloadStr);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    let status = 0;
    let ok = false;
    let blockedRedirect = false;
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
      if (status >= 300 && status < 400) {
        blockedRedirect = true;
        ok = false;
      } else {
        ok = resp.ok;
      }
    } catch {
      status = 502;
      ok = false;
    } finally {
      clearTimeout(timer);
      await resp?.body?.cancel?.().catch(() => {});
    }

    await env.TRIPS_DB.prepare(
      "UPDATE trip_webhooks SET last_triggered_at = ?, last_status = ? WHERE channel = ? AND id = ?"
    ).bind(Date.now(), status, channel, hookId).run();

    return json({ ok, status, id: hookId, ...(blockedRedirect ? { blockedRedirect: true } : {}) });
  }

  return null;
}
