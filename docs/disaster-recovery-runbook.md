# Light Trip Plan 災難復原與監控維運手冊（SRE Runbook）

## 1. 自動化 D1 資料庫備份（零 Worker CPU 成本）
- **排程**：[.github/workflows/d1-weekly-backup.yml](../.github/workflows/d1-weekly-backup.yml) 每週日 `03:00 UTC`（台北時間 `11:00`）自動執行（使用 `TRIPS_R2_BUCKET_NAME` 與 `cloudflare/wrangler-action@v4`）。
- **流程**：`npx wrangler d1 export light-trip-plan-db --remote` → 本地 `scripts/verify-d1-backup.mjs` 完整匯入校驗（自動拒收空 SQL 或 0 張資料表之無效匯出）→ `gzip -9` → 上傳至 R2 `backups/d1/YYYY-MM-DD.sql.gz`。
- **生命週期清理**：建議於 Cloudflare R2 Bucket 設定 Object Lifecycle Rule：`prefix = backups/d1/`，超過 **30 天**自動刪除。

## 2. D1 災難還原步驟（RTO < 15 分鐘）
```bash
# 1. 從 R2 下載指定日期備份檔
npx wrangler r2 object get <R2_MEDIA_BUCKET>/backups/d1/YYYY-MM-DD.sql.gz --file=restore.sql.gz --remote

# 2. 解壓並先用本地記憶體 SQLite 驗證無損
node scripts/verify-d1-backup.mjs restore.sql.gz
gunzip -c restore.sql.gz > restore.sql

# 3. 匯入至目標（或新建）Cloudflare D1 資料庫
npx wrangler d1 execute light-trip-plan-db --remote --file=restore.sql
```

## 3. UptimeRobot 免費 5 分鐘監控設定
1. 建立 2 組免費 HTTP(s) Monitor（Interval = 5 minutes）：
   - **Frontend SPA**：`GET https://trip.imcloud.dev/`（Expect HTTP 200）
   - **Worker API Health**：`GET https://<your-worker-domain>/api/v1/health`（Keyword: `"ok":true`）
2. 綁定 Email / LINE Notify / Webhook 告警通道；故障超過 2 次連續探測即推播。

## 4. JSON 完整備份／還原欄位覆蓋與驗證基線（v0.5.1）
- **無損備份／還原保證 (`jsonTripImportService.js` + `entityNormalizers.js`)**：
  - 支援 `packingItems` 與 `packing` 雙別名匯入，避免 `replace` 模式清空行李清單。
  - 完整保留實際分帳結算紀錄結構 `settlementLogs.transactions`（`[{ from, to, amount }]` + `settledCount` + `settledAt`）並依交易指紋去重，不會誤濾真實還款歷史。
  - 完整讀寫 `trip.baggageAllowance`、景點 `status` / `cancelled` / `googleEnrichedAt` 與跨日同步 `sourceDate`（含 `syncedActivities.startDate` 回寫），並於外幣 `1:1` 誤植自癒時同步等比例縮放多付款人 `payers`。
- **最新品質驗證基線**：`npm run lint`（含強化版 `lint:worker`）0/0、`npm run check:migrations` OK（9 migrations）、`npm run test:coverage` **105/105 Suites · 452/452 Tests PASS（Lines `76.11%` / Branches `60.24%`）**、Playwright Chromium E2E **27/27 PASS**。

## 5. 緊急熔斷與金鑰輪換 SOP
- **Google Maps / AI 異常流量**：調降 Cloudflare Worker Variables `MAPS_PER_USER_DAILY_LIMIT` / `AI_DAILY_LIMIT`，或直接移除 `GOOGLE_MAPS_SERVER_KEY`。
- **懷疑憑證外洩**：輪換 `JWT_SECRET`、`MEDIA_SIGNING_SECRET` 或 `API_SECRET_TOKEN`；單一用戶可由 `POST /api/v1/auth/logout` 立即遞增 `users.token_version` 並撤銷整條 `refresh_tokens.family_id`。
