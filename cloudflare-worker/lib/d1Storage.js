/**
 * d1Storage.js
 * Cloudflare D1 trips / trip_items 唯一真相來源 (SSOT) 儲存層與原子 CAS 引擎
 * - 舊版 KV Inbox 重播已抽離至 ./kvLegacyReplay.js（TD-07）
 * - 子金鑰註冊表已抽離至 ./d1SubKeysRepo.js（TD-09）
 * - JSDoc DTO 型別合約定義於 ./types.js（TD-10）
 */

import {
  IDEM_TTL_MS,
  auditLog,
  parseJsonSafe,
  mergeIngestPayload,
  summarizeIngestPayload,
} from "./sharedUtils.js";
import {
  replayChannelInbox,
  loadSubKeysRegistry,
  saveSubKeysRegistry,
} from "./kvLegacyReplay.js";
import {
  d1EnsureSubKeysMigrated,
  d1FindSubKeyByHash,
  d1ListSubKeys,
  d1CreateSubKey,
  d1RevokeSubKey,
} from "./d1SubKeysRepo.js";

async function d1ReadChannel(env, channel) {
  if (!env?.TRIPS_DB) {
    return { payload: null, revision: 0, updatedAt: null, snapshotId: null, tombstones: [] };
  }
  const hasTrip = await env.TRIPS_DB.prepare("SELECT id FROM trips WHERE id = ?").bind(channel).first();
  if (!hasTrip) {
    const legacyCh = await env.TRIPS_DB.prepare("SELECT channel FROM channels WHERE channel = ?").bind(channel).first();
    if (!legacyCh) {
      let hasKv = false;
      if (env.SHARED_TRIPS) {
        const kvState = await replayChannelInbox(env.SHARED_TRIPS, channel);
        hasKv = Boolean(kvState && kvState.revision > 0 && kvState.payload);
      }
      if (!hasKv) {
        return { payload: null, revision: 0, updatedAt: null, snapshotId: null, tombstones: [] };
      }
    }
  }
  const init = await ensureTripItemsInitialized(env, channel);
  if (!init.ok || !init.trip) {
    return { payload: null, revision: 0, updatedAt: null, snapshotId: null, tombstones: [] };
  }
  const assembled = await assembleChannelPayloadFromTripItems(env, channel);
  if (!assembled.payload && assembled.revision === 0) {
    return { payload: null, revision: 0, updatedAt: null, snapshotId: null, tombstones: [] };
  }
  return {
    payload: assembled.payload || {},
    revision: assembled.revision,
    updatedAt: assembled.updatedAt,
    snapshotId: assembled.snapshotId,
    tombstones: assembled.tombstones,
  };
}

function hasNewlyAddedMeetingPoint(prevTrip, nextTrip) {
  const nextList = Array.isArray(nextTrip?.meetingPoints) ? nextTrip.meetingPoints : [];
  if (nextList.length === 0) return false;
  const prevList = Array.isArray(prevTrip?.meetingPoints) ? prevTrip.meetingPoints : [];
  const keyOf = (m) => {
    if (!m || typeof m !== "object") return "";
    if (m.id != null && String(m.id).trim() !== "") return `id:${String(m.id).trim()}`;
    return `geo:${String(m.name || "").trim()}:${m.lat ?? ""}:${m.lng ?? ""}`;
  };
  const prevKeys = new Set(prevList.map(keyOf).filter(Boolean));
  return nextList.some((m) => {
    const k = keyOf(m);
    return Boolean(k) && !prevKeys.has(k);
  });
}

async function d1WriteChannel(env, { channel, normalizedInput, mode, idempotencyKey, snapshotId, updatedAt, baseRevision = null, actor = "ingest", ownerId = null }) {
  if (idempotencyKey) {
    const idemRow = await env.TRIPS_DB.prepare(
      "SELECT response_json FROM idempotency_keys WHERE channel = ? AND idem_key = ?"
    ).bind(channel, idempotencyKey).first();
    if (idemRow?.response_json) {
      const cached = parseJsonSafe(idemRow.response_json, null);
      if (cached) {
        return { deduplicated: true, cachedResponse: { ...cached, deduplicated: true } };
      }
    }
  }

  const init = await ensureTripItemsInitialized(env, channel, { ownerId });
  if (!init.ok) {
    throw new Error(init.error || "無法初始化 trips 主表");
  }
  const currentRevision = Number(init.trip?.revision || 0);

  if (baseRevision !== null && Number.isFinite(baseRevision) && currentRevision !== baseRevision) {
    return { conflict: true, currentRevision };
  }

  const currentState = await assembleChannelPayloadFromTripItems(env, channel);
  const currentPayload = currentState.payload || {};
  const mergedPayload = mergeIngestPayload(currentPayload, normalizedInput, mode);
  const nextRevision = currentRevision + 1;
  const nowIso = updatedAt || new Date().toISOString();

  const tripTitle = String(mergedPayload?.trip?.title || mergedPayload?.title || "").trim().slice(0, 120);

  // CR-P0-2：先預檢全部項目大小（>90KB 直接回 413，絕不遞增版號或在 replace 模式下靜默清空舊資料）
  const oversizeTarget = findOversizedTripItem(mergedPayload, currentState.tripItemId || "default");
  if (oversizeTarget) {
    const err = new Error(`單筆資料超過 90KB 上限 (${oversizeTarget.type}:${oversizeTarget.id}, ${oversizeTarget.bytes} bytes)`);
    err.status = 413;
    throw err;
  }

  // 先驗證與寫入 trip_items，若為單批 <= 79 句則併入同一個原子 db.batch()（含條件式 UPDATE trips SET revision）
  const itemWriteRes = await writePayloadToTripItems(env, channel, mergedPayload, nextRevision, nowIso, {
    isReplace: mode === "replace",
    snapshotId,
    previousSnapshotId: currentState.snapshotId,
    existingItemJsonMap: currentState.itemJsonMap,
    existingTripItemId: currentState.tripItemId,
    actor,
    tripRevisionCas: {
      expectedRevision: currentRevision,
      nextRevision,
      tripTitle,
      channel,
    },
  });
  if (itemWriteRes?.conflict) {
    return { conflict: true, currentRevision };
  }
  const appliedOps = itemWriteRes?.appliedOps || [];

  const responseObj = {
    success: true,
    channel,
    mode,
    revision: nextRevision,
    updatedAt: nowIso,
    ...(snapshotId
      ? {
          snapshotId,
          magicImportQuery: `?magic=${snapshotId}`,
          shareViewQuery: `?view=${snapshotId}`,
        }
      : {}),
    summary: summarizeIngestPayload(mergedPayload),
  };

  if (idempotencyKey) {
    await env.TRIPS_DB.prepare(
      `INSERT OR REPLACE INTO idempotency_keys (channel, idem_key, revision, response_json, created_at)
       VALUES (?, ?, ?, ?, ?)`
    ).bind(channel, idempotencyKey, nextRevision, JSON.stringify(responseObj), Date.now()).run();
  }

  const meetingPointAdded = hasNewlyAddedMeetingPoint(currentPayload?.trip, mergedPayload?.trip);

  return {
    conflict: false,
    deduplicated: false,
    mergedPayload,
    nextRevision,
    appliedOps,
    meetingPointAdded,
    responseObj,
  };
}

