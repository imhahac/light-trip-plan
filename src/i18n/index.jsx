/**
 * Lightweight zero-dependency i18n context for Light Trip Plan (zh-TW / en / ja).
 * Translations are maintained in dedicated JSON files under ./locales/*.json.
 * Usage:
 *   const { t, locale, lang, setLocale } = useI18n();
 *   t('collections.addPlace')
 *   t('vacay.bridgeRatio', { leave: 1, total: 4 })
 *   t('header.online', '線上') // backward-compatible string fallback
 */
import React, { createContext, useContext, useState, useCallback, useMemo, useEffect, useRef } from 'react';
import zhTW from './locales/zh-TW.json';
import { STORAGE_KEYS } from '../constants/storageKeys';

const STORAGE_KEY = STORAGE_KEYS.LOCALE;

export const SUPPORTED_LOCALES = [
    { code: 'zh-TW', label: '繁體中文' },
    { code: 'en', label: 'English' },
    { code: 'ja', label: '日本語' },
];

const SUPPORTED_CODES = new Set(SUPPORTED_LOCALES.map((l) => l.code));

const LOCALE_LOADERS = {
    en: () => import('./locales/en.json'),
    ja: () => import('./locales/ja.json'),
};

export const DICTIONARIES = {
    'zh-TW': zhTW,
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
            if (saved && SUPPORTED_CODES.has(saved)) return saved;
        } catch {
            // ignore storage errors
        }
        return 'zh-TW';
    });
    const [dictVersion, setDictVersion] = useState(0);
    const latestLocaleRef = useRef(locale);

    useEffect(() => {
        if (typeof document !== 'undefined') {
            document.documentElement.lang = locale;
        }
        if (locale !== 'zh-TW' && !DICTIONARIES[locale] && LOCALE_LOADERS[locale]) {
            let active = true;
            LOCALE_LOADERS[locale]()
                .then((mod) => {
                    DICTIONARIES[locale] = mod.default || mod;
                    if (active) setDictVersion((v) => v + 1);
                })
                .catch(() => {});
            return () => { active = false; };
        }
        return undefined;
    }, [locale]);

    // 切換語系前先預載目標語系字典，避免 ja → en 期間短暫閃回 zh-TW
    const setLocale = useCallback((next) => {
        if (!SUPPORTED_CODES.has(next)) return;
        latestLocaleRef.current = next;
        try {
            if (typeof window !== 'undefined') {
                window.localStorage?.setItem(STORAGE_KEY, next);
            }
        } catch {
            // ignore
        }
        if (next === 'zh-TW' || DICTIONARIES[next] || !LOCALE_LOADERS[next]) {
            setLocaleState(next);
            return;
        }
        LOCALE_LOADERS[next]()
            .then((mod) => {
                DICTIONARIES[next] = mod.default || mod;
                if (latestLocaleRef.current === next) {
                    setLocaleState(next);
                    setDictVersion((v) => v + 1);
                }
            })
            .catch(() => {
                if (latestLocaleRef.current === next) {
                    setLocaleState(next);
                }
            });
    }, []);

    const t = useCallback(
        (key, paramsOrFallback, fallback) => {
            void dictVersion;
            return resolveKey(locale, key, paramsOrFallback, fallback);
        },
        [locale, dictVersion]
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
