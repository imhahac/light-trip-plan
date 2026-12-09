/**
 * authGuard.js
 * 統一多租戶與子金鑰授權守門員（F-01 / F-02 / F-07 修復模組）
 * - Fail-Closed：checkKeyAuthorization 僅服務 admin / subkey，遇 role === "user" 一律拒絕
 * - checkTripMemberAccess 統一處理 admin / subkey / user，並防止搶佔未遷移之舊 channels 表頻道
 */

/**
 * 檢查 Admin / Sub-Key 是否具備指定動作與通道之權限（Fail-Closed）
 */
export function checkKeyAuthorization(auth, requiredPermission, targetChannel = "default") {
  if (!auth?.ok) {
    return { allowed: false, status: auth?.status || 401, error: auth?.error || "未授權" };
  }
  if (auth.role === "admin") {
    return { allowed: true, memberRole: "owner" };
  }
  // F-01 縱深防禦：一般註冊用戶絕不可跳過 trip_members 檢查
  if (auth.role === "user") {
    return {
      allowed: false,
      status: 403,
      error: "權限不足 (403 Forbidden)：多租戶帳號須經旅程成員授權驗證",
    };
  }
  // Fail-Closed：子金鑰缺少 allowedChannels 欄位一律拒絕
  const channels = Array.isArray(auth.allowedChannels) ? auth.allowedChannels : [];
  if (!channels.includes("*") && !channels.includes(targetChannel)) {
    return {
      allowed: false,
      status: 403,
      error: `權限不足 (403 Forbidden)：子金鑰「${auth.label}」未獲授權存取通道 "${targetChannel}"`,
    };
  }
  const perms = auth.permissions || [];
  if (!perms.includes(requiredPermission) && !perms.includes("admin")) {
    return {
      allowed: false,
      status: 403,
      error: `權限不足 (403 Forbidden)：子金鑰「${auth.label}」缺少 "${requiredPermission}" 權限`,
    };
  }
  return { allowed: true };
}

/**
 * 統一多租戶旅程授權守門員（Admin / Sub-Key / User 皆走此單一入口）
 */
export async function checkTripMemberAccess(env, auth, channel, requiredPermission = "read") {
  if (!auth?.ok) return { allowed: false, status: 401, error: "未授權存取" };
  if (auth.role === "admin") return { allowed: true, memberRole: "owner" };
  if (auth.role === "subkey") return checkKeyAuthorization(auth, requiredPermission, channel);

  // _global 為管理員／子金鑰共享空間，一般多租戶用戶請使用隔離的 /api/v1/user/global
  if (String(channel || "").startsWith("_")) {
    return { allowed: false, status: 403, error: "權限不足：一般用戶不可存取系統保留頻道 (403)" };
  }

  if (!env?.TRIPS_DB || !auth.userId) {
    return { allowed: false, status: 403, error: "權限不足 (403)" };
  }

  let trip = await env.TRIPS_DB.prepare(
    "SELECT id, owner_id FROM trips WHERE id = ? OR legacy_channel = ? LIMIT 1"
  ).bind(channel, channel).first();

  if (!trip) {
    // F-02 修復：若舊 channels 表或尚未懶遷移的 KV 空間已存在同名歷史頻道，嚴禁一般用戶自動搶佔成為 owner
    try {
      const legacyRow = await env.TRIPS_DB.prepare(
        "SELECT channel FROM channels WHERE channel = ?"
      ).bind(channel).first();
      if (legacyRow) {
        return {
          allowed: false,
          status: 403,
          error: `權限不足：頻道「${channel}」為既有歷史頻道，需由管理員加入成員後方可存取 (403)`,
        };
      }
    } catch {
      // 測試或純新表環境無 channels 表時略過
    }
    if (env.SHARED_TRIPS && typeof env.SHARED_TRIPS.get === "function") {
      try {
        const legacyKv = await env.SHARED_TRIPS.get(`api_sync:${channel}`);
        if (legacyKv) {
          return {
            allowed: false,
            status: 403,
            error: `權限不足：頻道「${channel}」為既有歷史頻道，需由管理員加入成員後方可存取 (403)`,
          };
        }
      } catch {
        // KV 讀取異常時略過
      }
    }

    if (requiredPermission === "write") {
      const nowIso = new Date().toISOString();
      const insRes = await env.TRIPS_DB.prepare(
        `INSERT OR IGNORE INTO trips (id, legacy_channel, title, revision, owner_id, created_at, updated_at)
         VALUES (?, ?, ?, 0, ?, ?, ?)`
      ).bind(channel, channel, channel, auth.userId, nowIso, nowIso).run();
      if (Number(insRes?.meta?.changes || 0) >= 1) {
        await env.TRIPS_DB.prepare(
          `INSERT OR IGNORE INTO trip_members (trip_id, user_id, role, joined_at)
           VALUES (?, ?, 'owner', ?)`
        ).bind(channel, auth.userId, nowIso).run();
        return { allowed: true, memberRole: "owner" };
      }
      // 併發競態：另一請求剛搶先建立 trips，改為重查並走正常成員授權驗證，杜絕重複 owner
      trip = await env.TRIPS_DB.prepare(
        "SELECT id, owner_id FROM trips WHERE id = ?"
      ).bind(channel).first();
      if (!trip) {
        return { allowed: false, status: 403, error: `權限不足：無法建立旅程「${channel}」(403)` };
      }
    } else {
      return { allowed: false, status: 403, error: `權限不足：您尚未加入旅程「${channel}」(403)` };
    }
  }

  if (trip.owner_id === auth.userId) {
    return { allowed: true, memberRole: "owner" };
  }
  const member = await env.TRIPS_DB.prepare(
    "SELECT role FROM trip_members WHERE trip_id = ? AND user_id = ?"
  ).bind(trip.id, auth.userId).first();
  if (!member) {
    return { allowed: false, status: 403, error: `權限不足：您無權存取旅程「${channel}」(403)` };
  }
  const role = member.role || "viewer";
  if (requiredPermission === "read") return { allowed: true, memberRole: role };
  if ((requiredPermission === "write" || requiredPermission === "delete") && (role === "owner" || role === "editor")) {
    return { allowed: true, memberRole: role };
  }
  if (requiredPermission === "admin" && role === "owner") {
    return { allowed: true, memberRole: role };
  }
  return { allowed: false, status: 403, error: `權限不足：您的角色 (${role}) 無法執行「${requiredPermission}」(403)` };
}
