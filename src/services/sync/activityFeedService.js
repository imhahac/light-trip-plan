/**
 * activityFeedService.js
 * PO-03：多人協作與行程變更動態牆（Collaboration Activity Feed）
 * - 依 tripId 持久化最近 50 筆本機與雲端同步異動紀錄
 * - 供 CollabPanel「⚡ 變更動態」分頁即時呈現誰在何時修改了什麼
 */
import { STORAGE_KEYS } from '../../constants/storageKeys';

const MAX_ITEMS_PER_TRIP = 50;

function readAllFeeds() {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    try {
        const raw = window.localStorage.getItem(STORAGE_KEYS.COLLAB_ACTIVITY_FEED);
        const parsed = raw ? JSON.parse(raw) : {};
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

function writeAllFeeds(map) {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
        window.localStorage.setItem(STORAGE_KEYS.COLLAB_ACTIVITY_FEED, JSON.stringify(map));
    } catch {
        // ignore quota errors
    }
}

export function getTripActivityFeed(tripId) {
    if (!tripId) return [];
    const all = readAllFeeds();
    const list = all[String(tripId)];
    return Array.isArray(list) ? list : [];
}

export function recordTripActivity({
    tripId,
    actor = '我',
    action = 'update',
    storeName = '',
    summary = '',
    timestamp = Date.now(),
}) {
    if (!tripId || !summary) return [];
    const key = String(tripId);
    const all = readAllFeeds();
    const prev = Array.isArray(all[key]) ? all[key] : [];
    const entry = {
        id: `actlog_${timestamp}_${Math.random().toString(36).slice(2, 6)}`,
        tripId: key,
        actor: String(actor || '我').slice(0, 40),
        action: String(action || 'update'),
        storeName: String(storeName || ''),
        summary: String(summary).slice(0, 160),
        timestamp: Number(timestamp) || Date.now(),
    };
    const next = [entry, ...prev].slice(0, MAX_ITEMS_PER_TRIP);
    all[key] = next;
    writeAllFeeds(all);
    return next;
}
