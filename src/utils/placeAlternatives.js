/**
 * placeAlternatives.js
 * v0.5.0 功能 #2：雨天備案 Plan B 與旅伴去重投票核心演算法
 */

import { STORAGE_KEYS } from '../constants/storageKeys';

/**
 * 取得本機裝置穩定投票者 ID（已登入團隊帳號時優先傳入 teamUser.email）
 */
export function resolveVoterId(teamUserEmail = '') {
    const email = String(teamUserEmail || '').trim().toLowerCase();
    if (email) return `user:${email}`;

    const STORAGE_KEY = STORAGE_KEYS.LOCAL_VOTER_ID;
    try {
        if (typeof localStorage !== 'undefined') {
            let id = localStorage.getItem(STORAGE_KEY);
            if (!id) {
                id = `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
                localStorage.setItem(STORAGE_KEY, id);
            }
            return id;
        }
    } catch {
        // ignore storage errors in restricted environments
    }
    return 'dev_anonymous';
}

function toSafeCoord(val) {
    if (val === null || val === undefined || val === '') return null;
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
}

/**
 * 標準化單筆備案物件
 */
export function createAlternativePlace(input = {}) {
    const name = String(input.name || '').trim();
    if (!name) return null;

    const lat = toSafeCoord(input.lat);
    const lng = toSafeCoord(input.lng);

    return {
        id: String(input.id || `alt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
        name,
        lat,
        lng,
        address: String(input.address || '').trim(),
        category: String(input.category || '').trim(),
        notes: String(input.notes || '').trim(),
        votes: Array.isArray(input.votes)
            ? Array.from(new Set(input.votes.map((v) => String(v || '').trim()).filter(Boolean)))
            : [],
    };
}

/**
 * 新增一筆 Plan B 備案到景點
 */
export function addAlternativeToPlace(place, altInput) {
    if (!place || typeof place !== 'object') return place;
    const alt = createAlternativePlace(altInput);
    if (!alt) return place;
    const existing = Array.isArray(place.alternatives) ? place.alternatives : [];
    return {
        ...place,
        alternatives: [...existing, alt],
    };
}

/**
 * 移除指定 Plan B 備案
 */
export function removeAlternativeFromPlace(place, altId) {
    if (!place || typeof place !== 'object') return place;
    const existing = Array.isArray(place.alternatives) ? place.alternatives : [];
    return {
        ...place,
        alternatives: existing.filter((a) => a && a.id !== altId),
    };
}

/**
 * 切換指定備案的 👍 投票（依 voterId 去重：點一下 +1、再點收回）
 */
export function toggleAlternativeVote(place, altId, voterId) {
    if (!place || typeof place !== 'object' || !altId) return place;
    const cleanVoter = String(voterId || '').trim();
    if (!cleanVoter) return place;

    const existing = Array.isArray(place.alternatives) ? place.alternatives : [];
    return {
        ...place,
        alternatives: existing.map((alt) => {
            if (!alt || alt.id !== altId) return alt;
            const prevVotes = Array.isArray(alt.votes)
                ? Array.from(new Set(alt.votes.map((v) => String(v || '').trim()).filter(Boolean)))
                : [];
            const hasVoted = prevVotes.includes(cleanVoter);
            const nextVotes = hasVoted
                ? prevVotes.filter((v) => v !== cleanVoter)
                : [...prevVotes, cleanVoter];
            return {
                ...alt,
                votes: nextVotes,
            };
        }),
    };
}

/**
 * 一鍵「⇄ 切換為主行程」：
 * - 選中備案升為主景點，完整承接原主景點的 id、tripId、dayIndex、time、durationMin、isLocked、orderIndex
 * - 原主景點無損退回 alternatives[] 第一筆（保留其名稱、座標、地址、分類、備註）
 */
export function swapPlaceWithAlternative(place, altId) {
    if (!place || typeof place !== 'object' || !altId) return place;
    const existing = Array.isArray(place.alternatives) ? place.alternatives : [];
    const target = existing.find((a) => a && a.id === altId);
    if (!target) return place;

    const demotedOriginal = {
        id: `alt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: String(place.name || '').trim(),
        lat: toSafeCoord(place.lat),
        lng: toSafeCoord(place.lng),
        address: String(place.address || '').trim(),
        category: String(place.category || '').trim(),
        notes: String(place.notes || '').trim(),
        votes: [],
    };

    const remainingAlts = existing.filter((a) => a && a.id !== altId);
    const nextLat = toSafeCoord(target.lat);
    const nextLng = toSafeCoord(target.lng);

    return {
        ...place,
        name: target.name,
        lat: nextLat,
        lng: nextLng,
        address: target.address || '',
        category: target.category || place.category || '',
        notes: target.notes || '',
        // 保留時間、停留、鎖定與排序
        time: place.time,
        durationMin: place.durationMin ?? null,
        isLocked: Boolean(place.isLocked),
        orderIndex: place.orderIndex,
        alternatives: [demotedOriginal, ...remainingAlts],
    };
}

/**
 * 選出單一景點最推薦的 Plan B（票數最高優先，平手取第一筆）
 */
export function pickRecommendedAlternative(place) {
    const alts = Array.isArray(place?.alternatives) ? place.alternatives.filter(Boolean) : [];
    if (alts.length === 0) return null;
    let best = alts[0];
    let bestVotes = Array.isArray(best.votes) ? best.votes.length : 0;
    for (let i = 1; i < alts.length; i += 1) {
        const v = Array.isArray(alts[i].votes) ? alts[i].votes.length : 0;
        if (v > bestVotes) {
            best = alts[i];
            bestVotes = v;
        }
    }
    return best;
}

/**
 * F2：依當日降雨機率與景點 alternatives 建立雨天 Plan B 預覽切換清單
 */
export function buildRainyDaySwapPlan(places = [], weather = null, threshold = 60) {
    const rainProb = Number(weather?.rainProb ?? 0);
    const isRainy = Number.isFinite(rainProb) && rainProb >= threshold;
    const candidates = [];
    for (const place of (places || [])) {
        const recommendedAlt = pickRecommendedAlternative(place);
        if (!recommendedAlt) continue;
        candidates.push({
            place,
            recommendedAlt,
            allAlts: place.alternatives.filter(Boolean),
        });
    }
    return {
        isRainy,
        rainProb,
        candidates,
    };
}

/**
 * F2：批次套用使用者勾選的 Plan B 切換，並回傳原子性復原所需快照
 */
export function applyBatchPlanBSwap(places = [], selections = []) {
    const selMap = new Map(
        (selections || [])
            .filter((s) => s?.placeId && s?.altId)
            .map((s) => [s.placeId, s.altId])
    );
    const changedItems = [];
    const nextPlaces = (places || []).map((p) => {
        const altId = selMap.get(p.id);
        if (!altId) return p;
        const swapped = swapPlaceWithAlternative(p, altId);
        if (swapped === p) return p;
        changedItems.push({ before: { ...p }, after: swapped });
        return swapped;
    });
    return {
        nextPlaces,
        changedItems,
    };
}
