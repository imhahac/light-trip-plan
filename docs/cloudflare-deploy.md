# Cloudflare Worker 全棧架構 (v0.5.1 Beta · 11 Bindings + Multi-Tenant Auth + MCP) — 部署與驗證手冊

> 📖 若您已完成部署，欲查詢 `/api/v1/ingest`、`/api/v1/trips/:channel/ops`、`/api/v1/auth/*`、`/api/v1/invites`、`/api/v1/trips/:channel/members`、`/api/v1/user/global`、`/api/v1/media/sign-batch`、`/api/v1/ai/*`、`/mcp`、`/api/v1/realtime/*` 與子金鑰管理之完整規格，請參閱 **[外部寫入、即時協作、多租戶與 MCP API 使用指南 (docs/api-guide.md)](./api-guide.md)**。

### 架構分工（v0.5.1 全棧 11 Bindings 條件式架構）
- **Cloudflare D1 (`TRIPS_DB` · 推薦啟用)**：全系統唯一真相來源（**Single Source of Truth**），所有 `/api/v1/ingest`、`/api/v1/trips/:channel/ops`、`/mcp` 與 Email Workers 全面直連正規化主庫（`trips`, `trip_items`, `user_global_items`），徹底淘汰 `channels.payload_json` 雙寫與 1 MB 單列上限；並涵蓋多租戶認證、輪替 Refresh Token、行程邀請綁定、旅途回顧白名單與 RBAC（`users`, `invite_codes`, `auth_sessions`, `refresh_tokens`, `trip_members`, `trip_recap_links`）、冪等鍵、子金鑰、`cron_runs`、`ai_daily_usage`、`ai_user_daily_usage`、`maps_quota_usage`、`media_files` 與 `ws_tickets`（**9 份 Migrations：`0001` ～ `0008`**，並由 `npm run check:migrations` 強制治理檢查）。舊 `channels` 與 KV 僅作一次性唯讀懶遷移來源。
- **Cloudflare KV (`SHARED_TRIPS` · 必備)**：專責 `/share/:uuid` 公開唯讀快照（原生 30 天自動過期 TTL、全球邊緣快取）。
- **Cloudflare R2 (`TRIP_MEDIA` · 選配)**：儲存憑證與旅途日誌照片並核發 24h HMAC-SHA256 簽名 URL；內建**每頻道 `50 MB` 配額保護 (`413`)**、D1 寫入失敗自動刪除 R2 防孤兒檔、每週 Cron 自動清理超過 1 小時之無索引孤兒檔、`/api/v1/media/sign-batch` 單次 SQL `IN (...)` ＋ HMAC Key 複用與 `ETag` / `304 Not Modified`。
- **AI Gateway (`default`) + Workers AI (`AI` · 選配)**：優先透過 Cloudflare AI Gateway 路由（異常自動回退直連 Workers AI），主力模型升級為 `@cf/google/gemma-4-26b-a4b-it`（文字 6 輪對話記憶 ＋ 多模態收據 OCR ＋ 舊視覺模型降級，含全站與每戶每日額度保護 `ai_user_daily_usage`）。
- **Workers Analytics Engine (`ANALYTICS` / `light_trip_metrics` · 選配) + Traces**：非阻塞 `writeDataPoint()` 記錄 API / AI / 同步遙測指標，搭配 `[observability.traces]`（`10%` 取樣）。
- **Durable Objects (`TripRoomDO` · 選配)**：SQLite `new_sqlite_classes` + Hibernatable WebSockets、`ping`/`pong` 自動零喚醒心跳、成員在線 Presence、欄位軟鎖 (`focus`) 與唯讀即時觀看 (`/live-share` / `/live-ops`)；搭配選配 **Turnstile** 防護匿名 `/share` 與 Magic Link。
- **Google Maps Pay-as-you-go 零帳單防爆代理 (`routes/mapsProxyRoutes.js`)**：將 `GOOGLE_MAPS_SERVER_KEY` 封裝於 Worker 加密 Secret（前端完全免 Key），提供按需 `POST /api/v1/maps/places/search`（Pro 4,000/月）、`POST /api/v1/maps/places/enrich`（Enterprise 850/月）、`POST /api/v1/maps/routes/transit`（Routes Transit 8,000/月）與 `GET /api/v1/maps/quota`；結合 Edge Cache 命中不扣次 ＋ D1 原子月／日雙層 **Fail-Closed** 配額表 (`maps_quota_usage`)，搭配 GCP Console Quotas 雙重防爆。
- **Streamable HTTP MCP Server (`POST /mcp` · Protocol `2025-06-18`) & Email Workers + 雙 Cron 多工排程 (僅佔 2 個帳號 Cron 配額)**：支援 `2025-06-18` / `2025-03-26` / `2024-11-05` 向下協商（`GET`/`DELETE` → `405`、Notification → `202`）、**21 組旅遊 MCP Tools**（含 `annotations`、`structuredContent`、`batch_upsert_places`、`get_trip_health`）、**5 種 MCP Resources (`trip://{channel}/...`)** 與 **4 組 Prompts**；全端點支援 `X-Request-Id`、結構化錯誤碼與 `ETag`/`304` 條件快取；`trip-in.<domain>` 白名單 + DKIM/SPF 防偽轉寄入庫；每日 `08:15 TW`（`15 0 * * *`）推播 LINE + Resend（`DailyDigestWorkflow`），以及每小時（`0 * * * *`）執行 **登機前 24h/3h IATA 時區提醒**（D1 `cron_runs` 去重）並於每週日 `03:00 UTC`（`11:00 TW`）自動共用觸發 D1/R2 孤兒檔清理。

