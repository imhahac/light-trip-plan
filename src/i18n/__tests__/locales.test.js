import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import zhTW from '../locales/zh-TW.json';
import en from '../locales/en.json';
import ja from '../locales/ja.json';

function extractPlaceholders(str) {
    return Array.from(String(str).matchAll(/\{\{(\w+)\}\}/g))
        .map((m) => m[1])
        .sort();
}

function collectSourceFiles(dir, acc = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '__tests__' || entry.name === 'locales') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) collectSourceFiles(full, acc);
        else if (/\.(jsx|js)$/.test(entry.name)) acc.push(full);
    }
    return acc;
}

describe('i18n locale dictionaries (zh-TW / en / ja)', () => {
    const baseKeys = Object.keys(zhTW).sort();

    it('keeps 100% identical key sets across zh-TW, en, and ja', () => {
        expect(Object.keys(en).sort()).toEqual(baseKeys);
        expect(Object.keys(ja).sort()).toEqual(baseKeys);
    });

    it('keeps identical {{placeholder}} variables across all locales', () => {
        for (const key of baseKeys) {
            const expected = extractPlaceholders(zhTW[key]);
            expect(extractPlaceholders(en[key]), `en.${key}`).toEqual(expected);
            expect(extractPlaceholders(ja[key]), `ja.${key}`).toEqual(expected);
        }
    });

    it('defines 12 months and 7 weekdays in every locale', () => {
        for (const [name, dict] of [['zh-TW', zhTW], ['en', en], ['ja', ja]]) {
            expect(dict['vacay.months'].split(',').length, `${name} months`).toBe(12);
            expect(dict['vacay.weekdays'].split(',').length, `${name} weekdays`).toBe(7);
        }
    });

    it('ensures every static t("...") key used in src/ exists in zh-TW.json', () => {
        const srcRoot = path.resolve(process.cwd(), 'src');
        const files = collectSourceFiles(srcRoot);
        const missing = [];
        for (const file of files) {
            const content = fs.readFileSync(file, 'utf8');
            for (const m of content.matchAll(/\bt\(\s*['"]([a-zA-Z0-9_.-]+)['"]/g)) {
                const key = m[1];
                if (!Object.prototype.hasOwnProperty.call(zhTW, key)) {
                    missing.push(`${path.relative(srcRoot, file)}: ${key}`);
                }
            }
        }
        expect(missing).toEqual([]);
    });
});
