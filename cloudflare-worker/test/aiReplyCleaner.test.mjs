// @vitest-environment node
import { describe, it, expect } from "vitest";
import { extractPartialReplyFromText, cleanAiChatReply } from "../lib/sharedUtils.js";

describe("Worker AI Reply Cleaner & Truncated JSON Rescue", () => {
  it("rescues reply text from truncated JSON missing closing brace", () => {
    const truncated =
      '{"reply": "有多種路線可前往 Yohan Tokyo Church：\\n1. 秋葉原站 → JR 中央總武線 → 大久保站\\n2. 新宿站 → 山手線 → 新大久保站';
    expect(extractPartialReplyFromText(truncated)).toBe(
      "有多種路線可前往 Yohan Tokyo Church：\n1. 秋葉原站 → JR 中央總武線 → 大久保站\n2. 新宿站 → 山手線 → 新大久保站"
    );
  });

  it("strips raw JSON wrapper and truncates endless repetition loops", () => {
    const lines = [
      "有以下推薦路線：",
      ...Array.from({ length: 30 }, (_, i) => `${i + 1}. 秋葉原站 -> 中野站 -> Yohan Tokyo Church`),
    ];
    const truncatedRaw = `{"reply": "${lines.join("\\n")}`;
    const cleaned = cleanAiChatReply(truncatedRaw, null);
    expect(cleaned.startsWith("{")).toBe(false);
    expect(cleaned).toContain("1. 秋葉原站 -> 中野站 -> Yohan Tokyo Church");
    expect(cleaned).not.toContain("25.");
    expect(cleaned).toContain("已自動精簡");
  });

  it("preserves clean parsed reply without adding truncation notice", () => {
    const parsed = { reply: "1. 搭乘 **JR 中央總武線** 約 18 分鐘\n2. 步行約 6 分鐘抵達" };
    const cleaned = cleanAiChatReply("", parsed);
    expect(cleaned).toBe("1. 搭乘 **JR 中央總武線** 約 18 分鐘\n2. 步行約 6 分鐘抵達");
  });
});
