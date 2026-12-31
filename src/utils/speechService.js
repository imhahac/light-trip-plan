/**
 * speechService.js
 * 瀏覽器原生 Web Speech API (speechSynthesis) 零成本發音引擎：
 * - 支援日語 (ja-JP)、韓語 (ko-KR)、泰語 (th-TH)、英語 (en-US) 離線朗讀、語速切換與即時停止
 * - 支援泰文男／女敬語同步轉換（ครับ / ค่ะ）
 * - 內建 iOS Safari onend 漏觸發安全保底計時器（最長 15 秒）與語音包缺失偵測
 */

import { formatThaiPoliteText } from '../constants/travelPhraseCards';

export const SPEECH_LANG_MAP = {
    ja: 'ja-JP',
    ko: 'ko-KR',
    th: 'th-TH',
    en: 'en-US',
    zh: 'zh-TW',
};

/**
 * 依景點名稱／地址文字自動偵測最佳發音語系（F01）
 * - 含日文假名 → 'ja'；含韓文 → 'ko'；含泰文 → 'th'
 * - 僅拉丁字母 → 'en'；純漢字／混排 → 回傳 fallbackLang（預設 'ja'，避免日本漢字誤用中文腔）
 */
export function detectPlaceSpeechLang(text, fallbackLang = 'ja') {
    const sample = String(text || '').trim();
    if (!sample) return fallbackLang;
    if (/[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF]/.test(sample)) return 'ja';
    if (/[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/.test(sample)) return 'ko';
    if (/[\u0E00-\u0E7F]/.test(sample)) return 'th';
    const hasCjk = /[\u4E00-\u9FFF]/.test(sample);
    const hasLatin = /[A-Za-z]/.test(sample);
    if (!hasCjk && hasLatin) return 'en';
    if (hasCjk) {
        return ['ja', 'ko', 'th', 'en', 'zh'].includes(fallbackLang) ? fallbackLang : 'ja';
    }
    return fallbackLang;
}

let activeFallbackTimer = null;

function clearFallbackTimer() {
    if (activeFallbackTimer !== null) {
        clearTimeout(activeFallbackTimer);
        activeFallbackTimer = null;
    }
}

export function isSpeechSupported() {
    return (
        typeof window !== 'undefined'
        && typeof window.speechSynthesis !== 'undefined'
        && typeof window.SpeechSynthesisUtterance !== 'undefined'
    );
}

/**
 * 預熱瀏覽器語音清單（Chrome / iOS Safari 初次呼叫 getVoices 常為空陣列，需透過 voiceschanged 觸發載入）
 * @returns {() => void} cleanup 函式，於元件卸載時呼叫避免 Memory Leak
 */
export function warmupSpeechVoices() {
    if (!isSpeechSupported()) return () => {};
    try {
        if (typeof window.speechSynthesis.getVoices === 'function') {
            window.speechSynthesis.getVoices();
        }
        const onVoicesChanged = () => {
            try {
                window.speechSynthesis.getVoices?.();
            } catch {
                // ignore
            }
        };
        if (typeof window.speechSynthesis.addEventListener === 'function') {
            window.speechSynthesis.addEventListener('voiceschanged', onVoicesChanged);
            return () => {
                try {
                    window.speechSynthesis.removeEventListener('voiceschanged', onVoicesChanged);
                } catch {
                    // ignore
                }
            };
        }
    } catch {
        // ignore warmup errors
    }
    return () => {};
}

/**
 * 清理朗讀文字（把換行轉為自然停頓、泰文男女敬語依使用者選擇轉換）
 */
export function normalizeSpeechText(text, langId = 'ja', { thaiGender = 'male' } = {}) {
    let cleaned = String(text || '').trim();
    if (!cleaned) return '';
    if (langId === 'th') {
        cleaned = formatThaiPoliteText(cleaned, thaiGender);
    }
    return cleaned.replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function pickVoiceForLang(voices = [], bcp47 = 'ja-JP') {
    if (!Array.isArray(voices) || voices.length === 0) return null;
    const target = String(bcp47 || '').toLowerCase();
    const prefix = target.split('-')[0];
    // 優先精準語系＋本機離線語音
    const exactLocal = voices.find((v) => String(v?.lang || '').toLowerCase() === target && v.localService);
    if (exactLocal) return exactLocal;
    const exact = voices.find((v) => String(v?.lang || '').toLowerCase() === target);
    if (exact) return exact;
    return voices.find((v) => {
        const vLang = String(v?.lang || '').toLowerCase();
        return vLang.startsWith(`${prefix}-`) || vLang === prefix;
    }) || null;
}

export function stopSpeaking() {
    clearFallbackTimer();
    if (!isSpeechSupported()) return;
    try {
        window.speechSynthesis.cancel();
    } catch {
        // ignore cancel errors
    }
}

/**
 * 朗讀指定語句
 * @returns {{ ok: boolean, reason?: string, missingVoice?: boolean }}
 */
export function speakText(
    text,
    { langId = 'ja', rate = 1.0, thaiGender = 'male', onStart, onEnd, onError } = {}
) {
    if (!isSpeechSupported()) {
        return { ok: false, reason: 'unsupported' };
    }
    const normalized = normalizeSpeechText(text, langId, { thaiGender });
    if (!normalized) {
        return { ok: false, reason: 'empty' };
    }

    const bcp47 = SPEECH_LANG_MAP[langId] || langId || 'ja-JP';
    const clampedRate = Math.min(1.5, Math.max(0.5, Number(rate) || 1.0));

    try {
        clearFallbackTimer();
        window.speechSynthesis.cancel();
        const utterance = new window.SpeechSynthesisUtterance(normalized);
        utterance.lang = bcp47;
        utterance.rate = clampedRate;

        const voices = typeof window.speechSynthesis.getVoices === 'function'
            ? window.speechSynthesis.getVoices()
            : [];
        const matchedVoice = pickVoiceForLang(voices, bcp47);
        if (matchedVoice) {
            utterance.voice = matchedVoice;
        }
        const missingVoice = voices.length > 0 && !matchedVoice;

        let settled = false;
        const finishOnce = (cb, arg) => {
            if (settled) return;
            settled = true;
            clearFallbackTimer();
            if (typeof cb === 'function') cb(arg);
        };

        utterance.onstart = () => {
            if (typeof onStart === 'function') onStart();
        };
        utterance.onend = () => finishOnce(onEnd);
        utterance.oncancel = () => finishOnce(onEnd);
        utterance.onerror = (err) => finishOnce(onError, err);

        // iOS Safari 偶發不觸發 onend：依字數與語速估算保底上限（最長 15 秒）自動復原按鈕狀態
        const estimatedMs = Math.min(15_000, Math.max(4_000, Math.round((normalized.length * 180) / clampedRate) + 2_500));
        activeFallbackTimer = setTimeout(() => {
            finishOnce(onEnd);
        }, estimatedMs);

        window.speechSynthesis.speak(utterance);
        return { ok: true, missingVoice };
    } catch (err) {
        clearFallbackTimer();
        onError?.(err);
        return { ok: false, reason: 'error' };
    }
}
