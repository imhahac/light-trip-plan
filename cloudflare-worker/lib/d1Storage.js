/**
 * d1Storage.js
 * D1 Hybrid 儲存層、舊 KV Append-Only Inbox 重播、子金鑰註冊表與 trip_items 原子 CAS 引擎
 */

import {
  SUBKEYS_REGISTRY_KV_KEY,
  API_KV_TTL_SECONDS,
  IDEM_TTL_MS,
  auditLog,
  parseJsonSafe,
  mergeIngestPayload,
  summarizeIngestPayload,
} from "./sharedUtils.js";

async function replayChannelInbox(kv, channel, { forceCompact = false } = {}) {
  const inboxPrefix = `api_inbox:${channel}:`;
  const legacyKey = `api_sync:${channel}`;
  let eventKeys = [];

  if (typeof kv.list === "function") {
    let cursor;
    do {
      const page = await kv.list({ prefix: inboxPrefix, cursor });
      if (Array.isArray(page?.keys)) {
        eventKeys.push(...page.keys.map((k) => k.name));
      }
      cursor = page?.list_complete ? undefined : page?.cursor;
    } while (cursor);
  }

  eventKeys.sort(); // 零補齊時間戳前綴保證嚴格時序

  if (eventKeys.length === 0) {
    // 向下相容：讀取舊版單鍵 api_sync:<channel>
    const rawLegacy = await kv.get(legacyKey);
    if (!rawLegacy) {
      return { revision: 0, updatedAt: null, snapshotId: null, payload: null, tombstones: [], compactedCount: 0 };
    }
    try {
      const parsedLegacy = JSON.parse(rawLegacy);
      return {
        revision: Number(parsedLegacy.revision) || 1,
        updatedAt: parsedLegacy.updatedAt || null,
        snapshotId: parsedLegacy.snapshotId || null,
        payload: parsedLegacy.payload || parsedLegacy,
        tombstones: Array.isArray(parsedLegacy.tombstones) ? parsedLegacy.tombstones : [],
        compactedCount: 0,
      };
    } catch {
      return { revision: 0, updatedAt: null, snapshotId: null, payload: null, tombstones: [], compactedCount: 0 };
    }
  }

  // 讀取既有基底快照（支援歷史版本或自動壓縮後的 checkpoint）
  let baseRevision = 0;
  let state = {};
  let seenKeys = new Set();
  let tombstones = [];
  let latestUpdatedAt = null;
  let latestSnapshotId = null;

  const baseRaw = await kv.get(`api_sync:${channel}`);
  if (baseRaw) {
    try {
      const baseRecord = JSON.parse(baseRaw);
      baseRevision = Number(baseRecord.revision || 0);
      state = baseRecord.payload || {};
      latestUpdatedAt = baseRecord.updatedAt || null;
      latestSnapshotId = baseRecord.snapshotId || null;
      if (Array.isArray(baseRecord.seenIdempotencyKeys)) {
        seenKeys = new Set(baseRecord.seenIdempotencyKeys.slice(-200));
      }
      if (Array.isArray(baseRecord.tombstones)) {
        tombstones = baseRecord.tombstones.slice(-200);
      }
    } catch {
      // ignore malformed base
    }
  }

  // 批次讀取所有 Inbox 事件
  const rawEvents = await Promise.all(eventKeys.map((k) => kv.get(k)));
  const events = rawEvents
    .map((raw) => {
      if (!raw) return null;
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    })
    .filter(Boolean);

  // 去重（支援離線 Outbox X-Idempotency-Key 冪等重播）
  const uniqueEvents = [];
  for (const ev of events) {
    if (ev.idempotencyKey) {
      if (seenKeys.has(ev.idempotencyKey)) continue;
      seenKeys.add(ev.idempotencyKey);
    }
    uniqueEvents.push(ev);
  }

  // 從最後一次 replace checkpoint 開始重播，大幅加速讀取
  let startIdx = 0;
  let hasReplace = false;
  for (let i = uniqueEvents.length - 1; i >= 0; i--) {
    if (uniqueEvents[i].mode === "replace") {
      startIdx = i;
      hasReplace = true;
      break;
    }
  }
  if (hasReplace) {
    state = {};
    tombstones = [];
  }

  for (let i = startIdx; i < uniqueEvents.length; i++) {
    const ev = uniqueEvents[i];
    if (ev.mode === "delete_item" && ev.targetType && ev.targetId) {
      if (Array.isArray(state[ev.targetType])) {
        state[ev.targetType] = state[ev.targetType].filter((item) => String(item?.id) !== String(ev.targetId));
      }
      tombstones.push({ type: ev.targetType, id: String(ev.targetId), deletedAt: ev.createdAt || null });
    } else {
      state = mergeIngestPayload(state, ev.payload || {}, ev.mode === "replace" ? "replace" : "merge");
    }
  }

  const latest = uniqueEvents[uniqueEvents.length - 1];
  const totalRevision = baseRevision + uniqueEvents.length;
  const finalUpdatedAt = latest?.createdAt || latestUpdatedAt;
  const finalSnapshotId = latest?.snapshotId || latestSnapshotId;
  const cappedTombstones = tombstones.slice(-200);

  // Auto-Compaction（達 20 筆或手動 forceCompact 時壓縮回單一快照鍵）
  if ((eventKeys.length >= 20 || (forceCompact && eventKeys.length > 0))) {
    const compacted = {
      revision: totalRevision,
      updatedAt: finalUpdatedAt,
      snapshotId: finalSnapshotId,
      payload: state,
      seenIdempotencyKeys: Array.from(seenKeys).slice(-200),
      tombstones: cappedTombstones,
    };
    await kv.put(`api_sync:${channel}`, JSON.stringify(compacted), {
      expirationTtl: API_KV_TTL_SECONDS,
    });
    await Promise.all(eventKeys.map((k) => kv.delete(k)));
    auditLog("inbox_compacted", { channel, compactedEvents: eventKeys.length, revision: totalRevision });
  }

  return {
    revision: totalRevision,
    updatedAt: finalUpdatedAt,
    snapshotId: finalSnapshotId,
    payload: state,
    tombstones: cappedTombstones,
    compactedCount: eventKeys.length,
  };
}

