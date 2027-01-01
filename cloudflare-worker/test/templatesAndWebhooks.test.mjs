// @vitest-environment node
import { describe, it, expect } from "vitest";
import { handleCommunityAndWebhookRoutes } from "../routes/communityAndWebhookRoutes.js";
import { dispatchChannelWebhooks, validateWebhookUrl } from "../lib/webhookService.js";

function createMockD1() {
  const templates = [];
  const webhooks = [];

  return {
    _templates: templates,
    _webhooks: webhooks,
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
          if (sql.includes("COUNT(*) AS cnt FROM trip_webhooks")) {
            return { cnt: webhooks.filter((r) => r.channel === args[0]).length };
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
            if (idx >= 0) webhooks.splice(idx, 1);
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
});