### CI/CD 自動化部署與條件式綁定流程

```mermaid
flowchart LR
    Push["git push main / PR"] --> Gate["CI 門禁 (pr-ci + deploy): npm ci + audit (0 vuln) + lint + check:migrations + test:coverage (105 Suites / 452 Tests · 76.11% lines) + build + Playwright E2E (27/27 PASS)"]
    Gate --> GHPages["GitHub Pages 備援 (/light-trip-plan/ · 零前端 Google Key)"]
    Gate --> CFPages["Cloudflare Pages 主站 (trip.domain, VITE_BASE_PATH=/ · 零前端 Google Key)"]
    Gate --> Inject["條件式注入 wrangler.toml (含 [env.staging]): KV + D1 + R2 + AI + DO + ANALYTICS + GOOGLE_CLIENT_ID"]
    Inject --> Migrate["D1 Remote Migrations (0001 ~ 0008)"]
    Migrate --> DryRun["wrangler deploy --dry-run 驗證"]
    DryRun --> Deploy["部署模組化 Worker v0.5.1 (--keep-vars) + /api/v1/health 冒煙檢查 + 每週 D1→R2 備份"]
```

本手冊提供兩條部署路徑：
- **路徑 A：GitHub Actions 自動化部署 (推薦)** — 透過 `.github/workflows/deploy.yml` 通過 CI 門禁後自動注入 KV ID、執行 `--dry-run` 驗證並發布。
- **路徑 B：Cloudflare Dashboard / Wrangler CLI 手動部署** — 直接在網頁或本機終端機操作，適合快速測試或排錯。

---

## 共通步驟 1：建立 KV Namespace (不論哪種路徑皆必備)

