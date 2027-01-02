// @vitest-environment node
import { describe, it, expect } from "vitest";
import { handleCommunityAndWebhookRoutes } from "../routes/communityAndWebhookRoutes.js";
import {
  dispatchChannelWebhooks,
  validateWebhookUrl,
  validateLineTarget,
  parseLineTargetUrl,
  signWebhookPayload,
  formatWebhookPayload,
} from "../lib/webhookService.js";
import { d1WriteChannel, d1ApplyTripOps } from "../lib/d1Storage.js";

function createMockD1() {
  const templates = [];
  const webhooks = [];
  const subKeys = [];

  return {
    _templates: templates,
    _webhooks: webhooks,
    _subKeys: subKeys,
    prepare(sql) {
      let args = [];
      const stmt = {
        bind(...vals) {
          args = vals;
          return stmt;
        },
        async all() {
          if (sql.includes("FROM public_templates")) {
            return { results: templates.filter((r) => r.status === "active") };
          }
          if (sql.includes("FROM trip_webhooks")) {
            return { results: webhooks.filter((r) => r.channel === args[0]) };
          }
          return { results: [] };
        },
        async first() {
          if (sql.includes("FROM sub_keys WHERE token_hash = ?")) {
            return subKeys.find((k) => k.token_hash === args[0] && k.revoked === 0) || null;
          }
          if (sql.includes("COUNT(*) AS cnt FROM trip_webhooks")) {
            return { cnt: webhooks.filter((r) => r.channel === args[0]).length };
          }
          if (sql.includes("UPDATE public_templates SET clone_count")) {
            const row = templates.find((r) => r.id === args[0] && r.status === "active");
            if (!row) return null;
            row.clone_count = (Number(row.clone_count) || 0) + 1;
            return { clone_count: row.clone_count };
          }
          if (sql.includes("FROM public_templates WHERE id = ?")) {
            return templates.find((r) => r.id === args[0]) || null;
          }
          if (sql.includes("FROM trip_webhooks WHERE channel = ? AND id = ?")) {
            return webhooks.find((r) => r.channel === args[0] && r.id === args[1]) || null;
          }
          return null;
        },
        async run() {
          if (sql.includes("INSERT INTO public_templates")) {
            const [id, title, destination, region, season, days, tags_json, payload_json, author_user_id, created_at] = args;
            templates.push({ id, title, destination, region, season, days, tags_json, payload_json, author_user_id, clone_count: 0, status: "active", created_at });
          } else if (sql.includes("UPDATE public_templates SET status = 'removed'")) {
            const row = templates.find((r) => r.id === args[0]);
            if (row) row.status = "removed";
          } else if (sql.includes("INSERT INTO trip_webhooks")) {
            const [id, channel, provider, url, secret, events_json, created_by, created_at] = args;
            webhooks.push({ id, channel, provider, url, secret, events_json, enabled: 1, created_by, created_at, last_triggered_at: null, last_status: null });
          } else if (sql.includes("DELETE FROM trip_webhooks")) {
            const idx = webhooks.findIndex((r) => r.channel === args[0] && r.id === args[1]);
            if (idx >= 0) {
              webhooks.splice(idx, 1);
              return { success: true, meta: { changes: 1 } };
            }
            return { success: true, meta: { changes: 0 } };
          } else if (sql.includes("UPDATE trip_webhooks SET last_triggered_at")) {
            const row = webhooks.find((r) => r.channel === args[2] && r.id === args[3]);
            if (row) {
              row.last_triggered_at = args[0];
              row.last_status = args[1];
            }
          }
          return { success: true };
        },
      };
      return stmt;
    },
  };
}

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

