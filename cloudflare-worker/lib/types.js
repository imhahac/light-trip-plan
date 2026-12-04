/**
 * types.js
 * Cloudflare Worker D1 Schema & API DTO 共用 JSDoc 型別合約（TD-10）
 * 對應 migrations/0004_item_rows_v4.sql 與 0005_multi_tenant_auth.sql，避免欄位名稱漂移
 */

/**
 * @typedef {Object} TripRow
 * @property {string} id - Primary key (matches channel slug)
 * @property {string|null} legacy_channel
 * @property {string} title
 * @property {number} revision
 * @property {string|null} live_share_token
 * @property {number} live_share_include_costs - 0 or 1
 * @property {string} owner_id
 * @property {string} created_at
 * @property {string} updated_at
 */

/**
 * @typedef {Object} TripItemRow
 * @property {string} trip_id
 * @property {string} item_type
 * @property {string} item_id
 * @property {number} version
 * @property {number} trip_revision
 * @property {string} data_json
 * @property {number} deleted - 0 or 1
 * @property {string} updated_by
 * @property {string} updated_at
 */

/**
 * @typedef {Object} TripMemberRow
 * @property {string} trip_id - Note: column is trip_id (NOT channel)
 * @property {string} user_id
 * @property {'owner'|'editor'|'viewer'} role
 * @property {string} joined_at
 */

/**
 * @typedef {Object} AppliedOp
 * @property {'upsert'|'delete'} op
 * @property {string} type
 * @property {string} id
 * @property {number} [version]
 * @property {number} [tripRevision]
 * @property {Object} [data]
 */

/**
 * @typedef {Object} AuthContext
 * @property {boolean} ok
 * @property {'admin'|'subkey'|'user'} [role]
 * @property {string} [keyId]
 * @property {string} [userId]
 * @property {string} [email]
 * @property {string} [label]
 * @property {string[]} [permissions]
 * @property {string[]} [allowedChannels]
 */

export {};
