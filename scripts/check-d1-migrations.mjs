#!/usr/bin/env node
/**
 * check-d1-migrations.mjs
 * M5 D1 Migration 序號治理檢查腳本：
 * - 保留既已套用之歷史 0005_* 檔案不動（避免破壞遠端 d1_migrations 紀錄）
 * - 嚴格要求所有 0007+ 新遷移檔具備 4 位數遞增且不重複的前綴
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, "../cloudflare-worker/migrations");

export function checkD1Migrations(dir = migrationsDir) {
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  const seenModernPrefixes = new Set();
  const errors = [];

  for (const file of files) {
    const m = file.match(/^(\d{4})_[a-z0-9_]+\.sql$/);
    if (!m) {
      errors.push(`Invalid migration filename format: ${file}`);
      continue;
    }
    const num = Number(m[1]);
    if (num >= 7) {
      if (seenModernPrefixes.has(m[1])) {
        errors.push(`Duplicate migration prefix >= 0007 detected: ${file}`);
      }
      seenModernPrefixes.add(m[1]);
    }
  }

  return { ok: errors.length === 0, count: files.length, files, errors };
}

if (process.argv[1] && process.argv[1].endsWith("check-d1-migrations.mjs")) {
  const res = checkD1Migrations();
  if (!res.ok) {
    console.error("D1 migration check FAILED:", res.errors);
    process.exit(1);
  }
  console.log(`D1 migration governance OK (${res.count} migrations verified).`);
}
