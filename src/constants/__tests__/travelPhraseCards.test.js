import { describe, it, expect } from 'vitest';
import {
    PHRASE_LANGUAGES,
    PHRASE_CATEGORIES,
    buildTravelPhraseCards,
    getPhraseTitle,
    formatThaiPoliteText,
    formatThaiRomaji,
    getPhraseDisplayPayload,
    detectPhraseLangFromContext,
} from '../travelPhraseCards.js';

describe('travelPhraseCards (旅遊指指通 4 語 × 6 分類 × 68 句)', () => {
    it('provides 4 languages (ja/ko/th/en) and 6 categories with 10-12 phrases each, complete with 3-locale titles and romaji', () => {
        expect(PHRASE_LANGUAGES.map((l) => l.id)).toEqual(['ja', 'ko', 'th', 'en']);

        const categoryIds = PHRASE_CATEGORIES.map((c) => c.id);
        expect(categoryIds).toEqual(expect.arrayContaining([
            'greeting',
            'dining',
            'hotel',
            'transport',
            'shopping',
            'emergency',
        ]));

        const cards = buildTravelPhraseCards({ adults: 2, children: 0 });
        const ids = new Set();
        const countByCat = {};

        for (const card of cards) {
            expect(ids.has(card.id)).toBe(false);
            ids.add(card.id);
            expect(categoryIds).toContain(card.category);

            // 3 UI locales titles
            expect(getPhraseTitle(card, 'zh-TW').length).toBeGreaterThan(0);
            expect(getPhraseTitle(card, 'en').length).toBeGreaterThan(0);
            expect(getPhraseTitle(card, 'ja').length).toBeGreaterThan(0);

            // 4 target phrase languages
            for (const lang of PHRASE_LANGUAGES) {
                expect(typeof card[lang.id]).toBe('string');
                expect(card[lang.id].trim().length).toBeGreaterThan(0);
            }

            // 3 romaji guides (ja / ko / th)
            expect(card.romaji?.ja?.trim().length).toBeGreaterThan(0);
            expect(card.romaji?.ko?.trim().length).toBeGreaterThan(0);
            expect(card.romaji?.th?.trim().length).toBeGreaterThan(0);

            countByCat[card.category] = (countByCat[card.category] || 0) + 1;
        }

        for (const cat of PHRASE_CATEGORIES) {
            expect(countByCat[cat.id]).toBeGreaterThanOrEqual(10);
            expect(countByCat[cat.id]).toBeLessThanOrEqual(12);
        }
    });

    it('dynamically interpolates adults and children counts across all 4 languages', () => {
        const cards = buildTravelPhraseCards({ adults: 3, children: 2 });
        const diningWait = cards.find((c) => c.id === 'dining_wait');
        const buyTicket = cards.find((c) => c.id === 'trans_buy_ticket');

        expect(getPhraseTitle(diningWait, 'zh-TW')).toContain('大人 3 位、小孩 2 位');
        expect(getPhraseTitle(diningWait, 'en')).toContain('3 adults & 2 children');
        expect(getPhraseTitle(diningWait, 'ja')).toContain('大人 3名・子供 2名');
        expect(diningWait.en).toContain('3 adults and 2 children');
        expect(diningWait.ja).toContain('大人 3名、子供 2名');
        expect(diningWait.ko).toContain('어른 3명, 아이 2명');
        expect(diningWait.th).toContain('ผู้ใหญ่ 3 คน เด็ก 2 คน');

        expect(buyTicket.en).toContain('3 adults and 2 children');
        expect(buyTicket.ja).toContain('大人 3枚、子供 2枚');
    });

    it('formats Thai polite particles and Thai romaji consistently for male and female speakers', () => {
        const sampleTh = 'สวัสดีครับ/ค่ะ ช่วยหน่อยได้ไหมครับ/คะ ขอบคุณนะครับ/คะ';
        const sampleRomaji = 'Sawatdee khrap/kha. Chuai noi dai mai khrap/kha? Khopkhun na khrap/kha.';

        expect(formatThaiPoliteText(sampleTh, 'male')).toBe('สวัสดีครับ ช่วยหน่อยได้ไหมครับ ขอบคุณนะครับ');
        expect(formatThaiPoliteText(sampleTh, 'female')).toBe('สวัสดีค่ะ ช่วยหน่อยได้ไหมคะ ขอบคุณนะคะ');
        expect(formatThaiRomaji(sampleRomaji, 'male')).toBe('Sawatdee khrap. Chuai noi dai mai khrap? Khopkhun na khrap.');
        expect(formatThaiRomaji(sampleRomaji, 'female')).toBe('Sawatdee kha. Chuai noi dai mai kha? Khopkhun na kha.');

        const hello = buildTravelPhraseCards()[0];
        const femalePayload = getPhraseDisplayPayload(hello, { langId: 'th', thaiGender: 'female' });
        expect(femalePayload.text).toContain('ค่ะ');
        expect(femalePayload.text).not.toContain('ครับ/ค่ะ');
        expect(femalePayload.romaji).toContain('kha');
        expect(femalePayload.romaji).not.toContain('khrap/kha');

        const enPayload = getPhraseDisplayPayload(hello, { langId: 'en' });
        expect(enPayload.romaji).toBe('');
    });

    it('detects destination language with 4-layer priority (script -> trip -> address -> fallback)', () => {
        // 東京行程即使點桃園機場地址，仍以旅程目的地判為日語
        expect(detectPhraseLangFromContext({
            trip: { title: '2026 Tokyo 聖誕跨年', syncChannel: 'tokyo-2026' },
            title: '桃園國際機場第一航廈',
            address: '桃園市大園區航站南路15號',
        })).toBe('ja');

        // 明確韓文腳本優先（即使在雙國或無標題行程中）
        expect(detectPhraseLangFromContext({
            trip: { title: 'Asia Trip' },
            address: '서울특별시 중구 명동',
        })).toBe('ko');

        // 曼谷旅程 -> 泰語
        expect(detectPhraseLangFromContext({
            trip: { title: '曼谷清邁五日遊' },
        })).toBe('th');

        // 歐洲／英國旅程 -> 英語
        expect(detectPhraseLangFromContext({
            trip: { title: 'London & Paris 2026' },
        })).toBe('en');

        // 無線索且 UI 為日語時避開母語預設英語
        expect(detectPhraseLangFromContext({ uiLocale: 'ja' })).toBe('en');
    });
});