async function d1DeleteItem(env, { channel, targetType, targetId, deletedAt, actor = "ingest_delete" }) {
  const init = await ensureTripItemsInitialized(env, channel);
  if (!init.ok) return { conflict: true };

  const itemType = CHANNEL_KEY_TO_ITEM_TYPE[targetType] || targetType;
  if (!ALLOWED_TRIP_ITEM_TYPES.has(itemType)) {
    return { conflict: true };
  }

  const nowIso = deletedAt || new Date().toISOString();
  const targetStr = String(targetId);
  const existingTarget = await env.TRIPS_DB.prepare(
    "SELECT item_id FROM trip_items WHERE trip_id = ? AND item_type = ? AND item_id = ? AND deleted = 0"
  ).bind(channel, itemType, targetStr).first().catch(() => null);
  const nextRevision = Number(init.trip?.revision || 0) + 1;

  const stmts = [
    env.TRIPS_DB.prepare(
      "UPDATE trips SET revision = revision + 1, updated_at = ? WHERE id = ?"
    ).bind(nowIso, channel),
    env.TRIPS_DB.prepare(
      `INSERT INTO trip_items (trip_id, item_type, item_id, version, trip_revision, data_json, deleted, updated_by, updated_at)
       VALUES (?, ?, ?, 1, ?, '{}', 1, ?, ?)
       ON CONFLICT(trip_id, item_type, item_id) DO UPDATE SET
         version = version + 1,
         trip_revision = excluded.trip_revision,
         deleted = 1,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    ).bind(channel, itemType, targetStr, nextRevision, actor, nowIso),
  ];
  const appliedOps = [{ op: "delete", type: itemType, id: targetStr, tripRevision: nextRevision, existed: Boolean(existingTarget?.item_id) }];

  // 若刪除活動，同步軟刪除關聯的 place_<actId> 或 activityId = targetId 之景點（若存在）
  if (itemType === "activities") {
    const linkedPlaceId = `place_${targetId}`;
    const existingPlacesRes = await env.TRIPS_DB.prepare(
      `SELECT item_id FROM trip_items
       WHERE trip_id = ? AND item_type = 'places' AND deleted = 0
         AND (item_id = ? OR json_extract(data_json, '$.activityId') = ?)`
    ).bind(channel, linkedPlaceId, String(targetId)).all();
    for (const row of existingPlacesRes?.results || []) {
      const pid = String(row?.item_id || "");
      if (!pid) continue;
      stmts.push(
        env.TRIPS_DB.prepare(
          `UPDATE trip_items
           SET version = version + 1, trip_revision = ?, deleted = 1, updated_by = ?, updated_at = ?
           WHERE trip_id = ? AND item_type = 'places' AND item_id = ?`
        ).bind(nextRevision, actor, nowIso, channel, pid)
      );
      appliedOps.push({ op: "delete", type: "places", id: pid, tripRevision: nextRevision });
    }
  }

  await env.TRIPS_DB.batch(stmts);
  const assembled = await assembleChannelPayloadFromTripItems(env, channel);
  return { payload: assembled.payload || {}, revision: nextRevision, appliedOps };
}

async function d1ClearChannel(env, channel) {
  await env.TRIPS_DB.batch([
    env.TRIPS_DB.prepare("DELETE FROM channels WHERE channel = ?").bind(channel),
    env.TRIPS_DB.prepare("DELETE FROM tombstones WHERE channel = ?").bind(channel),
    env.TRIPS_DB.prepare("DELETE FROM idempotency_keys WHERE channel = ?").bind(channel),
  ]);
  // CR-P2-4：清除媒體與 trips 前先按 owner_id 讀取並扣回 users.storage_used_bytes，防空間配額永久虛胖
  try {
    const tripOwner = await env.TRIPS_DB.prepare("SELECT owner_id FROM trips WHERE id = ? OR legacy_channel = ?").bind(channel, channel).first();
    const mediaSum = await env.TRIPS_DB.prepare("SELECT COALESCE(SUM(size_bytes), 0) AS total_bytes FROM media_files WHERE channel = ?").bind(channel).first();
    const freedBytes = Number(mediaSum?.total_bytes || 0);
    if (tripOwner?.owner_id && freedBytes > 0) {
      await env.TRIPS_DB.prepare(
        "UPDATE users SET storage_used_bytes = MAX(0, storage_used_bytes - ?) WHERE id = ?"
      ).bind(freedBytes, tripOwner.owner_id).run();
    }
  } catch {
    // 忽略舊 schema 或欄位缺漏
  }
  // 雙表同步清理：同步刪除正規化 trips / trip_items，避免已清空頻道於 /ops 或 /channels 復活
  try {
    await env.TRIPS_DB.batch([
      env.TRIPS_DB.prepare("DELETE FROM trip_items WHERE trip_id = ?").bind(channel),
      env.TRIPS_DB.prepare("DELETE FROM trips WHERE id = ? OR legacy_channel = ?").bind(channel, channel),
    ]);
  } catch (err) {
    // 僅忽略尚未套用 0004 migration 之缺表／缺欄錯誤，其餘異常向上拋出以免靜默遺失所有旅程
    if (!/no such (table|column)/i.test(String(err?.message || err))) {
      throw err;
    }
  }
  // P1-5：多租戶完整級聯清除，防範頻道名稱重用時殘留舊成員權限、邀請碼、公開回顧與 R2 媒體
  const cascadeDeletes = [
    ["DELETE FROM trip_members WHERE trip_id = ?", [channel]],
    ["DELETE FROM trip_recap_links WHERE channel = ?", [channel]],
    ["DELETE FROM invite_codes WHERE trip_channel = ?", [channel]],
    ["DELETE FROM ws_tickets WHERE channel = ?", [channel]],
    ["DELETE FROM media_files WHERE channel = ?", [channel]],
    ["DELETE FROM trip_webhooks WHERE channel = ?", [channel]],
  ];
  for (const [sql, params] of cascadeDeletes) {
    try {
      await env.TRIPS_DB.prepare(sql).bind(...params).run();
    } catch {
      // 尚未套用對應 migration 時安全略過
    }
  }
  if (env.TRIP_MEDIA && typeof env.TRIP_MEDIA.list === "function" && typeof env.TRIP_MEDIA.delete === "function") {
    try {
      let cursor;
      do {
        const listed = await env.TRIP_MEDIA.list({ prefix: `media/${channel}/`, cursor });
        const keys = (listed?.objects || []).map((o) => o.key).filter(Boolean);
        if (keys.length > 0) {
          await env.TRIP_MEDIA.delete(keys);
        }
        cursor = listed?.truncated ? listed.cursor : undefined;
      } while (cursor);
    } catch {
      // 忽略 R2 清理異常，不中斷主清除流程
    }
  }
  if (env.TRIP_ROOMS && typeof env.TRIP_ROOMS.idFromName === "function" && typeof env.TRIP_ROOMS.get === "function") {
    try {
      const stub = env.TRIP_ROOMS.get(env.TRIP_ROOMS.idFromName(channel));
      await stub.fetch(`https://trip-room.internal/kick-all?channel=${encodeURIComponent(channel)}`, { method: "POST" });
    } catch {
      // 忽略 DO 連線異常，不中斷清除流程
    }
  }
  // 若 KV 仍有同頻道舊鍵一併清除，避免後續懶遷移復活已刪除頻道
  if (env.SHARED_TRIPS) {
    const keysToDelete = [`api_sync:${channel}`];
    if (typeof env.SHARED_TRIPS.list === "function") {
      const inboxPrefix = `api_inbox:${channel}:`;
      let cursor;
      do {
        const page = await env.SHARED_TRIPS.list({ prefix: inboxPrefix, cursor });
        if (Array.isArray(page?.keys)) {
          keysToDelete.push(...page.keys.map((k) => k.name));
        }
        cursor = page?.list_complete ? undefined : page?.cursor;
      } while (cursor);
    }
    await Promise.all(keysToDelete.map((k) => env.SHARED_TRIPS.delete(k)));
  }
}

/**
 * M2：單次 SQL 查詢取得特定租戶有權存取之頻道清單（取代全表掃描＋N+1 子請求，支援 >500 頻道零超限）
 */
async function d1ListChannelsForUser(env, userId) {
  if (!env?.TRIPS_DB || !userId) return [];
  const res = await env.TRIPS_DB.prepare(
    `SELECT DISTINCT ch FROM (
       SELECT COALESCE(legacy_channel, id) AS ch FROM trips WHERE owner_id = ?
       UNION
       SELECT trip_id AS ch FROM trip_members WHERE user_id = ?
     ) WHERE ch IS NOT NULL AND ch != '' AND ch NOT LIKE '\\_%' ESCAPE '\\'
     ORDER BY ch ASC`
  ).bind(String(userId), String(userId)).all();
  return (res?.results || []).map((r) => String(r.ch));
}

async function d1ListChannels(env) {
  const channels = new Set();
  const res = await env.TRIPS_DB.prepare("SELECT channel FROM channels ORDER BY channel ASC").all();
  for (const row of res?.results || []) {
    if (row?.channel && !String(row.channel).startsWith("_")) channels.add(row.channel);
  }
  // R-05: 同步合併 v0.4.0 正規化 trips 表的頻道，避免僅走 /ops 新建之旅程漏列
  try {
    const tripRes = await env.TRIPS_DB.prepare(
      "SELECT COALESCE(legacy_channel, id) AS channel FROM trips ORDER BY channel ASC"
    ).all();
    for (const row of tripRes?.results || []) {
      if (row?.channel && !String(row.channel).startsWith("_")) channels.add(row.channel);
    }
  } catch {
    // 舊資料庫尚未套用 0004 migration 時安全略過
  }
  // 合併尚未懶遷移的 KV 頻道名稱，確保清單完整（排除 _ 開頭之全域系統頻道）
  if (env.SHARED_TRIPS && typeof env.SHARED_TRIPS.list === "function") {
    for (const prefix of ["api_sync:", "api_inbox:"]) {
      let cursor;
      do {
        const page = await env.SHARED_TRIPS.list({ prefix, cursor });
        for (const k of page?.keys || []) {
          const name = k.name || "";
          if (name.startsWith("api_sync:")) {
            const ch = name.slice("api_sync:".length);
            if (ch && !ch.startsWith("_")) channels.add(ch);
          } else if (name.startsWith("api_inbox:")) {
            const ch = name.slice("api_inbox:".length).split(":")[0];
            if (ch && !ch.startsWith("_")) channels.add(ch);
          }
        }
        cursor = page?.list_complete ? undefined : page?.cursor;
      } while (cursor);
    }
  }
  return Array.from(channels).sort();
}

