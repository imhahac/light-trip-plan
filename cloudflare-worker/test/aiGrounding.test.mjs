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
    todos: [
      { id: "td_1", title: "確認 JR 廣域券 3 日指定席劃位", completed: false, dueDate: "2026-12-06", assignee: "我" },
      { id: "td_2", title: "確認無印良品網路抽籤中籤結果", completed: false, dueDate: "2026-12-08" },
    ],
    packingItems: [
      { id: "pk_1", itemName: "護照", isPacked: true },
      { id: "pk_2", itemName: "行動電源", isPacked: false },
    ],
    activities: [
      { id: "act_1", startDate: "2026-12-26", time: "15:00", title: "SHIBUYA SKY", location: "渋谷" },
    ],
    expenses: [
      { id: "exp_1", baseAmount: 1850 },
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

  it("builds prioritized D1 trip facts including todos, packingItems, activities, expenses, and target day details", () => {
    const { text, hasFacts } = buildServerTripFacts(samplePayload, "確認目前待辦事項");
    expect(hasFacts).toBe(true);
    expect(text).toContain("小明、小美");
    expect(text).toContain("東橫INN 東京日本橋稅務署前");
    expect(text).toContain("行前待辦事項 (共 2 筆)");
    expect(text).toContain("確認 JR 廣域券 3 日指定席劃位");
    expect(text).toContain("待打包: 行動電源");
    expect(text).toContain("SHIBUYA SKY");
    expect(text).toContain("NT$ 1,850");
  });

  it("queries Transitous and labels direct (0-transfer) routes clearly", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        itineraries: [
          {
            duration: 1440,
            transfers: 0,
            legs: [
              { mode: "RAIL", routeShortName: "JR總武線", duration: 1080, from: { name: "秋葉原" }, to: { name: "大久保" } },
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
    expect(out.text).toContain("直達（無需轉乘）");
    expect(out.text).toContain("[秋葉原→大久保] RAIL JR總武線(18m)");
  });

  it("strips summary: prefix, flags implausible walks, and corrects false transfer claims on direct routes", () => {
    const withSummary = "summary: 建議從秋葉原搭乘 JR 中央・總武線各停至東中野。\n請在 JR 大久保站轉乘 JR 中央・總武線。";
    const refined = verifyAndRefineAiReply(withSummary, { distKm: 7.0, transitousDirect: true });
    expect(refined.startsWith("summary:")).toBe(false);
    expect(refined).toContain("實查路線校準：Transitous 顯示此段有直達班次");

    const hallucinatedWalk = "從秋葉原站步行約 15 分鐘即可抵達目的地。";
    expect(verifyAndRefineAiReply(hallucinatedWalk, { distKm: 7.0 })).toContain("距離校準提醒");
  });
});
