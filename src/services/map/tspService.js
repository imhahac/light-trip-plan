/**
 * tspService.js
 * 啟發式路徑排序演算法 (Nearest Neighbour + 2-opt TSP Optimizer)
 * 用於一日多個景點的最佳順序排序，顯著減少行車與步行繞路距離。
 *
 * 支援業務限制：
 * 1. 起點飯店錨點 (isAnchorStart) 恆固定於第 1 個。
 * 2. 終點飯店錨點 (isAnchorEnd) 恆固定於最後 1 個。
 * 3. 鎖定景點 (isLocked) 保持在原指定索引位置不變。
 */

import { getDistanceFromLatLonInKm } from '../../utils/geoUtils';

function calcDistance(p1, p2) {
    if (!p1 || !p2) return 0;
    const dist = getDistanceFromLatLonInKm(p1.lat, p1.lng, p2.lat, p2.lng);
    return dist != null ? dist : 0;
}

export function calculateTotalRouteDistance(places) {
    if (!places || places.length < 2) return 0;
    let total = 0;
    for (let i = 0; i < places.length - 1; i++) {
        total += calcDistance(places[i], places[i + 1]);
    }
    return Math.round(total * 100) / 100; // 保留兩位小數 (km)
}

/**
 * 2-opt 路徑最佳化
 * @param {Array<Object>} places
 * @param {number} maxIterations
 * @returns {{ optimizedPlaces: Array<Object>, originalDistance: number, optimizedDistance: number, improvedKm: number }}
 */
export function optimizeRouteWith2Opt(places, maxIterations = 500) {
    if (!places || places.length <= 2) {
        const d = calculateTotalRouteDistance(places);
        return {
            optimizedPlaces: places ? [...places] : [],
            originalDistance: d,
            optimizedDistance: d,
            improvedKm: 0
        };
    }

    const n = places.length;
    const originalDistance = calculateTotalRouteDistance(places);
    let route = [...places];

    // 判斷哪些 index 是不可動的 (起點、迄點、或被使用者顯式鎖定的 index)
    const isFixed = (idx) => {
        if (idx === 0 && route[0]?.isAnchorStart) return true;
        if (idx === n - 1 && route[n - 1]?.isAnchorEnd) return true;
        return Boolean(route[idx]?.isLocked);
    };

    const unlockedIndices = [];
    for (let idx = 0; idx < n; idx++) {
        if (!isFixed(idx)) unlockedIndices.push(idx);
    }

    if (unlockedIndices.length < 2) {
        return {
            optimizedPlaces: route,
            originalDistance,
            optimizedDistance: originalDistance,
            improvedKm: 0,
        };
    }

    const totalExactDistance = (arr) => {
        let sum = 0;
        for (let i = 0; i < arr.length - 1; i++) {
            sum += calcDistance(arr[i], arr[i + 1]);
        }
        return sum;
    };

    // ── 1. 同時支援區段 2-opt 翻轉與跨鎖定點槽位交換（全程計算含鎖定點前後銜接之真實總距） ──
    let currentTotal = totalExactDistance(route);
    let iteration = 0;
    let improved = true;

    while (improved && iteration < maxIterations) {
        improved = false;
        iteration++;

        // (a) 針對連續未鎖定區間進行經典 2-opt 翻轉
        for (let i = 0; i < n - 1; i++) {
            if (isFixed(i)) continue;
            for (let k = i + 1; k < n; k++) {
                if (isFixed(k)) break; // 遇到鎖定點即停止延伸此連續區段

                const candidate = [...route];
                const reversed = candidate.slice(i, k + 1).reverse();
                candidate.splice(i, k - i + 1, ...reversed);
                const candDist = totalExactDistance(candidate);

                if (candDist < currentTotal - 0.001) {
                    route = candidate;
                    currentTotal = candDist;
                    improved = true;
                    break;
                }
            }
            if (improved) break;
        }

        if (improved) continue;

        // (b) 跨鎖定槽位兩兩交換（例如鎖定預約餐廳在 slot 2，可交換 slot 1 與 slot 3 降低總折返距離）
        for (let a = 0; a < unlockedIndices.length - 1; a++) {
            for (let b = a + 1; b < unlockedIndices.length; b++) {
                const idxA = unlockedIndices[a];
                const idxB = unlockedIndices[b];
                const candidate = [...route];
                const tmp = candidate[idxA];
                candidate[idxA] = candidate[idxB];
                candidate[idxB] = tmp;
                const candDist = totalExactDistance(candidate);

                if (candDist < currentTotal - 0.001) {
                    route = candidate;
                    currentTotal = candDist;
                    improved = true;
                    break;
                }
            }
            if (improved) break;
        }
    }

    const optimizedDistance = calculateTotalRouteDistance(route);
    const improvedKm = Math.round((originalDistance - optimizedDistance) * 100) / 100;

    return {
        optimizedPlaces: route,
        originalDistance,
        optimizedDistance,
        improvedKm: Math.max(0, improvedKm)
    };
}
