import { describe, it, expect } from 'vitest';
import {
    PHRASE_LANGUAGES,
    PHRASE_CATEGORIES,
    buildTravelPhraseCards,
} from '../travelPhraseCards.js';

describe('travelPhraseCards (日韓泰指指通語料庫)', () => {
    it('provides greeting, dining, hotel, transport, shopping, and emergency categories with 10-12 phrases each', () => {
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
            expect(card.zhTitle.trim().length).toBeGreaterThan(0);
            for (const lang of PHRASE_LANGUAGES) {
                expect(typeof card[lang.id]).toBe('string');
                expect(card[lang.id].trim().length).toBeGreaterThan(0);
            }
            countByCat[card.category] = (countByCat[card.category] || 0) + 1;
        }

        for (const cat of PHRASE_CATEGORIES) {
            expect(countByCat[cat.id]).toBeGreaterThanOrEqual(10);
            expect(countByCat[cat.id]).toBeLessThanOrEqual(12);
        }
    });

    it('dynamically interpolates adults and children counts into dining and transport phrases', () => {
        const cards = buildTravelPhraseCards({ adults: 3, children: 2 });
        const diningWait = cards.find((c) => c.id === 'dining_wait');
        const buyTicket = cards.find((c) => c.id === 'trans_buy_ticket');

        expect(diningWait.zhTitle).toContain('大人 3 位、小孩 2 位');
        expect(diningWait.ja).toContain('大人 3名、子供 2名');
        expect(diningWait.ko).toContain('어른 3명, 아이 2명');
        expect(diningWait.th).toContain('ผู้ใหญ่ 3 คน เด็ก 2 คน');

        expect(buyTicket.zhTitle).toContain('大人 3 位、小孩 2 位');
        expect(buyTicket.ja).toContain('大人 3枚、子供 2枚');
        expect(buyTicket.ko).toContain('어른 3장, 어린이 2장');
        expect(buyTicket.th).toContain('ผู้ใหญ่ 3 ใบ เด็ก 2 ใบ');
    });
});
