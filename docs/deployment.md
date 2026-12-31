# 🛠️ Light Trip Plan 生產環境部署與 API 安全設定指南

> 🚀 版本升級檢查清單與回滾 Runbook 請見 **[Release Notes (docs/release-notes.md)](./release-notes.md)**；災難復原與每週 D1 備份演練手冊請見 **[DR Runbook (docs/disaster-recovery-runbook.md)](./disaster-recovery-runbook.md)**；最終使用者操作手冊請見 **[使用者手冊 (docs/user-guide.md)](./user-guide.md)**。

**Light Trip Plan (v0.5.1 Beta)** 採用現代化 **Jamstack + Cloudflare 全棧多租戶即時協作 Serverless (Worker v0.5.1)** 架構：
* **雙軌前端 (Client SPA / PWA)**：100% 靜態 React 應用程式（IndexedDB v5 / 23 Stores、標準 JSON 三語 i18n、旅程與雲端頻道 1:1 自動綁定、全地圖搜尋、800ms 即時 Auto-Push 與時間順序防呆），支援 **Cloudflare Pages 主站**（`trip.<domain>`，`VITE_BASE_PATH=/`）與 **GitHub Pages 備援**（`/light-trip-plan/`）。
* **邊緣全棧閘道 (Cloudflare Worker · `trip-api.<domain>`)**：採 20+ 檔案 ESM 模組化架構（含前後端共用 `lib/sharedPure.js` 與 `lib/preFlightReminder.js`），整合 11 大 Bindings — **D1 唯一主庫 SSOT**（`0001` ～ `0009` `trips + trip_items + trip_recap_links + maps_quota_usage + refresh_tokens + public_templates + trip_webhooks` 單批原子 SQL CAS 與 Fail-Closed `authGuard.js` / `trip_members` RBAC / 行程綁定邀請碼）、**KV** 30 天唯讀快照、**R2**（50MB/頻道配額 + `GET /api/v1/media?channel=` 整備中心附件同步 + 24h HMAC 批次續簽 + 週清孤兒檔）、**AI Gateway (`default`) → Workers AI**（Gemma 4 對話 6 輪記憶、多模態收據 OCR 與多圖截圖抽景點 + 每戶每日額度）、**AI Search (`TRIP_SEARCH`)** 單頻道憑證檢索、**Durable Objects (`TripRoomDO`)**（含成員撤銷即時踢出 `4003`）、**Native Rate Limiters**、**Cloudflare Workflows (`DailyDigestWorkflow`)**、**Version Metadata**、**Workers Analytics Engine + Traces (10%)**，以及 **Streamable HTTP MCP Server (`POST /mcp`, Protocol `2025-06-18` · 31 Tools w/ Annotations + Resources + Prompts)**、**`X-Request-Id` / `ETag` `304` / OpenAPI 3.1 完整 Schema**、**Google RS256 / Resend Magic Link**、**Email Workers** 與 **Turnstile** 防護。
* **雲端備份與行事曆／待辦雙向同步 (Google Cloud OAuth 2.0)**：純前端授權直連 Google Drive API（個人加密備份與 500MB 大檔斷點續傳）、Google Calendar API（行程／待辦指紋同步）與 Google Tasks API（每趟獨立任務清單＋完成狀態三向合併）。
* **雙 Cron 多工排程 (僅佔 2 個帳號 Cron 配額，不超 Cloudflare Free 帳號 5 Cron 上限)**：每日 `08:15 TW`（`15 0 * * *`）行程摘要推播（`DailyDigestWorkflow` → LINE + Resend）；每小時（`0 * * * *`）執行 **登機前 24h/3h 提醒**（IATA IANA 時區含 DST ＋ D1 `cron_runs` 去重），並於每週日 `03:00 UTC`（`11:00 TW`）自動共用觸發 D1 與 R2 孤兒檔清理。

---

## 🏗️ 系統拓撲與資料流向 (v0.5.1 Beta · Full-Stack)

