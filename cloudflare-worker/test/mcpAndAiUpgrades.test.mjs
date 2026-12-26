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

describe("MCP 19 Tools Upgrade + Multi-Image Vision AI Extract + Recap SSOT Places", () => {
  it("MCP exposes 19 tools, preserves place ticket/google links, taxFree expenses, journals, and feeds Recap SSOT places", async () => {
    const db = createSqliteD1Mock();
    const env = { API_SECRET_TOKEN: "master-tok", TRIPS_DB: db };

    const mcp = async (method, params = {}) => {
      const res = await worker.fetch(
        new Request("https://worker.test/mcp", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer master-tok",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        }),
        env,
        { waitUntil: () => {} }
      );
      return res.json();
    };

    // 1. tools/list has 19 tools including list_journals & add_journal
    const listRes = await mcp("tools/list");
    const toolNames = (listRes.result?.tools || []).map((t) => t.name);
    expect(toolNames.length).toBe(21);
    expect(toolNames).toContain("list_journals");
    expect(toolNames).toContain("add_journal");
    expect(toolNames).toContain("batch_upsert_places");
    expect(toolNames).toContain("get_trip_health");

    // 2. Seed trip metadata via ingest
    await worker.fetch(
      new Request("https://worker.test/api/v1/ingest?channel=mcp-upgrade&mode=replace", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer master-tok" },
        body: JSON.stringify({
          trip: { title: "2026 東京測試", startDate: "2026-12-23", endDate: "2026-12-25" },
        }),
      }),
      env,
      { waitUntil: () => {} }
    );

    // 3. MCP add_place with linkedReservationIds, linkedMediaIds, googlePlaceId
    const addPlaceRes = await mcp("tools/call", {
      name: "add_place",
      arguments: {
        channel: "mcp-upgrade",
        date: "2026-12-23",
        name: "東京晴空塔",
        time: "18:00",
        lat: 35.7101,
        lng: 139.8107,
        linkedReservationIds: ["res_sky_1"],
        linkedMediaIds: ["med_qr_1"],
        googlePlaceId: "ChIJ35ov0dCOGGARKvdDH7NPHX0",
        googleMapsUri: "https://maps.google.com/?cid=12345",
      },
    });
    expect(addPlaceRes.error).toBeUndefined();

    const dayPlanRes = await mcp("tools/call", {
      name: "get_day_plan",
      arguments: { channel: "mcp-upgrade", date: "2026-12-23" },
    });
    const dayPlanBody = JSON.parse(dayPlanRes.result.content[0].text);
    const skytree = dayPlanBody.places.find((p) => p.name === "東京晴空塔");
    expect(skytree.linkedReservationIds).toEqual(["res_sky_1"]);
    expect(skytree.linkedMediaIds).toEqual(["med_qr_1"]);
    expect(skytree.googlePlaceId).toBe("ChIJ35ov0dCOGGARKvdDH7NPHX0");

    // 4. MCP add_expense with Japan Tax-Free metadata (must populate rateToTripBase, baseAmount & balanced shares)
    const expRes = await mcp("tools/call", {
      name: "add_expense",
      arguments: {
        channel: "mcp-upgrade",
        title: "藥妝採買",
        amount: 6600,
        currency: "JPY",
        category: "shopping",
        paidBy: "我",
        participants: ["我", "旅伴A", "旅伴B"],
        isTaxFree: true,
        taxFreeStore: "唐吉訶德 新宿店",
      },
    });
    expect(expRes.error).toBeUndefined();

    const ingestGet = await worker.fetch(
      new Request("https://worker.test/api/v1/ingest?channel=mcp-upgrade", {
        headers: { Authorization: "Bearer master-tok" },
      }),
      env,
      { waitUntil: () => {} }
    );
    const ingestJson = await ingestGet.json();
    const mcpExp = (ingestJson.data?.expenses || []).find((e) => e.title === "藥妝採買");
    expect(mcpExp).toBeTruthy();
    expect(mcpExp.rateToTripBase).toBeCloseTo(0.21, 4);
    expect(mcpExp.baseCurrency).toBe("TWD");
    expect(mcpExp.baseAmount).toBe(1386);
    expect(mcpExp.shares).toEqual({ "我": 462, "旅伴A": 462, "旅伴B": 462 });

    // 5. MCP add_journal & list_journals
    const jAddRes = await mcp("tools/call", {
      name: "add_journal",
      arguments: {
        channel: "mcp-upgrade",
        date: "2026-12-23",
        title: "晴空塔夜景太震撼",
        mood: "amazing",
        bodyMarkdown: "從 450 公尺俯瞰整個東京灣！",
      },
    });
    expect(jAddRes.error).toBeUndefined();

    const jListRes = await mcp("tools/call", {
      name: "list_journals",
      arguments: { channel: "mcp-upgrade" },
    });
    const jList = JSON.parse(jListRes.result.content[0].text);
    expect(jList.count).toBe(1);
    expect(jList.journalEntries[0].title).toBe("晴空塔夜景太震撼");

    // 6. Verify Recap route reads SSOT payload.places (written via MCP) even without payload.days
    const recapCreate = await worker.fetch(
      new Request("https://worker.test/api/v1/trips/mcp-upgrade/recap", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer master-tok" },
        body: JSON.stringify({
          title: "東京回顧",
          allowedJournalIds: [jList.journalEntries[0].id],
          allowedMediaIds: [],
        }),
      }),
      env,
      { waitUntil: () => {} }
    );
    const { token } = await recapCreate.json();
    const recapGet = await worker.fetch(
      new Request(`https://worker.test/api/v1/recap/${token}`, { method: "GET" }),
      env,
      { waitUntil: () => {} }
    );
    const recapData = await recapGet.json();
    expect(recapData.recap.places).toHaveLength(1);
    expect(recapData.recap.places[0].name).toBe("東京晴空塔");
    expect(recapData.recap.stats.daysCount).toBe(3);
    expect(recapData.recap.journals).toHaveLength(1);
  });

  it("POST /api/v1/ai/extract-places validates screenshot limits/MIME and extracts places with multi-image + fallback", async () => {
    const db = createSqliteD1Mock();
    let callCount = 0;
    const env = {
      API_SECRET_TOKEN: "master-tok",
      TRIPS_DB: db,
      AI: {
        async run(model, payload) {
          callCount += 1;
          const imgParts = (payload?.messages?.[1]?.content || []).filter((c) => c.type === "image_url");
          // Simulate multi-image failing on first try, then succeeding per-image fallback!
          if (imgParts.length > 1) {
            throw new Error("multi-image overloaded");
          }
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    places: [
                      {
                        name: callCount % 2 === 0 ? "敘敘苑 晴空塔店" : "阿夫利 柚子鹽拉麵",
                        city: "東京",
                        category: "restaurant",
                        suggestedDurationMin: 60,
                        note: "截圖辨識",
                      },
                    ],
                  }),
                },
              },
            ],
          };
        },
      },
    };

    const postExtract = (body) =>
      worker.fetch(
        new Request("https://worker.test/api/v1/ai/extract-places", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer master-tok" },
          body: JSON.stringify(body),
        }),
        env,
        { waitUntil: () => {} }
      );

    const tinyWebp = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";

    // 1. Rejects > 3 images
    const tooMany = await postExtract({ images: [tinyWebp, tinyWebp, tinyWebp, tinyWebp] });
    expect(tooMany.status).toBe(400);

    // 2. Rejects non-image MIME
    const badMime = await postExtract({ images: ["data:application/pdf;base64,JVBERi0xLjQ="] });
    expect(badMime.status).toBe(400);

    // 3. Succeeds with 2 valid screenshots via per-image fallback merge
    const okRes = await postExtract({ images: [tinyWebp, tinyWebp] });
    expect(okRes.status).toBe(200);
    const okBody = await okRes.json();
    expect(okBody.places.length).toBeGreaterThanOrEqual(1);
  });
});
