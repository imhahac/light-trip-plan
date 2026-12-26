/**
 * offlinePackService.js
 * F3：輕量離線旅遊包（5–30 MB）
 * - R3 防護：以穩定正規化 Cache Key (`https://offline-pack.local/media/<mediaId>`) 存入 Cache Storage，
 *   徹底不受 R2 24 小時 HMAC 簽名網址過期影響。
 * - 同步封存飯店／景點計程車地址卡、憑證媒體清冊與快取容量管理。
 */

export const OFFLINE_PACK_CACHE_NAME = 'ltp-offline-pack-v1';
import { STORAGE_KEYS } from '../../constants/storageKeys';
import { cleanPlaceQueryText } from '../map/transitousService';

const MANIFEST_STORAGE_KEY = STORAGE_KEYS.OFFLINE_PACK_MANIFEST;
const MAX_OFFLINE_PACK_BYTES = 30 * 1024 * 1024; // 30 MB 上限保護

// 僅允許不可執行腳本的 MIME 類型直接以 blob: URL 內嵌或新分頁開啟，阻斷 HTML/SVG 同源 XSS
export const SAFE_INLINE_MEDIA_MIMES = new Set([
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp',
    'image/gif',
    'application/pdf',
]);

export function normalizeMediaMime(mime) {
    return String(mime || '').split(';')[0].trim().toLowerCase();
}

export function isSafeInlineMediaMime(mime) {
    return SAFE_INLINE_MEDIA_MIMES.has(normalizeMediaMime(mime));
}

function isTrustedOfflineDownloadUrl(rawUrl) {
    const s = String(rawUrl || '').trim();
    if (!s) return false;
    if (s.startsWith('/') && !s.startsWith('//')) return true;
    try {
        const parsed = new URL(s);
        if (parsed.protocol === 'https:') return true;
        if (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
            return true;
        }
        return false;
    } catch {
        return false;
    }
}

/**
 * R3：產生不受簽名參數 (exp/sig) 影響的穩定 Cache Storage Key
 */
export function buildStableMediaCacheKey(mediaId) {
    const clean = String(mediaId || '').trim();
    if (!clean) return '';
    return `https://offline-pack.local/media/${encodeURIComponent(clean)}`;
}

/**
 * 產出離線計程車地址卡清單（優先收錄住宿飯店與具地址的景點，自動去重）
 */
export function buildOfflineTaxiCards({ hotels = [], places = [], reservations = [] } = {}) {
    const cards = [];
    const seen = new Set();

    const pushCard = (type, name, address, extra = '') => {
        const cleanName = cleanPlaceQueryText(name || '');
        const cleanAddr = String(address || '').trim();
        if (!cleanName || !cleanAddr) return;
        const key = `${cleanName.toLowerCase()}|${cleanAddr.toLowerCase()}`;
        if (seen.has(key)) return;
        seen.add(key);
        cards.push({
            id: `taxi_${cards.length + 1}`,
            type,
            name: cleanName,
            address: cleanAddr,
            extra: String(extra || '').trim(),
        });
    };

    (hotels || []).forEach((h) => {
        pushCard('hotel', h.name || h.hotelName || h.title, h.address, h.confirmationNo || h.confirmationCode || '');
    });

    (reservations || []).forEach((r) => {
        const rType = String(r.type || '').toLowerCase();
        if (rType === 'hotel' || rType === 'accommodation') {
            const ad = r.accommodationDetails || {};
            pushCard('hotel', ad.name || r.hotelName || r.title, ad.address || r.address, r.confirmationCode || '');
        }
    });

    (places || []).forEach((p) => {
        pushCard('place', p.name, p.address, p.notes ? String(p.notes).slice(0, 60) : '');
    });

    return cards.slice(0, 40);
}

function readAllManifests() {
    try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(MANIFEST_STORAGE_KEY) : null;
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

function writeAllManifests(map) {
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(MANIFEST_STORAGE_KEY, JSON.stringify(map));
        }
    } catch {
        // ignore storage quota errors
    }
}

export function getOfflinePackManifest(tripId) {
    if (!tripId) return null;
    const all = readAllManifests();
    return all[tripId] || null;
}