/**
 * R-05 + R-06：以 SQLite 原生 json_extract 一次取出 channels 與 trips 兩表的輕量旅程摘要
 * （零 JS 大檔 JSON.parse，確保 Workers Free 10ms CPU 充裕）
 */
async function d1ListChannelsWithMeta(env, onlyChannels = null) {
  const byChannel = new Map();
  const scopedList = Array.isArray(onlyChannels)
    ? Array.from(new Set(onlyChannels.map((c) => String(c || "").trim()).filter((c) => c && !c.startsWith("_"))))
    : null;
  if (scopedList && scopedList.length === 0) return [];

  // 1. 讀取 channels 表（若指定租戶白名單則僅查詢該用戶頻道，避免跨租戶全表掃描）
  // D1 單句綁定參數硬上限為 100，後續 trips 查詢同時綁定 chunk 兩次 (2 * 45 = 90 <= 100)
  const chChunks = scopedList ? [] : [null];
  if (scopedList) {
    for (let i = 0; i < scopedList.length; i += 45) chChunks.push(scopedList.slice(i, i + 45));
  }
  for (const chunk of chChunks) {
    const stmt = chunk
      ? env.TRIPS_DB.prepare(
          `SELECT channel, revision, updated_at,
                  json_extract(payload_json, '$.trip.title') AS title,
                  json_extract(payload_json, '$.trip.startDate') AS start_date,
                  json_extract(payload_json, '$.trip.endDate') AS end_date
           FROM channels
           WHERE channel IN (${chunk.map(() => "?").join(",")})
           ORDER BY channel ASC`
        ).bind(...chunk)
      : env.TRIPS_DB.prepare(
          `SELECT channel, revision, updated_at,
                  json_extract(payload_json, '$.trip.title') AS title,
                  json_extract(payload_json, '$.trip.startDate') AS start_date,
                  json_extract(payload_json, '$.trip.endDate') AS end_date
           FROM channels
           ORDER BY channel ASC`
        );
    const chRes = await stmt.all();
    for (const row of chRes?.results || []) {
      const ch = String(row?.channel || "").trim();
      if (!ch || ch.startsWith("_")) continue;
      byChannel.set(ch, {
        channel: ch,
        title: String(row?.title || "").trim(),
        startDate: String(row?.start_date || "").trim(),
        endDate: String(row?.end_date || "").trim(),
        revision: Number(row?.revision) || 0,
        updatedAt: row?.updated_at || null,
      });
    }
  }

  // 2. 合併 v0.4.0+ 唯一主庫 trips 表（並從 trip_items[item_type='trips'] 取出 startDate / endDate 摘要）
  try {
    for (const chunk of chChunks) {
      const stmt = chunk
        ? env.TRIPS_DB.prepare(
            `SELECT COALESCE(t.legacy_channel, t.id) AS channel,
                    t.title,
                    t.revision,
                    t.updated_at,
                    t.owner_id,
                    (SELECT json_extract(ti.data_json, '$.startDate') FROM trip_items ti WHERE ti.trip_id = t.id AND ti.item_type = 'trips' AND ti.deleted = 0 ORDER BY ti.updated_at DESC LIMIT 1) AS start_date,
                    (SELECT json_extract(ti.data_json, '$.endDate') FROM trip_items ti WHERE ti.trip_id = t.id AND ti.item_type = 'trips' AND ti.deleted = 0 ORDER BY ti.updated_at DESC LIMIT 1) AS end_date
             FROM trips t
             WHERE t.id IN (${chunk.map(() => "?").join(",")}) OR t.legacy_channel IN (${chunk.map(() => "?").join(",")})
             ORDER BY channel ASC`
          ).bind(...chunk, ...chunk)
        : env.TRIPS_DB.prepare(
            `SELECT COALESCE(t.legacy_channel, t.id) AS channel,
                    t.title,
                    t.revision,
                    t.updated_at,
                    t.owner_id,
                    (SELECT json_extract(ti.data_json, '$.startDate') FROM trip_items ti WHERE ti.trip_id = t.id AND ti.item_type = 'trips' AND ti.deleted = 0 ORDER BY ti.updated_at DESC LIMIT 1) AS start_date,
                    (SELECT json_extract(ti.data_json, '$.endDate') FROM trip_items ti WHERE ti.trip_id = t.id AND ti.item_type = 'trips' AND ti.deleted = 0 ORDER BY ti.updated_at DESC LIMIT 1) AS end_date
             FROM trips t
             ORDER BY channel ASC`
          );
      const tripRes = await stmt.all();
      for (const row of tripRes?.results || []) {
        const ch = String(row?.channel || "").trim();
        if (!ch || ch.startsWith("_")) continue;
        const prev = byChannel.get(ch);
        const rev = Number(row?.revision) || 0;
        const ownerId = String(row?.owner_id || prev?.ownerId || "").trim();
        if (!prev || rev >= prev.revision) {
          byChannel.set(ch, {
            channel: ch,
            title: String(row?.title || prev?.title || "").trim(),
            startDate: String(row?.start_date || prev?.startDate || "").trim(),
            endDate: String(row?.end_date || prev?.endDate || "").trim(),
            revision: Math.max(rev, prev?.revision || 0),
            updatedAt: row?.updated_at || prev?.updatedAt || null,
            ownerId,
          });
        } else if (ownerId && !prev.ownerId) {
          prev.ownerId = ownerId;
        }
      }
    }
  } catch (err) {
    // 僅忽略尚未套用 0004 migration 之缺表／缺欄錯誤，其餘異常向上拋出以免靜默遺失所有旅程
    if (!/no such (table|column)/i.test(String(err?.message || err))) {
      throw err;
    }
  }

  // 3. 僅非租戶受限查詢且 KV 有綁定時才補上尚未遷移之 KV 頻道（避免重複掃描 D1 channels/trips）
  if (!scopedList && env.SHARED_TRIPS && typeof env.SHARED_TRIPS.list === "function") {
    for (const prefix of ["api_sync:", "api_inbox:"]) {
      let cursor;
      do {
        const page = await env.SHARED_TRIPS.list({ prefix, cursor });
        for (const k of page?.keys || []) {
          const name = k.name || "";
          const ch = name.startsWith("api_sync:")
            ? name.slice("api_sync:".length)
            : (name.startsWith("api_inbox:") ? name.slice("api_inbox:".length).split(":")[0] : "");
          if (ch && !ch.startsWith("_") && !byChannel.has(ch)) {
            byChannel.set(ch, {
              channel: ch,
              title: "",
              startDate: "",
              endDate: "",
              revision: 0,
              updatedAt: null,
              ownerId: "",
            });
          }
        }
        cursor = page?.list_complete ? undefined : page?.cursor;
      } while (cursor);
    }
  }

  // 4. 獨立批次補齊擁有者顯示名稱（絕不回傳 Email；未套用 0005 migration 無 users 表時安全降級）
  const ownerNameMap = new Map();
  const ownerIds = Array.from(
    new Set(
      Array.from(byChannel.values())
        .map((it) => String(it.ownerId || "").trim())
        .filter((id) => id && id !== "master")
    )
  );
  if (ownerIds.length > 0) {
    try {
      for (let i = 0; i < ownerIds.length; i += 50) {
        const chunk = ownerIds.slice(i, i + 50);
        const placeholders = chunk.map(() => "?").join(",");
        const userRes = await env.TRIPS_DB.prepare(
          `SELECT id, display_name FROM users WHERE id IN (${placeholders})`
        ).bind(...chunk).all();
        for (const u of userRes?.results || []) {
          if (u?.id) {
            ownerNameMap.set(String(u.id), String(u.display_name || "").trim());
          }
        }
      }
    } catch {
      // 尚未套用 0005 migration 時安全略過
    }
  }

  return Array.from(byChannel.values())
    .map((it) => {
      const ownerId = String(it.ownerId || "").trim();
      return {
        ...it,
        ownerId,
        ownerName: ownerId && ownerId !== "master" ? (ownerNameMap.get(ownerId) || "") : "",
      };
    })
    .sort((a, b) => a.channel.localeCompare(b.channel));
}

