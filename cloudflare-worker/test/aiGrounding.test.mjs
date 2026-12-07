// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import {
  buildServerTripFacts,
  resolveServerTransitGrounding,
  verifyAndRefineAiReply,
} from "../lib/aiGrounding.js";

describe("Worker AI Grounding & Anti-Hallucination Engine", () => {
  const samplePayload = {
    trip: { title: "2026 Tokyo 聖誕跨年", startDate: "2026-12-23", endDate: "2026-12-30", members: ["小明", "小美"] },
    hotels: [
      { name: "東橫INN 東京日本橋稅務署前", checkIn: "2026-12-24", checkOut: "2026-12-30", address: "Tokyo Chuo-ku" },
    ],
    places: [
      {
        id: "p_akiba",
        dayIndex: 4,
        orderIndex: 0,
        time: "11:00",
        name: "秋葉原電器街",
        address: "Chiyoda-ku, Tokyo",
        lat: 35.6984,
        lng: 139.7731,
      },
      {
        id: "p_yohan",
        dayIndex: 4,
        orderIndex: 1,
        time: "14:00",
        name: "Yohan Tokyo Christ Church",
        address: "JR 大久保站北口步行約 6 分",
        notes: "由秋葉原搭中央・總武線各停直達大久保站",
        lat: 35.7025,
        lng: 139.6962,
      },
    ],
  };

  it("builds prioritized D1 trip facts including target day details and member tags", () => {
    const { text, hasFacts } = buildServerTripFacts(samplePayload, "12/27 怎麼去 Yohan Tokyo Church？");
    expect(hasFacts).toBe(true);
    expect(text).toContain("小明、小美");
    expect(text).toContain("東橫INN 東京日本橋稅務署前");
    expect(text).toContain("Day 5 (2026-12-27)");
    expect(text).toContain("JR 大久保站北口步行約 6 分");
  });

  it("queries Transitous and computes distance for matched origin/destination places", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        itineraries: [
          {
            duration: 1440,
            transfers: 0,
            legs: [
              { mode: "RAIL", routeShortName: "JR總武線", duration: 1080 },
              { mode: "WALK", routeShortName: "", duration: 360 },
            ],
          },
        ],
      }),
    });

    const out = await resolveServerTransitGrounding(
      samplePayload,
      "12/27 從秋葉原到 Yohan Tokyo Church 交通規劃",
      { fetchImpl: fetchMock }
    );

    expect(out.transitousVerified).toBe(true);
    expect(out.distKm).toBeGreaterThan(5);
    expect(out.text).toContain("[Worker 實查交通] 秋葉原電器街 → Yohan Tokyo Christ Church");
    expect(out.text).toContain("Transitous 實查方案 1：約 24 分鐘（轉乘 0 次）：RAIL JR總武線(18m) → WALK(6m)");
  });

  it("flags implausible short-walk claims when distance >= 2km without flagging station-exit walks", () => {
    const hallucinated = "從秋葉原站步行約 15 分鐘即可抵達目的地。";
    const flagged = verifyAndRefineAiReply(hallucinated, { distKm: 7.0 });
    expect(flagged).toContain("距離校準提醒");
    expect(flagged).toContain("7.0 km");

    const validExitWalk = "搭乘 JR 中央・總武線至大久保站北口步行約 6 分鐘抵達。";
    const clean = verifyAndRefineAiReply(validExitWalk, { distKm: 7.0 });
    expect(clean).not.toContain("距離校準提醒");
  });
});
