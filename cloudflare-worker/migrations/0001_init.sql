-- Light Trip Plan Worker API v2.2 — Cloudflare D1 Initial Schema
-- Hybrid Architecture: D1 handles strongly-consistent /api/v1/* sync & sub-keys;
-- KV (SHARED_TRIPS) continues to handle /share/:uuid 30-day TTL read-only snapshots.

-- 1. 頻道主狀態表（強一致原子版本號）
CREATE TABLE IF NOT EXISTS channels (
  channel TEXT PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL,
  last_snapshot_id TEXT
);

-- 2. 冪等鍵防重表（取代 Inbox 掃描，7 天自動 Lazy GC）
CREATE TABLE IF NOT EXISTS idempotency_keys (
  channel TEXT NOT NULL,
  idem_key TEXT NOT NULL,
  revision INTEGER NOT NULL,
  response_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (channel, idem_key)
);
CREATE INDEX IF NOT EXISTS idx_idem_created_at ON idempotency_keys (created_at);

-- 3. 單筆刪除墓碑表（精準記錄 DELETE ?type=&id=）
CREATE TABLE IF NOT EXISTS tombstones (
  channel TEXT NOT NULL,
  item_type TEXT NOT NULL,
  item_id TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  PRIMARY KEY (channel, item_type, item_id)
);

-- 4. 動態子金鑰表（SHA-256 雜湊、即時撤銷零延遲）
CREATE TABLE IF NOT EXISTS sub_keys (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  token_preview TEXT NOT NULL,
  label TEXT NOT NULL,
  permissions_json TEXT NOT NULL,
  allowed_channels_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  revoked INTEGER NOT NULL DEFAULT 0
);