async function d1CompactCleanup(env, channel) {
  const cutoff = Date.now() - IDEM_TTL_MS;
  const delRes = await env.TRIPS_DB.prepare(
    "DELETE FROM idempotency_keys WHERE created_at < ?"
  ).bind(cutoff).run();
  try {
    await env.TRIPS_DB.prepare("DELETE FROM ws_tickets WHERE expires_at < ?").bind(Date.now()).run();
  } catch {
    // 若尚未套用 0002_ops_and_media.sql 則優雅略過
  }
  const state = await d1ReadChannel(env, channel);
  return {
    revision: state.revision,
    cleanedIdemKeys: delRes?.meta?.changes || 0,
  };
}

// ── Phase CF-1：Cron 每日行程摘要 ＋ LINE & Resend 雙軌推播引擎 ───────────────

const ALLOWED_TRIP_ITEM_TYPES = new Set([
  "tickets", "hotels", "activities", "places", "days", "dayPlans", "expenses",
  "todos", "packing", "reservations", "journals", "collabItems",
  "collections", "vacayLeaves", "atlasBucket", "journalEntries",
  "settlementLogs", "overrides", "meta", "trips",
]);
const CHANNEL_KEY_TO_ITEM_TYPE = {
  packingItems: "packing",
  journalEntries: "journals",
};
const ITEM_TYPE_TO_CHANNEL_KEY = {
  packing: "packingItems",
  journals: "journalEntries",
};
const ARRAY_CHANNEL_KEYS = [
  "tickets", "hotels", "activities", "places", "days", "dayPlans",
  "reservations", "expenses", "packingItems", "todos", "collabItems",
  "collections", "journalEntries", "vacayLeaves", "atlasBucket", "settlementLogs",
];
const MAX_SINGLE_ITEM_BYTES = 90 * 1024; // 安全低於 D1 單句 100 KB 上限
const MAX_OPS_PER_BATCH = 80; // F-03：保證單次 PATCH 必落於單一原子 db.batch() 交易內，杜絕切片 Partial Commit

/**
 * 從唯一主庫 trips + trip_items 按需組裝完整頻道 JSON（供 GET /ingest、/export、MCP、Cron 使用）
 */
async function assembleChannelPayloadFromTripItems(env, channel) {
  const tripRow = await env.TRIPS_DB.prepare(
    "SELECT id, title, revision, updated_at FROM trips WHERE id = ?"
  ).bind(channel).first();
  if (!tripRow) {
    return { payload: null, revision: 0, updatedAt: null, snapshotId: null, tombstones: [], itemJsonMap: new Map(), tripItemId: "default" };
  }

  const itemsRes = await env.TRIPS_DB.prepare(
    "SELECT item_type, item_id, version, data_json, deleted, updated_at FROM trip_items WHERE trip_id = ? ORDER BY updated_at ASC"
  ).bind(channel).all();

  const payload = {
    schemaVersion: 2,
    tripLabels: {},
    tripBudgets: {},
    tripOverrides: { version: 1, segTripId: {}, removedSegIds: [], tripOrder: [] },
  };
  for (const key of ARRAY_CHANNEL_KEYS) {
    payload[key] = [];
  }

  const tombstones = [];
  const itemJsonMap = new Map();
  let snapshotId = null;
  let tripItemId = "default";
  let hasTripObj = false;

  for (const r of itemsRes?.results || []) {
    const chKey = ITEM_TYPE_TO_CHANNEL_KEY[r.item_type] || r.item_type;
    if (Number(r.deleted) === 1) {
      if (r.item_type !== "meta" && r.item_type !== "trips") {
        tombstones.push({ type: chKey, id: r.item_id, deletedAt: r.updated_at || null });
      }
      continue;
    }
    itemJsonMap.set(`${r.item_type}:${r.item_id}`, r.data_json);
    const parsed = parseJsonSafe(r.data_json, null);
    if (!parsed || typeof parsed !== "object") continue;

    if (r.item_type === "trips") {
      tripItemId = r.item_id || "default";
      const rowVersion = Number(r.version) || 1;
      payload.trip = { ...(payload.trip || {}), ...parsed, _remoteVersion: rowVersion };
      hasTripObj = true;
      continue;
    }
    if (r.item_type === "meta") {
      if (r.item_id === "channel_meta") {
        if (parsed.tripLabels && typeof parsed.tripLabels === "object") {
          payload.tripLabels = { ...payload.tripLabels, ...parsed.tripLabels };
        }
        if (parsed.tripBudgets && typeof parsed.tripBudgets === "object") {
          payload.tripBudgets = { ...payload.tripBudgets, ...parsed.tripBudgets };
        }
        if (parsed.tripOverrides && typeof parsed.tripOverrides === "object") {
          payload.tripOverrides = { ...payload.tripOverrides, ...parsed.tripOverrides };
        }
        if (parsed.lastSnapshotId) {
          snapshotId = parsed.lastSnapshotId;
        }
      } else {
        payload.meta = { ...(payload.meta || {}), ...parsed };
      }
      continue;
    }
    if (Array.isArray(payload[chKey])) {
      const rowVersion = Number(r.version) || 1;
      payload[chKey].push({ ...parsed, _remoteVersion: rowVersion });
    }
  }

  if (!hasTripObj && tripRow.title && tripRow.title !== channel) {
    payload.trip = { title: tripRow.title };
  }

  const hasPlacesAuthority = payload.places.length > 0 || tombstones.some((t) => t.type === "places");
  if (hasPlacesAuthority && Array.isArray(payload.days) && payload.days.length > 0) {
    payload.days = payload.days.map((d) => {
      if (d && typeof d === "object" && Array.isArray(d.places)) {
        const copy = { ...d };
        delete copy.places;
        return copy;
      }
      return d;
    });
  }

  return {
    payload,
    revision: Number(tripRow.revision || 0),
    updatedAt: tripRow.updated_at || null,
    snapshotId,
    tombstones,
    itemJsonMap,
    tripItemId,
  };
}

/**
 * CR-P0-2：寫入前預檢所有項目 JSON UTF-8 位元組大小，避免 replace 模式先軟刪後靜默丟棄 >90KB 項目
 */
function findOversizedTripItem(payload, existingTripItemId = "default") {
  if (!payload || typeof payload !== "object") return null;
  const enc = new TextEncoder();
  const check = (type, id, obj) => {
    const bytes = enc.encode(JSON.stringify(obj)).byteLength;
    if (bytes > MAX_SINGLE_ITEM_BYTES) return { type, id, bytes };
    return null;
  };
  if (payload.trip && typeof payload.trip === "object") {
    const hit = check("trips", existingTripItemId || "default", payload.trip);
    if (hit) return hit;
  }
  const hasTopLevelPlaces = Array.isArray(payload.places) && payload.places.length > 0;
  for (const chKey of ARRAY_CHANNEL_KEYS) {
    const val = payload[chKey];
    if (!Array.isArray(val)) continue;
    const itemType = CHANNEL_KEY_TO_ITEM_TYPE[chKey] || chKey;
    if (!ALLOWED_TRIP_ITEM_TYPES.has(itemType)) continue;
    for (let idx = 0; idx < val.length; idx++) {
      const item = val[idx];
      if (!item || typeof item !== "object") continue;
      const itemId = String(
        item.id || (chKey === "days" ? `day_${item.dayIndex ?? idx}` : `${itemType}_${idx}`)
      ).slice(0, 128);
      const cleanItem = ((itemType === "days" || itemType === "dayPlans") && hasTopLevelPlaces && Array.isArray(item.places))
        ? (() => {
            const copy = { ...item };
            delete copy.places;
            return copy;
          })()
        : item;
      const hit = check(itemType, itemId, cleanItem);
      if (hit) return hit;
    }
  }
  return null;
}

/**
 * 將合併後之 payload 精準寫入唯一主庫 trip_items（merge 僅寫異動列，replace 先軟刪舊列），並回傳實際變更 ops[] 供即時廣播
 */
