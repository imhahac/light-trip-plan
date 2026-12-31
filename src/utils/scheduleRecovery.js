/**
 * scheduleRecovery.js
 * F18：智慧「雨天／延誤一鍵應變重排 (One-Tap Recovery)」
 * - 嚴格保護已鎖定（isLocked）關鍵節點（如新幹線、餐廳訂位）不被誤移
 */

import { isCancelledItem } from '@shared';
import { parseTimeToMinutes } from './dateHelpers';

function formatMinutesHHmm(totalMin) {
    const clamped = ((Math.round(totalMin) % 1440) + 1440) % 1440;
    const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
    const mm = String(clamped % 60).padStart(2, '0');
    return `${hh}:${mm}`;
}

/**
 * 延誤應變模擬：將未鎖定站點往後順延 delayMinutes 分鐘，並偵測是否撞上後續鎖定站點
 */
export function computeDelayRecovery(places = [], delayMinutes = 30) {
    const safeDelay = Math.max(0, Math.min(360, Math.round(Number(delayMinutes) || 0)));
    const sorted = [...(Array.isArray(places) ? places : [])]
        .filter((p) => p && !isCancelledItem(p))
        .sort((a, b) => (Number(a.orderIndex) || 0) - (Number(b.orderIndex) || 0));

    const updated = [];
    const collisions = [];
    let lastEndMin = null;

    for (const p of sorted) {
        const startMin = parseTimeToMinutes(p.time);
        const dur = Number(p.durationMin) > 0 ? Number(p.durationMin) : 60;
        if (p.isLocked) {
            if (lastEndMin !== null && startMin !== null && lastEndMin > startMin) {
                collisions.push({
                    placeId: p.id,
                    name: p.name,
                    lockedTime: p.time,
                    expectedArrival: formatMinutesHHmm(lastEndMin),
                    overlapMinutes: lastEndMin - startMin,
                });
            }
            updated.push({ ...p, shifted: false });
            if (startMin !== null) lastEndMin = startMin + dur;
            continue;
        }
        if (startMin !== null && safeDelay > 0) {
            const shiftedStart = Math.max(startMin + safeDelay, lastEndMin ?? 0);
            updated.push({
                ...p,
                originalTime: p.time,
                time: formatMinutesHHmm(shiftedStart),
                shifted: true,
            });
            lastEndMin = shiftedStart + dur;
        } else {
            updated.push({ ...p, shifted: false });
        }
    }

    return {
        delayMinutes: safeDelay,
        updatedPlaces: updated,
        shiftedCount: updated.filter((x) => x.shifted).length,
        collisions,
    };
}

/**
 * 雨天應變提案：偵測當日所有具備室內/替代 Plan B 的站點，產生一鍵替換清單
 */
export function computeRainyRecovery(places = []) {
    const list = (Array.isArray(places) ? places : []).filter((p) => p && !isCancelledItem(p));
    const proposals = [];
    for (const p of list) {
        const alts = Array.isArray(p.alternatives) ? p.alternatives : [];
        if (alts.length === 0) continue;
        // 優先挑投票最高或標註室內的備案
        const ranked = [...alts].sort((a, b) => {
            const aIndoor = /室內|美術館|博物館|百貨|商場|購物|indoor|museum|mall/i.test(`${a.name || ''} ${a.notes || ''}`) ? 1 : 0;
            const bIndoor = /室內|美術館|博物館|百貨|商場|購物|indoor|museum|mall/i.test(`${b.name || ''} ${b.notes || ''}`) ? 1 : 0;
            if (bIndoor !== aIndoor) return bIndoor - aIndoor;
            return (Array.isArray(b.votes) ? b.votes.length : 0) - (Array.isArray(a.votes) ? a.votes.length : 0);
        });
        proposals.push({
            placeId: p.id,
            placeName: p.name,
            recommendedAlt: ranked[0],
        });
    }
    return proposals;
}
