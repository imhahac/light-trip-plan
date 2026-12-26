/**
 * aiPlaceExtractService.js
 * v0.5.0 功能 #3：貼文章／公開 URL「AI 批次抽景點」＋ 限速 Nominatim 自動定位服務
 * - 遵守 Nominatim 1 req/s 使用政策（1100ms 間隔 + 本地 session 座標快取）
 * - 支援 AbortSignal 中途取消，且查無座標者仍保留於預覽清單供手動補點 (UX-03)
 */

import { getStoredApiSyncConfig } from '../api/ingestApiService';
import { getStoredTeamJwt, resolveTeamApiBaseUrl } from '../auth/teamAuthService';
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
