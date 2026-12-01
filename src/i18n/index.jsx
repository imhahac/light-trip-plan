/**
 * Lightweight zero-dependency i18n context for Light Trip Plan (zh-TW / en / ja).
 * Translations are maintained in dedicated JSON files under ./locales/*.json.
 * Usage:
 *   const { t, locale, lang, setLocale } = useI18n();
 *   t('collections.addPlace')
 *   t('vacay.bridgeRatio', { leave: 1, total: 4 })
 *   t('header.online', '線上') // backward-compatible string fallback
 */
import React, { createContext, useContext, useState, useCallback, useMemo, useEffect } from 'react';
import zhTW from './locales/zh-TW.json';
import en from './locales/en.json';
import ja from './locales/ja.json';

const STORAGE_KEY = 'ltp_locale';

export const SUPPORTED_LOCALES = [
    { code: 'zh-TW', label: '繁體中文' },
    { code: 'en', label: 'English' },
    { code: 'ja', label: '日本語' },
];

export const DICTIONARIES = {
    'zh-TW': zhTW,
    en,
    ja,
};

function interpolate(template, params) {
    if (!params || typeof params !== 'object') return template;
    return String(template).replace(/\{\{(\w+)\}\}/g, (_, k) =>
        params[k] !== undefined && params[k] !== null ? String(params[k]) : `{{${k}}}`
    );
}

function resolveKey(locale, key, paramsOrFallback, fallback) {
    const dict = DICTIONARIES[locale] || DICTIONARIES['zh-TW'];
    const isParams = paramsOrFallback !== null && typeof paramsOrFallback === 'object';
    const params = isParams ? paramsOrFallback : null;
    const fb = isParams ? fallback : paramsOrFallback;

    let raw;
    if (Object.prototype.hasOwnProperty.call(dict, key)) {
        raw = dict[key];
    } else if (Object.prototype.hasOwnProperty.call(DICTIONARIES['zh-TW'], key)) {
        raw = DICTIONARIES['zh-TW'][key];
    } else {
        raw = fb !== undefined ? fb : key;
    }
    return interpolate(raw, params);
}

const I18nContext = createContext({
    locale: 'zh-TW',
    lang: 'zh-TW',
    setLocale: () => {},
    t: (key, paramsOrFallback, fallback) => resolveKey('zh-TW', key, paramsOrFallback, fallback),
});

export function I18nProvider({ children }) {
    const [locale, setLocaleState] = useState(() => {
        try {
            const saved = typeof window !== 'undefined' ? window.localStorage?.getItem(STORAGE_KEY) : null;
            if (saved && DICTIONARIES[saved]) return saved;
        } catch {
            // ignore storage errors
        }
        return 'zh-TW';
    });

    useEffect(() => {
        if (typeof document !== 'undefined') {
            document.documentElement.lang = locale;
        }
    }, [locale]);

    const setLocale = useCallback((next) => {
        if (!DICTIONARIES[next]) return;
        setLocaleState(next);
        try {
            if (typeof window !== 'undefined') {
                window.localStorage?.setItem(STORAGE_KEY, next);
            }
        } catch {
            // ignore
        }
    }, []);

    const t = useCallback(
        (key, paramsOrFallback, fallback) => resolveKey(locale, key, paramsOrFallback, fallback),
        [locale]
    );

    const value = useMemo(
        () => ({ locale, lang: locale, setLocale, t }),
        [locale, setLocale, t]
    );

    return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
    return useContext(I18nContext);
}
