-- 0006_invite_trip_binding.sql
-- 讓邀請碼支援綁定特定行程頻道與預設角色（一鍵協作邀請連結 ?invite=CODE&ch=CHANNEL）
ALTER TABLE invite_codes ADD COLUMN trip_channel TEXT DEFAULT '';
ALTER TABLE invite_codes ADD COLUMN trip_role TEXT DEFAULT 'editor';
CREATE INDEX IF NOT EXISTS idx_invite_codes_channel ON invite_codes(trip_channel);
