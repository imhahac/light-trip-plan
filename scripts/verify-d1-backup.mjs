#!/usr/bin/env node
/**
 * verify-d1-backup.mjs
 * M3 SRE：驗證 wrangler d1 export 產出之 .sql 或 .sql.gz 備份檔可完整匯入空 SQLite 資料庫並輸出各表筆數。
 */
import fs from "node:fs";
import zlib from "node:zlib";
import { DatabaseSync } from "node:sqlite";

export function verifyD1BackupSql(sqlText) {
  if (!String(sqlText || "").trim()) {
    throw new Error("D1 backup SQL is empty");
  }
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(sqlText);
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC")
      .all()
      .map((r) => r.name);
    if (tables.length === 0) {
      throw new Error("D1 backup SQL produced 0 tables");
    }
    const counts = {};
    for (const t of tables) {
      const row = db.prepare(`SELECT COUNT(*) AS cnt FROM "${t.replace(/"/g, '""')}"`).get();
      counts[t] = Number(row?.cnt || 0);
    }
    return { ok: true, tableCount: tables.length, counts };
  } finally {
    db.close();
  }
}

if (process.argv[1] && process.argv[1].endsWith("verify-d1-backup.mjs")) {
  const filePath = process.argv[2];
  if (!filePath) {
    console.error("Usage: node scripts/verify-d1-backup.mjs <backup.sql|backup.sql.gz>");
    process.exit(1);
  }
  const raw = fs.readFileSync(filePath);
  const sqlText = filePath.endsWith(".gz") ? zlib.gunzipSync(raw).toString("utf8") : raw.toString("utf8");
  const result = verifyD1BackupSql(sqlText);
  console.log(JSON.stringify(result, null, 2));
}