describe("F19 Public Templates & F21 Webhooks Worker Routes", () => {
  it("sanitizes PII on POST /api/v1/templates, serves GET publicly, and soft-deletes on DELETE", async () => {
    const db = createMockD1();
    const env = { TRIPS_DB: db, API_SECRET_TOKEN: "master-tok" };

    // Unauth POST blocked
    const unauth = await handleCommunityAndWebhookRoutes({
      request: new Request("https://api.test/api/v1/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Tokyo" }),
      }),
      env,
      url: new URL("https://api.test/api/v1/templates"),
      json,
    });
    expect(unauth.status).toBe(401);

    // Authenticated POST sanitizes emails/PNR/members/expenses
    const created = await handleCommunityAndWebhookRoutes({
      request: new Request("https://api.test/api/v1/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer master-tok" },
        body: JSON.stringify({
          title: "Tokyo Winter 2026",
          region: "japan",
          season: "winter",
          payload: {
            trip: { title: "Tokyo Winter 2026", members: ["Alice"], budget: 99999, destination: "Tokyo" },
            days: [
              {
                dayIndex: 0,
                theme: "Day 1",
                places: [{ name: "Senso-ji", lat: 35.7148, lng: 139.7967, notes: "Email a@b.com PNR: ABC12345" }],
              },
            ],
            expenses: [{ amount: 5000 }],
          },
        }),
      }),
      env,
      url: new URL("https://api.test/api/v1/templates"),
      json,
    });
    expect(created.status).toBe(201);
    const createdData = await created.json();
    expect(createdData.template.payload.trip.members).toBeUndefined();
    expect(createdData.template.payload.trip.budget).toBeUndefined();
    expect(createdData.template.payload.expenses).toBeUndefined();
    expect(createdData.template.payload.days[0].places[0].notes).not.toContain("a@b.com");
    expect(createdData.template.payload.days[0].places[0].notes).not.toContain("ABC12345");

    // Public GET
    const listed = await handleCommunityAndWebhookRoutes({
      request: new Request("https://api.test/api/v1/templates?region=japan"),
      env,
      url: new URL("https://api.test/api/v1/templates?region=japan"),
      json,
    });
    const listData = await listed.json();
    expect(listData.count).toBe(1);
    // Anonymous caller must NOT get canDelete:true
    expect(listData.templates[0].canDelete).toBe(false);
    expect(listData.templates[0].author_user_id).toBeUndefined();

    // Authenticated owner/admin DOES get canDelete:true
    const listedAuth = await (await handleCommunityAndWebhookRoutes({
      request: new Request("https://api.test/api/v1/templates", {
        headers: { Authorization: "Bearer master-tok" },
      }),
      env,
      url: new URL("https://api.test/api/v1/templates"),
      json,
    })).json();
    expect(listedAuth.templates[0].canDelete).toBe(true);

    // Clone endpoint increments clone_count
    const clone1 = await handleCommunityAndWebhookRoutes({
      request: new Request(`https://api.test/api/v1/templates/${createdData.id}/clone`, { method: "POST" }),
      env,
      url: new URL(`https://api.test/api/v1/templates/${createdData.id}/clone`),
      json,
    });
    expect(clone1.status).toBe(200);
    expect(await clone1.json()).toMatchObject({ success: true, id: createdData.id, cloneCount: 1 });
    const clone2 = await handleCommunityAndWebhookRoutes({
      request: new Request(`https://api.test/api/v1/templates/${createdData.id}/clone`, { method: "POST" }),
      env,
      url: new URL(`https://api.test/api/v1/templates/${createdData.id}/clone`),
      json,
    });
    expect(await clone2.json()).toMatchObject({ cloneCount: 2 });

    // DELETE removes from active list
    const del = await handleCommunityAndWebhookRoutes({
      request: new Request(`https://api.test/api/v1/templates/${createdData.id}`, {
        method: "DELETE",
        headers: { Authorization: "Bearer master-tok" },
      }),
      env,
      url: new URL(`https://api.test/api/v1/templates/${createdData.id}`),
      json,
    });
    expect(del.status).toBe(200);
    const afterList = await (await handleCommunityAndWebhookRoutes({
      request: new Request("https://api.test/api/v1/templates"),
      env,
      url: new URL("https://api.test/api/v1/templates"),
      json,
    })).json();
    expect(afterList.count).toBe(0);
  });

  it("blocks SSRF URLs, enforces max 3 webhooks per channel, and masks secrets on GET", async () => {
    const db = createMockD1();
    const env = { TRIPS_DB: db, API_SECRET_TOKEN: "master-tok" };

    // SSRF blocked
    const badHook = await handleCommunityAndWebhookRoutes({
      request: new Request("https://api.test/api/v1/trips/tokyo-2026/webhooks", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer master-tok" },
        body: JSON.stringify({ provider: "json", url: "https://169.254.169.254/latest/meta-data" }),
      }),
      env,
      url: new URL("https://api.test/api/v1/trips/tokyo-2026/webhooks"),
      json,
    });
    expect(badHook.status).toBe(400);

    // Add 3 valid webhooks
    for (let i = 1; i <= 3; i++) {
      const okRes = await handleCommunityAndWebhookRoutes({
        request: new Request("https://api.test/api/v1/trips/tokyo-2026/webhooks", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer master-tok" },
          body: JSON.stringify({
            provider: "discord",
            url: `https://discord.com/api/webhooks/12345/hook${i}`,
            secret: `sec-${i}`,
            events: ["trip.updated"],
          }),
        }),
        env,
        url: new URL("https://api.test/api/v1/trips/tokyo-2026/webhooks"),
        json,
      });
      expect(okRes.status).toBe(201);
    }

    // 4th webhook rejected with 409
    const overflow = await handleCommunityAndWebhookRoutes({
      request: new Request("https://api.test/api/v1/trips/tokyo-2026/webhooks", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer master-tok" },
        body: JSON.stringify({
          provider: "json",
          url: "https://example.com/hook4",
        }),
      }),
      env,
      url: new URL("https://api.test/api/v1/trips/tokyo-2026/webhooks"),
      json,
    });
    expect(overflow.status).toBe(409);

    // GET masks secret
    const getRes = await handleCommunityAndWebhookRoutes({
      request: new Request("https://api.test/api/v1/trips/tokyo-2026/webhooks", {
        headers: { Authorization: "Bearer master-tok" },
      }),
      env,
      url: new URL("https://api.test/api/v1/trips/tokyo-2026/webhooks"),
      json,
    });
    const list = await getRes.json();
    expect(list.webhooks).toHaveLength(3);
    expect(list.webhooks[0].hasSecret).toBe(true);
    expect(list.webhooks[0].secret).toBeUndefined();

    // Real webhook dispatch sends signed POST to matching event subscriber
    const origFetch = globalThis.fetch;
    const calledUrls = [];
    globalThis.fetch = async (url, init) => {
      calledUrls.push({ url, headers: init?.headers || {}, redirect: init?.redirect });
      return new Response("ok", { status: 204 });
    };
    try {
      const dispatchRes = await dispatchChannelWebhooks(env, null, "tokyo-2026", "trip.updated", { summary: "Updated" });
      expect(dispatchRes.dispatched).toBe(3);
      expect(calledUrls[0].redirect).toBe("manual");
      expect(calledUrls[0].headers["X-LTP-Signature-256"]).toMatch(/^sha256=[0-9a-f]{64}$/);
    } finally {
      globalThis.fetch = origFetch;
    }

    // SSRF hardening: trailing-dot FQDNs, *.localhost, multicast/reserved IPs, non-443 ports
    expect(validateWebhookUrl("https://localhost./hook").ok).toBe(false);
    expect(validateWebhookUrl("https://sub.localhost/hook").ok).toBe(false);
    expect(validateWebhookUrl("https://metadata.google.internal./hook").ok).toBe(false);
    expect(validateWebhookUrl("https://foo.local./hook").ok).toBe(false);
    expect(validateWebhookUrl("https://224.0.0.1/hook").ok).toBe(false);
    expect(validateWebhookUrl("https://hooks.example.com:8443/hook").ok).toBe(false);
    expect(validateWebhookUrl("https://hooks.example.com/hook").ok).toBe(true);
  });

  it("verifies /test (2xx HMAC + 302 block + 404), DELETE (200 + 404), non-admin 403 RBAC, and all 5 events", async () => {
    const db = createMockD1();
    const env = { TRIPS_DB: db, API_SECRET_TOKEN: "master-tok" };
    const subKeyHash = await (async () => {
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("sub-rw-tok"));
      return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
    })();
    db._subKeys.push({
      id: "k_rw",
      token_hash: subKeyHash,
      token_preview: "sub-...tok",
      label: "RW Subkey",
      permissions_json: JSON.stringify(["read", "write", "delete"]),
      allowed_channels_json: JSON.stringify(["tokyo-2026"]),
      created_at: new Date().toISOString(),
      expires_at: null,
      revoked: 0,
    });

    // 1. Create a webhook subscribing to all 5 events
    const createRes = await handleCommunityAndWebhookRoutes({
      request: new Request("https://api.test/api/v1/trips/tokyo-2026/webhooks", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer master-tok" },
        body: JSON.stringify({
          provider: "json",
          url: "https://hooks.example.com/ltp",
          secret: "top-secret-key",
          events: ["trip.updated", "expense.added", "meeting_point.shared", "booking.countdown", "flight.alert"],
        }),
      }),
      env,
      url: new URL("https://api.test/api/v1/trips/tokyo-2026/webhooks"),
      json,
    });
    expect(createRes.status).toBe(201);
    const { webhook } = await createRes.json();

    // 2. Non-admin subkey gets 403 on GET, POST, DELETE, and POST .../test
    for (const [method, path] of [
      ["GET", "/api/v1/trips/tokyo-2026/webhooks"],
      ["POST", "/api/v1/trips/tokyo-2026/webhooks"],
      ["DELETE", `/api/v1/trips/tokyo-2026/webhooks/${webhook.id}`],
      ["POST", `/api/v1/trips/tokyo-2026/webhooks/${webhook.id}/test`],
    ]) {
      const denyRes = await handleCommunityAndWebhookRoutes({
        request: new Request(`https://api.test${path}`, {
          method,
          headers: { Authorization: "Bearer sub-rw-tok", "Content-Type": "application/json" },
          ...(method === "POST" ? { body: JSON.stringify({ url: "https://hooks.example.com/x" }) } : {}),
        }),
        env,
        url: new URL(`https://api.test${path}`),
        json,
      });
      expect(denyRes.status).toBe(403);
    }

    // 3. POST .../test returns ok:true on 204 with verifiable HMAC signature
    const origFetch = globalThis.fetch;
    try {
      let seenBody = "";
      let seenSig = "";
      let seenRedirect = "";
      globalThis.fetch = async (_url, init) => {
        seenBody = init.body;
        seenSig = init.headers["X-LTP-Signature-256"];
        seenRedirect = init.redirect;
        return new Response(null, { status: 204 });
      };
      const testOk = await handleCommunityAndWebhookRoutes({
        request: new Request(`https://api.test/api/v1/trips/tokyo-2026/webhooks/${webhook.id}/test`, {
          method: "POST",
          headers: { Authorization: "Bearer master-tok" },
        }),
        env,
        url: new URL(`https://api.test/api/v1/trips/tokyo-2026/webhooks/${webhook.id}/test`),
        json,
      });
      const testOkBody = await testOk.json();
      expect(testOk.status).toBe(200);
      expect(testOkBody).toMatchObject({ ok: true, status: 204, id: webhook.id });
      expect(seenRedirect).toBe("manual");
      expect(seenSig).toBe(await signWebhookPayload("top-secret-key", seenBody));

      // 4. POST .../test blocks 302 redirects and marks blockedRedirect:true
      globalThis.fetch = async () => new Response(null, { status: 302, headers: { Location: "http://127.0.0.1/internal" } });
      const testRedir = await handleCommunityAndWebhookRoutes({
        request: new Request(`https://api.test/api/v1/trips/tokyo-2026/webhooks/${webhook.id}/test`, {
          method: "POST",
          headers: { Authorization: "Bearer master-tok" },
        }),
        env,
        url: new URL(`https://api.test/api/v1/trips/tokyo-2026/webhooks/${webhook.id}/test`),
        json,
      });
      expect(await testRedir.json()).toMatchObject({ ok: false, status: 302, blockedRedirect: true });

      // 5. All 5 events dispatch properly and formatWebhookPayload outputs valid shapes
      const seenEvents = [];
      globalThis.fetch = async (_url, init) => {
        seenEvents.push(JSON.parse(init.body).event);
        return new Response("ok", { status: 200 });
      };
      for (const ev of ["trip.updated", "expense.added", "meeting_point.shared", "booking.countdown", "flight.alert"]) {
        const res = await dispatchChannelWebhooks(env, null, "tokyo-2026", ev, { summary: `Event ${ev}` });
        expect(res.dispatched).toBe(1);
      }
      expect(seenEvents).toEqual(["trip.updated", "expense.added", "meeting_point.shared", "booking.countdown", "flight.alert"]);
      expect(formatWebhookPayload("discord", "flight.alert", { summary: "JL96" })).toEqual({ content: "**[Light Trip Plan]** JL96" });
      expect(formatWebhookPayload("line", "flight.alert", { summary: "JL96" })).toEqual({ messages: [{ type: "text", text: "[Light Trip Plan] JL96" }] });
    } finally {
      globalThis.fetch = origFetch;
    }

    // 6. Unknown hookId returns 404 on test and delete; DELETE removes existing (200) then 404
    const test404 = await handleCommunityAndWebhookRoutes({
      request: new Request("https://api.test/api/v1/trips/tokyo-2026/webhooks/wh_missing/test", {
        method: "POST",
        headers: { Authorization: "Bearer master-tok" },
      }),
      env,
      url: new URL("https://api.test/api/v1/trips/tokyo-2026/webhooks/wh_missing/test"),
      json,
    });
    expect(test404.status).toBe(404);

    const delOk = await handleCommunityAndWebhookRoutes({
      request: new Request(`https://api.test/api/v1/trips/tokyo-2026/webhooks/${webhook.id}`, {
        method: "DELETE",
        headers: { Authorization: "Bearer master-tok" },
      }),
      env,
      url: new URL(`https://api.test/api/v1/trips/tokyo-2026/webhooks/${webhook.id}`),
      json,
    });
    expect(delOk.status).toBe(200);

    const del404 = await handleCommunityAndWebhookRoutes({
      request: new Request(`https://api.test/api/v1/trips/tokyo-2026/webhooks/${webhook.id}`, {
        method: "DELETE",
        headers: { Authorization: "Bearer master-tok" },
      }),
      env,
      url: new URL(`https://api.test/api/v1/trips/tokyo-2026/webhooks/${webhook.id}`),
      json,
    });
    expect(del404.status).toBe(404);
  });

  it("sets meetingPointAdded only when a new meeting point is introduced (d1WriteChannel & d1ApplyTripOps)", async () => {
    const trips = new Map();
    const items = new Map();
    const mockDb = {
      prepare(sql) {
        let args = [];
        const stmt = {
          bind(...vals) { args = vals; return stmt; },
          async first() {
            if (sql.includes("FROM trips WHERE id = ?")) return trips.get(args[0]) || null;
            if (sql.includes("FROM trip_items WHERE trip_id = ? AND item_type = ? AND item_id = ?")) {
              return items.get(`${args[0]}:${args[1]}:${args[2]}`) || null;
            }
            if (sql.includes("UPDATE trips SET revision = revision + 1")) {
              const id = args[args.length - 1];
              const row = trips.get(id) || { id, revision: 0, title: "" };
              row.revision += 1;
              trips.set(id, row);
              return { revision: row.revision };
            }
            return null;
          },
          async all() {
            if (sql.includes("FROM trip_items WHERE trip_id = ?") && !sql.includes("IN (")) {
              const prefix = `${args[0]}:`;
              return { results: [...items.entries()].filter(([k]) => k.startsWith(prefix)).map(([, v]) => v) };
            }
            return { results: [] };
          },
          async run() {
            if (sql.includes("INSERT OR IGNORE INTO trips")) {
              if (!trips.has(args[0])) trips.set(args[0], { id: args[0], revision: 0, title: args[1] || "" });
            } else if (sql.includes("UPDATE trips SET revision = ?")) {
              const id = args[args.length - 2];
              const expected = args[args.length - 1];
              const row = trips.get(id);
              if (row && row.revision === expected) {
                row.revision = args[0];
                return { success: true, meta: { changes: 1 } };
              }
              return { success: true, meta: { changes: 0 } };
            } else if (sql.includes("INSERT INTO trip_items")) {
              if (sql.includes("VALUES (?, ?, ?, 1, ?, ?, 0, ?, ?)") || sql.includes("SELECT ?, ?, ?, 1, ?, ?, 0, ?, ?")) {
                const [trip_id, item_type, item_id, trip_revision, data_json] = args;
                items.set(`${trip_id}:${item_type}:${item_id}`, {
                  trip_id, item_type, item_id, version: 1, trip_revision, data_json, deleted: 0,
                });
              } else {
                const [trip_id, item_type, item_id, version, trip_revision, data_json] = args;
                items.set(`${trip_id}:${item_type}:${item_id}`, {
                  trip_id, item_type, item_id, version: Number(version) || 1, trip_revision, data_json, deleted: 0,
                });
              }
            }
            return { success: true, meta: { changes: 1 } };
          },
        };
        return stmt;
      },
      async batch(stmts) {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        return out;
      },
    };
    const env = { TRIPS_DB: mockDb };

    // 1. First write adds mp_1 -> meetingPointAdded: true
    const w1 = await d1WriteChannel(env, {
      channel: "mp-test",
      normalizedInput: { trip: { id: "t1", title: "Tokyo", meetingPoints: [{ id: "mp_1", name: "Shibuya", lat: 35.659, lng: 139.7 }] } },
      mode: "merge",
      updatedAt: "2027-01-01T00:00:00Z",
    });
    expect(w1.meetingPointAdded).toBe(true);

    // 2. Unrelated title edit keeping same mp_1 -> meetingPointAdded: false
    const w2 = await d1WriteChannel(env, {
      channel: "mp-test",
      normalizedInput: { trip: { id: "t1", title: "Tokyo Renamed", meetingPoints: [{ id: "mp_1", name: "Shibuya", lat: 35.659, lng: 139.7 }] } },
      mode: "merge",
      updatedAt: "2027-01-01T00:01:00Z",
    });
    expect(w2.meetingPointAdded).toBe(false);

    // 3. d1ApplyTripOps with same mp_1 -> meetingPointAdded: false
    const opSame = await d1ApplyTripOps(env, "mp-test", [{
      op: "upsert",
      type: "trips",
      id: "default",
      data: { id: "t1", title: "Tokyo Again", meetingPoints: [{ id: "mp_1", name: "Shibuya", lat: 35.659, lng: 139.7 }] },
    }], "tester");
    expect(opSame.ok).toBe(true);
    expect(opSame.meetingPointAdded).toBe(false);

    // 4. d1ApplyTripOps adding mp_2 -> meetingPointAdded: true
    const opNew = await d1ApplyTripOps(env, "mp-test", [{
      op: "upsert",
      type: "trips",
      id: "default",
      data: {
        id: "t1",
        title: "Tokyo Again",
        meetingPoints: [
          { id: "mp_1", name: "Shibuya", lat: 35.659, lng: 139.7 },
          { id: "mp_2", name: "Ueno", lat: 35.714, lng: 139.777 },
        ],
      },
    }], "tester");
    expect(opNew.ok).toBe(true);
    expect(opNew.meetingPointAdded).toBe(true);
  });

  it("unifies LINE webhooks via Messaging API (default + group ID, 503/400 guards, test ping, skipDefaultLine dedup)", async () => {
    const db = createMockD1();
    const groupId = "C0123456789abcdef0123456789abcdef";

    // validateLineTarget / parseLineTargetUrl unit checks
    expect(validateLineTarget("default")).toMatchObject({ ok: true, storedUrl: "line://default", targetTo: null });
    expect(validateLineTarget(groupId)).toMatchObject({ ok: true, storedUrl: `line://${groupId}`, targetTo: groupId });
    expect(validateLineTarget("bad-id").ok).toBe(false);
    expect(parseLineTargetUrl("https://example.com/relay")).toBeNull();

    // 503 when LINE_CHANNEL_ACCESS_TOKEN missing
    const noTokRes = await handleCommunityAndWebhookRoutes({
      request: new Request("https://api.test/api/v1/trips/tokyo-2026/webhooks", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer master-tok" },
        body: JSON.stringify({ provider: "line", lineTarget: "default", events: ["flight.alert"] }),
      }),
      env: { TRIPS_DB: db, API_SECRET_TOKEN: "master-tok" },
      url: new URL("https://api.test/api/v1/trips/tokyo-2026/webhooks"),
      json,
    });
    expect(noTokRes.status).toBe(503);

    const env = {
      TRIPS_DB: db,
      API_SECRET_TOKEN: "master-tok",
      LINE_CHANNEL_ACCESS_TOKEN: "line-access-tok",
      LINE_USER_ID: "Uaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    };

    // 400 on malformed LINE target ID
    const badIdRes = await handleCommunityAndWebhookRoutes({
      request: new Request("https://api.test/api/v1/trips/tokyo-2026/webhooks", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer master-tok" },
        body: JSON.stringify({ provider: "line", lineTarget: "invalid-123", events: ["trip.updated"] }),
      }),
      env,
      url: new URL("https://api.test/api/v1/trips/tokyo-2026/webhooks"),
      json,
    });
    expect(badIdRes.status).toBe(400);

    // Create default LINE target & group LINE target
    const defRes = await handleCommunityAndWebhookRoutes({
      request: new Request("https://api.test/api/v1/trips/tokyo-2026/webhooks", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer master-tok" },
        body: JSON.stringify({ provider: "line", lineTarget: "default", events: ["flight.alert", "trip.updated"] }),
      }),
      env,
      url: new URL("https://api.test/api/v1/trips/tokyo-2026/webhooks"),
      json,
    });
    expect(defRes.status).toBe(201);
    const { webhook: defHook } = await defRes.json();
    expect(defHook).toMatchObject({ provider: "line", url: "line://default", lineTarget: "default", hasSecret: false });

    const grpRes = await handleCommunityAndWebhookRoutes({
      request: new Request("https://api.test/api/v1/trips/tokyo-2026/webhooks", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer master-tok" },
        body: JSON.stringify({ provider: "line", lineTarget: groupId, events: ["flight.alert", "expense.added"] }),
      }),
      env,
      url: new URL("https://api.test/api/v1/trips/tokyo-2026/webhooks"),
      json,
    });
    expect(grpRes.status).toBe(201);
    const { webhook: grpHook } = await grpRes.json();
    expect(grpHook).toMatchObject({ provider: "line", url: `line://${groupId}`, lineTarget: groupId });

    // GET reports lineConfigured & lineDefaultUserConfigured
    const listBody = await (await handleCommunityAndWebhookRoutes({
      request: new Request("https://api.test/api/v1/trips/tokyo-2026/webhooks", {
        headers: { Authorization: "Bearer master-tok" },
      }),
      env,
      url: new URL("https://api.test/api/v1/trips/tokyo-2026/webhooks"),
      json,
    })).json();
    expect(listBody.lineConfigured).toBe(true);
    expect(listBody.lineDefaultUserConfigured).toBe(true);

    // POST .../test & dispatchChannelWebhooks({ skipDefaultLine: true })
    const origFetch = globalThis.fetch;
    try {
      const sent = [];
      globalThis.fetch = async (url, init) => {
        sent.push({ url, auth: init.headers.Authorization, body: JSON.parse(init.body) });
        return new Response("{}", { status: 200 });
      };

      const testGrp = await handleCommunityAndWebhookRoutes({
        request: new Request(`https://api.test/api/v1/trips/tokyo-2026/webhooks/${grpHook.id}/test`, {
          method: "POST",
          headers: { Authorization: "Bearer master-tok" },
        }),
        env,
        url: new URL(`https://api.test/api/v1/trips/tokyo-2026/webhooks/${grpHook.id}/test`),
        json,
      });
      expect(await testGrp.json()).toMatchObject({ ok: true, status: 200, provider: "line" });
      expect(sent[0]).toMatchObject({
        url: "https://api.line.me/v2/bot/message/push",
        auth: "Bearer line-access-tok",
        body: { to: groupId },
      });

      // skipDefaultLine: true skips line://default while still sending to line://<groupId>
      sent.length = 0;
      const dispatchRes = await dispatchChannelWebhooks(
        env,
        null,
        "tokyo-2026",
        "flight.alert",
        { summary: "JL96 登機提醒" },
        { skipDefaultLine: true }
      );
      expect(dispatchRes.dispatched).toBe(1);
      expect(sent).toHaveLength(1);
      expect(sent[0].body.to).toBe(groupId);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
