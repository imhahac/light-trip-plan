/**
 * memberFilter.js
 * 多人分組「成員標籤 ＋ 視角篩選」純函式領域引擎
 * - 100% 向下相容：未設定 members / travellers（空陣列或 undefined）一律視為「全體」
 * - 支援跨元件合併可用成員清單、視角過濾、不同分組不誤報時間衝突、以及篩選狀態下無損合併排序結果
 */

export const ALL_MEMBERS_VALUE = 'all';

/**
 * 將成員清單標準化（去除空白、去重、最多 20 人）
 * @param {string[]|string|null|undefined} raw
 * @returns {string[]}
 */
export function normalizeMembers(raw) {
    if (!raw) return [];
    const list = Array.isArray(raw)
        ? raw
        : typeof raw === 'string'
            ? raw.split(/[,，、\n]/)
            : [];
    const seen = new Set();
    const out = [];
    for (const item of list) {
        const clean = String(item || '').trim().slice(0, 24);
        if (!clean || clean === ALL_MEMBERS_VALUE || clean === '全體') continue;
        if (seen.has(clean)) continue;
        seen.add(clean);
        out.push(clean);
        if (out.length >= 20) break;
    }
    return out;
}

/**
 * 取得單筆項目（place / ticket / activity / reservation）的成員標籤清單
 * 空陣列代表「全體成員共用」
 * @param {Object|null|undefined} item
 * @returns {string[]}
 */
export function getItemMembers(item) {
    if (!item || typeof item !== 'object') return [];
    return normalizeMembers(item.members ?? item.travellers);
}

/**
 * 從旅程設定與所有項目中收集不重複的可用成員清單（保留 trip.members 順序優先）
 */
export function collectAvailableMembers({
    trip = null,
    places = [],
    tickets = [],
    activities = [],
    reservations = [],
} = {}) {
    const seen = new Set();
    const result = [];
    const addAll = (arr) => {
        for (const name of normalizeMembers(arr)) {
            if (!seen.has(name)) {
                seen.add(name);
                result.push(name);
            }
        }
    };

    addAll(trip?.members);
    (Array.isArray(places) ? places : []).forEach((p) => addAll(getItemMembers(p)));
    (Array.isArray(tickets) ? tickets : []).forEach((t) => addAll(getItemMembers(t)));
    (Array.isArray(activities) ? activities : []).forEach((a) => addAll(getItemMembers(a)));
    (Array.isArray(reservations) ? reservations : []).forEach((r) => addAll(getItemMembers(r)));
    return result;
}

/**
 * 判斷單筆項目是否應顯示於指定成員視角
 * - activeMember === 'all'（或空值）：全部顯示
 * - 項目未指定成員（空陣列 = 全體）：於所有視角皆顯示
 * - 項目已指定成員：僅在 activeMember 包含於成員標籤內時顯示
 */
export function matchesMemberPerspective(item, activeMember = ALL_MEMBERS_VALUE) {
    const target = String(activeMember || ALL_MEMBERS_VALUE).trim();
    if (!target || target === ALL_MEMBERS_VALUE) return true;
    const tags = getItemMembers(item);
    if (tags.length === 0) return true;
    return tags.includes(target);
}

/**
 * 依指定成員視角篩選陣列
 */
export function filterItemsByMember(items = [], activeMember = ALL_MEMBERS_VALUE) {
    if (!Array.isArray(items)) return [];
    const target = String(activeMember || ALL_MEMBERS_VALUE).trim();
    if (!target || target === ALL_MEMBERS_VALUE) return items;
    return items.filter((item) => matchesMemberPerspective(item, target));
}

/**
 * 判斷兩筆行程是否屬於「互不重疊的分組」（例如 ['小明'] vs ['小華']）
 * 若為互不重疊分組，在「全體」視角下不應互相觸發時間倒掛或趕路警示
 */
export function areDisjointMemberGroups(itemA, itemB) {
    const membersA = getItemMembers(itemA);
    const membersB = getItemMembers(itemB);
    if (membersA.length === 0 || membersB.length === 0) return false;
    const setA = new Set(membersA);
    return !membersB.some((m) => setA.has(m));
}

/**
 * 在套用成員視角篩選狀態下更新當日景點順序／時間時，無損保留被隱藏的其他成員景點，杜絕資料遺失
 * @param {Array<Object>} fullDayPlaces - 當日完整景點陣列
 * @param {Array<Object>} updatedVisiblePlaces - 僅針對目前可見景點完成排序/重算後的新陣列
 * @param {string} activeMember - 目前視角成員
 * @returns {Array<Object>} 合併後且重新編號 orderIndex 的完整當日景點陣列
 */
export function mergeFilteredDayPlaces(fullDayPlaces = [], updatedVisiblePlaces = [], activeMember = ALL_MEMBERS_VALUE) {
    const target = String(activeMember || ALL_MEMBERS_VALUE).trim();
    if (!target || target === ALL_MEMBERS_VALUE) {
        return updatedVisiblePlaces.map((p, idx) => ({ ...p, orderIndex: idx }));
    }
    const visibleIds = new Set(updatedVisiblePlaces.map((p) => p.id));
    const hiddenPlaces = (Array.isArray(fullDayPlaces) ? fullDayPlaces : []).filter(
        (p) => !matchesMemberPerspective(p, target) && !visibleIds.has(p.id)
    );
    return [...updatedVisiblePlaces, ...hiddenPlaces].map((p, idx) => ({ ...p, orderIndex: idx }));
}