async function writePayloadToTripItems(
  env,
  channel,
  payload,
  targetRevision,
  updatedAt,
  {
    isReplace = false,
    snapshotId = null,
    previousSnapshotId = null,
    existingItemJsonMap = new Map(),
    existingTripItemId = "default",
    actor = "ingest",
    tripRevisionCas = null,
  } = {}
) {
  if (!env?.TRIPS_DB || !payload || typeof payload !== "object") {
    return tripRevisionCas ? { conflict: false, appliedOps: [] } : [];
  }
  const nowIso = updatedAt || new Date().toISOString();
  const upsertEntries = [];
  const appliedOps = [];

  const queueUpsert = (itemType, itemId, obj) => {
    const dataJson = JSON.stringify(obj);
    const bytes = new TextEncoder().encode(dataJson).byteLength;
    if (bytes > MAX_SINGLE_ITEM_BYTES) {
      if (tripRevisionCas) {
        const err = new Error(`單筆資料超過 90KB 上限 (${itemType}:${itemId}, ${bytes} bytes)`);
        err.status = 413;
        throw err;
      }
      return;
    }
    const mapKey = `${itemType}:${itemId}`;
    if (!isReplace && existingItemJsonMap.get(mapKey) === dataJson) {
      return; // 內容未變動，略過 D1 寫入與廣播雜訊
    }
    upsertEntries.push({ itemType, itemId, dataJson });
    appliedOps.push({ op: "upsert", type: itemType, id: itemId, tripRevision: targetRevision, data: obj });
  };

  if (payload.trip && typeof payload.trip === "object") {
    queueUpsert("trips", existingTripItemId || "default", payload.trip);
  }

  const nextSnapshotId = snapshotId || previousSnapshotId || null;
  const channelMeta = {
    tripLabels: payload.tripLabels || {},
    tripBudgets: payload.tripBudgets || {},
    tripOverrides: payload.tripOverrides || { version: 1, segTripId: {}, removedSegIds: [], tripOrder: [] },
    ...(nextSnapshotId ? { lastSnapshotId: nextSnapshotId } : {}),
  };
  queueUpsert("meta", "channel_meta", channelMeta);

  if (payload.meta && typeof payload.meta === "object") {
    queueUpsert("meta", "default", payload.meta);
  }

  const hasTopLevelPlaces = Array.isArray(payload.places) && payload.places.length > 0;
  for (const chKey of ARRAY_CHANNEL_KEYS) {
    const val = payload[chKey];
    if (!Array.isArray(val)) continue;
    const itemType = CHANNEL_KEY_TO_ITEM_TYPE[chKey] || chKey;
    if (!ALLOWED_TRIP_ITEM_TYPES.has(itemType)) continue;
    for (let idx = 0; idx < val.length; idx++) {
      const item = val[idx];
      if (!item || typeof item !== "object") continue;
      const itemId = String(
        item.id || (chKey === "days" ? `day_${item.dayIndex ?? idx}` : `${itemType}_${idx}`)
      ).slice(0, 128);
      // 當頂層 places 已存在時，days / dayPlans 僅保存日程元資料（不冗餘嵌入 places 快照，避免 MCP 異動 places 後被舊快照遮蔽或復活）
      const cleanItem = ((itemType === "days" || itemType === "dayPlans") && hasTopLevelPlaces && Array.isArray(item.places))
        ? (() => {
            const copy = { ...item };
            delete copy.places;
            return copy;
          })()
        : item;
      queueUpsert(itemType, itemId, cleanItem);
    }
  }

  const totalStmts = (isReplace ? 1 : 0) + upsertEntries.length;
  const buildStmts = (guardCas) => {
    const out = [];
    if (isReplace) {
      if (guardCas) {
        out.push(
          env.TRIPS_DB.prepare(
            `UPDATE trip_items SET deleted = 1, trip_revision = ?, updated_by = ?, updated_at = ?
             WHERE trip_id = ? AND EXISTS (SELECT 1 FROM trips WHERE id = ? AND revision = ?)`
          ).bind(targetRevision, actor, nowIso, channel, tripRevisionCas.channel, tripRevisionCas.expectedRevision)
        );
      } else {
        out.push(
          env.TRIPS_DB.prepare(
            "UPDATE trip_items SET deleted = 1, trip_revision = ?, updated_by = ?, updated_at = ? WHERE trip_id = ?"
          ).bind(targetRevision, actor, nowIso, channel)
        );
      }
    }
    for (const entry of upsertEntries) {
      if (guardCas) {
        out.push(
          env.TRIPS_DB.prepare(
            `INSERT INTO trip_items (trip_id, item_type, item_id, version, trip_revision, data_json, deleted, updated_by, updated_at)
             SELECT ?, ?, ?, 1, ?, ?, 0, ?, ?
             WHERE EXISTS (SELECT 1 FROM trips WHERE id = ? AND revision = ?)
             ON CONFLICT(trip_id, item_type, item_id) DO UPDATE SET
               data_json = excluded.data_json,
               version = CASE WHEN trip_items.data_json != excluded.data_json OR trip_items.deleted != 0 THEN trip_items.version + 1 ELSE trip_items.version END,
               trip_revision = CASE WHEN trip_items.data_json != excluded.data_json OR trip_items.deleted != 0 THEN excluded.trip_revision ELSE trip_items.trip_revision END,
               deleted = 0,
               updated_by = excluded.updated_by,
               updated_at = excluded.updated_at`
          ).bind(
            channel,
            entry.itemType,
            entry.itemId,
            targetRevision,
            entry.dataJson,
            actor,
            nowIso,
            tripRevisionCas.channel,
            tripRevisionCas.expectedRevision
          )
        );
      } else {
        out.push(
          env.TRIPS_DB.prepare(
            `INSERT INTO trip_items (trip_id, item_type, item_id, version, trip_revision, data_json, deleted, updated_by, updated_at)
             VALUES (?, ?, ?, 1, ?, ?, 0, ?, ?)
             ON CONFLICT(trip_id, item_type, item_id) DO UPDATE SET
               data_json = excluded.data_json,
               version = CASE WHEN trip_items.data_json != excluded.data_json OR trip_items.deleted != 0 THEN trip_items.version + 1 ELSE trip_items.version END,
               trip_revision = CASE WHEN trip_items.data_json != excluded.data_json OR trip_items.deleted != 0 THEN excluded.trip_revision ELSE trip_items.trip_revision END,
               deleted = 0,
               updated_by = excluded.updated_by,
               updated_at = excluded.updated_at`
          ).bind(channel, entry.itemType, entry.itemId, targetRevision, entry.dataJson, actor, nowIso)
        );
      }
    }
    return out;
  };

  if (tripRevisionCas) {
    const casStmt = env.TRIPS_DB.prepare(
      `UPDATE trips
       SET revision = ?,
           title = CASE WHEN ? != '' THEN ? ELSE title END,
           updated_at = ?
       WHERE id = ? AND revision = ?`
    ).bind(
      tripRevisionCas.nextRevision,
      tripRevisionCas.tripTitle,
      tripRevisionCas.tripTitle,
      nowIso,
      tripRevisionCas.channel,
      tripRevisionCas.expectedRevision
    );
    if (totalStmts <= 79) {
      // 單批原子交易：每句 trip_items 寫入均受 EXISTS(trips.revision = expectedRevision) 守衛，衝突時 0 列異動
      const stmts = buildStmts(true);
      const batchRes = await env.TRIPS_DB.batch([...stmts, casStmt]);
      const casRes = batchRes[batchRes.length - 1];
      if (Number(casRes?.meta?.changes || 0) === 0) {
        return { conflict: true, appliedOps: [] };
      }
      return { conflict: false, appliedOps };
    }
    // 超過 79 句大匯入：先預檢 revision 零寫入攔截衝突，再分批執行受 EXISTS(trips.revision = expectedRevision) 守衛之寫入，
    // 並將 casStmt 放進最後一批確保讀取端絕不會在項目尚未寫完前看到新 revision
    const revRow = await env.TRIPS_DB.prepare(
      "SELECT revision FROM trips WHERE id = ?"
    ).bind(tripRevisionCas.channel).first();
    if (Number(revRow?.revision ?? -1) !== tripRevisionCas.expectedRevision) {
      return { conflict: true, appliedOps: [] };
    }
    const stmts = buildStmts(true);
    let lastCasRes = null;
    for (let i = 0; i < stmts.length; i += 79) {
      const chunk = stmts.slice(i, i + 79);
      const isLastChunk = i + 79 >= stmts.length;
      const batchRes = await env.TRIPS_DB.batch(isLastChunk ? [...chunk, casStmt] : chunk);
      if (isLastChunk) {
        lastCasRes = batchRes[batchRes.length - 1];
      }
    }
    if (Number(lastCasRes?.meta?.changes || 0) === 0) {
      return { conflict: true, appliedOps: [] };
    }
    return { conflict: false, appliedOps };
  }

  const stmts = buildStmts(false);
  for (let i = 0; i < stmts.length; i += 80) {
    await env.TRIPS_DB.batch(stmts.slice(i, i + 80));
  }
  return appliedOps;
}

/**
 * 舊版相容別名：將舊 channels 表 payload 一次性遷移／追平至 trips / trip_items
 */