```mermaid
flowchart TD
    Browser["使用者瀏覽器 / PWA (IndexedDB v5 + Auto-Push 800ms + 全地圖搜尋 + i18n JSON)"]
    Browser -->|"靜態託管 雙軌"| Pages["Cloudflare Pages (trip.domain) / GitHub Pages (/light-trip-plan/)"]
    Browser -->|"OAuth 2.0 直連"| GDrive["Google Cloud Drive API (加密備份 / 500MB 續傳)"]
    Browser -->|"First-Party Cookie JWT / 列級 /ops / R2 批次續簽 / Ticket WS"| Worker["Cloudflare Worker v0.5.1 (trip-api.domain)"]
    Viewer["唯讀即時觀看者 (?live=token)"] -->|"viewer-ticket WS + /live-ops (剝離費用)"| Worker
    MCP["MCP Clients (Claude / Cursor / Windsurf)"] -->|"POST /mcp JSON-RPC 2.0"| Worker

    Worker --> D1[("Cloudflare D1 TRIPS_DB - 唯一主庫 SSOT: trips + trip_items / users / trip_members / maps_quota_usage")]
    Worker --> KV[("Cloudflare KV SHARED_TRIPS - 30 天快照")]
    Worker --> R2[("Cloudflare R2 TRIP_MEDIA - 50MB/頻道配額 + 簽名憑證 + 週清孤兒檔")]
    Worker --> AIGW["AI Gateway (default) → Workers AI (每戶每日額度 + 直連回退)"]
    Worker --> DO["Durable Objects TripRoomDO - Hibernatable WS / op_applied 秒同步 / Presence / 軟鎖"]
    Worker --> AE["Analytics Engine (light_trip_metrics) + Traces (10%)"]
    Worker -.->|"Edge Cache + D1 月/日 Fail-Closed 配額 (PAYG 防爆)"| GMaps["Google Places (New) Pro/Enterprise + Routes Transit"]

    EmailIn["Email Routing Subdomain (import@trip-in.domain)"] -->|"白名單 + DKIM/SPF"| Worker
    Worker -->|"雙 Cron 多工 (2 額度): 每日 08:15 推播 + 每小時登機前 24h/3h 提醒（週日 11:00 共用清理）"| Notify["LINE Messaging API + Resend (trip-mail.domain)"]
    Worker -->|"匿名 /share 與 Magic Link 驗證"| Turnstile["Cloudflare Turnstile"]
    Worker -->|"Edge Cache (24h/5m) + SSRF 防禦"| ExtAPI["AviationStack / AirLabs / Unshorten"]
```

---

## 📌 部署前置核對清單 (Pre-flight Checklist)

在開始前，請確認以下兩個最常見的「卡關死角」：

1. **GitHub Pages 部署來源設定**：
   * 前往 GitHub 儲存庫 `Settings` ➔ `Pages` ➔ `Build and deployment`。
   * **Source** 必須選擇 **`GitHub Actions`**（⚠️ 勿選 `Deploy from a branch`）。
2. **雙軌專案路徑 Base Path (`VITE_BASE_PATH`)**：
   * `vite.config.js` 透過環境變數 `VITE_BASE_PATH` 動態控制 `base` 與 PWA `start_url / scope`：
     * **Cloudflare Pages 主站 (`trip.<domain>`)**：於 Pages 環境變數設定 `VITE_BASE_PATH=/`。
     * **GitHub Pages 備援（預設）**：未設定時自動採用 `/light-trip-plan/`（若 Fork 後儲存庫改名為 `my-trip`，設定 `VITE_BASE_PATH=/my-trip/` 即可）。

---

## 🔑 第一步：申請與設定 Google OAuth 憑證

本系統使用 Google OAuth 2.0 Web Client ID 讓使用者登入自己的 Google 帳號，直接在瀏覽器與個人 Google Drive 之間傳輸備份：

