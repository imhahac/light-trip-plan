-- Light Trip Plan Worker API v4.0 Phase 4 — Multi-Tenant Auth, Invite Codes & Trip RBAC
-- 支援 100+ 註冊用戶（Google OAuth + Resend Magic Link + 邀請碼名額控管 + trip_members 權限隔離）

-- 1. 使用者帳號表
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  avatar_url TEXT DEFAULT '',
  auth_provider TEXT NOT NULL DEFAULT 'google',
  role TEXT NOT NULL DEFAULT 'user',
  storage_used_bytes INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_login_at TEXT NOT NULL
);

-- 2. 邀請碼與名額控管表
CREATE TABLE IF NOT EXISTS invite_codes (
  code TEXT PRIMARY KEY,
  created_by TEXT NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 10,
  used_count INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  revoked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- 3. Magic Link 一次性登入 Token + Refresh Session 表
CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  token_type TEXT NOT NULL,
  invite_code TEXT DEFAULT '',
  expires_at INTEGER NOT NULL,
  consumed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_exp ON auth_sessions (expires_at);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_email ON auth_sessions (email, token_type, created_at);

-- 4. 旅程成員與角色權限表 (owner | editor | viewer)
CREATE TABLE IF NOT EXISTS trip_members (
  trip_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'editor',
  joined_at TEXT NOT NULL,
  PRIMARY KEY (trip_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_trip_members_user ON trip_members (user_id);