export function formatBytesReadable(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * 下載並封存指定行程的輕量離線旅遊包
 */
export async function downloadOfflinePack({
    trip,
    places = [],
    hotels = [],
    reservations = [],
    mediaItems = [],
    fetchImpl = typeof fetch !== 'undefined' ? fetch : null,
    cacheStorage = typeof caches !== 'undefined' ? caches : null,
    onProgress = null,
}) {
    if (!trip?.id) throw new Error('請先選擇要封存的旅程');

    const taxiCards = buildOfflineTaxiCards({ hotels, places, reservations });
    const cachedEntries = [];
    let totalBytes = 0;
    let skippedCount = 0;

    const linkedMediaIdSet = new Set();
    (places || []).forEach((p) => {
        if (Array.isArray(p?.linkedMediaIds)) {
            p.linkedMediaIds.forEach((mid) => {
                if (mid) linkedMediaIdSet.add(String(mid));
            });
        }
    });

    const validMedia = (mediaItems || [])
        .filter((m) => m?.id && m?.signedUrl && isTrustedOfflineDownloadUrl(m.signedUrl))
        .sort((a, b) => {
            const aLinked = linkedMediaIdSet.has(String(a.id)) ? 1 : 0;
            const bLinked = linkedMediaIdSet.has(String(b.id)) ? 1 : 0;
            return bLinked - aLinked;
        });
    const cache = cacheStorage ? await cacheStorage.open(OFFLINE_PACK_CACHE_NAME) : null;

    for (let i = 0; i < validMedia.length; i += 1) {
        const item = validMedia[i];
        if (typeof onProgress === 'function') {
            onProgress({ done: i, total: validMedia.length, currentName: item.filename || item.id });
        }
        if (!cache || !fetchImpl) continue;
        try {
            const res = await fetchImpl(item.signedUrl);
            if (!res || !res.ok) {
                skippedCount += 1;
                continue;
            }
            const blob = await res.blob();
            const size = Number(blob.size || item.sizeBytes || 0);
            if (totalBytes + size > MAX_OFFLINE_PACK_BYTES) {
                skippedCount += 1;
                continue;
            }
            const rawMime = normalizeMediaMime(blob.type || item.mimeType || res.headers?.get?.('Content-Type'));
            const safeMime = isSafeInlineMediaMime(rawMime) ? rawMime : 'application/octet-stream';
            const safeBlob = safeMime === normalizeMediaMime(blob.type)
                ? blob
                : new Blob([blob], { type: safeMime });
            const stableKey = buildStableMediaCacheKey(item.id);
            const headers = new Headers();
            headers.set('Content-Type', safeMime);
            headers.set('X-Offline-Media-Id', String(item.id));
            await cache.put(stableKey, new Response(safeBlob, { status: 200, headers }));
            totalBytes += size;
            cachedEntries.push({
                mediaId: item.id,
                filename: item.filename || item.id,
                mimeType: safeMime,
                bytes: size,
            });
        } catch {
            skippedCount += 1;
        }
    }

    if (typeof onProgress === 'function') {
        onProgress({ done: validMedia.length, total: validMedia.length, currentName: '' });
    }

    const manifest = {
        tripId: trip.id,
        tripTitle: trip.title || '未命名旅程',
        savedAt: new Date().toISOString(),
        mediaCount: cachedEntries.length,
        skippedCount,
        totalBytes,
        mediaEntries: cachedEntries,
        taxiCards,
    };

    const all = readAllManifests();
    all[trip.id] = manifest;
    writeAllManifests(all);
    return manifest;
}

/**
 * 透過穩定 mediaId 自 Cache Storage 讀取已快取的離線憑證 Response
 */
export async function matchCachedOfflineMedia(
    mediaId,
    cacheStorage = typeof caches !== 'undefined' ? caches : null
) {
    if (!cacheStorage || !mediaId) return null;
    const stableKey = buildStableMediaCacheKey(mediaId);
    if (!stableKey) return null;
    try {
        const cache = await cacheStorage.open(OFFLINE_PACK_CACHE_NAME);
        return (await cache.match(stableKey)) || null;
    } catch {
        return null;
    }
}

/**
 * 將快取中的離線憑證轉為可用的 blob: ObjectURL（呼叫端關閉視窗時務必 URL.revokeObjectURL）
 */
export async function readOfflineCachedMediaUrl(
    mediaId,
    cacheStorage = typeof caches !== 'undefined' ? caches : null
) {
    const res = await matchCachedOfflineMedia(mediaId, cacheStorage);
    if (!res) return null;
    try {
        const blob = await res.blob();
        if (!blob || blob.size === 0) return null;
        const rawMime = normalizeMediaMime(blob.type || res.headers.get('Content-Type'));
        const isInlineSafe = isSafeInlineMediaMime(rawMime);
        const safeMime = isInlineSafe ? rawMime : 'application/octet-stream';
        const safeBlob = normalizeMediaMime(blob.type) === safeMime
            ? blob
            : new Blob([blob], { type: safeMime });
        return {
            url: URL.createObjectURL(safeBlob),
            mimeType: safeMime,
            isInlineSafe,
            size: safeBlob.size,
        };
    } catch {
        return null;
    }
}

/**
 * 清除指定行程的離線旅遊包快取與 manifest
 */
export async function clearOfflinePack(
    tripId,
    cacheStorage = typeof caches !== 'undefined' ? caches : null
) {
    if (!tripId) return { clearedMedia: 0 };
    const all = readAllManifests();
    const manifest = all[tripId];
    let clearedMedia = 0;

    if (cacheStorage && manifest?.mediaEntries?.length) {
        try {
            const cache = await cacheStorage.open(OFFLINE_PACK_CACHE_NAME);
            for (const entry of manifest.mediaEntries) {
                const key = buildStableMediaCacheKey(entry.mediaId);
                if (key) {
                    const deleted = await cache.delete(key);
                    if (deleted) clearedMedia += 1;
                }
            }
        } catch {
            // ignore cache deletion errors
        }
    }

    delete all[tripId];
    writeAllManifests(all);
    return { clearedMedia };
}
