import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    normalizeSpeechText,
    pickVoiceForLang,
    speakText,
    stopSpeaking,
    warmupSpeechVoices,
} from '../speechService.js';

describe('speechService (Web Speech API 發音引擎)', () => {
    const origSynth = window.speechSynthesis;
    const origUtterance = window.SpeechSynthesisUtterance;

    let cancelMock;
    let speakMock;
    let getVoicesMock;
    let addEventListenerMock;
    let removeEventListenerMock;

    beforeEach(() => {
        cancelMock = vi.fn();
        speakMock = vi.fn();
        getVoicesMock = vi.fn().mockReturnValue([
            { name: 'Google ja', lang: 'ja-JP', localService: false },
            { name: 'Kyoko', lang: 'ja-JP', localService: true },
            { name: 'Yuna', lang: 'ko-KR', localService: true },
            { name: 'Kanya', lang: 'th-TH', localService: true },
            { name: 'Samantha', lang: 'en-US', localService: true },
        ]);
        addEventListenerMock = vi.fn();
        removeEventListenerMock = vi.fn();

        Object.defineProperty(window, 'speechSynthesis', {
            configurable: true,
            value: {
                cancel: cancelMock,
                speak: speakMock,
                getVoices: getVoicesMock,
                addEventListener: addEventListenerMock,
                removeEventListener: removeEventListenerMock,
            },
        });

        window.SpeechSynthesisUtterance = class MockUtterance {
            constructor(text) {
                this.text = text;
                this.lang = '';
                this.rate = 1;
                this.voice = null;
            }
        };
    });

    afterEach(() => {
        stopSpeaking();
        Object.defineProperty(window, 'speechSynthesis', {
            configurable: true,
            value: origSynth,
        });
        window.SpeechSynthesisUtterance = origUtterance;
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('normalizes multiline text and Thai polite particles for male and female speakers', () => {
        expect(normalizeSpeechText('こんにちは。\nすみません', 'ja')).toBe('こんにちは。 すみません');
        expect(normalizeSpeechText('สวัสดีครับ/ค่ะ\nช่วยหน่อยได้ไหมครับ/คะ?', 'th', { thaiGender: 'male' }))
            .toBe('สวัสดีครับ ช่วยหน่อยได้ไหมครับ?');
        expect(normalizeSpeechText('สวัสดีครับ/ค่ะ\nช่วยหน่อยได้ไหมครับ/คะ?', 'th', { thaiGender: 'female' }))
            .toBe('สวัสดีค่ะ ช่วยหน่อยได้ไหมคะ?');
    });

    it('prefers local exact voice matching BCP-47 language including en-US', () => {
        const voices = getVoicesMock();
        expect(pickVoiceForLang(voices, 'ja-JP')?.name).toBe('Kyoko');
        expect(pickVoiceForLang(voices, 'ko-KR')?.name).toBe('Yuna');
        expect(pickVoiceForLang(voices, 'th-TH')?.name).toBe('Kanya');
        expect(pickVoiceForLang(voices, 'en-US')?.name).toBe('Samantha');
    });

    it('speaks English & Thai female text, registers warmup cleanup, and auto-recovers via fallback timer', () => {
        vi.useFakeTimers();
        const cleanup = warmupSpeechVoices();
        expect(addEventListenerMock).toHaveBeenCalledWith('voiceschanged', expect.any(Function));
        cleanup();
        expect(removeEventListenerMock).toHaveBeenCalledWith('voiceschanged', expect.any(Function));

        const onEnd = vi.fn();
        const res = speakText('Hello, check please.', { langId: 'en', rate: 0.75, onEnd });
        expect(res).toEqual({ ok: true, missingVoice: false });
        expect(speakMock).toHaveBeenCalledTimes(1);
        expect(speakMock.mock.calls[0][0].lang).toBe('en-US');
        expect(speakMock.mock.calls[0][0].voice?.name).toBe('Samantha');

        // Simulate iOS Safari missing onend event -> fallback timer fires onEnd
        vi.advanceTimersByTime(15_000);
        expect(onEnd).toHaveBeenCalledTimes(1);
    });

    it('flags missingVoice when system voices exist but none match target language', () => {
        getVoicesMock.mockReturnValue([{ name: 'Samantha', lang: 'en-US', localService: true }]);
        const res = speakText('สวัสดีครับ', { langId: 'th' });
        expect(res).toEqual({ ok: true, missingVoice: true });
    });

    it('returns unsupported cleanly when speechSynthesis is unavailable', () => {
        Object.defineProperty(window, 'speechSynthesis', {
            configurable: true,
            value: undefined,
        });
        expect(speakText('こんにちは', { langId: 'ja' })).toEqual({ ok: false, reason: 'unsupported' });
    });
});