### 1. 建立專案與啟用 API
1. 前往 [Google Cloud Console](https://console.cloud.google.com/)。
2. 建立新專案（例如 `light-trip-plan`）。
3. 前往 **API 和服務** > **程式庫**，搜尋並啟用：
   * `Google Drive API`
   * `Google Calendar API`（選用，啟用行程與待辦雙向日曆同步）
   * `Google Tasks API`（選用，啟用行前待辦每趟獨立任務清單雙向同步）

### 2. 設定 OAuth 同意畫面 (OAuth consent screen)
1. User Type 選擇 **外部 (External)**，點擊建立。
2. 填寫應用程式名稱（如 `Light Trip Plan`）與使用者支援電子郵件。
3. 在 **範圍 (Scopes)**（Google Auth Platform → **Data Access**）步驟點擊「新增或移除範圍」，手動勾選或填入：
   * `https://www.googleapis.com/auth/drive.file`（僅存取本系統建立之檔案，權限最小最安全）
   * `https://www.googleapis.com/auth/calendar.events`（選用，Google Calendar 同步）
   * `https://www.googleapis.com/auth/tasks`（選用，Google Tasks 雙向同步）
4. 在 **測試使用者 (Test users)** 步驟加入您自己的 Google 帳號（未通過 Google 驗證前，僅清單內帳號可登入）。

### 3. 建立 Web 用戶端憑證（⚠️ 嚴格遵循網址格式）
前往 **憑證 (Credentials)** > **建立憑證** > **OAuth 用戶端 ID**：
* 應用程式類型：**網頁應用程式 (Web application)**。
* **已獲授權的 JavaScript 來源 (Authorized JavaScript origins)**：
  > ⚠️ 注意：Origins **嚴禁包含任何子路徑**，結尾不得有斜線！
  * 本地開發：`http://localhost:5173`
  * Cloudflare Pages 主站：`https://trip.<domain>`
  * GitHub Pages 備援：`https://<your-username>.github.io`
* **已獲授權的重新導向 URI (Authorized redirect URIs)**：
  > ⚠️ 注意：必須精確匹配前端進入點：
  * 本地開發：`http://localhost:5173`、`http://localhost:5173/`、`http://localhost:5173/light-trip-plan/`
  * Cloudflare Pages 主站：`https://trip.<domain>/`
  * GitHub Pages 備援：`https://<your-username>.github.io/light-trip-plan/`
* 點擊建立後，儲存產生的 **用戶端 ID (Client ID)** 與 **用戶端密碼 (Client Secret)**。

---

## 🛡️ 第二步：設定 Cloudflare Worker 與 KV（唯讀分享與安全代理）

系統提供行程唯讀分享（30 天自動過期快照）與第三方 API 安全轉發。

### 1. 建立 Cloudflare KV Namespace (共通必備)
1. 登入 [Cloudflare Dashboard](https://dash.cloudflare.com/)。
2. 左側選單點選 **Workers & Pages** ➔ **KV**。
3. 點選 **Create namespace**，名稱輸入 `SHARED_TRIPS`。
4. 建立後，請複製該命名空間的 **Namespace ID**（例如 `a1b2c3d4e5f67890123456789abcdef0`）。

### 2. 選擇部署途徑

#### 路徑 A：GitHub Actions 自動部署（推薦，零維護）
1. 取得 Cloudflare API Token：
   * 前往 Cloudflare 右上角人像 ➔ **My Profile** ➔ **API Tokens**。
   * 點選 **Create Token** ➔ 選擇 **Edit Cloudflare Workers** 模板。
   * 確認具備 `Workers Scripts: Edit` 權限，Account / Zone 選擇您的帳戶。
   * 建立並複製產生的 Token（僅顯示一次）。
2. 在 GitHub 儲存庫設定：
   * **Secret**: `CLOUDFLARE_API_TOKEN` = 您的 Cloudflare API Token。
   * **Variable**: `SHARED_TRIPS_KV_ID` = 剛才複製的 KV Namespace ID。
3. 每次推送到 `main` 分支時，CI/CD（`cancel-in-progress: false`，全面採用 `actions/checkout@v7`、`setup-node@v6`、`cloudflare/wrangler-action@v4` 與 Node 24；`deploy-cf-pages` 已補齊 `cache: 'npm'`）會通過 `build` 門禁（`npm audit` 0 漏洞、`eslint` ＋ 強化版 `lint:worker` 0 錯誤、`npm run check:migrations`、`npm run test:coverage` **`105 Suites / 452 Tests` · Lines `76.11%`** 全綠）後自動注入 KV ID 與 `GOOGLE_CLIENT_ID`、執行 D1 Migrations (`0001` ～ `0008`) 與 `wrangler deploy --dry-run` 驗證、完成發布並執行 `/api/v1/health` 冒煙檢查；PR 另由 `.github/workflows/pr-ci.yml` 執行阻斷式 Playwright 桌面＋iPhone `390×844`＋Google Pixel `412×915` E2E（全部 workflow 之 Playwright 依賴安裝均使用 `sudo env "PATH=$PATH"` 保留 Node 22，`e2e-smoke.yml` 失敗時自動上傳 report artifact）；前端（GitHub Pages 與 Cloudflare Pages）皆清空 `VITE_GOOGLE_MAPS_API_KEY: ""`（免 Key 地圖），Google Places / Routes 統一由 Worker Secret `GOOGLE_MAPS_SERVER_KEY` 控管。
4. **設定 Cloudflare Worker 端 Secrets / Variables（⚠️ CI 不會自動同步）**：
   * 前往 Cloudflare Dashboard ➔ 您的 Worker (`flight-api-proxy`) ➔ **Settings** ➔ **Variables and Secrets**，依需求設定：
     * `API_SECRET_TOKEN` (Secret)：啟用 `/api/v1/*` 外部寫入與雲端同步 API 必備（支援逗號分隔多把金鑰零停機輪替）。
     * `JWT_SECRET` (Secret，強烈建議)：獨立 HS256 Session JWT 簽章密鑰（`/api/v1/health` 顯示 `jwtSecretIsolated: true`）。
     * `GOOGLE_CLIENT_ID` (Variable/Secret，啟用 Google 登入必備)：Fail-Closed 驗證 Google ID Token `aud`。
     * `ALLOWED_ORIGINS` (Variable)：CORS 與 Magic Link `redirectOrigin` 白名單（如 `https://trip.<domain>`）。
   * 完整變數表與部署後 `curl` 驗證 SOP 請參閱 [`docs/cloudflare-deploy.md`](./cloudflare-deploy.md) 與 [`docs/api-guide.md`](./api-guide.md)。

#### 路徑 B：本地手動發布 (Wrangler CLI)
1. 本機安裝 Wrangler 並登入：
   ```bash
   npm install -g wrangler
   wrangler login
   ```
2. 進入 `cloudflare-worker/` 資料夾，編輯 `wrangler.toml`：
   ```toml
   # 將 __KV_ID__ 替換為真實的 KV Namespace ID
   [[kv_namespaces]]
   binding = "SHARED_TRIPS"
   id = "a1b2c3d4e5f67890123456789abcdef0"
   ```
3. 設定金鑰與發布：
   ```bash
   # (選填) 設定第三方航班 API 金鑰
   wrangler secret put AVIATIONSTACK_API_KEY
   wrangler secret put AIRLABS_API_KEY

   # 發布
   wrangler deploy
   ```
4. 發布完成後終端機輸出的網址（如 `https://flight-api-proxy.<your-subdomain>.workers.dev`）即為 `VITE_FLIGHT_PROXY_URL`。

---

## 🚀 第三步：設定 GitHub Repository Secrets 與 Variables

前往 GitHub 儲存庫：`Settings` ➔ `Secrets and variables` ➔ `Actions`。

### 1. Repository Secrets (機密設定)
點選 **New repository secret**：

| Secret 名稱 | 必填 | 說明 | 範例 / 取得來源 |
| :--- | :---: | :--- | :--- |
| `GOOGLE_CLIENT_ID` | ✅ 必備 | Google OAuth 用戶端 ID | `123456-xxx.apps.googleusercontent.com` |
| `CLOUDFLARE_API_TOKEN` | 🟢 推薦 | 具備 Workers 編輯權限之 Token (自動部署 Worker 用) | `_x8AbC...` |
| `VITE_AVIATIONSTACK_API_KEY` | ⚪ 選配 | AviationStack 航班查詢 API Key | `d8a7b6...` |
| `VITE_AIRLABS_API_KEY` | ⚪ 選配 | AirLabs 航班查詢 API Key | `e9f8c7...` |
| `VITE_MAPBOX_API_KEY` | ⚪ 選配 | Mapbox 圖資備援 Token（預設走免 Key 的 OpenFreeMap） | `pk.eyJ1Ijo...` |
| `VITE_GOOGLE_MAPS_API_KEY` | ⚪ 選配 | Google Maps 備援 Token | `AIzaSy...` |

### 2. Repository Variables (公開變數)
切換至 **Variables** 頁籤，點選 **New repository variable**：

| Variable 名稱 | 必填 | 說明 | 範例值 |
| :--- | :---: | :--- | :--- |
| `VITE_FLIGHT_PROXY_URL` | 🟢 推薦 | 部署完成的 Cloudflare Worker 網址（**建議使用 `https://trip-api.<domain>`** 與前端同 eTLD+1，原生啟用 Safari iOS First-Party Cookie） | `https://trip-api.<domain>` |
| `VITE_TURNSTILE_SITE_KEY` | ⚪ 選配 | Cloudflare Turnstile 前端 Site Key（啟用後 `TeamAuthModal` Magic Link 登入表單自動載入人機驗證 Widget） | `0x4AAAAAAA...` |
| `SHARED_TRIPS_KV_ID` | 🟢 推薦 | Cloudflare KV 命名空間 ID (唯讀分享快照與回退用) | `a1b2c3d4e5f6...` |
| `TRIPS_D1_DATABASE_ID` | 🟢 推薦 | Cloudflare D1 資料庫 ID (`light-trip-plan-db`，啟用 Hybrid 強一致、列級 `trip_items` 與自動 Migrations `0001` ～ `0008`) | `xxxxxxxx-xxxx-...` |
| `TRIPS_R2_BUCKET_NAME` | ⚪ 選配 | Cloudflare R2 Bucket 名稱（啟用 HMAC 簽名媒體與 50MB/頻道配額） | `light-trip-media` |
| `ENABLE_WORKERS_AI` | ⚪ 選配 | 設為 `true` 動態注入 `[ai]` 綁定（經 AI Gateway `default` 路由 + 自動直連回退） | `true` |
| `CF_PAGES_PROJECT_NAME` | ⚪ 選配 | Cloudflare Pages 專案名稱（啟用 CI 自動以 `VITE_BASE_PATH=/` 雙軌部署至 `trip.<domain>`） | `light-trip-plan` |
| `ENABLE_DURABLE_OBJECTS` | ⚪ 選配 | 設為 `true` 動態注入 `TripRoomDO` SQLite DO 綁定（啟用即時廣播、Presence、軟鎖與唯讀觀看） | `true` |
| `ENABLE_ANALYTICS_ENGINE` | ⚪ 選配 | 設為 `true` 動態注入 `ANALYTICS` (`light_trip_metrics`) 綁定（需先於 Cloudflare Dashboard 建立同名 Dataset） | `true` |
| `ENABLE_WORKFLOWS` | ⚪ 選配 | 設為 `true` 動態注入 `DailyDigestWorkflow`（Cloudflare Workflows 耐久批次每日推播） | `true` |
| `AI_SEARCH_INSTANCE_NAME` | ⚪ 選配 | 填入於 Dashboard 建立之 AI Search 實例名稱（啟用 R2 單頻道憑證語意檢索與 MCP `search_trip_docs`） | `light-trip-docs` |

---

## ⚙️ 第四步：自動化 CI/CD 發布門禁

當代碼推送到 `main` 分支時，`.github/workflows/deploy.yml` 將自動執行嚴格防線：

1. **依賴鎖定與安全稽核**：`npm ci` 依賴鎖定與 `npm audit --omit=dev --audit-level=high` SCA 安全檢查（0 漏洞）。
2. **語法與 Migration 治理門禁**：`npm run lint`（涵蓋前端 ESLint ＋ 強化版 `lint:worker`，納入 `no-const-assign`、`no-dupe-keys`、`no-duplicate-case`、`no-unreachable`、`valid-typeof`、`no-eval`、`no-implied-eval`、`no-new-func`，強制 **0 錯誤、0 警告**）與 `npm run check:migrations`。
3. **單元測試覆蓋率與 PR 阻斷式 E2E 門禁**：`deploy.yml` 與 `pr-ci.yml` 皆統一執行 `npm run test:coverage`（強制 **105 個測試套件 / 452 項測試** 100% 通過，Lines **`76.11%`** / Branches **`60.24%`**，涵蓋 IndexedDB v5、SSOT `trips / trip_items`、API & MCP 2025-06-18 商業合約、GA 零信任認證與 Refresh Token 輪替、CSRF、FinOps 配額、SRE/GDPR 與 Worker 全棧資安整合測試）；PR 流程（`.github/workflows/pr-ci.yml`）另執行阻斷式 Playwright 桌面＋iPhone＋Pixel E2E（**27/27 PASS**）。
4. **生產環境打包**：`npm run build`（注入環境變數、支援 `VITE_BASE_PATH` 雙軌路徑、拆出 `ui-vendor` chunk 與延遲載入重型 Modal，主入口 `index-*.js` **`457.70 kB`**、PWA Precache **`70 entries` / `2,391.99 KiB`** 與 `version.json`）。
5. **發布至 GitHub Pages**：調用官方 `actions/deploy-pages@v5` 進行零停機熱發布（Cloudflare Pages 另由 `VITE_BASE_PATH=/` 自動建置發布至 `trip.<domain>`）。
6. **(條件式) D1 Migrations 與邊緣綁定注入**：依 GitHub Variables 動態寫入 D1 / R2 / AI / Durable Objects / Analytics Engine 綁定並執行 `wrangler d1 migrations apply --remote`（`0001` ～ `0008`），另支援 `wrangler.toml` `[env.staging]` 預發環境。
7. **(選用) Cloudflare Worker 乾跑防線、發布與每週備份**：執行 `wrangler deploy --dry-run` 驗證通過後正式發布 Worker v0.5.1（保留既有 Vars/Secrets）；每週由 `.github/workflows/d1-weekly-backup.yml` 自動匯出 D1 並驗證歸檔至 R2（詳見 [`docs/disaster-recovery-runbook.md`](./disaster-recovery-runbook.md)）。

---

## 🤖 第五步：每日 08:15 行程通知（首推 Cloudflare Worker Cron，保留 GitHub Actions 備援）

### 方案 A：Cloudflare Worker 雙 Cron 排程（推薦，零 Google Refresh Token 過期問題）
Worker v2.5 已內建雙 Cron Triggers：`[triggers] crons = ["15 0 * * *", "0 3 * * SUN"]`（每日台灣時間 08:15 推播 LINE 與 Resend HTML 卡片信，每週日台灣時間 11:00 自動批次清理過期 D1 紀錄；自動排除 `_global` 等系統頻道並以 `cron_runs` 去重）：
1. 於 Cloudflare Dashboard ➔ Worker ➔ **Settings ➔ Variables and Secrets** 設定：
   * `LINE_CHANNEL_ACCESS_TOKEN`、`LINE_USER_ID`（LINE 推播）
   * `RESEND_API_KEY`、`RESEND_FROM_EMAIL`（如 `noreply@trip-mail.<domain>`）、`NOTIFY_EMAIL_TO`（Email 摘要）
   * `CRON_NOTIFY_CHANNELS`（選填，逗號分隔指定頻道；未設時自動掃描 D1 所有活躍頻道）
2. 可隨時呼叫 `POST /api/v1/notify/test?channel=<ch>&dryRun=true` 預覽當日推播內容。

### 方案 B：GitHub Actions + Google Drive 備援排程（僅在未啟用 Worker D1 時使用）
若未啟用 Cloudflare D1，仍可透過 GitHub Actions Cron 讀取 Google Drive 備份推播 LINE：

### 1. 取得 LINE Messaging API 憑證
1. 前往 [LINE Developers Console](https://developers.line.biz/)。
2. 建立 Provider ➔ 建立 Messaging API Channel。
3. 取得：
   * **Channel access token (long-lived)**（長期存取權杖）。
   * **Your user ID**（位於 Basic settings 頁籤最底部的個人 User ID，非一般好友 ID）。

### 2. 取得持久性 Google Refresh Token（SOP 操作，拒絕猜測）
由於 GitHub Actions 是無頭無瀏覽器環境，必須使用持久性的 `refresh_token` 向 Google 換取存取權限：

1. 前往 [Google OAuth 2.0 Playground](https://developers.google.com/oauthplayground/)。
2. 點擊右上角齒輪圖示 **Configuration** ⚙️：
   * 勾選 **`Use your own OAuth credentials`**（⚠️ 極度重要！否則取得的 token 無法使用）。
   * **OAuth Client ID**：貼上您在第一步申請的 Google Client ID。
   * **OAuth Client secret**：貼上您的 Google Client Secret。
3. 在左側 **Step 1 Select & authorize APIs**：
   * 在下方 `Input your own scopes` 輸入框中填入：
     `https://www.googleapis.com/auth/drive.file`
   * 點擊 **Authorize APIs**。
4. 在彈出視窗登入您的 Google 帳號，並在安全警告畫面點選「進階」➔「前往 (不安全)」，勾選權限後同意。
5. 回到 Playground 介面，在 **Step 2 Exchange authorization code for tokens**：
   * 點擊 **`Exchange authorization code for tokens`**。
6. 在右側欄位中，找到 **`Refresh token`** 並複製該字串。

### 3. 設定 GitHub Secrets 與 Variables
在 GitHub `Settings` ➔ `Secrets and variables` ➔ `Actions` 加入：
* **Secrets**:
  * `LINE_CHANNEL_ACCESS_TOKEN`
  * `LINE_USER_ID`
  * `GOOGLE_CLIENT_ID`
  * `GOOGLE_CLIENT_SECRET`
  * `GOOGLE_REFRESH_TOKEN`
* **Variables** (選配):
  * `HOME_AIRPORTS`：自訂起錨機場代碼，以逗號分隔（例如 `TPE,TSA,KHH,RMQ,NRT,HND,LHR,JFK`，若留空預設以首段航班出發地為錨點）。

---

## 📱 第六步：PWA 離線安裝與快取策略

* **Service Worker 自動更新與頁腳版本檢查 (`version.json`)**：基於 `workbox-window` 實現靜默下載與版本平滑過渡；每次編譯自動產出 `dist/version.json`（不納入 SW precache），頁腳即時比對遠端 Commit SHA 與編譯時間，偵測到新版時提供一鍵清除快取重整按鈕。
* **Google Fonts 永久快取**：快取字型資源長達 365 天，離線時無任何字型抽搐或閃爍。
* **全球離線機場庫**：內建 7,917+ 全球機場離線經緯度與時區庫，即使在機上飛行模式，地圖與航班仍可流暢檢視。

---

## 🔍 第七步：故障排除與診斷 SOP (Runbook)

### 1. Cloudflare Pages / GitHub Pages 打開反白或 404
* **排查點**：檢視瀏覽器主控台 (F12)。
* **原因**：通常是建置時的 `VITE_BASE_PATH` 與實際部署路徑不一致。
* **解決**：Cloudflare Pages 自訂網域（`trip.<domain>`）請設定環境變數 `VITE_BASE_PATH=/`；GitHub Pages 子路徑（`https://username.github.io/my-repo/`）請設定 `VITE_BASE_PATH=/my-repo/`（預設為 `/light-trip-plan/`）。

### 2. Google 登入報錯 `400: redirect_uri_mismatch`
* **原因**：Google Cloud Console 內設定的重新導向網址與當前頁面網址不吻合。
* **解決**：確保 Google Console 中的「已獲授權的重新導向 URI」包含 `https://<your-username>.github.io/light-trip-plan/`（注意結尾斜線）。

### 3. Google OAuth 登入彈出 `invalid_grant`
* **原因**：Google 測試版專案的 OAuth Token 預設有效期限為 7 天，或是密碼修改導致失效。
* **解決**：重新至 Google OAuth Playground 獲取新的 `refresh_token`，更新至 GitHub Secrets。

### 4. 系統除錯診斷包與徹底自癒重設
* **崩潰自癒**：當介面遭遇未預期的渲染崩潰時，Error Boundary 提供「📥 下載除錯診斷包 (Diagnostic Dump)」保全錯誤堆疊與環境數據。
* **徹底重設**：點擊「⚠️ 強制清除資料並重設」將完整抹除 IndexedDB (`treklite_db`)、`localStorage` 與 `sessionStorage`，根除毀損數據引發的死循環白屏。
* **平時匯出**：亦可於導航列「匯入匯出 & 手冊」➔「資料匯出」中下載，包含 IndexedDB v5 (23 個 Stores) 的健康狀態與環境指標，不含個人機密。
