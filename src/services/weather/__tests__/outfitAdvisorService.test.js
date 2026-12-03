import { describe, it, expect } from 'vitest';
import { getOutfitAdvice, isPackingItemDuplicate } from '../outfitAdvisorService';

describe('outfitAdvisorService', () => {
    it('recommends heavy winter layers and snow gear for freezing snow weather', () => {
        const advice = getOutfitAdvice({
            tempMin: -2,
            tempMax: 4,
            rainProb: 70,
            wmoCode: 73,
            isHistoricalEstimate: false,
        });
        expect(advice.tier).toBe('freezing');
        expect(advice.isSnowy).toBe(true);
        expect(advice.suggestedPacking.some((i) => i.itemName.includes('發熱衣'))).toBe(true);
        expect(advice.suggestedPacking.some((i) => i.itemName.includes('防滑鞋墊'))).toBe(true);
    });

    it('recommends umbrella for live forecast rainProb >= 40 but avoids false rain warning on historical 20% (R-02)', () => {
        const liveRain = getOutfitAdvice({
            tempMin: 12,
            tempMax: 18,
            rainProb: 60,
            wmoCode: 61,
            isHistoricalEstimate: false,
        });
        expect(liveRain.isRainy).toBe(true);
        expect(liveRain.suggestedPacking.some((i) => i.itemName === '摺疊傘')).toBe(true);

        const historicalClear = getOutfitAdvice({
            tempMin: 3,
            tempMax: 11,
            rainProb: 20,
            wmoCode: 1,
            isHistoricalEstimate: true,
        });
        expect(historicalClear.isHistoricalEstimate).toBe(true);
        expect(historicalClear.isRainy).toBe(false);
        expect(historicalClear.suggestedPacking.some((i) => i.itemName === '摺疊傘')).toBe(false);
    });

    it('recommends sun protection for hot weather and detects duplicate packing items by itemName', () => {
        const hot = getOutfitAdvice({
            tempMin: 25,
            tempMax: 33,
            rainProb: 10,
            wmoCode: 0,
            isHistoricalEstimate: false,
        });
        expect(hot.tier).toBe('hot');
        expect(hot.suggestedPacking.some((i) => i.itemName === '防曬乳')).toBe(true);

        expect(isPackingItemDuplicate([{ itemName: '摺疊傘' }], ' 摺疊傘 ')).toBe(true);
        expect(isPackingItemDuplicate([{ itemName: '防曬乳' }], '摺疊傘')).toBe(false);
    });
});
