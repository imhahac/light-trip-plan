/**
 * aiPlaceExtractService.js
 * v0.5.0 功能 #3：貼文章／公開 URL「AI 批次抽景點」＋ 限速 Nominatim 自動定位服務
 * - 遵守 Nominatim 1 req/s 使用政策（1100ms 間隔 + 本地 session 座標快取）
 * - 支援 AbortSignal 中途取消，且查無座標者仍保留於預覽清單供手動補點 (UX-03)
 */

import { getStoredApiSyncConfig } from '../api/ingestApiService';
import { getStoredTeamJwt, resolveSyncAuthContext, resolveTeamApiBaseUrl } from '../auth/teamAuthService';
import { searchPlaces } from '../places/placeSearchService';
import { parseValidCoordPair } from '../../utils/geoUtils';

const geocodeCache = new Map();

function sleepWithAbort(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(new DOMException('Aborted', 'AbortError'));
            return;
        }
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

/**
 * 呼叫 Worker POST /api/v1/ai/extract-places 萃取文章或 URL 中的景點清單
 */
export async function extractPlacesWithAI({ text = '', url = '', images = [], channel = '', signal } = {}) {
    const cfg = getStoredApiSyncConfig();
    const baseUrl = resolveTeamApiBaseUrl(cfg?.endpointUrl || '');
    if (!baseUrl) {
        throw new Error('尚未設定雲端 Worker API 端點，請先登入團隊帳號或於雲端同步設定端點');
    }

    const token = (cfg?.apiToken || getStoredTeamJwt() || '').trim();
    const endpoint = new URL('/api/v1/ai/extract-places', baseUrl);
    if (channel) {
        endpoint.searchParams.set('channel', channel);
    }

    const headers = { 'Content-Type': 'application/json' };
    if (token) {
        headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetch(endpoint.toString(), {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({
            ...(text ? { text } : {}),
            ...(url ? { url } : {}),
            ...(Array.isArray(images) && images.length > 0 ? { images } : {}),
        }),
        signal,
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        if (res.status === 401) {
            throw new Error('請先點擊右上角登入團隊帳號，或於「匯入匯出 → API 寫入接口」設定同步金鑰後再使用 AI 抽景點');
        }
        throw new Error(data?.error || `AI 景點萃取失敗 (HTTP ${res.status})`);
    }
    return {
        places: Array.isArray(data.places) ? data.places : [],
        fetchedTitle: data.fetchedTitle || '',
        remainingToday: data.remainingToday,
    };
}

/**
 * 序列限速（1100ms/筆）為 AI 抽出的景點補齊 OSM Nominatim 座標
 * 查無座標時不丟棄項目，保留 lat: null, lng: null 供使用者照常入庫 (UX-03)
 */
export async function geocodeExtractedPlaces(rawPlaces = [], { signal, onProgress } = {}) {
    const results = [];
    const total = rawPlaces.length;

    for (let i = 0; i < total; i++) {
        if (signal?.aborted) break;
        const item = rawPlaces[i];
        const query = [item.name, item.city].filter(Boolean).join(' ').trim();
        const cacheKey = query.toLowerCase();

        let hit = geocodeCache.get(cacheKey);
        if (hit === undefined) {
            if (i > 0) {
                try {
                    await sleepWithAbort(1100, signal);
                } catch {
                    break;
                }
            }
            try {
                const matches = await searchPlaces(query);
                const first = matches?.[0] || null;
                const firstCoords = first ? parseValidCoordPair(first.lat, first.lng) : null;
                hit = first
                    ? {
                        lat: firstCoords ? firstCoords.lat : null,
                        lng: firstCoords ? firstCoords.lng : null,
                        address: first.address || item.city || '',
                    }
                    : null;
                geocodeCache.set(cacheKey, hit);
            } catch {
                hit = null;
            }
        }

        const enriched = {
            id: `ai_place_${Date.now()}_${i}`,
            name: item.name,
            city: item.city || '',
            category: item.category || 'attraction',
            durationMin: Number(item.suggestedDurationMin) || 60,
            notes: item.note || '',
            lat: hit?.lat ?? null,
            lng: hit?.lng ?? null,
            address: hit?.address || item.city || '',
            geocoded: Boolean(hit && hit.lat !== null && hit.lng !== null),
            selected: true,
        };
        results.push(enriched);
        onProgress?.(i + 1, total, enriched);
    }

    return results;
}

/**
 * 呼叫 Worker POST /api/v1/ai/parse-itinerary 以 Workers AI 解析多日文字行程，
 * 並正規化為與 parseMultiDayTextItinerary 相同的 { days, totalPlaces, provider, remainingToday } 結構。
 */
export async function parseItineraryWithAI({ text = '', signal } = {}) {
    const trimmed = String(text || '').trim();
    if (trimmed.length < 10) {
        throw new Error('請提供至少 10 個字的多日行程內容');
    }
    const authCtx = resolveSyncAuthContext();
    const baseUrl = resolveTeamApiBaseUrl(authCtx?.endpointUrl || '');
    if (!baseUrl) {
        throw new Error('尚未設定雲端 Worker API 端點，請先登入團隊帳號或改用離線智慧拆日');
    }

    const endpoint = new URL('/api/v1/ai/parse-itinerary', baseUrl);
    const headers = { 'Content-Type': 'application/json' };
    if (authCtx?.apiToken) {
        headers.Authorization = `Bearer ${authCtx.apiToken}`;
    }

    const res = await fetch(endpoint.toString(), {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({ text: trimmed }),
        signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        if (res.status === 401) {
            throw new Error('請先登入團隊帳號或設定同步金鑰，或改用「一鍵離線拆日」');
        }
        throw new Error(data?.error || `AI 多日行程解析失敗 (HTTP ${res.status})`);
    }

    const rawDays = Array.isArray(data.days) ? data.days : [];
    const stamp = Date.now();
    const days = rawDays.map((d, dIdx) => {
        const dayIndex = typeof d?.dayIndex === 'number' && Number.isFinite(d.dayIndex) && d.dayIndex >= 0
            ? Math.floor(d.dayIndex)
            : dIdx;
        const places = (Array.isArray(d?.places) ? d.places : [])
            .filter((p) => p && String(p.name || '').trim())
            .map((p, pIdx) => ({
                id: `ai_itin_${stamp}_${dayIndex}_${pIdx}`,
                name: String(p.name).trim(),
                time: typeof p.time === 'string' ? p.time.trim() : '',
                durationMin: Number(p.durationMin) > 0 ? Math.round(Number(p.durationMin)) : 60,
                address: typeof p.address === 'string' ? p.address.trim() : '',
                notes: typeof p.notes === 'string' ? p.notes.trim() : '',
            }));
        return {
            dayIndex,
            theme: typeof d?.theme === 'string' ? d.theme.trim() : '',
            places,
        };
    }).filter((d) => d.places.length > 0);

    const totalPlaces = days.reduce((sum, d) => sum + d.places.length, 0);
    return {
        days,
        totalPlaces,
        provider: data.provider || 'workers-ai',
        remainingToday: data.remainingToday,
    };
}