async function syncChannelPayloadToTripItems(env, channel, payload, targetRevision, updatedAt, isReplace = false, snapshotId = null) {
  if (!env?.TRIPS_DB || !payload || typeof payload !== "object") return 0;
  try {
    const existingTrip = await env.TRIPS_DB.prepare(
      "SELECT id, revision FROM trips WHERE id = ?"
    ).bind(channel).first();
    if (!existingTrip) return 0;

    const nowIso = updatedAt || new Date().toISOString();
    const rev = Math.max(Number(existingTrip.revision || 0), Number(targetRevision || 0), 1);
    const ops = await writePayloadToTripItems(env, channel, payload, rev, nowIso, {
      isReplace,
      snapshotId,
      actor: "legacy_migration",
    });

    const tripTitle = String(payload?.trip?.title || payload?.title || "").trim().slice(0, 120);
    await env.TRIPS_DB.prepare(
      `UPDATE trips
       SET revision = MAX(revision, ?),
           title = CASE WHEN ? != '' THEN ? ELSE title END,
           updated_at = ?
       WHERE id = ?`
    ).bind(rev, tripTitle, tripTitle, nowIso, channel).run();
    return ops.length;
  } catch (err) {
    auditLog("d1_legacy_migration_warn", { channel, error: err?.message || String(err) });
    return 0;
  }
}

