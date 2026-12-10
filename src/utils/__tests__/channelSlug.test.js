import { describe, it, expect } from 'vitest';
import {
    sanitizeChannelSlug,
    isValidSyncChannel,
    suggestSyncChannel,
    deriveOwnerSlug,
    composeOwnerChannel,
    stripOwnerPrefix,
} from '../channelSlug';

describe('channelSlug utilities', () => {
    it('extracts English destination and year from mixed titles', () => {
        expect(suggestSyncChannel({ title: '2026 Tokyo 聖誕跨年', startDate: '2026-12-23' })).toBe('tokyo-2026');
        expect(suggestSyncChannel({ title: 'Kyoto Osaka Autumn', startDate: '2027-11-01' })).toBe('kyoto-osaka-2027');
    });

    it('maps Chinese city names to English slugs', () => {
        expect(suggestSyncChannel({ title: '2027 大阪賞櫻', startDate: '2027-04-01' })).toBe('osaka-2027');
        expect(suggestSyncChannel({ title: '北海道冬季滑雪', startDate: '2027-02-10' })).toBe('hokkaido-2027');
        expect(suggestSyncChannel({ title: '首爾美食週末', startDate: '2026-10-10' })).toBe('seoul-2026');
    });

    it('falls back to safe trip-YYYY-xxxx slug when no known city or Latin word exists', () => {
        expect(suggestSyncChannel({ title: '秘境溫泉小旅行', startDate: '2027-05-01', fallbackSeed: 'ab12' }))
            .toBe('trip-2027-ab12');
    });

    it('deduplicates against existingChannels by appending -2, -3', () => {
        expect(
            suggestSyncChannel({
                title: '2027 大阪賞櫻',
                startDate: '2027-04-01',
                existingChannels: ['osaka-2027', 'osaka-2027-2'],
            })
        ).toBe('osaka-2027-3');
    });

    it('sanitizes invalid characters and blocks _-prefixed system channels', () => {
        expect(sanitizeChannelSlug('  __Tokyo 2026!!  ')).toBe('tokyo-2026');
        expect(sanitizeChannelSlug('___')).toBe('');
        expect(isValidSyncChannel('tokyo-2026')).toBe(true);
        expect(isValidSyncChannel('_global')).toBe(false);
        expect(isValidSyncChannel('bad channel!')).toBe(false);
    });

    it('derives owner slug from email prefix or ASCII displayName with 20-char cap and CJK fallback', () => {
        expect(deriveOwnerSlug({ email: 'imhahac@gmail.com', displayName: 'Haha C' })).toBe('imhahac');
        expect(deriveOwnerSlug({ email: 'Haha.Chou+2026@gmail.com' })).toBe('haha-chou-2026');
        expect(deriveOwnerSlug({ email: 'very.long.username.exceeding.twenty@example.com' })).toBe('very-long-username-e');
        expect(deriveOwnerSlug({ displayName: 'Alex Lin' })).toBe('alex-lin');
        expect(deriveOwnerSlug({ displayName: '陳小明' })).toBe('');
        expect(deriveOwnerSlug(null)).toBe('');
    });

    it('composes owner-namespaced channels without duplicate prefix and caps at 64 chars', () => {
        expect(composeOwnerChannel('imhahac', 'osaka-2027')).toBe('imhahac-osaka-2027');
        expect(composeOwnerChannel('imhahac', 'imhahac-osaka-2027')).toBe('imhahac-osaka-2027');
        expect(composeOwnerChannel('', 'osaka-2027')).toBe('osaka-2027');
        const longComposed = composeOwnerChannel('imhahac', 'a'.repeat(80));
        expect(longComposed.length).toBeLessThanOrEqual(64);
        expect(isValidSyncChannel(longComposed)).toBe(true);
        expect(stripOwnerPrefix('imhahac-osaka-2027', 'imhahac')).toBe('osaka-2027');
        expect(stripOwnerPrefix('tokyo-2026', 'imhahac')).toBe('tokyo-2026');
    });

    it('prefixes suggested channel with ownerSlug and deduplicates per owner namespace', () => {
        expect(
            suggestSyncChannel({
                title: '2027 大阪賞櫻',
                startDate: '2027-04-01',
                ownerSlug: 'imhahac',
                existingChannels: ['imhahac-osaka-2027'],
            })
        ).toBe('imhahac-osaka-2027-2');
    });
});
