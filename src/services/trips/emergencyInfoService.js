/**
 * emergencyInfoService.js
 * TR-05：目的地當地緊急救援專線（1-Tap tel: 撥號）＋ 純本機離線旅平險／個人急難小卡
 * 注意：個人保單號、護照號、血型與過敏史一律僅存本機 localStorage，絕不推上雲端 D1 或分享連結。
 */
import { STORAGE_KEYS } from '../../constants/storageKeys';

export const COUNTRY_EMERGENCY_PRESETS = {
    JP: {
        countryName: '日本 (Japan)',
        flag: '🇯🇵',
        numbers: [
            { label: '報警 (警察)', tel: '110', urgent: true },
            { label: '救護車 / 火警', tel: '119', urgent: true },
            { label: '訪日外國人急難熱線 (24h 中文)', tel: '+815038162787' },
            { label: '駐日代表處急難救助', tel: '+818010097179' },
        ],
    },
    KR: {
        countryName: '韓國 (Korea)',
        flag: '🇰🇷',
        numbers: [
            { label: '報警', tel: '112', urgent: true },
            { label: '救護車 / 火警', tel: '119', urgent: true },
            { label: '韓國觀光公社翻譯熱線 (24h 中文)', tel: '1330' },
            { label: '駐韓代表處急難救助', tel: '+821090802761' },
        ],
    },
    TH: {
        countryName: '泰國 (Thailand)',
        flag: '🇹🇭',
        numbers: [
            { label: '報警', tel: '191', urgent: true },
            { label: '緊急救護車', tel: '1669', urgent: true },
            { label: '觀光警察 (英文/中文支援)', tel: '1155' },
            { label: '駐泰代表處急難救助', tel: '+66816664006' },
        ],
    },
    EU: {
        countryName: '歐洲 / 歐盟 (Europe)',
        flag: '🇪🇺',
        numbers: [
            { label: '歐盟統一緊急救援 (警/消/救護)', tel: '112', urgent: true },
            { label: '外交部旅外急難救助 (全球免付費)', tel: '+886800085095' },
        ],
    },
    US: {
        countryName: '美國 / 加拿大 (US / CA)',
        flag: '🇺🇸',
        numbers: [
            { label: '緊急報警 / 救護 / 火警', tel: '911', urgent: true },
            { label: '外交部旅外急難救助', tel: '+886800085095' },
        ],
    },
    TW: {
        countryName: '台灣 (Taiwan)',
        flag: '🇹🇼',
        numbers: [
            { label: '報警', tel: '110', urgent: true },
            { label: '救護車 / 火警', tel: '119', urgent: true },
            { label: '旅外國人急難救助專線', tel: '0800085095' },
        ],
    },
};

export function inferEmergencyCountryCode(trip) {
    const hint = `${trip?.title || ''} ${trip?.destination || ''}`;
    if (/東京|大阪|京都|日本|福岡|札幌|北海道|沖繩|名古屋|湯澤|Tokyo|Japan|Osaka|Kyoto/i.test(hint)) return 'JP';
    if (/首爾|釜山|韓國|濟州|Seoul|Korea/i.test(hint)) return 'KR';
    if (/曼谷|清邁|泰國|普吉|Bangkok|Thailand/i.test(hint)) return 'TH';
    if (/美國|紐約|洛杉磯|舊金山|加拿大|溫哥華|US|USA|New York|Los Angeles|Canada/i.test(hint)) return 'US';
    if (/歐洲|英國|法國|德國|義大利|瑞士|西班牙|荷蘭|冰島|倫敦|巴黎|Europe|London|Paris/i.test(hint)) return 'EU';
    return 'JP';
}

export function getEmergencyPresetForTrip(trip, overrideCode = '') {
    const code = (overrideCode && COUNTRY_EMERGENCY_PRESETS[overrideCode])
        ? overrideCode
        : inferEmergencyCountryCode(trip);
    return {
        code,
        ...COUNTRY_EMERGENCY_PRESETS[code],
    };
}

export function createEmptyEmergencyVault() {
    return {
        insuranceCompany: '',
        policyNumber: '',
        assistancePhone: '',
        emergencyContactName: '',
        emergencyContactPhone: '',
        bloodTypeAndAllergies: '',
        lostCardPhone: '',
        updatedAt: null,
    };
}

export function loadEmergencyCardVault() {
    if (typeof window === 'undefined' || !window.localStorage) {
        return createEmptyEmergencyVault();
    }
    try {
        const raw = window.localStorage.getItem(STORAGE_KEYS.EMERGENCY_CARD_VAULT);
        if (!raw) return createEmptyEmergencyVault();
        const parsed = JSON.parse(raw);
        return { ...createEmptyEmergencyVault(), ...(parsed && typeof parsed === 'object' ? parsed : {}) };
    } catch {
        return createEmptyEmergencyVault();
    }
}

export function saveEmergencyCardVault(data) {
    const next = {
        ...createEmptyEmergencyVault(),
        ...(data && typeof data === 'object' ? data : {}),
        updatedAt: Date.now(),
    };
    if (typeof window !== 'undefined' && window.localStorage) {
        try {
            window.localStorage.setItem(STORAGE_KEYS.EMERGENCY_CARD_VAULT, JSON.stringify(next));
        } catch {
            // ignore storage errors
        }
    }
    return next;
}
