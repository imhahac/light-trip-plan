-- Migration 0007: Formalize Google Maps Proxy Quota Usage Table (replaces runtime DDL)
CREATE TABLE IF NOT EXISTS maps_quota_usage (
  period TEXT NOT NULL,
  bucket TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (period, bucket)
);
