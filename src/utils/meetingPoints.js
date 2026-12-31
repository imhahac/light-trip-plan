/**
 * meetingPoints.js
 * F05：一鍵「我在這 / 發送集合點」一次性旅伴釘選工具
 * - 預設 TTL 4 小時自動過期，不污染長期景點清單
 * - 嚴格以 parseValidCoordPair 過濾座標，拒絕 Null Island (0,0) / null / NaN
 */

import { parseValidCoordPair } from './geoUtils';
import { createStableId } from './id';

export const MEETING_POINT_TTL_MS = 4 * 60 * 60 * 1000;
export const MAX_MEETING_POINTS = 20;

export function normalizeMeetingPoints(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    const seen = new Set();
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const coords = parseValidCoordPair(item.lat, item.lng);
        if (!coords) continue;
        const id = String(item.id || '').trim() || createStableId('mp');
        if (seen.has(id)) continue;
        seen.add(id);
        const createdAt = String(item.createdAt || '').trim() || new Date().toISOString();
        const createdMs = Date.parse(createdAt);
        const defaultExpires = Number.isFinite(createdMs)
            ? new Date(createdMs + MEETING_POINT_TTL_MS).toISOString()
            : new Date(Date.now() + MEETING_POINT_TTL_MS).toISOString();
        const expiresAt = String(item.expiresAt || '').trim() || defaultExpires;
        out.push({
            id,
            label: String(item.label || '').trim().slice(0, 80) || '集合點',
            lat: Number(coords.lat.toFixed(6)),
            lng: Number(coords.lng.toFixed(6)),
            note: String(item.note || '').trim().slice(0, 200),
            createdBy: String(item.createdBy || '').trim().slice(0, 40) || '我',
            createdAt,
            expiresAt,
        });
        if (out.length >= MAX_MEETING_POINTS) break;
    }
    return out;
}

export function getActiveMeetingPoints(points, nowMs = Date.now()) {
    return normalizeMeetingPoints(points)
        .filter((mp) => {
            const expMs = Date.parse(mp.expiresAt);
            return Number.isFinite(expMs) && expMs > nowMs;
        })
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export function createMeetingPoint({
    label = '',
    lat,
    lng,
    note = '',
    createdBy = '我',
    ttlMs = MEETING_POINT_TTL_MS,
    nowMs = Date.now(),
} = {}) {
    const coords = parseValidCoordPair(lat, lng);
    if (!coords) return null;
    const safeTtl = Math.min(24 * 60 * 60 * 1000, Math.max(15 * 60 * 1000, Number(ttlMs) || MEETING_POINT_TTL_MS));
    return {
        id: createStableId('mp'),
        label: String(label || '').trim().slice(0, 80) || '集合點',
        lat: Number(coords.lat.toFixed(6)),
        lng: Number(coords.lng.toFixed(6)),
        note: String(note || '').trim().slice(0, 200),
        createdBy: String(createdBy || '').trim().slice(0, 40) || '我',
        createdAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + safeTtl).toISOString(),
    };
}

export function getMeetingPointDirectionsUrl(mp) {
    const coords = parseValidCoordPair(mp?.lat, mp?.lng);
    if (!coords) return '';
    return `https://www.google.com/maps/dir/?api=1&destination=${coords.lat.toFixed(6)},${coords.lng.toFixed(6)}`;
}