async function ensureTripItemsInitialized(env, channel, { ownerId = null } = {}) {
  if (!env?.TRIPS_DB) return { ok: false, error: "D1 (TRIPS_DB) 尚未綁定" };
  const existing = await env.TRIPS_DB.prepare(
    "SELECT id, legacy_channel, title, revision, live_share_token, live_share_include_costs, owner_id, created_at, updated_at FROM trips WHERE id = ?"
  ).bind(channel).first();
  if (existing) {
    // 自動自癒：若舊 channels 表版本領先 trips 表（一次性升級追平），自動將舊資料無損追平至 trip_items
    const legacyCheck = await env.TRIPS_DB.prepare(
      "SELECT revision, payload_json, updated_at, last_snapshot_id FROM channels WHERE channel = ?"
    ).bind(channel).first();
    const legacyRev = Number(legacyCheck?.revision || 0);
    if (legacyRev > Number(existing.revision || 0) && legacyCheck?.payload_json) {
      const legacyPayload = parseJsonSafe(legacyCheck.payload_json, null);
      if (legacyPayload) {
        await syncChannelPayloadToTripItems(
          env,
          channel,
          legacyPayload,
          legacyRev,
          legacyCheck.updated_at,
          false,
          legacyCheck.last_snapshot_id || null
        );
        const refreshed = await env.TRIPS_DB.prepare(
          "SELECT id, legacy_channel, title, revision, live_share_token, live_share_include_costs, owner_id, created_at, updated_at FROM trips WHERE id = ?"
        ).bind(channel).first();
        return { ok: true, trip: refreshed || existing, lazyMigrated: false, caughtUpFromLegacy: true };
      }
    }
    return { ok: true, trip: existing, lazyMigrated: false };
  }

  const nowIso = new Date().toISOString();
  // 檢查舊 channels 表（及尚未遷移之 KV 資料）是否存在既有行程資料
  const legacyRow = await env.TRIPS_DB.prepare(
    "SELECT revision, payload_json, updated_at, last_snapshot_id FROM channels WHERE channel = ?"
  ).bind(channel).first();

  let legacyRev = Number(legacyRow?.revision || 0);
  let legacyPayload = legacyRow?.payload_json ? parseJsonSafe(legacyRow.payload_json, null) : null;
  let legacySnapshotId = legacyRow?.last_snapshot_id || null;
  let legacyTombstones = [];
  let updatedAt = legacyRow?.updated_at || nowIso;

  if (!legacyPayload && env.SHARED_TRIPS) {
    const kvState = await replayChannelInbox(env.SHARED_TRIPS, channel);
    if (kvState && kvState.revision > 0 && kvState.payload) {
      legacyRev = Number(kvState.revision) || 1;
      legacyPayload = kvState.payload;
      legacySnapshotId = kvState.snapshotId || null;
      legacyTombstones = Array.isArray(kvState.tombstones) ? kvState.tombstones : [];
      updatedAt = kvState.updatedAt || nowIso;
    }
  } else if (legacyRow) {
    try {
      const tombRes = await env.TRIPS_DB.prepare(
        "SELECT item_type AS type, item_id AS id, deleted_at AS deletedAt FROM tombstones WHERE channel = ?"
      ).bind(channel).all();
      legacyTombstones = tombRes?.results || [];
    } catch {
      // ignore
    }
  }

  const tripTitle = String(legacyPayload?.trip?.title || legacyPayload?.title || channel).slice(0, 120);

  const resolvedOwnerId = ownerId && String(ownerId).trim() && String(ownerId).trim() !== "master"
    ? String(ownerId).trim()
    : "";

  // 建立 trips 主列（INSERT OR IGNORE 防止併發首次讀取競態；有真實用戶 ID 時自動歸屬並加入 trip_members）
  const insTripRes = await env.TRIPS_DB.prepare(
    `INSERT OR IGNORE INTO trips (id, legacy_channel, title, revision, owner_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(channel, channel, tripTitle, legacyRev, resolvedOwnerId || "master", updatedAt, updatedAt).run();

  const didInsertTrip = Number(insTripRes?.meta?.changes || 0) >= 1;
  if (resolvedOwnerId && didInsertTrip) {
    try {
      await env.TRIPS_DB.prepare(
        `INSERT OR IGNORE INTO trip_members (trip_id, user_id, role, joined_at)
         VALUES (?, ?, 'owner', ?)`
      ).bind(channel, resolvedOwnerId, updatedAt).run();
    } catch {
      // 尚未套用 0005 migration 無 trip_members 表時安全略過
    }
  }

  let migratedCount = 0;
  // 僅由成功建立 trips 主列的唯一勝出者執行懶遷移，避免併發遲到寫入者以舊 legacyPayload 覆寫較新的 trip_items
  if (didInsertTrip && legacyPayload && typeof legacyPayload === "object") {
    const ops = await writePayloadToTripItems(
      env,
      channel,
      legacyPayload,
      Math.max(1, legacyRev),
      updatedAt,
      {
        isReplace: false,
        snapshotId: legacySnapshotId,
        actor: "legacy_migration",
      }
    );
    migratedCount = ops.length;

    if (legacyTombstones.length > 0) {
      const tombStmts = [];
      for (const t of legacyTombstones) {
        if (!t?.type || !t?.id) continue;
        const itemType = CHANNEL_KEY_TO_ITEM_TYPE[t.type] || t.type;
        if (!ALLOWED_TRIP_ITEM_TYPES.has(itemType)) continue;
        tombStmts.push(
          env.TRIPS_DB.prepare(
            `INSERT OR IGNORE INTO trip_items (trip_id, item_type, item_id, version, trip_revision, data_json, deleted, updated_by, updated_at)
             VALUES (?, ?, ?, 1, ?, '{}', 1, 'legacy_migration', ?)`
          ).bind(channel, itemType, String(t.id), Math.max(1, legacyRev), t.deletedAt || updatedAt)
        );
      }
      for (let i = 0; i < tombStmts.length; i += 80) {
        await env.TRIPS_DB.batch(tombStmts.slice(i, i + 80));
      }
    }

    if (migratedCount > 0) {
      auditLog("d1_trip_items_lazy_migrated", { channel, legacyRev, migratedCount });
    }
  }

  const trip = await env.TRIPS_DB.prepare(
    "SELECT id, legacy_channel, title, revision, live_share_token, live_share_include_costs, owner_id, created_at, updated_at FROM trips WHERE id = ?"
  ).bind(channel).first();
  return { ok: true, trip, lazyMigrated: migratedCount > 0, migratedCount };
}

async function d1ReadTripOps(env, channel, { sinceRevision = 0, itemType = null } = {}) {
  const init = await ensureTripItemsInitialized(env, channel);
  if (!init.ok) return init;
  const rev = Number(init.trip?.revision || 0);
  const since = Math.max(0, Number(sinceRevision) || 0);

  let rowsRes;
  if (itemType && ALLOWED_TRIP_ITEM_TYPES.has(itemType)) {
    rowsRes = await env.TRIPS_DB.prepare(
      `SELECT item_type, item_id, version, trip_revision, data_json, deleted, updated_by, updated_at
       FROM trip_items
       WHERE trip_id = ? AND trip_revision > ? AND item_type = ?
       ORDER BY trip_revision ASC`
    ).bind(channel, since, itemType).all();
  } else {
    rowsRes = await env.TRIPS_DB.prepare(
      `SELECT item_type, item_id, version, trip_revision, data_json, deleted, updated_by, updated_at
       FROM trip_items
       WHERE trip_id = ? AND trip_revision > ?
       ORDER BY trip_revision ASC`
    ).bind(channel, since).all();
  }

  const items = [];
  const deletedItems = [];
  for (const r of rowsRes?.results || []) {
    if (Number(r.deleted) === 1) {
      deletedItems.push({
        type: r.item_type,
        id: r.item_id,
        version: Number(r.version),
        tripRevision: Number(r.trip_revision),
        updatedBy: r.updated_by,
        updatedAt: r.updated_at,
      });
    } else {
      let data = {};
      try { data = JSON.parse(r.data_json); } catch { data = {}; }
      items.push({
        type: r.item_type,
        id: r.item_id,
        version: Number(r.version),
        tripRevision: Number(r.trip_revision),
        updatedBy: r.updated_by,
        updatedAt: r.updated_at,
        data,
      });
    }
  }

  return {
    ok: true,
    channel,
    revision: rev,
    incremental: since > 0,
    lazyMigrated: init.lazyMigrated,
    items,
    deletedItems,
  };
}

async function d1ApplyTripOps(env, channel, rawOps, actor = "master", { ownerId = null } = {}) {
  if (!Array.isArray(rawOps) || rawOps.length === 0 || rawOps.length > MAX_OPS_PER_BATCH) {
    return { ok: false, status: 400, error: `ops 必須為 1 至 ${MAX_OPS_PER_BATCH} 筆的非空陣列` };
  }
  const init = await ensureTripItemsInitialized(env, channel, { ownerId });
  if (!init.ok) return { ok: false, status: 500, error: init.error };

  const normalized = [];
  for (const raw of rawOps) {
    const op = raw?.op === "delete" ? "delete" : "upsert";
    const type = String(raw?.type || "").trim();
    const id = String(raw?.id || raw?.data?.id || "").trim();
    if (!ALLOWED_TRIP_ITEM_TYPES.has(type)) {
      return { ok: false, status: 400, error: `不支援的 item type: ${type}` };
    }
    if (!id || id.length > 128) {
      return { ok: false, status: 400, error: "每筆 op 皆須提供長度 1~128 字元的 id" };
    }
    let dataJson = "{}";
    if (op === "upsert") {
      if (!raw?.data || typeof raw.data !== "object" || Array.isArray(raw.data)) {
        return { ok: false, status: 400, error: `upsert (${type}:${id}) 缺少有效的 data 物件` };
      }
      dataJson = JSON.stringify({ ...raw.data, id });
      if (new TextEncoder().encode(dataJson).byteLength > MAX_SINGLE_ITEM_BYTES) {
        return { ok: false, status: 413, error: `單筆項目 (${type}:${id}) 超過 90KB 上限` };
      }
    }
    let baseVersion = null;
    if (raw?.baseVersion !== undefined && raw?.baseVersion !== null && raw?.baseVersion !== "") {
      const parsedVer = Number(raw.baseVersion);
      if (!Number.isInteger(parsedVer) || parsedVer < 0) {
        return { ok: false, status: 400, error: `無效的 baseVersion (${type}:${id})：必須為 >= 0 的整數` };
      }
      baseVersion = parsedVer;
    }
    normalized.push({ op, type, id, baseVersion, dataJson, data: op === "upsert" ? { ...raw.data, id } : null });
  }

  const nowIso = new Date().toISOString();
  // TD-06 + F-03：先預檢所有 CAS 版本（零寫入即刻回 409，消除 Dirty Read），再以單一原子 db.batch() 執行全批 CAS
  const appliedOps = [];
  const casItems = [];
  const nonCasItems = [];
  for (const item of normalized) {
    if (item.baseVersion === null) nonCasItems.push(item);
    else casItems.push(item);
  }

  let meetingPointAdded = false;
  const tripMpOps = normalized.filter(
    (it) =>
      it.op === "upsert" &&
      (it.type === "trips" || it.type === "trip") &&
      Array.isArray(it.data?.meetingPoints) &&
      it.data.meetingPoints.length > 0
  );
  const snapshots = new Map();

  const revPreviewRow = await env.TRIPS_DB.prepare(
    "SELECT revision FROM trips WHERE id = ?"
  ).bind(channel).first();
  const tentativeRev = Number(revPreviewRow?.revision || 0) + 1;

  if (casItems.length > 0) {
    // 1. CR-P1-6：以批次 SQL IN (...) 取代逐筆 SELECT，徹底消除 N+1 Subrequest 爆炸
    const casKeys = casItems.map((it) => `${it.type}:${it.id}`);
    for (let i = 0; i < casKeys.length; i += 60) {
      const chunk = casKeys.slice(i, i + 60);
      const ph = chunk.map(() => "?").join(",");
      const res = await env.TRIPS_DB.prepare(
        `SELECT item_type, item_id, version, trip_revision, data_json, deleted, updated_by, updated_at
         FROM trip_items
         WHERE trip_id = ? AND (item_type || ':' || item_id) IN (${ph})`
      ).bind(channel, ...chunk).all();
      for (const row of (Array.isArray(res?.results) ? res.results : [])) {
        snapshots.set(`${row.item_type}:${row.item_id}`, row);
      }
    }

    for (const item of casItems) {
      const snap = snapshots.get(`${item.type}:${item.id}`) || null;
      const currentVer = snap ? Number(snap.version) : 0;
      if (currentVer !== item.baseVersion) {
        let currentData = null;
        if (snap?.data_json) {
          try { currentData = JSON.parse(snap.data_json); } catch { currentData = null; }
        }
        return {
          ok: false,
          status: 409,
          error: `單筆版本衝突 (${item.type}:${item.id})：預期 v${item.baseVersion}，雲端目前為 v${currentVer}`,
          conflict: {
            type: item.type,
            id: item.id,
            expectedVersion: item.baseVersion,
            currentVersion: currentVer,
            deleted: Boolean(snap?.deleted),
            currentData,
          },
        };
      }
    }

    // 2. 單一 db.batch() 原子執行整批條件式 CAS
    const casStmts = casItems.map((item) => {
      if (item.baseVersion === 0) {
        return env.TRIPS_DB.prepare(
          `INSERT OR IGNORE INTO trip_items (trip_id, item_type, item_id, version, trip_revision, data_json, deleted, updated_by, updated_at)
           VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)`
        ).bind(
          channel,
          item.type,
          item.id,
          tentativeRev,
          item.op === "delete" ? "{}" : item.dataJson,
          item.op === "delete" ? 1 : 0,
          actor,
          nowIso
        );
      }
      if (item.op === "delete") {
        return env.TRIPS_DB.prepare(
          `UPDATE trip_items
           SET version = version + 1, trip_revision = ?, deleted = 1, updated_by = ?, updated_at = ?
           WHERE trip_id = ? AND item_type = ? AND item_id = ? AND version = ?`
        ).bind(tentativeRev, actor, nowIso, channel, item.type, item.id, item.baseVersion);
      }
      return env.TRIPS_DB.prepare(
        `UPDATE trip_items
         SET version = version + 1, trip_revision = ?, data_json = ?, deleted = 0, updated_by = ?, updated_at = ?
         WHERE trip_id = ? AND item_type = ? AND item_id = ? AND version = ?`
      ).bind(tentativeRev, item.dataJson, actor, nowIso, channel, item.type, item.id, item.baseVersion);
    });

    const casResults = await env.TRIPS_DB.batch(casStmts);
    const failedIdx = casResults.findIndex((r) => Number(r?.meta?.changes || 0) < 1);
    if (failedIdx !== -1) {
      // 罕見真併發衝突：以單一原子 db.batch() 無損還原同批已成功之列
      const rbStmts = [];
      for (let i = 0; i < casItems.length; i++) {
        if (Number(casResults[i]?.meta?.changes || 0) < 1) continue;
        const item = casItems[i];
        const snap = snapshots.get(`${item.type}:${item.id}`);
        if (snap) {
          rbStmts.push(
            env.TRIPS_DB.prepare(
              "UPDATE trip_items SET version = ?, trip_revision = ?, data_json = ?, deleted = ?, updated_by = ?, updated_at = ? WHERE trip_id = ? AND item_type = ? AND item_id = ? AND version = ?"
            ).bind(snap.version, snap.trip_revision, snap.data_json, snap.deleted, snap.updated_by, snap.updated_at, channel, item.type, item.id, Number(snap.version) + 1)
          );
        } else {
          rbStmts.push(
            env.TRIPS_DB.prepare(
              "DELETE FROM trip_items WHERE trip_id = ? AND item_type = ? AND item_id = ? AND version = 1"
            ).bind(channel, item.type, item.id)
          );
        }
      }
      if (rbStmts.length > 0) await env.TRIPS_DB.batch(rbStmts);

      const failedItem = casItems[failedIdx];
      const latestRow = await env.TRIPS_DB.prepare(
        "SELECT version, data_json, deleted FROM trip_items WHERE trip_id = ? AND item_type = ? AND item_id = ?"
      ).bind(channel, failedItem.type, failedItem.id).first();
      const currentVer = latestRow ? Number(latestRow.version) : 0;
      let currentData = null;
      if (latestRow?.data_json) {
        try { currentData = JSON.parse(latestRow.data_json); } catch { currentData = null; }
      }
      return {
        ok: false,
        status: 409,
        error: `單筆版本衝突 (${failedItem.type}:${failedItem.id})：預期 v${failedItem.baseVersion}，雲端目前為 v${currentVer}`,
        conflict: {
          type: failedItem.type,
          id: failedItem.id,
          expectedVersion: failedItem.baseVersion,
          currentVersion: currentVer,
          deleted: Boolean(latestRow?.deleted),
          currentData,
        },
      };
    }

    for (const item of casItems) {
      const nextVersion = item.baseVersion + 1;
      appliedOps.push(
        item.op === "delete"
          ? { op: "delete", type: item.type, id: item.id, version: nextVersion, tripRevision: tentativeRev }
          : { op: "upsert", type: item.type, id: item.id, version: nextVersion, tripRevision: tentativeRev, data: item.data }
      );
    }
  }

  if (tripMpOps.length > 0) {
    for (const opItem of tripMpOps) {
      let prevTripData = null;
      const snap = snapshots.get(`${opItem.type}:${opItem.id}`);
      if (snap?.data_json) {
        prevTripData = parseJsonSafe(snap.data_json, null);
      } else {
        const existingRow = await env.TRIPS_DB.prepare(
          "SELECT data_json FROM trip_items WHERE trip_id = ? AND item_type = ? AND item_id = ?"
        ).bind(channel, opItem.type, opItem.id).first();
        if (existingRow?.data_json) {
          prevTripData = parseJsonSafe(existingRow.data_json, null);
        }
      }
      if (hasNewlyAddedMeetingPoint(prevTripData, opItem.data)) {
        meetingPointAdded = true;
      }
    }
  }

  // 原子遞增 trips.revision（若包含 trips upsert 且具 title 則同步更新 trips.title）
  const tripMetaOp = normalized.find((it) => it.op === "upsert" && (it.type === "trips" || it.type === "trip") && typeof it.data?.title === "string" && it.data.title.trim());
  const nextTitle = tripMetaOp ? String(tripMetaOp.data.title).trim().slice(0, 120) : null;
  const revUpdate = nextTitle
    ? await env.TRIPS_DB.prepare(
        "UPDATE trips SET revision = revision + 1, title = ?, updated_at = ? WHERE id = ? RETURNING revision"
      ).bind(nextTitle, nowIso, channel).first()
    : await env.TRIPS_DB.prepare(
        "UPDATE trips SET revision = revision + 1, updated_at = ? WHERE id = ? RETURNING revision"
      ).bind(nowIso, channel).first();
  const nextRevision = Number(revUpdate?.revision || tentativeRev);

  const stmts = [];
  // 若 CAS 寫入時的 tentativeRev 與實際遞增後的 nextRevision 不同，同步補齊 trip_revision
  if (appliedOps.length > 0 && nextRevision !== tentativeRev) {
    for (const opItem of appliedOps) {
      opItem.tripRevision = nextRevision;
      stmts.push(
        env.TRIPS_DB.prepare(
          "UPDATE trip_items SET trip_revision = ? WHERE trip_id = ? AND item_type = ? AND item_id = ? AND version = ?"
        ).bind(nextRevision, channel, opItem.type, opItem.id, opItem.version)
      );
    }
  }

  const existingNonCasVersions = new Map();
  if (nonCasItems.length > 0) {
    const ncKeys = nonCasItems.map((it) => `${it.type}:${it.id}`);
    for (let i = 0; i < ncKeys.length; i += 60) {
      const chunk = ncKeys.slice(i, i + 60);
      const ph = chunk.map(() => "?").join(",");
      const res = await env.TRIPS_DB.prepare(
        `SELECT item_type, item_id, version FROM trip_items WHERE trip_id = ? AND (item_type || ':' || item_id) IN (${ph})`
      ).bind(channel, ...chunk).all();
      for (const row of (Array.isArray(res?.results) ? res.results : [])) {
        existingNonCasVersions.set(`${row.item_type}:${row.item_id}`, Number(row.version || 0));
      }
    }
  }

  for (const item of nonCasItems) {
    const prevVer = existingNonCasVersions.get(`${item.type}:${item.id}`) || 0;
    const nextVersion = prevVer + 1;
    if (item.op === "delete") {
      stmts.push(
        env.TRIPS_DB.prepare(
          `INSERT INTO trip_items (trip_id, item_type, item_id, version, trip_revision, data_json, deleted, updated_by, updated_at)
           VALUES (?, ?, ?, ?, ?, '{}', 1, ?, ?)
           ON CONFLICT(trip_id, item_type, item_id) DO UPDATE SET
             version = version + 1,
             trip_revision = excluded.trip_revision,
             deleted = 1,
             updated_by = excluded.updated_by,
             updated_at = excluded.updated_at`
        ).bind(channel, item.type, item.id, nextVersion, nextRevision, actor, nowIso)
      );
      appliedOps.push({ op: "delete", type: item.type, id: item.id, version: nextVersion, tripRevision: nextRevision });
    } else {
      stmts.push(
        env.TRIPS_DB.prepare(
          `INSERT INTO trip_items (trip_id, item_type, item_id, version, trip_revision, data_json, deleted, updated_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
           ON CONFLICT(trip_id, item_type, item_id) DO UPDATE SET
             version = version + 1,
             trip_revision = excluded.trip_revision,
             data_json = excluded.data_json,
             deleted = 0,
             updated_by = excluded.updated_by,
             updated_at = excluded.updated_at`
        ).bind(channel, item.type, item.id, nextVersion, nextRevision, item.dataJson, actor, nowIso)
      );
      appliedOps.push({ op: "upsert", type: item.type, id: item.id, version: nextVersion, tripRevision: nextRevision, data: item.data });
    }
  }

  if (stmts.length > 0) {
    await env.TRIPS_DB.batch(stmts);
  }
  // 並發安全：若本次包含無 baseVersion 的寫入，重新讀取實際持久化之 version 避免廣播過期版號
  if (nonCasItems.length > 0) {
    try {
      const ncKeys = nonCasItems.map((it) => `${it.type}:${it.id}`);
      const actualVerMap = new Map();
      for (let i = 0; i < ncKeys.length; i += 60) {
        const chunk = ncKeys.slice(i, i + 60);
        const ph = chunk.map(() => "?").join(",");
        const res = await env.TRIPS_DB.prepare(
          `SELECT item_type, item_id, version FROM trip_items WHERE trip_id = ? AND (item_type || ':' || item_id) IN (${ph})`
        ).bind(channel, ...chunk).all();
        for (const row of (Array.isArray(res?.results) ? res.results : [])) {
          actualVerMap.set(`${row.item_type}:${row.item_id}`, Number(row.version || 0));
        }
      }
      for (const op of appliedOps) {
        const actual = actualVerMap.get(`${op.type}:${op.id}`);
        if (actual && actual > 0) op.version = actual;
      }
    } catch {
      // 讀回失敗不中斷主流程
    }
  }

  return {
    ok: true,
    channel,
    revision: nextRevision,
    appliedCount: appliedOps.length,
    ops: appliedOps,
    meetingPointAdded,
    updatedAt: nowIso,
  };
}


export {
  replayChannelInbox,
  loadSubKeysRegistry,
  saveSubKeysRegistry,
  d1EnsureSubKeysMigrated,
  d1FindSubKeyByHash,
  d1ListSubKeys,
  d1CreateSubKey,
  d1RevokeSubKey,
  d1ReadChannel,
  d1WriteChannel,
  d1DeleteItem,
  d1ClearChannel,
  d1ListChannels,
  d1ListChannelsForUser,
  d1ListChannelsWithMeta,
  d1CompactCleanup,
  ALLOWED_TRIP_ITEM_TYPES,
  MAX_SINGLE_ITEM_BYTES,
  MAX_OPS_PER_BATCH,
  ensureTripItemsInitialized,
  d1ReadTripOps,
  d1ApplyTripOps,
};
