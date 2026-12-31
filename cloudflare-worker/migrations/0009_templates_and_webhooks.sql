-- 0009_templates_and_webhooks.sql
-- F19: Community anonymized public route templates
-- F21: Per-channel outbound automation webhooks (Discord / LINE / generic JSON)

CREATE TABLE IF NOT EXISTS public_templates (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  destination TEXT DEFAULT '',
  region TEXT DEFAULT 'japan',
  season TEXT DEFAULT 'all',
  days INTEGER DEFAULT 1,
  tags_json TEXT DEFAULT '[]',
  payload_json TEXT NOT NULL,
  author_user_id TEXT DEFAULT '',
  clone_count INTEGER DEFAULT 0,
  status TEXT DEFAULT 'active',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_public_templates_active
  ON public_templates(status, region, created_at DESC);

CREATE TABLE IF NOT EXISTS trip_webhooks (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'json',
  url TEXT NOT NULL,
  secret TEXT DEFAULT '',
  events_json TEXT DEFAULT '[]',
  enabled INTEGER DEFAULT 1,
  created_by TEXT DEFAULT '',
  created_at INTEGER NOT NULL,
  last_triggered_at INTEGER DEFAULT NULL,
  last_status INTEGER DEFAULT NULL
);

CREATE INDEX IF NOT EXISTS idx_trip_webhooks_channel
  ON trip_webhooks(channel);
