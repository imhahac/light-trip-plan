-- Light Trip Plan Worker API v4.0 Phase 2 — Item-Row Normalized Storage
-- 徹底消除單列 channels.payload_json 900KB 上限與 20 人同時寫入鎖競爭，並支援增量拉取 (trip_revision > ?)

-- 1. 旅程主表（對應舊 channels.channel 做雙讀懶遷移，預留 Phase 3/4 Live 分享與擁有者欄位）
CREATE TABLE IF NOT EXISTS trips (
  id TEXT PRIMARY KEY,
  legacy_channel TEXT UNIQUE,
  title TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 0,
  live_share_token TEXT UNIQUE,
  live_share_include_costs INTEGER NOT NULL DEFAULT 0,
  owner_id TEXT NOT NULL DEFAULT 'master',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 2. 項目列混合正規化表（每筆景點/機票/飯店/記帳/待辦/日誌/共筆獨立一列與獨立版本號）
CREATE TABLE IF NOT EXISTS trip_items (
  trip_id TEXT NOT NULL,
  item_type TEXT NOT NULL,
  item_id TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  trip_revision INTEGER NOT NULL DEFAULT 1,
  data_json TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT NOT NULL DEFAULT 'master',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (trip_id, item_type, item_id)
);
CREATE INDEX IF NOT EXISTS idx_trip_items_rev ON trip_items (trip_id, trip_revision);
CREATE INDEX IF NOT EXISTS idx_trip_items_type ON trip_items (trip_id, item_type, deleted);

-- 3. 個人全域資料表（預備取代單人 _global，依 user_id 嚴格隔離 Vacay / Atlas / Collections）
CREATE TABLE IF NOT EXISTS user_global_items (
  user_id TEXT NOT NULL,
  item_type TEXT NOT NULL,
  item_id TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  data_json TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, item_type, item_id)
);
CREATE INDEX IF NOT EXISTS idx_user_global_type ON user_global_items (user_id, item_type, deleted);
