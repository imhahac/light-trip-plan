// @vitest-environment node
import { describe, it, expect } from "vitest";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import worker from "../worker.js";

function createSqliteD1Mock() {
  const db = new DatabaseSync(":memory:");
  const migrationsDir = path.resolve(process.cwd(), "cloudflare-worker/migrations");
  const sqlFiles = fs.readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
  for (const file of sqlFiles) {
    db.exec(fs.readFileSync(path.join(migrationsDir, file), "utf8"));
  }
  return {
    prepare(sql) {
      let bindings = [];
      const stmt = {
        bind(...args) {
          bindings = args;
          return stmt;
        },
        async first() {
          const row = db.prepare(sql).get(...bindings);
          return row === undefined ? null : row;
        },
        async all() {
          const rows = db.prepare(sql).all(...bindings);
          return { results: rows, success: true };
        },
        async run() {
          const info = db.prepare(sql).run(...bindings);
          return { success: true, meta: { changes: Number(info.changes || 0) } };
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
}

describe("Phase C ⭐4 Recap Whitelist Routes (IDOR / PDF / PII / 410 Revocation)", () => {
  it("enforces channel image whitelist (blocks cross-channel IDOR & PDFs), strips PII, and revokes with 410", async () => {
    const db = createSqliteD1Mock();
    const env = {
      API_SECRET_TOKEN: "master-secret-token",
      TRIPS_DB: db,
    };

    const req = (pathname, opts = {}) =>
      worker.fetch(
        new Request(`https://worker.test${pathname}`, {
          ...opts,
          headers: {
            "Content-Type": "application/json",
            ...(opts.headers || {}),
          },
        }),
        env,
        { waitUntil: () => {} }
      );

    // 1. Seed trip data with sensitive PII (tickets PNR, expenses, memberProfiles) + journal
    const ingestRes = await req("/api/v1/ingest?channel=tokyo-recap&mode=replace", {
      method: "POST",
      headers: { Authorization: "Bearer master-secret-token" },
      body: JSON.stringify({
        trip: {
          title: "2026 東京跨年",
          startDate: "2026-12-23",
          endDate: "2026-12-25",
          memberProfiles: [{ name: "Alice", email: "alice-secret@example.com" }],
        },
        days: [{ dayIndex: 0, date: "2026-12-23", places: [{ id: "p1", name: "淺草寺", lat: 35.71, lng: 139.79 }] }],
        tickets: [{ id: "tk1", departRegion: "TPE (桃園)", returnRegion: "NRT (成田)", bookingRef: "SECRET_PNR_999" }],
        expenses: [{ id: "exp1", title: "Private Hotel", amount: 50000 }],
        journalEntries: [
          { id: "j_pub", date: "2026-12-23", title: "公開遊記", bodyMarkdown: "好美！", photos: [{ r2Id: "img_ok" }] },
          { id: "j_priv", date: "2026-12-24", title: "私密日記", bodyMarkdown: "不可公開" },
        ],
      }),
    });
    expect(ingestRes.status).toBe(200);

    // 2. Seed R2 media_files: 1 valid image in tokyo-recap, 1 PDF passport in tokyo-recap, 1 image in ANOTHER channel
    const now = new Date().toISOString();
    await db.prepare(
      "INSERT INTO media_files (id, channel, r2_key, content_type, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).bind("img_ok", "tokyo-recap", "tokyo-recap/img_ok.jpg", "image/jpeg", 1024, now).run();
    await db.prepare(
      "INSERT INTO media_files (id, channel, r2_key, content_type, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).bind("pdf_passport", "tokyo-recap", "tokyo-recap/passport.pdf", "application/pdf", 2048, now).run();
    await db.prepare(
      "INSERT INTO media_files (id, channel, r2_key, content_type, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).bind("other_ch_img", "victim-channel", "victim-channel/secret.jpg", "image/jpeg", 1024, now).run();

    // 3. Create recap attempting to include img_ok + pdf_passport + other_ch_img (IDOR attempt)
    const createRes = await req("/api/v1/trips/tokyo-recap/recap", {
      method: "POST",
      headers: { Authorization: "Bearer master-secret-token" },
      body: JSON.stringify({
        title: "東京回憶牆",
        allowedJournalIds: ["j_pub"],
        allowedMediaIds: ["img_ok", "pdf_passport", "other_ch_img"],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    expect(created.verifiedMediaIds).toEqual(["img_ok"]);
    expect(created.rejectedMediaCount).toBe(2);

    // 4. Public GET /api/v1/recap/:token (no auth) returns ONLY whitelisted journal & image, strips PII
    const pubRes = await req(`/api/v1/recap/${created.token}`, { method: "GET" });
    expect(pubRes.status).toBe(200);
    const pubText = await pubRes.text();
    expect(pubText).not.toContain("SECRET_PNR_999");
    expect(pubText).not.toContain("alice-secret@example.com");
    expect(pubText).not.toContain("Private Hotel");
    expect(pubText).not.toContain("不可公開");
    expect(pubText).not.toContain("pdf_passport");
    expect(pubText).not.toContain("other_ch_img");

    const pubBody = JSON.parse(pubText);
    expect(pubBody.recap.journals).toHaveLength(1);
    expect(pubBody.recap.journals[0].id).toBe("j_pub");
    expect(pubBody.recap.galleryPhotos).toHaveLength(1);
    expect(pubBody.recap.galleryPhotos[0].url).toContain("sig=");
    expect(pubBody.recap.flightRoutes).toEqual([{ from: "TPE", to: "NRT" }]);

    // 5. Revoke link -> subsequent GET returns 410 Gone
    const revRes = await req(`/api/v1/trips/tokyo-recap/recap/${created.token}`, {
      method: "DELETE",
      headers: { Authorization: "Bearer master-secret-token" },
    });
    expect(revRes.status).toBe(200);

    const afterRevRes = await req(`/api/v1/recap/${created.token}`, { method: "GET" });
    expect(afterRevRes.status).toBe(410);
  });

  it("Wave 4B: extracts parenthesized IATA without NEW/SAN false positives, reads reservations flights, lists links, and revokes previous on replacePrevious", async () => {
    const db = createSqliteD1Mock();
    const env = { API_SECRET_TOKEN: "master-secret-token", TRIPS_DB: db };
    const req = (pathname, opts = {}) =>
      worker.fetch(
        new Request(`https://worker.test${pathname}`, {
          ...opts,
          headers: { "Content-Type": "application/json", Authorization: "Bearer master-secret-token", ...(opts.headers || {}) },
        }),
        env,
        { waitUntil: () => {} }
      );

    await req("/api/v1/ingest?channel=ny-recap&mode=replace", {
      method: "POST",
      body: JSON.stringify({
        trip: { title: "NY Trip", startDate: "2026-12-23", endDate: "2026-12-25" },
        tickets: [{ id: "t1", departRegion: "New York (JFK)", returnRegion: "Los Angeles (LAX)" }],
        reservations: [{ id: "r1", type: "flight", flightDetails: { from: "San Francisco (SFO)", to: "Tokyo (HND)" } }],
      }),
    });

    const c1 = await (await req("/api/v1/trips/ny-recap/recap", {
      method: "POST",
      body: JSON.stringify({ title: "NY v1", showFlightMap: true }),
    })).json();
    const pub1 = await (await req(`/api/v1/recap/${c1.token}`, { method: "GET" })).json();
    expect(pub1.recap.flightRoutes).toEqual([
      { from: "JFK", to: "LAX" },
      { from: "SFO", to: "HND" },
    ]);

    const c2 = await (await req("/api/v1/trips/ny-recap/recap", {
      method: "POST",
      body: JSON.stringify({ title: "NY v2", replacePrevious: true }),
    })).json();
    expect((await req(`/api/v1/recap/${c1.token}`, { method: "GET" })).status).toBe(410);
    expect((await req(`/api/v1/recap/${c2.token}`, { method: "GET" })).status).toBe(200);

    const listBody = await (await req("/api/v1/trips/ny-recap/recap", { method: "GET" })).json();
    expect(listBody.links.length).toBe(2);
  });
});
