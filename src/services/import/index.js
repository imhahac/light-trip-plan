/**
 * import/index.js
 * 統一多層票券匯入服務接口：
 * 支援 PKPass、PDF、EML、HTML、TXT 憑證解析：
 * 1. .pkpass → 純前端解壓縮讀取 pass.json
 * 2. 若配置自建 KItinerary 微服務 → 優先使用 KItinerary
 * 3. 在線且已登入團隊 / 設定 Worker 端點 → 抽取純文字後交給 Cloudflare Workers AI (/api/v1/ai/parse-booking) 結構化解析
 * 4. 離線或 AI 不可用 → 自動無縫回退升級版純前端 Regex 解析引擎，並互相補齊遺漏欄位
 */

import { parsePKPass } from './pkpassParser';
import {
    extractTextFromPDF,
    extractReservationFromText,
    normalizeAiBookingResult,
} from './pdfParser';
import { extractWithKItinerary } from './kitineraryClient';
import {
    getStoredApiSyncConfig,
    parseBookingWithWorkersAI,
} from '../api/ingestApiService';
import {
    getStoredTeamJwt,
    getStoredTeamUser,
    resolveTeamApiBaseUrl,
} from '../auth/teamAuthService';
import { logger } from '../../utils/logger';

async function extractPlainTextFromEmailOrText(file) {
    const raw = await file.text();
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith('.html') || lowerName.endsWith('.htm') || raw.includes('<html')) {
        return raw
            .replace(/<style[\s\S]*?<\/style>/gi, ' ')
            .replace(/<script[\s\S]*?<\/script>/gi, ' ')
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<\/(?:p|div|tr|li|h[1-6])>/gi, '\n')
            .replace(/<[^>]+>/g, ' ')
            .replace(/[ \t]+/g, ' ')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }
    return raw.trim();
}

/**
 * 合併 AI 結果與本地 Regex 結果：AI 為主，Regex 補齊 AI 遺漏的確認碼 / 機場 / 金額
 */
function mergeAiAndLocalResult(aiRes, localRes) {
    if (!aiRes) return localRes;
    if (!localRes || !localRes.success) return aiRes;

    const merged = {
        ...aiRes,
        confirmationCode: aiRes.confirmationCode || localRes.confirmationCode || '',
        cost: Number(aiRes.cost) > 0 ? Number(aiRes.cost) : (Number(localRes.cost) || 0),
        currency: aiRes.currency || localRes.currency || '',
        travellers: aiRes.travellers?.length ? aiRes.travellers : (localRes.travellers || []),
    };

    if (merged.type === 'flight' && localRes.flightDetails) {
        merged.flightDetails = {
            airline: merged.flightDetails?.airline || localRes.flightDetails.airline || '',
            flightNumber: merged.flightDetails?.flightNumber || localRes.flightDetails.flightNumber || '',
            from: merged.flightDetails?.from || localRes.flightDetails.from || '',
            to: merged.flightDetails?.to || localRes.flightDetails.to || '',
            departureTime: merged.flightDetails?.departureTime || localRes.flightDetails.departureTime || '',
            arrivalTime: merged.flightDetails?.arrivalTime || localRes.flightDetails.arrivalTime || '',
            seat: merged.flightDetails?.seat || '',
            terminal: merged.flightDetails?.terminal || '',
        };
    } else if (merged.type === 'accommodation' && localRes.accommodationDetails) {
        merged.accommodationDetails = {
            name: merged.accommodationDetails?.name || localRes.accommodationDetails.name || '',
            address: merged.accommodationDetails?.address || localRes.accommodationDetails.address || '',
            checkInDate: merged.accommodationDetails?.checkInDate || localRes.accommodationDetails.checkInDate || '',
            checkOutDate: merged.accommodationDetails?.checkOutDate || localRes.accommodationDetails.checkOutDate || '',
        };
    }

    return merged;
}

async function tryWorkersAiBookingParse(text, fileName) {
    if (!text || text.trim().length < 15) return null;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;

    try {
        const cfg = getStoredApiSyncConfig();
        const endpointUrl = resolveTeamApiBaseUrl(cfg?.endpointUrl || '');
        const effectiveToken = (cfg?.apiToken || getStoredTeamJwt() || '').trim();
        const hasTeamSession = Boolean(getStoredTeamUser());

        if (!endpointUrl || (!effectiveToken && !hasTeamSession)) {
            return null;
        }

        const resp = await parseBookingWithWorkersAI({
            endpointUrl,
            apiToken: effectiveToken,
            channel: cfg?.channel || 'default',
            text,
        });

        if (resp?.success && resp?.parsed) {
            return normalizeAiBookingResult(resp.parsed, fileName);
        }
    } catch (err) {
        logger.warn('Workers AI booking parse unavailable, falling back to local parser:', err?.message || err);
    }
    return null;
}

export async function importBookingFile(file) {
    if (!file) return { success: false, error: '未選擇任何檔案' };

    const name = file.name.toLowerCase();

    // 1. 若為 Apple Wallet PKPass 檔案，直接走純前端解壓縮
    if (name.endsWith('.pkpass')) {
        return parsePKPass(file);
    }

    // 2. 先嘗試自建 KItinerary 微服務 (若有配置)
    try {
        const kitineraryRes = await extractWithKItinerary(file);
        if (kitineraryRes && kitineraryRes.success) {
            logger.info('Parsed successfully using KItinerary microservice');
            return { ...kitineraryRes, parsedBy: 'kitinerary' };
        }
    } catch (e) {
        logger.warn('KItinerary microservice failed, falling back to Workers AI / client-side engine:', e);
    }

    // 3. 抽取文字（PDF 或 EML/HTML/TXT）
    const isPdf = name.endsWith('.pdf');
    const isEmailOrText = name.endsWith('.eml') || name.endsWith('.html') || name.endsWith('.htm') || name.endsWith('.txt');

    if (!isPdf && !isEmailOrText) {
        return { success: false, error: `不支援的檔案格式: ${file.name} (支援 .pkpass, .pdf, .eml, .html, .txt)` };
    }

    let extractedText = '';
    if (isPdf) {
        const pdfRes = await extractTextFromPDF(file);
        if (!pdfRes.ok) {
            return { success: false, error: pdfRes.error };
        }
        extractedText = pdfRes.text;
    } else {
        try {
            extractedText = await extractPlainTextFromEmailOrText(file);
        } catch (err) {
            return { success: false, error: err?.message || '郵件/文字檔讀取失敗' };
        }
    }

    if (!extractedText || extractedText.trim().length < 15) {
        return {
            success: false,
            error: isPdf
                ? '此 PDF 未包含可讀取的文字層（可能是掃描檔或圖片型 PDF），請改用文字版電子機票 PDF 或手動新增'
                : '檔案內容過短或空白，無法辨識憑證資訊',
        };
    }

    // 4. 先算本地升級版 Regex 結果，同步嘗試 Cloudflare Workers AI 智慧結構化辨識
    const localResult = extractReservationFromText(extractedText, file.name);
    const aiResult = await tryWorkersAiBookingParse(extractedText, file.name);

    if (aiResult) {
        logger.info('Parsed booking successfully using Cloudflare Workers AI');
        return mergeAiAndLocalResult(aiResult, localResult);
    }

    return localResult;
}
