/**
 * d1SubKeysRepo.js
 * Cloudflare D1 動態子金鑰（sub_keys）資料存取層（含 KV 懶遷移與即時撤銷）
 */

import { auditLog, parseJsonSafe } from "./sharedUtils.js";
import { loadSubKeysRegistry } from "./kvLegacyReplay.js";

export async function d1EnsureSubKeysMigrated(env) {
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

export async function d1FindSubKeyByHash(env, tokenHash) {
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

export async function d1ListSubKeys(env) {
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

export async function d1CreateSubKey(env, entry) {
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

export async function d1RevokeSubKey(env, keyId) {
  await d1EnsureSubKeysMigrated(env);
  const res = await env.TRIPS_DB.prepare(
    "UPDATE sub_keys SET revoked = 1 WHERE id = ? AND revoked = 0"
  ).bind(keyId).run();
  const changed = res?.meta?.changes || 0;
  if (changed === 0) return { found: false, remainingCount: 0 };
  const cntRow = await env.TRIPS_DB.prepare("SELECT COUNT(*) AS cnt FROM sub_keys WHERE revoked = 0").first();
  return { found: true, remainingCount: cntRow?.cnt || 0 };
}
