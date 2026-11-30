-- Light Trip Plan Worker API v2.3+ — Phase CF-1..CF-4 Operational & Media Tables
-- 1. Cron 當日推播去重表（防止 Cloudflare Cron at-least-once 偶發重複推播）
CREATE TABLE IF NOT EXISTS cron_runs (
  run_date TEXT NOT NULL,
  channel TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  channels_sent TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (run_date, channel)
);

-- 2. Workers AI 每日用量計數表（保護免費層 10,000 Neurons/天 額度）
CREATE TABLE IF NOT EXISTS ai_daily_usage (
  usage_date TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0
);

-- 3. R2 媒體與憑證索引表（供 CF-2 景點照 / 收據 / PDF / GPX 管理）
CREATE TABLE IF NOT EXISTS media_files (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  r2_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_media_channel ON media_files (channel);

-- 4. Durable Objects WebSocket 60 秒一次性票券表（供 CF-4 防 URL Token 外洩）
CREATE TABLE IF NOT EXISTS ws_tickets (
  ticket TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  key_id TEXT NOT NULL,
  label TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ws_tickets_exp ON ws_tickets (expires_at);
