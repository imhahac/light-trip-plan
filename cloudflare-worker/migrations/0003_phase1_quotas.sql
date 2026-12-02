-- Light Trip Plan Worker API v4.0 Phase 1 — Per-Subject AI Quota Isolation
-- 依金鑰 / 用戶分開追蹤每日 Workers AI 用量，避免單一用戶耗盡全站免費額度

CREATE TABLE IF NOT EXISTS ai_user_daily_usage (
  usage_date TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (usage_date, subject_id)
);
CREATE INDEX IF NOT EXISTS idx_ai_user_usage_date ON ai_user_daily_usage (usage_date);
