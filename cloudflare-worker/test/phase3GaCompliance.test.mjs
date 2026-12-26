import { describe, it, expect } from "vitest";
import worker from "../worker.js";
import { signUserJwt } from "../lib/auth.js";
import { reportClientError } from "../../src/services/telemetry/errorReporter.js";
import { appendSystemLinkedExpenses } from "../../src/services/costs/unifiedExpenseAggregator.js";

const MASTER = "ga-phase3-master-secret";
const JWT_SECRET = "ga-phase3-jwt-secret-isolated";

describe("Phase 3 GA Compliance, SRE Telemetry & Financial Aggregator", () => {
  it("GDPR DELETE /api/v1/auth/account requires matching confirmEmail and erases user tables + clears cookie", async () => {
    const executedSqls = [];
    const mockDb = {
      prepare: (sql) => ({
        bind: (...args) => ({
          first: async () => (sql.includes("FROM users WHERE id") ? { role: "user", token_version: 1 } : null),
          all: async () => ({ results: [] }),
          run: async () => {
            executedSqls.push({ sql, args });
            return { meta: { changes: 1 } };
          },
        }),
      }),
    };
    const env = {
      TRIPS_DB: mockDb,
      API_SECRET_TOKEN: MASTER,
      JWT_SECRET,
    };
    const userJwt = await signUserJwt(
      env,
      { sub: "user_gdpr_1", email: "alice@example.com", name: "Alice", role: "user" }
    );

    // Mismatched confirmEmail -> 400
    const badRes = await worker.fetch(
      new Request("https://worker.test/api/v1/auth/account", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${userJwt}`, "Content-Type": "application/json" },
        body: JSON.stringify({ confirmEmail: "wrong@example.com" }),
      }),
      env
    );
    expect(badRes.status).toBe(400);

    // Matching confirmEmail -> 200 + Set-Cookie clear + 5 cleanup queries
    const okRes = await worker.fetch(
      new Request("https://worker.test/api/v1/auth/account", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${userJwt}`, "Content-Type": "application/json" },
        body: JSON.stringify({ confirmEmail: "ALICE@example.com" }),
      }),
      env
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("Set-Cookie")).toContain("Max-Age=0");
    expect(executedSqls.some((q) => q.sql.includes("DELETE FROM users"))).toBe(true);
    expect(executedSqls.some((q) => q.sql.includes("DELETE FROM user_global_items"))).toBe(true);
    expect(executedSqls.some((q) => q.sql.includes("DELETE FROM trip_members"))).toBe(true);
  });

  it("SRE POST /api/v1/telemetry/client-error accepts <=4KB payload (202) and rejects oversized payload (413)", async () => {
    const env = { API_SECRET_TOKEN: MASTER };
    const okRes = await worker.fetch(
      new Request("https://worker.test/api/v1/telemetry/client-error", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: "ErrorBoundary", message: "Test boom", path: "/" }),
      }),
      env
    );
    expect(okRes.status).toBe(202);

    const bigRes = await worker.fetch(
      new Request("https://worker.test/api/v1/telemetry/client-error", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "x".repeat(5000),
      }),
      env
    );
    expect(bigRes.status).toBe(413);
  });

  it("Worker top-level error boundary catches malformed URIError (400) with CORS headers", async () => {
    const env = { API_SECRET_TOKEN: MASTER, TRIPS_DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) } };
    const res = await worker.fetch(
      new Request("https://worker.test/api/v1/trips/%E0%A4%A/ops", {
        method: "GET",
        headers: { Authorization: `Bearer ${MASTER}` },
      }),
      env
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.requestId).toBeTruthy();
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("reportClientError strips Bearer tokens and Email PII before buffering", () => {
    const entry = reportClientError(
      new Error("Failed with Bearer secret_abc_123 for alice@example.com"),
      { source: "unit" }
    );
    expect(entry.message).not.toContain("secret_abc_123");
    expect(entry.message).not.toContain("alice@example.com");
    expect(entry.message).toContain("Bearer [REDACTED]");
    expect(entry.message).toContain("[EMAIL]");
  });

  it("appendSystemLinkedExpenses converts foreign-currency JPY reservations to TWD instead of 1:1", () => {
    const list = appendSystemLinkedExpenses({
      baseList: [],
      reservations: [
        { id: "r1", tripId: "t1", title: "Toyoko Inn", type: "accommodation", cost: 50000, currency: "JPY" },
      ],
      activeTripId: "t1",
      scope: "trip",
    });
    expect(list).toHaveLength(1);
    expect(list[0].currency).toBe("JPY");
    expect(list[0].amount).toBe(50000);
    // 50,000 JPY * 0.21 = 10,500 TWD (not 50,000 TWD!)
    expect(list[0].baseAmount).toBe(10500);
    expect(list[0].rateToTripBase).toBeCloseTo(0.21, 2);
  });
});
