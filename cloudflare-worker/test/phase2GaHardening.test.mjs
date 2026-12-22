import { describe, it, expect, vi } from "vitest";
import worker from "../worker.js";
import { TripRoomDO } from "../lib/notifyAndDurable.js";
import { parseKmz } from "../../src/services/import/geoImportService.js";

const MASTER = "ga-phase2-master-secret";

describe("Phase 2 GA Hardening & Anti-DoS Regression Guards", () => {
  it("P1-14: POST /mcp enforces rate limit and 512KB payload cap BEFORE parsing JSON", async () => {
    const blockedLimiter = { limit: async () => ({ success: false }) };
    const envBlocked = {
      API_SECRET_TOKEN: MASTER,
      SHARED_TRIPS: { get: async () => null },
      API_RATE_LIMITER: blockedLimiter,
    };
    const r429 = await worker.fetch(
      new Request("https://worker.test/mcp", {
        method: "POST",
        headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
        body: "{not-even-valid-json",
      }),
      envBlocked
    );
    expect(r429.status).toBe(429);

    const envOk = {
      API_SECRET_TOKEN: MASTER,
      SHARED_TRIPS: { get: async () => null },
    };
    const hugeBody = "x".repeat(520 * 1024);
    const r413 = await worker.fetch(
      new Request("https://worker.test/mcp", {
        method: "POST",
        headers: { Authorization: `Bearer ${MASTER}`, "Content-Type": "application/json" },
        body: hugeBody,
      }),
      envOk
    );
    expect(r413.status).toBe(413);
  });

  it("P1-4 & P1-14: TripRoomDO /kick-viewers disconnects only viewers and blocks viewer focus amplification", async () => {
    const viewerWs = {
      closed: false,
      sent: [],
      meta: { channel: "tokyo", label: "Anon", keyId: "viewer:0", role: "viewer", includeCosts: false },
      deserializeAttachment() { return this.meta; },
      serializeAttachment(m) { this.meta = m; },
      send(msg) { this.sent.push(msg); },
      close() { this.closed = true; },
    };
    const editorWs = {
      closed: false,
      sent: [],
      meta: { channel: "tokyo", label: "Owner", keyId: "u_1", role: "editor", includeCosts: true },
      deserializeAttachment() { return this.meta; },
      serializeAttachment(m) { this.meta = m; },
      send(msg) { this.sent.push(msg); },
      close() { this.closed = true; },
    };
    const fakeCtx = { getWebSockets: () => [viewerWs, editorWs] };
    const room = new TripRoomDO(fakeCtx, {});

    // Viewer sending focus spam must NOT broadcast presence to editor
    room.webSocketMessage(viewerWs, JSON.stringify({ type: "focus", activeDay: 2 }));
    expect(editorWs.sent).toHaveLength(0);

    // Oversized (>4KB) message must be ignored safely
    room.webSocketMessage(editorWs, "a".repeat(5000));
    expect(editorWs.sent).toHaveLength(0);

    // /kick-viewers closes viewerWs but preserves editorWs
    const res = await room.fetch(new Request("https://trip-room.internal/kick-viewers", { method: "POST" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.kicked).toBe(1);
    expect(viewerWs.closed).toBe(true);
    expect(editorWs.closed).toBe(false);
  });

  it("P1-16: parseKmz rejects oversized files (>10MB) to prevent Zip-Bomb DoS", async () => {
    const fakeHugeFile = { size: 12 * 1024 * 1024, name: "bomb.kmz" };
    await expect(parseKmz(fakeHugeFile)).rejects.toThrow(/10MB/);
  });

  it("P1-11: flushOfflineOutbox isolates poison-pill 400 items and flushes subsequent valid items", async () => {
    vi.resetModules();
    const deletedIds = [];
    const pendingItems = [
      { id: "bad_1", channel: "tokyo", mode: "merge", payload: { bad: true }, baseRevision: 0, idempotencyKey: "k1", createdAt: 1 },
      { id: "good_2", channel: "tokyo", mode: "merge", payload: { places: [] }, baseRevision: 0, idempotencyKey: "k2", createdAt: 2 },
    ];
    vi.doMock("../../src/services/db", () => ({
      syncOutboxRepo: {
        getPending: vi.fn().mockResolvedValue(pendingItems),
        delete: vi.fn(async (id) => { deletedIds.push(id); }),
      },
    }));
    vi.doMock("../../src/services/sync/offlineModeService", () => ({
      isEffectivelyOffline: () => false,
    }));
    vi.doMock("../../src/services/api/ingestApiService", () => ({
      pullFromIngestApi: vi.fn(),
      setLastSyncedRevision: vi.fn(),
      getStoredApiSyncConfig: () => ({ endpointUrl: "https://w.example", apiToken: "tok" }),
    }));

    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (_url, init) => {
      const key = init?.headers?.["X-Idempotency-Key"];
      if (key === "k1") {
        return new Response(JSON.stringify({ error: "Invalid schema" }), { status: 400 });
      }
      return new Response(JSON.stringify({ ok: true, revision: 5 }), { status: 200 });
    });

    try {
      const { flushOfflineOutbox } = await import("../../src/services/sync/offlineOutboxService.js");
      const res = await flushOfflineOutbox({ endpointUrl: "https://w.example", apiToken: "tok" });
      expect(res.flushed).toBe(1);
      expect(res.failed).toHaveLength(1);
      expect(res.failed[0].dropped).toBe(true);
      expect(deletedIds).toEqual(["bad_1", "good_2"]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