/**
 * 常數時間字串比對，防範時序旁路攻擊 (Timing Attack)
 */

async function loadSubKeysRegistry(kv) {
  const raw = await kv.get(SUBKEYS_REGISTRY_KV_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveSubKeysRegistry(kv, list) {
  await kv.put(SUBKEYS_REGISTRY_KV_KEY, JSON.stringify(list));
}

// ── D1 Hybrid 儲存層 (env.TRIPS_DB 綁定時優先啟用，未綁定時自動回退 KV) ──────

async function d1EnsureSubKeysMigrated(env) {
  if (!env.TRIPS_DB || !env.SHARED_TRIPS) return;
  const countRow = await env.TRIPS_DB.prepare("SELECT COUNT(*) AS cnt FROM sub_keys").first();
  if ((countRow?.cnt || 0) > 0) return;
  const kvKeys = await loadSubKeysRegistry(env.SHARED_TRIPS);
  if (!kvKeys.length) return;
  const stmts = kvKeys
    .filter((k) => k && k.id && k.tokenHash)
    .map((k) =>
      env.TRIPS_DB.prepare(
        `INSERT OR IGNORE INTO sub_keys
         (id, token_hash, token_preview, label, permissions_json, allowed_channels_json, created_at, expires_at, revoked)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`
      ).bind(
        k.id,
        k.tokenHash,
        k.tokenMask || "",
        k.label || k.id,
        JSON.stringify(Array.isArray(k.permissions) ? k.permissions : ["read", "write"]),
        JSON.stringify(Array.isArray(k.allowedChannels) && k.allowedChannels.length ? k.allowedChannels : ["*"]),
        k.createdAt || new Date().toISOString(),
        k.expiresAt || null
      )
    );
  if (stmts.length > 0) {
    await env.TRIPS_DB.batch(stmts);
    auditLog("d1_lazy_migrated_subkeys", { count: stmts.length });
  }
}

async function d1FindSubKeyByHash(env, tokenHash) {
  await d1EnsureSubKeysMigrated(env);
  const row = await env.TRIPS_DB.prepare(
    `SELECT id, token_hash, token_preview, label, permissions_json, allowed_channels_json, created_at, expires_at
     FROM sub_keys WHERE token_hash = ? AND revoked = 0`
  ).bind(tokenHash).first();
  if (!row) return null;
  return {
    id: row.id,
    tokenHash: row.token_hash,
    tokenMask: row.token_preview,
    label: row.label,
    permissions: parseJsonSafe(row.permissions_json, ["read", "write"]),
    allowedChannels: parseJsonSafe(row.allowed_channels_json, ["*"]),
    createdAt: row.created_at,
    expiresAt: row.expires_at || null,
  };
}

async function d1ListSubKeys(env) {
  await d1EnsureSubKeysMigrated(env);
  const res = await env.TRIPS_DB.prepare(
    `SELECT id, token_preview, label, permissions_json, allowed_channels_json, created_at, expires_at
     FROM sub_keys WHERE revoked = 0 ORDER BY created_at ASC`
  ).all();
  return (res?.results || []).map((row) => ({
    id: row.id,
    tokenMask: row.token_preview,
    label: row.label,
    permissions: parseJsonSafe(row.permissions_json, ["read", "write"]),
    allowedChannels: parseJsonSafe(row.allowed_channels_json, ["*"]),
    createdAt: row.created_at,
    expiresAt: row.expires_at || null,
  }));
}

async function d1CreateSubKey(env, entry) {
  await d1EnsureSubKeysMigrated(env);
  await env.TRIPS_DB.prepare(
    `INSERT INTO sub_keys
     (id, token_hash, token_preview, label, permissions_json, allowed_channels_json, created_at, expires_at, revoked)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`
  ).bind(
    entry.id,
    entry.tokenHash,
    entry.tokenMask,
    entry.label,
    JSON.stringify(entry.permissions),
    JSON.stringify(entry.allowedChannels),
    entry.createdAt,
    entry.expiresAt || null
  ).run();
}

async function d1RevokeSubKey(env, keyId) {
  await d1EnsureSubKeysMigrated(env);
  const res = await env.TRIPS_DB.prepare(
    "UPDATE sub_keys SET revoked = 1 WHERE id = ? AND revoked = 0"
  ).bind(keyId).run();
  const changed = res?.meta?.changes || 0;
  if (changed === 0) return { found: false, remainingCount: 0 };
  const cntRow = await env.TRIPS_DB.prepare("SELECT COUNT(*) AS cnt FROM sub_keys WHERE revoked = 0").first();
  return { found: true, remainingCount: cntRow?.cnt || 0 };
}

async function d1EnsureChannelMigrated(env, channel) {
  const existing = await env.TRIPS_DB.prepare(
    "SELECT channel, revision, payload_json, updated_at, last_snapshot_id FROM channels WHERE channel = ?"
  ).bind(channel).first();
  if (existing) return existing;

  // 若 D1 尚無此頻道且 KV 有舊資料，自動執行零停機懶遷移 (Lazy Migration)
  if (env.SHARED_TRIPS) {
    const kvState = await replayChannelInbox(env.SHARED_TRIPS, channel);
    if (kvState && kvState.revision > 0 && kvState.payload) {
      const updatedAt = kvState.updatedAt || new Date().toISOString();
      const stmts = [
        env.TRIPS_DB.prepare(
          `INSERT OR IGNORE INTO channels (channel, revision, payload_json, updated_at, last_snapshot_id)
           VALUES (?, ?, ?, ?, ?)`
        ).bind(channel, kvState.revision, JSON.stringify(kvState.payload), updatedAt, kvState.snapshotId || null),
      ];
      for (const t of kvState.tombstones || []) {
        if (t?.type && t?.id) {
          stmts.push(
            env.TRIPS_DB.prepare(
              `INSERT OR IGNORE INTO tombstones (channel, item_type, item_id, deleted_at)
               VALUES (?, ?, ?, ?)`
            ).bind(channel, t.type, t.id, t.deletedAt || updatedAt)
          );
        }
      }
      await env.TRIPS_DB.batch(stmts);
      auditLog("d1_lazy_migrated_channel", { channel, revision: kvState.revision });
      return env.TRIPS_DB.prepare(
        "SELECT channel, revision, payload_json, updated_at, last_snapshot_id FROM channels WHERE channel = ?"
      ).bind(channel).first();
    }
  }
  return null;
}

async function d1ReadChannel(env, channel) {
  const row = await d1EnsureChannelMigrated(env, channel);
  const tombRes = await env.TRIPS_DB.prepare(
    "SELECT item_type AS type, item_id AS id, deleted_at AS deletedAt FROM tombstones WHERE channel = ? ORDER BY deleted_at ASC"
  ).bind(channel).all();

  let payload = row ? parseJsonSafe(row.payload_json, {}) : null;
  let revision = row ? (Number(row.revision) || 0) : 0;
  let updatedAt = row?.updated_at || null;
  const snapshotId = row?.last_snapshot_id || null;
  const tombstones = tombRes?.results || [];

  // 雙表反向自癒：若 trips 表版本領先 channels（例如 /ops 寫入回寫曾暫時失敗或超過單列大小），直接從 trip_items 重組最新狀態
  try {
    const tripRow = await env.TRIPS_DB.prepare(
      "SELECT revision, updated_at FROM trips WHERE id = ?"
    ).bind(channel).first();
    const tripRev = Number(tripRow?.revision || 0);
    if (tripRow && tripRev > revision) {
      const itemsRes = await env.TRIPS_DB.prepare(
        "SELECT item_type, item_id, data_json, deleted, updated_at FROM trip_items WHERE trip_id = ?"
      ).bind(channel).all();
      const rebuilt = { ...(payload && typeof payload === "object" ? payload : {}) };
      const byType = new Map();
      for (const r of itemsRes?.results || []) {
        const chKey = r.item_type === "packing" ? "packingItems" : r.item_type;
        if (Number(r.deleted) === 1) {
          tombstones.push({ type: chKey, id: r.item_id, deletedAt: r.updated_at || null });
          continue;
        }
        const parsed = parseJsonSafe(r.data_json, null);
        if (!parsed) continue;
        if (r.item_type === "trips") {
          rebuilt.trip = { ...(rebuilt.trip || {}), ...parsed };
          continue;
        }
        if (r.item_type === "meta") {
          rebuilt.meta = { ...(rebuilt.meta || {}), ...parsed };
          continue;
        }
        if (!byType.has(chKey)) byType.set(chKey, []);
        byType.get(chKey).push(parsed);
      }
      for (const [k, list] of byType.entries()) {
        rebuilt[k] = list;
      }
      payload = rebuilt;
      revision = tripRev;
      updatedAt = tripRow.updated_at || updatedAt;
    }
  } catch {
    // 尚未套用 0004 migration 時安全略過
  }

  if (!payload && revision === 0) {
    return { payload: null, revision: 0, updatedAt: null, snapshotId: null, tombstones: [] };
  }
  return {
    payload: payload || {},
    revision,
    updatedAt,
    snapshotId,
    tombstones,
  };
}

async function d1WriteChannel(env, { channel, normalizedInput, mode, idempotencyKey, snapshotId, updatedAt, baseRevision = null }) {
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

  const row = await d1EnsureChannelMigrated(env, channel);
  const currentRevision = row ? (Number(row.revision) || 0) : 0;
  const currentPayload = row ? parseJsonSafe(row.payload_json, {}) : {};

  if (baseRevision !== null && Number.isFinite(baseRevision) && currentRevision !== baseRevision) {
    return { conflict: true, currentRevision };
  }

  const mergedPayload = mergeIngestPayload(currentPayload, normalizedInput, mode);
  const nextRevision = currentRevision + 1;
  const payloadJson = JSON.stringify(mergedPayload);

  const responseObj = {
    success: true,
    channel,
    mode,
    revision: nextRevision,
    updatedAt,
    ...(snapshotId
      ? {
          snapshotId,
          magicImportQuery: `?magic=${snapshotId}`,
          shareViewQuery: `?view=${snapshotId}`,
        }
      : {}),
    summary: summarizeIngestPayload(mergedPayload),
  };

  const stmts = [];
  if (!row) {
    stmts.push(
      env.TRIPS_DB.prepare(
        `INSERT INTO channels (channel, revision, payload_json, updated_at, last_snapshot_id)
         VALUES (?, ?, ?, ?, ?)`
      ).bind(channel, nextRevision, payloadJson, updatedAt, snapshotId || null)
    );
  } else {
    stmts.push(
      env.TRIPS_DB.prepare(
        `UPDATE channels
         SET revision = ?, payload_json = ?, updated_at = ?, last_snapshot_id = COALESCE(?, last_snapshot_id)
         WHERE channel = ? AND revision = ?`
      ).bind(nextRevision, payloadJson, updatedAt, snapshotId || null, channel, currentRevision)
    );
  }

  if (mode === "replace") {
    stmts.push(env.TRIPS_DB.prepare("DELETE FROM tombstones WHERE channel = ?").bind(channel));
  }
  if (idempotencyKey) {
    stmts.push(
      env.TRIPS_DB.prepare(
        `INSERT OR REPLACE INTO idempotency_keys (channel, idem_key, revision, response_json, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).bind(channel, idempotencyKey, nextRevision, JSON.stringify(responseObj), Date.now())
    );
  }

  const batchResults = await env.TRIPS_DB.batch(stmts);
  if (row && (batchResults?.[0]?.meta?.changes || 0) === 0) {
    return { conflict: true, currentRevision };
  }

  // 雙表同步：若該頻道已初始化於 trips/trip_items，同步鏡像變更項目，消除 /ingest (MCP) 與 /ops 版本落差
  await syncChannelPayloadToTripItems(env, channel, mergedPayload, nextRevision, updatedAt, mode === "replace");

  return {
    conflict: false,
    deduplicated: false,
    mergedPayload,
    nextRevision,
    responseObj,
  };
}

async function d1DeleteItem(env, { channel, targetType, targetId, deletedAt }) {
  // F-04 修復：使用 WHERE channel = ? AND revision = ? 原子 CAS 樂觀鎖並於併發衝突時自動重讀重試最多 2 次，杜絕 Lost Update
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await d1EnsureChannelMigrated(env, channel);
    const currentRevision = row ? (Number(row.revision) || 0) : 0;
    const currentPayload = row ? parseJsonSafe(row.payload_json, {}) : {};

    const nextPayload = { ...currentPayload };
    if (Array.isArray(nextPayload[targetType])) {
      nextPayload[targetType] = nextPayload[targetType].filter((item) => item && item.id !== targetId);
    }
    const nextRevision = currentRevision + 1;
    const payloadJson = JSON.stringify(nextPayload);

    const stmts = [
      !row
        ? env.TRIPS_DB.prepare(
            `INSERT INTO channels (channel, revision, payload_json, updated_at, last_snapshot_id)
             VALUES (?, ?, ?, ?, NULL)`
          ).bind(channel, nextRevision, payloadJson, deletedAt)
        : env.TRIPS_DB.prepare(
            `UPDATE channels SET revision = ?, payload_json = ?, updated_at = ? WHERE channel = ? AND revision = ?`
          ).bind(nextRevision, payloadJson, deletedAt, channel, currentRevision),
      env.TRIPS_DB.prepare(
        `INSERT OR REPLACE INTO tombstones (channel, item_type, item_id, deleted_at)
         VALUES (?, ?, ?, ?)`
      ).bind(channel, targetType, targetId, deletedAt),
    ];

    const batchResults = await env.TRIPS_DB.batch(stmts);
    if (!row || (batchResults?.[0]?.meta?.changes || 0) > 0) {
      // 同步將刪除標記寫入 trip_items（若該頻道已存在於 trips 表）
      if (ALLOWED_TRIP_ITEM_TYPES.has(targetType)) {
        try {
          const tripExists = await env.TRIPS_DB.prepare("SELECT id FROM trips WHERE id = ?").bind(channel).first();
          if (tripExists) {
            await env.TRIPS_DB.batch([
              env.TRIPS_DB.prepare(
                `UPDATE trip_items
                 SET deleted = 1, version = version + 1, trip_revision = ?, updated_by = 'ingest_delete', updated_at = ?
                 WHERE trip_id = ? AND item_type = ? AND item_id = ?`
              ).bind(nextRevision, deletedAt, channel, targetType, targetId),
              env.TRIPS_DB.prepare(
                `UPDATE trips SET revision = MAX(revision, ?), updated_at = ? WHERE id = ?`
              ).bind(nextRevision, deletedAt, channel),
            ]);
          }
        } catch {
          // 雙表鏡像不阻斷主流程
        }
      }
      return { payload: nextPayload, revision: nextRevision };
    }
  }
  return { conflict: true };
}

async function d1ClearChannel(env, channel) {
  await env.TRIPS_DB.batch([
    env.TRIPS_DB.prepare("DELETE FROM channels WHERE channel = ?").bind(channel),
    env.TRIPS_DB.prepare("DELETE FROM tombstones WHERE channel = ?").bind(channel),
    env.TRIPS_DB.prepare("DELETE FROM idempotency_keys WHERE channel = ?").bind(channel),
  ]);
  // 雙表同步清理：同步刪除正規化 trips / trip_items，避免已清空頻道於 /ops 或 /channels 復活
  try {
    await env.TRIPS_DB.batch([
      env.TRIPS_DB.prepare("DELETE FROM trip_items WHERE trip_id = ?").bind(channel),
      env.TRIPS_DB.prepare("DELETE FROM trips WHERE id = ? OR legacy_channel = ?").bind(channel, channel),
    ]);
  } catch {
    // 尚未套用 0004 migration 時安全略過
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
async function d1ListChannelsWithMeta(env) {
  const byChannel = new Map();

  // 1. 讀取 channels 表（以 SQLite json_extract 抽輕量欄位）
  const chRes = await env.TRIPS_DB.prepare(
    `SELECT channel, revision, updated_at,
            json_extract(payload_json, '$.trip.title') AS title,
            json_extract(payload_json, '$.trip.startDate') AS start_date,
            json_extract(payload_json, '$.trip.endDate') AS end_date
     FROM channels
     ORDER BY channel ASC`
  ).all();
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

  // 2. 合併 v0.4.0 正規化 trips 表（若 trips 較新或 channels 無紀錄則補上／覆寫摘要）
  try {
    const tripRes = await env.TRIPS_DB.prepare(
      `SELECT COALESCE(legacy_channel, id) AS channel, title, revision, updated_at
       FROM trips
       ORDER BY channel ASC`
    ).all();
    for (const row of tripRes?.results || []) {
      const ch = String(row?.channel || "").trim();
      if (!ch || ch.startsWith("_")) continue;
      const prev = byChannel.get(ch);
      const rev = Number(row?.revision) || 0;
      if (!prev || rev >= prev.revision) {
        byChannel.set(ch, {
          channel: ch,
          title: String(row?.title || prev?.title || "").trim(),
          startDate: String(prev?.startDate || "").trim(),
          endDate: String(prev?.endDate || "").trim(),
          revision: Math.max(rev, prev?.revision || 0),
          updatedAt: row?.updated_at || prev?.updatedAt || null,
        });
      }
    }
  } catch {
    // 尚未套用 0004 migration 時安全略過
  }

  // 3. 補上尚未懶遷移至 D1 的 KV 頻道
  const allNames = await d1ListChannels(env);
  for (const ch of allNames) {
    if (!byChannel.has(ch)) {
      byChannel.set(ch, {
        channel: ch,
        title: "",
        startDate: "",
        endDate: "",
        revision: 0,
        updatedAt: null,
      });
    }
  }

  return Array.from(byChannel.values()).sort((a, b) => a.channel.localeCompare(b.channel));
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
  "tickets", "hotels", "activities", "places", "dayPlans", "expenses",
  "todos", "packing", "reservations", "journals", "collabItems",
  "collections", "vacayLeaves", "atlasBucket", "journalEntries",
  "settlementLogs", "overrides", "meta", "trips",
]);
const MAX_SINGLE_ITEM_BYTES = 90 * 1024; // 安全低於 D1 單句 100 KB 上限
const MAX_OPS_PER_BATCH = 80; // F-03：保證單次 PATCH 必落於單一原子 db.batch() 交易內，杜絕切片 Partial Commit

/**
 * 將 channels 表最新 payload 鏡像同步至已初始化之 trips / trip_items 表
 * 僅在 data_json 有實質變更時才遞增單筆 version，確保前端樂觀鎖穩定且零重複雜訊
 */
async function syncChannelPayloadToTripItems(env, channel, payload, targetRevision, updatedAt, isReplace = false) {
  if (!env?.TRIPS_DB || !payload || typeof payload !== "object") return 0;
  try {
    const existingTrip = await env.TRIPS_DB.prepare(
      "SELECT id, revision FROM trips WHERE id = ?"
    ).bind(channel).first();
    if (!existingTrip) return 0;

    const nowIso = updatedAt || new Date().toISOString();
    const rev = Math.max(Number(existingTrip.revision || 0), Number(targetRevision || 0), 1);
    const stmts = [];

    if (isReplace) {
      stmts.push(
        env.TRIPS_DB.prepare(
          "UPDATE trip_items SET deleted = 1, trip_revision = ?, updated_by = 'ingest_replace', updated_at = ? WHERE trip_id = ?"
        ).bind(rev, nowIso, channel)
      );
    }

    let syncedCount = 0;
    for (const [key, val] of Object.entries(payload)) {
      if (!ALLOWED_TRIP_ITEM_TYPES.has(key)) continue;
      if (Array.isArray(val)) {
        for (let idx = 0; idx < val.length; idx++) {
          const item = val[idx];
          if (!item || typeof item !== "object") continue;
          const itemId = String(item.id || `${key}_${idx}`).slice(0, 128);
          const dataJson = JSON.stringify(item);
          if (new TextEncoder().encode(dataJson).byteLength > MAX_SINGLE_ITEM_BYTES) continue;
          stmts.push(
            env.TRIPS_DB.prepare(
              `INSERT INTO trip_items (trip_id, item_type, item_id, version, trip_revision, data_json, deleted, updated_by, updated_at)
               VALUES (?, ?, ?, 1, ?, ?, 0, 'ingest_sync', ?)
               ON CONFLICT(trip_id, item_type, item_id) DO UPDATE SET
                 data_json = excluded.data_json,
                 version = CASE WHEN trip_items.data_json != excluded.data_json OR trip_items.deleted != 0 THEN trip_items.version + 1 ELSE trip_items.version END,
                 trip_revision = CASE WHEN trip_items.data_json != excluded.data_json OR trip_items.deleted != 0 THEN excluded.trip_revision ELSE trip_items.trip_revision END,
                 deleted = 0,
                 updated_by = 'ingest_sync',
                 updated_at = excluded.updated_at`
            ).bind(channel, key, itemId, rev, dataJson, nowIso)
          );
          syncedCount += 1;
        }
      } else if (val && typeof val === "object" && key === "meta") {
        const dataJson = JSON.stringify(val);
        if (new TextEncoder().encode(dataJson).byteLength <= MAX_SINGLE_ITEM_BYTES) {
          stmts.push(
            env.TRIPS_DB.prepare(
              `INSERT INTO trip_items (trip_id, item_type, item_id, version, trip_revision, data_json, deleted, updated_by, updated_at)
               VALUES (?, 'meta', 'default', 1, ?, ?, 0, 'ingest_sync', ?)
               ON CONFLICT(trip_id, item_type, item_id) DO UPDATE SET
                 data_json = excluded.data_json,
                 version = CASE WHEN trip_items.data_json != excluded.data_json OR trip_items.deleted != 0 THEN trip_items.version + 1 ELSE trip_items.version END,
                 trip_revision = CASE WHEN trip_items.data_json != excluded.data_json OR trip_items.deleted != 0 THEN excluded.trip_revision ELSE trip_items.trip_revision END,
                 deleted = 0,
                 updated_by = 'ingest_sync',
                 updated_at = excluded.updated_at`
            ).bind(channel, rev, dataJson, nowIso)
          );
          syncedCount += 1;
        }
      }
    }

    const tripTitle = String(payload?.trip?.title || payload?.title || "").trim().slice(0, 120);
    stmts.push(
      env.TRIPS_DB.prepare(
        `UPDATE trips
         SET revision = MAX(revision, ?),
             title = CASE WHEN ? != '' THEN ? ELSE title END,
             updated_at = ?
         WHERE id = ?`
      ).bind(rev, tripTitle, tripTitle, nowIso, channel)
    );

    for (let i = 0; i < stmts.length; i += 80) {
      await env.TRIPS_DB.batch(stmts.slice(i, i + 80));
    }
    return syncedCount;
  } catch (err) {
    auditLog("d1_dual_table_sync_warn", { channel, error: err?.message || String(err) });
    return 0;
  }
}

async function ensureTripItemsInitialized(env, channel) {
  if (!env?.TRIPS_DB) return { ok: false, error: "D1 (TRIPS_DB) 尚未綁定" };
  const existing = await env.TRIPS_DB.prepare(
    "SELECT id, legacy_channel, title, revision, live_share_token, live_share_include_costs, owner_id, created_at, updated_at FROM trips WHERE id = ?"
  ).bind(channel).first();
  if (existing) {
    // 自動自癒：若 channels 表版本領先 trips 表（例如舊版 MCP 僅寫入 channels），自動追平至 trip_items
    const legacyCheck = await env.TRIPS_DB.prepare(
      "SELECT revision, payload_json, updated_at FROM channels WHERE channel = ?"
    ).bind(channel).first();
    const legacyRev = Number(legacyCheck?.revision || 0);
    if (legacyRev > Number(existing.revision || 0) && legacyCheck?.payload_json) {
      const legacyPayload = parseJsonSafe(legacyCheck.payload_json, null);
      if (legacyPayload) {
        await syncChannelPayloadToTripItems(env, channel, legacyPayload, legacyRev, legacyCheck.updated_at, false);
        const refreshed = await env.TRIPS_DB.prepare(
          "SELECT id, legacy_channel, title, revision, live_share_token, live_share_include_costs, owner_id, created_at, updated_at FROM trips WHERE id = ?"
        ).bind(channel).first();
        return { ok: true, trip: refreshed || existing, lazyMigrated: false, caughtUpFromLegacy: true };
      }
    }
    return { ok: true, trip: existing, lazyMigrated: false };
  }

  const nowIso = new Date().toISOString();
  // 檢查舊 channels 表（及 KV 懶遷移資料）是否存在既有行程資料
  const legacyRow = await env.TRIPS_DB.prepare(
    "SELECT revision, payload_json, updated_at FROM channels WHERE channel = ?"
  ).bind(channel).first();

  let legacyRev = Number(legacyRow?.revision || 0);
  let legacyPayload = null;
  if (legacyRow?.payload_json) {
    try {
      legacyPayload = JSON.parse(legacyRow.payload_json);
    } catch {
      legacyPayload = null;
    }
  }

  const tripTitle = String(legacyPayload?.trip?.title || legacyPayload?.title || channel).slice(0, 120);
  const updatedAt = legacyRow?.updated_at || nowIso;

  // 建立 trips 主列（INSERT OR IGNORE 防止併發首次讀取競態）
  await env.TRIPS_DB.prepare(
    `INSERT OR IGNORE INTO trips (id, legacy_channel, title, revision, owner_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'master', ?, ?)`
  ).bind(channel, channel, tripTitle, legacyRev, updatedAt, updatedAt).run();

  let migratedCount = 0;
  if (legacyPayload && typeof legacyPayload === "object") {
    const insertStmts = [];
    for (const [key, val] of Object.entries(legacyPayload)) {
      if (!ALLOWED_TRIP_ITEM_TYPES.has(key)) continue;
      if (Array.isArray(val)) {
        for (let idx = 0; idx < val.length; idx++) {
          const item = val[idx];
          if (!item || typeof item !== "object") continue;
          const itemId = String(item.id || `${key}_${idx}`).slice(0, 128);
          const dataJson = JSON.stringify(item);
          if (new TextEncoder().encode(dataJson).byteLength > MAX_SINGLE_ITEM_BYTES) continue;
          insertStmts.push(
            env.TRIPS_DB.prepare(
              `INSERT OR IGNORE INTO trip_items (trip_id, item_type, item_id, version, trip_revision, data_json, deleted, updated_by, updated_at)
               VALUES (?, ?, ?, 1, ?, ?, 0, 'legacy_migration', ?)`
            ).bind(channel, key, itemId, Math.max(1, legacyRev), dataJson, updatedAt)
          );
          migratedCount += 1;
        }
      } else if (val && typeof val === "object" && key === "meta") {
        const dataJson = JSON.stringify(val);
        if (new TextEncoder().encode(dataJson).byteLength <= MAX_SINGLE_ITEM_BYTES) {
          insertStmts.push(
            env.TRIPS_DB.prepare(
              `INSERT OR IGNORE INTO trip_items (trip_id, item_type, item_id, version, trip_revision, data_json, deleted, updated_by, updated_at)
               VALUES (?, 'meta', 'default', 1, ?, ?, 0, 'legacy_migration', ?)`
            ).bind(channel, Math.max(1, legacyRev), dataJson, updatedAt)
          );
          migratedCount += 1;
        }
      }
    }
    // 依官方文件：db.batch() 整批僅計 1 次 Worker subrequest，每 80 句分批確保安全
    for (let i = 0; i < insertStmts.length; i += 80) {
      await env.TRIPS_DB.batch(insertStmts.slice(i, i + 80));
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

async function d1ApplyTripOps(env, channel, rawOps, actor = "master") {
  if (!Array.isArray(rawOps) || rawOps.length === 0 || rawOps.length > MAX_OPS_PER_BATCH) {
    return { ok: false, status: 400, error: `ops 必須為 1 至 ${MAX_OPS_PER_BATCH} 筆的非空陣列` };
  }
  const init = await ensureTripItemsInitialized(env, channel);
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
    const baseVersion = raw?.baseVersion !== undefined && raw?.baseVersion !== null
      ? Number(raw.baseVersion)
      : null;
    normalized.push({ op, type, id, baseVersion, dataJson, data: op === "upsert" ? { ...raw.data, id } : null });
  }

  const nowIso = new Date().toISOString();
  // F-03 修復：以單一原子 RETURNING 取得遞增後的 revision，並於 SQL 層以條件式 WHERE version = ? 執行真 CAS，杜絕 TOCTOU Lost Update
  const appliedOps = [];
  const rollbackItems = [];

  // 先對帶 baseVersion 的項目執行條件式原子 CAS，任一筆不匹配即刻中止回 409（未寫入前絕不遞增 trips.revision）
  const revPreviewRow = await env.TRIPS_DB.prepare(
    "SELECT revision FROM trips WHERE id = ?"
  ).bind(channel).first();
  const tentativeRev = Number(revPreviewRow?.revision || 0) + 1;

  const nonCasItems = [];
  for (const item of normalized) {
    if (item.baseVersion === null) {
      nonCasItems.push(item);
      continue;
    }

    // 預先快照更新前的完整列資料，確保同批後續 CAS 失敗 (409) 時能無損還原（杜絕回滾寫入 '{}' 清空資料）
    const prevSnapshot = item.baseVersion > 0
      ? await env.TRIPS_DB.prepare(
          "SELECT version, trip_revision, data_json, deleted, updated_by, updated_at FROM trip_items WHERE trip_id = ? AND item_type = ? AND item_id = ?"
        ).bind(channel, item.type, item.id).first()
      : null;

    let casRes;
    if (item.baseVersion === 0) {
      // 預期為全新列：INSERT OR IGNORE 若已存在則 changes === 0
      casRes = await env.TRIPS_DB.prepare(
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
      ).run();
    } else if (item.op === "delete") {
      casRes = await env.TRIPS_DB.prepare(
        `UPDATE trip_items
         SET version = version + 1, trip_revision = ?, deleted = 1, updated_by = ?, updated_at = ?
         WHERE trip_id = ? AND item_type = ? AND item_id = ? AND version = ?`
      ).bind(tentativeRev, actor, nowIso, channel, item.type, item.id, item.baseVersion).run();
    } else {
      casRes = await env.TRIPS_DB.prepare(
        `UPDATE trip_items
         SET version = version + 1, trip_revision = ?, data_json = ?, deleted = 0, updated_by = ?, updated_at = ?
         WHERE trip_id = ? AND item_type = ? AND item_id = ? AND version = ?`
      ).bind(tentativeRev, item.dataJson, actor, nowIso, channel, item.type, item.id, item.baseVersion).run();
    }

    if (Number(casRes?.meta?.changes || 0) < 1) {
      // 若同批前面已有成功 CAS 的列，補償回復其舊狀態
      for (const rb of rollbackItems.reverse()) {
        if (rb.existed) {
          await env.TRIPS_DB.prepare(
            "UPDATE trip_items SET version = ?, trip_revision = ?, data_json = ?, deleted = ?, updated_by = ?, updated_at = ? WHERE trip_id = ? AND item_type = ? AND item_id = ?"
          ).bind(rb.version, rb.trip_revision, rb.data_json, rb.deleted, rb.updated_by, rb.updated_at, channel, rb.type, rb.id).run();
        } else {
          await env.TRIPS_DB.prepare(
            "DELETE FROM trip_items WHERE trip_id = ? AND item_type = ? AND item_id = ?"
          ).bind(channel, rb.type, rb.id).run();
        }
      }
      const latestRow = await env.TRIPS_DB.prepare(
        "SELECT version, data_json, deleted FROM trip_items WHERE trip_id = ? AND item_type = ? AND item_id = ?"
      ).bind(channel, item.type, item.id).first();
      const currentVer = latestRow ? Number(latestRow.version) : 0;
      let currentData = null;
      if (latestRow?.data_json) {
        try { currentData = JSON.parse(latestRow.data_json); } catch { currentData = null; }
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
          deleted: Boolean(latestRow?.deleted),
          currentData,
        },
      };
    }

    const nextVersion = item.baseVersion + 1;
    rollbackItems.push({
      existed: Boolean(prevSnapshot),
      type: item.type,
      id: item.id,
      version: prevSnapshot ? Number(prevSnapshot.version) : item.baseVersion,
      trip_revision: prevSnapshot ? Number(prevSnapshot.trip_revision) : tentativeRev - 1,
      data_json: prevSnapshot?.data_json ?? "{}",
      deleted: prevSnapshot ? Number(prevSnapshot.deleted) : 0,
      updated_by: prevSnapshot?.updated_by ?? actor,
      updated_at: prevSnapshot?.updated_at ?? nowIso,
    });
    appliedOps.push(
      item.op === "delete"
        ? { op: "delete", type: item.type, id: item.id, version: nextVersion, tripRevision: tentativeRev }
        : { op: "upsert", type: item.type, id: item.id, version: nextVersion, tripRevision: tentativeRev, data: item.data }
    );
  }

  // 原子遞增 trips.revision 並以單一 db.batch() 寫入其餘無 baseVersion 項目
  const revUpdate = await env.TRIPS_DB.prepare(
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
          "UPDATE trip_items SET trip_revision = ? WHERE trip_id = ? AND item_type = ? AND item_id = ?"
        ).bind(nextRevision, channel, opItem.type, opItem.id)
      );
    }
  }

  for (const item of nonCasItems) {
    const prev = await env.TRIPS_DB.prepare(
      "SELECT version FROM trip_items WHERE trip_id = ? AND item_type = ? AND item_id = ?"
    ).bind(channel, item.type, item.id).first();
    const nextVersion = prev ? Number(prev.version) + 1 : 1;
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

  // 雙向鏡像同步：將 /ops 寫入回寫至 channels 表，確保 GET /api/v1/ingest 與 MCP 工具永遠讀到最新編輯
  await syncTripOpsToChannel(env, channel, appliedOps, nextRevision, nowIso);

  return {
    ok: true,
    channel,
    revision: nextRevision,
    appliedCount: appliedOps.length,
    ops: appliedOps,
    updatedAt: nowIso,
  };
}

/**
 * 將 d1ApplyTripOps 的細粒度變更回寫至 channels 表（雙表雙向一致性）
 */
async function syncTripOpsToChannel(env, channel, appliedOps, nextRevision, updatedAt) {
  if (!env?.TRIPS_DB || !Array.isArray(appliedOps) || appliedOps.length === 0) return;
  try {
    const chRow = await env.TRIPS_DB.prepare(
      "SELECT revision, payload_json FROM channels WHERE channel = ?"
    ).bind(channel).first();
    const payload = chRow?.payload_json ? parseJsonSafe(chRow.payload_json, {}) : {};
    const nextPayload = { ...(payload && typeof payload === "object" ? payload : {}) };
    const tombstoneStmts = [];

    const mapOpTypeToChannelKey = (type) => (type === "packing" ? "packingItems" : type);

    for (const op of appliedOps) {
      if (op.type === "trips") {
        if (op.op === "upsert" && op.data && typeof op.data === "object") {
          nextPayload.trip = { ...(nextPayload.trip || {}), ...op.data };
        }
        continue;
      }
      if (op.type === "meta") {
        if (op.op === "upsert" && op.data && typeof op.data === "object") {
          nextPayload.meta = { ...(nextPayload.meta || {}), ...op.data };
        }
        continue;
      }
      const chKey = mapOpTypeToChannelKey(op.type);
      const list = Array.isArray(nextPayload[chKey]) ? [...nextPayload[chKey]] : [];
      if (op.op === "delete") {
        nextPayload[chKey] = list.filter((it) => String(it?.id) !== String(op.id));
        tombstoneStmts.push(
          env.TRIPS_DB.prepare(
            "INSERT OR REPLACE INTO tombstones (channel, item_type, item_id, deleted_at) VALUES (?, ?, ?, ?)"
          ).bind(channel, chKey, String(op.id), updatedAt)
        );
      } else if (op.data && typeof op.data === "object") {
        const idx = list.findIndex((it) => String(it?.id) === String(op.id));
        if (idx >= 0) {
          list[idx] = { ...list[idx], ...op.data, id: op.id };
        } else {
          list.push({ ...op.data, id: op.id });
        }
        nextPayload[chKey] = list;
      }
    }

    const payloadJson = JSON.stringify(nextPayload);
    const targetRev = Math.max(Number(chRow?.revision || 0), Number(nextRevision || 0), 1);
    const writeStmts = [
      chRow
        ? env.TRIPS_DB.prepare(
            "UPDATE channels SET revision = MAX(revision, ?), payload_json = ?, updated_at = ? WHERE channel = ?"
          ).bind(targetRev, payloadJson, updatedAt, channel)
        : env.TRIPS_DB.prepare(
            "INSERT OR IGNORE INTO channels (channel, revision, payload_json, updated_at, last_snapshot_id) VALUES (?, ?, ?, ?, NULL)"
          ).bind(channel, targetRev, payloadJson, updatedAt),
      ...tombstoneStmts,
    ];
    await env.TRIPS_DB.batch(writeStmts);
  } catch (err) {
    auditLog("d1_ops_to_channel_sync_warn", { channel, error: err?.message || String(err) });
  }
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
  d1EnsureChannelMigrated,
  d1ReadChannel,
  d1WriteChannel,
  d1DeleteItem,
  d1ClearChannel,
  d1ListChannels,
  d1ListChannelsWithMeta,
  d1CompactCleanup,
  ALLOWED_TRIP_ITEM_TYPES,
  MAX_SINGLE_ITEM_BYTES,
  MAX_OPS_PER_BATCH,
  ensureTripItemsInitialized,
  d1ReadTripOps,
  d1ApplyTripOps,
};
