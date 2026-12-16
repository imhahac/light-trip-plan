import { describe, it, expect } from "vitest";
import worker from "../worker.js";
import { validateSafePublicUrl } from "../lib/sharedUtils.js";
import { dispatchPreFlightReminders } from "../lib/preFlightReminder.js";
import { calculateNetBalances, calculatePerPersonSummary } from "../../src/services/costs/splitCalculator.js";

const MASTER = "ga-phase1-master-secret";

describe("Phase 1 GA Security & P0 Regression Guards", () => {
  it("BE-P0-1: Google Maps proxy enforces API_RATE_LIMITER and rejects with 429 when blocked", async () => {
    const blockedLimiter = { limit: async () => ({ success: false }) };
    const env = {
      API_SECRET_TOKEN: MASTER,
      GOOGLE_MAPS_SERVER_KEY: "fake-maps-key",
      API_RATE_LIMITER: blockedLimiter,
    };
    const res = await worker.fetch(
      new Request("https://worker.test/api/v1/maps/places/search", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${MASTER}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ query: "Shibuya Sky" }),
      }),
      env
    );
    expect(res.status).toBe(429);
  });

  it("BE-P0-3: Magic Link returns 503 and NEVER leaks debugToken when RESEND_API_KEY is unset without ALLOW_DEBUG_MAGIC_TOKEN", async () => {
    const mockDb = {
      prepare: () => ({
        bind: () => ({
          first: async () => ({ cnt: 0 }),
          run: async () => ({ meta: { changes: 1 } }),
        }),
      }),
    };
    const env = {
      TRIPS_DB: mockDb,
      API_SECRET_TOKEN: MASTER,
    };
    const res = await worker.fetch(
      new Request("https://worker.test/api/v1/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "victim@example.com" }),
      }),
      env
    );
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.debugToken).toBeUndefined();
  });

  it("BE-P0-4: dispatchPreFlightReminders skips global broadcast when CRON_NOTIFY_CHANNELS is not configured", async () => {
    const mockDb = { prepare: () => ({ bind: () => ({ first: async () => null }) }) };
    const res = await dispatchPreFlightReminders({ TRIPS_DB: mockDb }, Date.now());
    expect(res.checkedChannels).toBe(0);
    expect(res.alertsSent).toBe(0);
    expect(res.skippedReason).toBe("CRON_NOTIFY_CHANNELS_NOT_CONFIGURED");
  });

  it("BE-P0-5: validateSafePublicUrl blocks URL credentials and compressed IPv6 ULA/link-local addresses", () => {
    expect(validateSafePublicUrl("https://user:pass@example.com/path").safe).toBe(false);
    expect(validateSafePublicUrl("http://[fc0::1]/secret").safe).toBe(false);
    expect(validateSafePublicUrl("http://[fd1::1]/secret").safe).toBe(false);
    expect(validateSafePublicUrl("http://[fe8::1]/secret").safe).toBe(false);
    expect(validateSafePublicUrl("https://maps.app.goo.gl/abc").safe).toBe(true);
  });

  it("BE-P0-5: unshorten and flight proxy endpoints fail-closed (401) without authentication", async () => {
    const env = { API_SECRET_TOKEN: MASTER };
    const r1 = await worker.fetch(new Request("https://worker.test/?api=unshorten&url=https://example.com"), env);
    expect(r1.status).toBe(401);
    const r2 = await worker.fetch(new Request("https://worker.test/?api=aviationstack&flight=JL802"), env);
    expect(r2.status).toBe(401);
  });

  it("BE-P0-6: POST /share fails closed (401) when unauthenticated and Turnstile is not configured", async () => {
    const env = {
      API_SECRET_TOKEN: MASTER,
      SHARED_TRIPS: { put: async () => {}, get: async () => null },
    };
    const res = await worker.fetch(
      new Request("https://worker.test/share", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trip: { title: "Spam" } }),
      }),
      env
    );
    expect(res.status).toBe(401);
  });

  it("P1-2: Worker API responses include HSTS, X-Frame-Options, Referrer-Policy, and CSP headers", async () => {
    const res = await worker.fetch(new Request("https://worker.test/api/v1/health"), { API_SECRET_TOKEN: MASTER });
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(res.headers.get("Strict-Transport-Security")).toContain("max-age=31536000");
    expect(res.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
  });

  it("FE-P0-7: splitCalculator preserves exact decimal currency balances without per-share integer drift", () => {
    const expenses = [
      {
        id: "e1",
        paidBy: "Alice",
        baseAmount: 10,
        shares: { Alice: 3.34, Bob: 3.33, Charlie: 3.33 },
        settled: false,
      },
      {
        id: "e2",
        paidBy: "Alice",
        baseAmount: 10,
        shares: { Alice: 3.34, Bob: 3.33, Charlie: 3.33 },
        settled: false,
      },
    ];
    const balances = calculateNetBalances(expenses);
    expect(balances.Alice).toBeCloseTo(13.32, 2);
    expect(balances.Bob).toBeCloseTo(-6.66, 2);
    expect(balances.Charlie).toBeCloseTo(-6.66, 2);
    expect(balances.Alice + balances.Bob + balances.Charlie).toBeCloseTo(0, 5);

    const summary = calculatePerPersonSummary(expenses);
    const aliceRow = summary.find((r) => r.user === "Alice");
    const bobRow = summary.find((r) => r.user === "Bob");
    expect(aliceRow.totalPaid).toBe(20);
    expect(aliceRow.totalShare).toBeCloseTo(6.68, 2);
    expect(aliceRow.netBalance).toBeCloseTo(13.32, 2);
    expect(bobRow.totalShare).toBeCloseTo(6.66, 2);
  });
});