1. 登入 [Cloudflare Dashboard](https://dash.cloudflare.com)。
2. 於左側選單選擇 **Workers & Pages** → **KV**。
3. 點擊 **Create a namespace**。
4. **Name**：輸入 `SHARED_TRIPS`（或自訂易辨識名稱）。
5. **複製 Namespace ID**（32 位十六進位字串，例如 `a1b2c3d4e5f67890123456789abcdef0`）。

---

## 共通步驟 1.5：建立 D1 資料庫（推薦，啟用 Hybrid 強一致模式）

1. 登入 [Cloudflare Dashboard](https://dash.cloudflare.com)。
2. 左側選單選擇 **Workers & Pages** → **D1 SQL Database** → 點擊 **Create**。
3. **Database name**：輸入 `light-trip-plan-db`；**Location**：建議選擇 **Asia-Pacific (APAC)**。
4. 建立完成後複製 **Database ID**（UUID 格式），稍後填入 GitHub Variable `TRIPS_D1_DATABASE_ID`。

---

## 共通步驟 2：設定 Worker 機密與環境變數 (Cloudflare 端)

> ⚠️ **重要提醒（正式站啟用 `ENVIRONMENT = "production"` 前必檢）**：
> - `.github/workflows/deploy.yml` 僅負責將程式碼與條件式資源綁定部署至 Cloudflare，**不會**自動同步 Worker Secrets。
> - `cloudflare-worker/wrangler.toml` 頂層目前**未硬寫** `ENVIRONMENT = "production"`（僅 `[env.staging.vars]` 設有 `ENVIRONMENT = "staging"`）。啟用 `ENVIRONMENT = "production"` 後，Worker 會強制停用 `API_SECRET_TOKEN` 回退（要求獨立 `JWT_SECRET` 與 `MEDIA_SIGNING_SECRET`）、阻斷缺 `Origin`/`Referer` 的 Cookie 變更請求（CSRF），並移除預設 `localhost` CORS。**請務必先於 Cloudflare Dashboard 確認已設定獨立 `JWT_SECRET`、`MEDIA_SIGNING_SECRET` 與 `ALLOWED_ORIGINS` Secrets/Vars 後再啟用**，以免正式站登入與 R2 簽章中斷。
> - 此外，若未來於 `wrangler.toml` 新增靜態頂層 `[vars]` 區塊，請一併調整 `.github/workflows/deploy.yml` 的 `GOOGLE_CLIENT_ID` 注入腳本，避免額外附加第二個 `[vars]` 造成 Wrangler TOML 重複表頭錯誤。

| 變數名稱 | 類型 | 必填 | 說明 |
| :--- | :--- | :---: | :--- |
| `ENVIRONMENT` | Variable | 🟢 正式環境建議 | 設為 `"production"` 時強制啟用零信任密鑰隔離（拒絕 `JWT_SECRET`/`MEDIA_SIGNING_SECRET` 回退 `API_SECRET_TOKEN`）並自動移除預設 `localhost` CORS。 |
| `API_SECRET_TOKEN` | **Secret** | 🟢 啟用 `/api/v1/*` 必備 | Master API Key，供外部 cURL / AI Agent / 自動化腳本存取 `/api/v1/*`。支援**逗號分隔多把金鑰**（如 `key_new,key_old`）以實現零停機輪替。 |
| `JWT_SECRET` | **Secret** | 🟢 啟用多租戶必備 | 獨立 HS256 Session JWT 簽章密鑰（`ENVIRONMENT="production"` 強制要求獨立設定，避免與 `API_SECRET_TOKEN` 耦合；可於 `/api/v1/health` 檢核 `jwtSecretIsolated: true`）。 |
| `MEDIA_SIGNING_SECRET` | **Secret** | 🟢 啟用 R2 必備 | 獨立 R2 HMAC 簽章密鑰（正式環境強制與 `API_SECRET_TOKEN` 隔離）。 |
| `ALLOW_DEBUG_MAGIC_TOKEN` | Variable | ⚪ 僅限本機測試 | 預設關閉（未設 `RESEND_API_KEY` 時回傳 `503` 絕不洩漏 `debugToken`）；僅本機開發顯式設為 `"true"` 時才回傳測試 Token。 |
| `MAPS_PER_USER_DAILY_LIMIT` | Variable | ⚪ 選填 | Google Maps 代理單一使用者每日呼叫上限（預設防單一帳號刷爆免費額度，並於總配額達 80% 時觸發成本警示）。 |
| `GOOGLE_CLIENT_ID` | Variable / Secret | 🟢 啟用 Google 登入必備 | Google OAuth Web Client ID（Fail-Closed 驗證 `aud`，未設定時 `/api/v1/auth/google` 一律拒絕）。 |
| `ALLOWED_ORIGINS` | Variable | ⚪ 選填 (強烈建議自訂網域時設定) | CORS 與 Magic Link `redirectOrigin` 白名單（逗號分隔，防釣魚轉址）。未設定時預設為 `https://trip.imcloud.dev,https://imhahac.github.io,http://localhost:5173,http://127.0.0.1:5173`。 |
| `SHARE_SECRET_TOKEN` | **Secret** | ⚪ 選填 | 若設定，則 `POST /share` 必須攜帶 `Authorization: Bearer` 或 `X-API-Key` 才允許建立公開快照；若 `API_SECRET_TOKEN` 未設定，亦會回退使用此值。 |
| `REQUIRE_PROXY_AUTH` | Variable | ⚪ 選填 | 設為 `"true"` 時，付費航班查詢代理（`/?api=aviationstack\|airlabs`）強制要求驗證 API 金鑰以防額度遭盜用；`?api=unshorten` 仍維持公開並受 SSRF 保護。預設不要求。 |
| `AVIATIONSTACK_API_KEY` | **Secret** | ⚪ 選填 | AviationStack 航班查詢 API 金鑰（用於 `/?api=aviationstack`）。 |
| `AIRLABS_API_KEY` | **Secret** | ⚪ 選填 | AirLabs 航班查詢 API 金鑰（用於 `/?api=airlabs`）。 |
| `GOOGLE_MAPS_SERVER_KEY` | **Secret** | ⚪ 選填 | 按需 Google Places (New) / Routes API 後端專用金鑰（GCP 僅勾選 `Places API (New)` 與 `Routes API`，Application restrictions 選 `None`；建議於 GCP Quotas 設 `GetPlaceRequest=30/day`、`SearchTextRequest=100/day`、`ComputeRoutes=200/day` 並設 \$1 預算警示）。 |
| `GOOGLE_MAPS_PRO_DAILY_CAP` / `MONTHLY_CAP` | Variable | ⚪ 選填 | Places Pro 搜尋日／月硬上限（預設 `150` / `4000`；`wrangler.toml` 已設 `keep_vars = true` 保留 Dashboard 手動設定）。 |
| `GOOGLE_MAPS_ENT_DAILY_CAP` / `MONTHLY_CAP` | Variable | ⚪ 選填 | Places Enterprise 單點富化日／月硬上限（預設 `30` / `850`）。 |
| `GOOGLE_MAPS_ROUTES_DAILY_CAP` / `MONTHLY_CAP` | Variable | ⚪ 選填 | Routes Transit 日／月硬上限（預設 `300` / `8000`）。 |

若使用 Wrangler CLI 設定機密：
```bash
cd cloudflare-worker
npx wrangler secret put API_SECRET_TOKEN
# 選填：
npx wrangler secret put AVIATIONSTACK_API_KEY
npx wrangler secret put AIRLABS_API_KEY
```

---

## 🚀 路徑 A：GitHub Actions 自動化部署 (推薦)

### 1. 設定 GitHub Repository Secrets 與 Variables
請至 GitHub 儲存庫的 **Settings** → **Secrets and variables** → **Actions**：

- **Variables (公開變數)**：
  - `SHARED_TRIPS_KV_ID`：填入共通步驟 1 取得的 **KV Namespace ID**。
  - `TRIPS_D1_DATABASE_ID`（推薦）：填入共通步驟 1.5 取得的 **D1 Database ID**（設定後 CI 會自動附加 `[[d1_databases]]` 並執行 `wrangler d1 migrations apply --remote`）。
  - `VITE_FLIGHT_PROXY_URL`：填入您的 Worker 網址（例如 `https://flight-api-proxy.<your-subdomain>.workers.dev`，供前端 Vite 建置時注入）。

- **Secrets (機密)**：
  - `CLOUDFLARE_API_TOKEN`：具備 `Workers Scripts: Edit` 與 **`D1: Edit`** 權限的 Cloudflare API Token。

#### 🔑 如何取得 `CLOUDFLARE_API_TOKEN`？
1. 登入 [Cloudflare Dashboard](https://dash.cloudflare.com)。
2. 點擊右上角人像圖示 → **My Profile** → 左側 **API Tokens**。
3. 點擊 **Create Token** → 找到 **Edit Cloudflare Workers** 模板並點擊 **Use template**。
4. 在 Permissions 區塊確認具備 `Workers Scripts: Edit`，若要啟用 D1 自動遷移，**請按 `+ Add more` 補加 `Account` → `D1` → `Edit`**。
5. **Account Resources** 選擇您的帳號；**Zone Resources** 選擇 **All zones**（或指定網域）。
6. 點擊 **Continue to summary** → **Create Token**，複製 Token 並填入 GitHub Secret `CLOUDFLARE_API_TOKEN`。

### 2. CI/CD 部署流程與門禁原理
- 本機端 `cloudflare-worker/wrangler.toml` 使用 `id = "__KV_ID__"` 作為安全佔位符，不會將真實 ID 暴露在 Git 紀錄中。
- 當程式碼推送至 `main` 分支時，`.github/workflows/deploy.yml`（已設定 `cancel-in-progress: false` 防止部署中途被取消）會依序執行：
  1. **`build` 門禁**：`npm ci` → `npm audit --omit=dev --audit-level=high` → `npm run lint`（含強化版 `lint:worker`）→ `npm run check:migrations` → `npm run test:coverage`（105 Suites / 452 Tests · Lines `76.11%`）→ `npm run build`（PR 另跑 `.github/workflows/pr-ci.yml` 阻斷式 Playwright 桌面＋iPhone `390×844`＋Google Pixel `412×915` E2E，全部 workflow Playwright 依賴安裝採 `sudo env "PATH=$PATH"` 保留 Node 22）。
  2. **`deploy-worker`（`needs: build`）**：
     - 檢查 `CLOUDFLARE_API_TOKEN` 與 `SHARED_TRIPS_KV_ID` 是否已設定（未設定則優雅跳過，不影響 Pages 部署）。
     - 注入 `SHARED_TRIPS_KV_ID` 與 `GOOGLE_CLIENT_ID`（若有設定），並依 GitHub Variables 條件式附加 D1 (`TRIPS_D1_DATABASE_ID`)、R2 (`TRIPS_R2_BUCKET_NAME`)、Workers AI (`ENABLE_WORKERS_AI=true`)、Durable Objects (`ENABLE_DURABLE_OBJECTS=true`) 與 Analytics Engine (`ENABLE_ANALYTICS_ENGINE=true`) 綁定（支援 `wrangler.toml` `[env.staging]` 預發環境）。
     - 若有設定 D1，自動執行 `wrangler d1 migrations apply light-trip-plan-db --remote`（依序套用 `0001` ～ `0008`）。
     - 執行 `wrangler deploy --dry-run` 驗證語法與設定檔，通過後執行正式 `wrangler deploy --keep-vars` 上線（保留 Dashboard 手動設定之純文字環境變數），並自動向 `/api/v1/health` 執行部署後冒煙驗證。每週排程備份與還原演練請參閱 [`docs/disaster-recovery-runbook.md`](./disaster-recovery-runbook.md)。

---

## 🛠️ 路徑 B：透過 Wrangler CLI 本機手動部署

> ⚠️ **注意**：v0.5.1 Worker 採 **26 檔案 ESM 模組化架構**（`worker.js` 入口分發層，匯入 `lib/` 18 個核心模組：`aiGrounding.js`、`authGuard.js`、`auth.js`、`d1Storage.js`、`d1SubKeysRepo.js`、`kvLegacyReplay.js`、`mcpAnalytics.js`、`mcpHandler.js`、`mcpSchemas.js`、`mediaAndAi.js`、`mimeParser.js`、`notifyAndDurable.js`、`openapiSpec.js`、`preFlightReminder.js`、`sharedFinance.js`、`sharedPure.js`、`sharedUtils.js`、`types.js`，以及 `routes/` 7 個領域路由與排程模組：`aiRoutes.js`、`authAndTripsRoutes.js`、`cronAndEmailHandlers.js`、`ingestAndKeysRoutes.js`、`mapsProxyRoutes.js`、`realtimeAndMediaRoutes.js`、`recapRoutes.js`）。**請勿**在 Cloudflare Dashboard 網頁單檔複製貼上 `worker.js`；本機手動發布請一律使用 Wrangler CLI 打包上傳：

```bash
cd cloudflare-worker
npx wrangler login
# 將 wrangler.toml 中的 __KV_ID__ 暫時改為真實 KV Namespace ID（注意勿將真實 ID commit 回 Git）
npx wrangler deploy --dry-run
npx wrangler deploy
```

---

## 🔍 部署後驗證 SOP (API v0.5.1)

部署完成後，請先在終端機設定變數（不寫入檔案）：
```bash
export WORKER_URL="https://trip-api.<your-domain>"
export API_TOKEN="<YOUR_API_SECRET_TOKEN>"
```

### 1. 健康檢查與全棧 6 Bindings 確認（免認證）
```bash
curl -sS "$WORKER_URL/api/v1/health"
```
預期回傳包含 `"ok": true`、`"storageEngine": "d1-hybrid"`、`"d1Bound": true`、`"kvBound": true`、`"jwtSecretIsolated"`，以及選配項目狀態（`r2Bound`、`aiBound`、`aiGatewayId: "default"`、`analyticsBound`、`doBound`、`turnstileEnabled`、`emailIngestConfigured`、`lineConfigured`、`resendConfigured`）。

### 1.5 多租戶登入狀態檢查（免認證）
```bash
curl -sS "$WORKER_URL/api/v1/auth/me"
```
預期回傳 HTTP `200`：`{"authenticated":false,"user":null}`。

### 2. OpenAPI 3.1 規格書確認（免認證）
```bash
curl -sS "$WORKER_URL/api/v1/openapi.json" | head -c 300
```
預期回傳 `{"openapi":"3.1.0",...}`。

### 3. 驗證認證與金鑰角色（`/api/v1/whoami`）
```bash
curl -sS "$WORKER_URL/api/v1/whoami" \
  -H "Authorization: Bearer $API_TOKEN"
```
預期回傳 `{"success": true, "role": "admin", "keyId": "master", "permissions": ["read", "write", "delete", "admin"], "allowedChannels": ["*"], ...}`。

### 4. 預演驗證（Dry-Run，不寫入 D1 / KV）
```bash
curl -sS -X POST "$WORKER_URL/api/v1/ingest?channel=verify-smoke&mode=merge&dryRun=true" \
  -H "Authorization: Bearer $API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"activity": {"id": "smoke-1", "title": "部署驗證測試", "startDate": "2026-12-24", "time": "20:00"}}'
```
預期回傳 `"success": true, "dryRun": true` 與 `projectedSummary`。

### 5. 完整寫入 → 讀取 → 局部修改 (`PATCH`) → 匯出 → 清理驗證
```bash
# 5a. 寫入測試資料
curl -sS -X POST "$WORKER_URL/api/v1/ingest?channel=verify-smoke&mode=merge" \
  -H "Authorization: Bearer $API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"activity": {"id": "smoke-1", "title": "部署驗證測試", "startDate": "2026-12-24", "time": "20:00"}}'

# 5b. 局部修改 (PATCH — 僅傳 id 與欲更新欄位，其餘欄位保留)
curl -sS -X PATCH "$WORKER_URL/api/v1/ingest?channel=verify-smoke" \
  -H "Authorization: Bearer $API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"activity": {"id": "smoke-1", "time": "21:30"}}'

# 5c. 讀取頻道並驗證版本與資料
curl -sS "$WORKER_URL/api/v1/ingest?channel=verify-smoke" \
  -H "X-API-Key: $API_TOKEN"

# 5d. 測試行事曆匯出 (.ics)
curl -sS "$WORKER_URL/api/v1/export?channel=verify-smoke&format=ics" \
  -H "Authorization: Bearer $API_TOKEN"

# 5e. 清理測試頻道
curl -sS -X DELETE "$WORKER_URL/api/v1/ingest?channel=verify-smoke" \
  -H "Authorization: Bearer $API_TOKEN"
```

### 6. 唯讀快照分享測試 (`/share`)
```bash
# 建立快照（若已設定 SHARE_SECRET_TOKEN，請加上 -H "Authorization: Bearer <SHARE_SECRET_TOKEN>"）
SHARE_ID=$(curl -sS -X POST "$WORKER_URL/share" \
  -H "Content-Type: application/json" \
  -d '{"trip":{"name":"Smoke Test"},"activities":[]}' | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.id || '');")

# 讀取快照
curl -sS "$WORKER_URL/share/$SHARE_ID"
```

### 7. MCP Server 驗證 (`POST /mcp`)
```bash
curl -sS -X POST "$WORKER_URL/mcp" \
  -H "Authorization: Bearer $API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```
預期回傳 JSON-RPC 2.0 回應（附 `MCP-Protocol-Version: 2025-06-18` 與 `X-Request-Id`），且 `result.tools` 包含 **21 組** 具 `annotations` 之旅遊工具；亦可用 `resources/templates/list` 與 `prompts/list` 驗證 5 種資源模板與 4 組工作流 Prompt。

---

## 🧯 常見問題排錯 (Troubleshooting)

| 現象 / HTTP 狀態碼 | 常見原因 | 解法 |
| :--- | :--- | :--- |
| **`500` KV namespace `SHARED_TRIPS` 未綁定** | `wrangler.toml` 綁定名稱錯誤或 Dashboard 未綁定 KV | 確認 Binding Variable name 嚴格為 `SHARED_TRIPS`（全大寫），且 `/api/v1/health` 回傳 `"kvBound": true`。 |
| **`401 Unauthorized`** | 未帶金鑰、金鑰拼錯，或 `API_SECRET_TOKEN` 設在 GitHub Secrets 而未設在 Cloudflare Worker Secrets | 至 Cloudflare Dashboard → Worker → **Settings → Variables and Secrets** 設定 `API_SECRET_TOKEN`。 |
| **`403 Forbidden`** | 使用了子金鑰 (Sub-Key) 但缺少對應 `permissions`（如 `write`/`delete`/`admin`）或頻道不在 `allowedChannels` 白名單 | 呼叫 `/api/v1/whoami` 確認目前金鑰的 `role`、`permissions` 與 `allowedChannels`。 |
| **`429 Too Many Requests`** | 同來源 IP 60 秒內認證失敗達 20 次（防暴力破解保護） | 確認金鑰正確，並依回應 Header `Retry-After: 60` 等待冷卻後重試。 |
| **瀏覽器前端 CORS 錯誤** | 前端網域不在 `ALLOWED_ORIGINS` 白名單內 | 至 Cloudflare Worker 環境變數新增 `ALLOWED_ORIGINS`，加入您的前端來源（不含結尾斜線，例如 `https://yourname.github.io`）。 |
| **前端分享按鈕顯示 🔒 或無法同步** | 前端未設定 `VITE_FLIGHT_PROXY_URL` | 在 GitHub Actions Variables 填入 `VITE_FLIGHT_PROXY_URL` 並重新觸發建置。 |

---

## 分享機制說明

| 項目 | 說明 |
|---|---|
| **有效期** | 唯讀分享快照 (`/share`) 有效期為 **30 天**（到期 KV 自動刪除）；Ingest 頻道資料 (`/api/v1/ingest`) 於 **D1 模式永久保存**（KV 回退模式為 90 天滑動過期）。 |
| **連結格式** | `https://trip.<domain>/?view=<UUID>`（Cloudflare Pages 主站）或 `https://<your-domain>/light-trip-plan/?view=<UUID>`（GitHub Pages 備援） |
| **安全性** | 唯讀存取且支援分享範圍過濾（`shareScopes`），並可選配 `TURNSTILE_SECRET_KEY` 對匿名 `POST /share` 進行 Cloudflare Turnstile 人機驗證（帶有效 API Token 自動放行）。 |

---

## 🚀 Cloudflare 全棧升級設定總覽（v0.5.1 · 11 Bindings + 多租戶 + 即時協作）

所有進階服務均採**專案專屬單層子網域**（保留主網域 GWS MX、支援 Safari iOS First-Party `SameSite=Lax` Cookie 與 Cloudflare Free Plan 單層 Universal SSL 相容性）及**條件式 CI 綁定**（未設定時自動降級，不阻斷部署）：

### 1. 子網域規劃
| 子網域 | 用途 | 對應服務 |
| :--- | :--- | :--- |
| `trip.<domain>` | 雙軌主站前端（`VITE_BASE_PATH=/`） | Cloudflare Pages |
| `trip-api.<domain>` | Worker v4.0 REST / Ops / Auth / AI / R2 / WS API（與前端同 eTLD+1，原生支援 First-Party Cookie） | Cloudflare Workers Custom Domain |
| `trip-in.<domain>` | 轉寄確認信自動入庫（`import@trip-in.<domain>`） | Cloudflare Email Routing Subdomain |
| `trip-mail.<domain>` | 每日摘要、入庫確認與 Magic Link 寄信（`noreply@trip-mail.<domain>`） | Resend Verified Subdomain |

### 2. GitHub Actions Variables 條件式開關 (`.github/workflows/deploy.yml`)
| GitHub Variable | 對應階段 | 說明（未設定時自動跳過） |
| :--- | :---: | :--- |
| `VITE_FLIGHT_PROXY_URL` | 基礎 | Worker API 端點網址（**強烈建議設為 `https://trip-api.<domain>`** 以啟用 Safari iOS First-Party Cookie） |
| `SHARED_TRIPS_KV_ID` | 基礎 | KV Namespace ID（`/share` 快照與回退儲存） |
| `TRIPS_D1_DATABASE_ID` | D1 Hybrid / v4.0 | D1 Database ID（啟用 D1 強一致、列級 `trip_items`、多租戶表與自動 Migrations `0001` ～ `0005`） |
| `TRIPS_R2_BUCKET_NAME` | CF-2 / v4.0 | R2 Bucket 名稱（啟用 `/api/v1/media` HMAC 簽名媒體與 50MB/頻道配額） |
| `ENABLE_WORKERS_AI` | CF-2 / v4.0 | 設為 `true` 啟用 `[ai]` 綁定（透過 AI Gateway `default` 路由 + 自動直連回退） |
| `CF_PAGES_PROJECT_NAME` | CF-3 | Cloudflare Pages 專案名稱（如 `light-trip-plan`，啟用 CI 以 `VITE_BASE_PATH=/` 自動雙軌發布） |
| `ENABLE_DURABLE_OBJECTS` | CF-4 / v4.0 | 設為 `true` 啟用 `TripRoomDO`（Hibernatable WS、Presence、軟鎖與唯讀即時觀看） |
| `ENABLE_ANALYTICS_ENGINE` | v4.0 | 設為 `true` 啟用 `ANALYTICS` 綁定（需先於 Dashboard → Analytics Engine 建立 Dataset `light_trip_metrics`、Binding `ANALYTICS`） |
| `ENABLE_WORKFLOWS` | v4.1 | 設為 `true` 啟用 `DailyDigestWorkflow`（Cloudflare Workflows 每步 5 頻道耐久批次推播 + 自動重試） |
| `AI_SEARCH_INSTANCE_NAME` | v4.1 | 填入 Dashboard → AI Search 建立之實例名稱（指向 R2 `light-trip-media`），自動啟用 `TRIP_SEARCH` 單頻道憑證語意檢索 |

### 3. Cloudflare Worker Secrets / Vars（依需設定）
- **每日 08:15 推播（單次上限 20 頻道）**：`LINE_CHANNEL_ACCESS_TOKEN`、`LINE_USER_ID`、`RESEND_API_KEY`、`RESEND_FROM_EMAIL`、`NOTIFY_EMAIL_TO`、`CRON_NOTIFY_CHANNELS`
- **媒體、AI Gateway 與配額**：`MEDIA_SIGNING_SECRET`（未設時以 `API_SECRET_TOKEN` 衍生）、`AI_DAILY_LIMIT`（預設 `50`）、`AI_GATEWAY_ID`（預設 `default`）
- **Email Workers 防偽收信**：`ALLOWED_EMAIL_SENDERS`（必填白名單，逗號分隔）、`EMAIL_INGEST_PIN`（選填通關碼）、`CRON_DEFAULT_CHANNEL`
- **v4.0 多租戶認證與防護**：`GOOGLE_CLIENT_ID`（啟用 Google OAuth 嚴格 `aud` 驗證）、`JWT_SECRET`（選填，未設時回退 `MEDIA_SIGNING_SECRET` / `API_SECRET_TOKEN`）、`TURNSTILE_SECRET_KEY`（選填，防護匿名 `POST /share` 與 Magic Link）
