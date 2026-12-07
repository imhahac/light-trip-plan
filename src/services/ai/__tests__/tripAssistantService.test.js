import { describe, it, expect } from 'vitest';
import { cleanAiReplyText } from '../tripAssistantService';

describe('tripAssistantService - cleanAiReplyText', () => {
    it('strips leftover truncated {"reply": "... wrapper and unescapes newlines', () => {
        const raw = '{"reply": "建議路線如下：\\n1. 搭 JR 總武線直達大久保站\\n2. 步行 6 分鐘';
        const res = cleanAiReplyText(raw);
        expect(res).toBe('建議路線如下：\n1. 搭 JR 總武線直達大久保站\n2. 步行 6 分鐘');
    });

    it('truncates repetitive numbered loops beyond 8 items', () => {
        const items = Array.from({ length: 15 }, (_, i) => `${i + 1}. 路線方案 ${i + 1}：秋葉原 -> 中野 -> 東京`);
        const res = cleanAiReplyText(items.join('\n'));
        expect(res).toContain('8. 路線方案 8');
        expect(res).not.toContain('9. 路線方案 9');
        expect(res).toContain('已自動精簡');
    });
});
