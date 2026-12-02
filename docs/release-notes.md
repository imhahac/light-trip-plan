# 🚀 Release Notes & 版本發布說明 (`docs/release-notes.md`)

本文件為 **Light Trip Plan** 商業開發專案之正式版本發布說明（Release Notes），涵蓋版本分級規範、重大新功能、破壞性變更評估、升級與回滾檢查清單（Upgrade & Rollback Runbook）、相容性矩陣與已知限制。

> 📚 相關文件：[使用者手冊 (User Guide)](./user-guide.md) ｜ [完整部署指南 (Deployment)](./deployment.md) ｜ [API v4.0 規格 (API Guide)](./api-guide.md) ｜ [Cloudflare 部署手冊](./cloudflare-deploy.md) ｜ [完整開發歷程 (History)](./history.md)

---

## 📌 版本發布與支援政策 (Release Policy)

- **版本編號規範**：遵循 [Semantic Versioning 2.0.0](https://semver.org/)（`MAJOR.MINOR.PATCH`）。
  - `MAJOR`：架構級重大升級（資料表正規化、多租戶認證、即時協作協定等）。
  - `MINOR`：向下相容之新功能模組或 API 端點擴充。
  - `PATCH`：缺陷修復、安全修補與效能微調。
- **單一版號來源（Single Source of Truth）**：前端以 [package.json](../package.json) `version` 為唯一來源，建置期自動注入 `__APP_VERSION__`、`BuildFooter` 與 `dist/version.json`；後端 Worker 於 `/api/v1/health`、`/api/v1/openapi.json` 與 MCP `serverInfo` 同步宣告一致版號。
- **發布品質門禁 (Release Gate)**：每次發布皆須通過 `npm audit --omit=dev --audit-level=high`、`npm run lint`（0 errors / 0 warnings）、`npm test`（33 Suites 100% 通過）、`npm run build` 與 `wrangler deploy --dry-run`。

---

## 🎉 v4.1.0 (GA) — Cloudflare 10 Bindings 升級（Version Metadata、Rate Limiter、Workflows、AI Search）與多租戶完整前端

- **發布日期**：2026-12-02
- **發布類型**：Minor Release（100% 向下相容 v4.0.0，全數支援 Cloudflare Workers Free Plan）
- **重點交付**：
  1. **Version Metadata (`CF_VERSION_METADATA`)**：`/api/v1/health` 輸出真實 `workerDeployment` ID 與時間戳，並顯示於前端雲端狀態面板。
  2. **原生雙級 Rate Limiter (`AUTH_RATE_LIMITER` 20/60s + `API_RATE_LIMITER` 120/60s)**：零 D1/KV 消耗防暴力破解與 AI/MCP 濫用（豁免唯讀 `/api/v1/auth/me` 並依 `userId || keyId || ip` 分桶）。
  3. **Cloudflare Workflows (`DailyDigestWorkflow`)**：耐久多步驟每日推播（每步 5 頻道 + 3 次指數退避重試 + `10405` 防重 + `GET /api/v1/workflows/digest/:id`，CI 條件開關 `ENABLE_WORKFLOWS=true`）。
  4. **AI Search (`TRIP_SEARCH`)**：R2 `light-trip-media` 憑證與日誌語意檢索（強制後端 `folder: "media/<channel>/"` 隔離），整合至 `POST /api/v1/ai/search`、`AiAssistantDrawer` 開關與 MCP 第 13 個工具 `search_trip_docs`（CI 條件開關 `AI_SEARCH_INSTANCE_NAME`）。
  5. **完整前端多租戶 UI & Live Share & 三語 i18n**：補齊 `TeamAuthModal`、`?magicToken=` 自動核銷、`ShareButton` Live Share 連結、`?live=&ch=` 唯讀觀看橫幅、`/api/v1/user/global` 隔離與全站 3 語系完整翻譯（**33 Suites / 118 Tests**、OpenAPI `4.1.0` 31 個端點）。

---

## 🎉 v4.0.0 (GA) — 多租戶即時協作、列級併發引擎與商業級體驗升級

- **發布日期**：2026-12-02
- **發布類型**：Major Release（向後相容既有資料與 Master / Sub-Key 憑證）
- **適用對象**：個人進階旅人、多人自助旅伴團體（支援 **100+ 註冊成員、單一行程 20 人並發即時編輯**）、企業差旅與外站機票玩家

### 1. 亮點功能總覽 (What's New)

| 領域 | 核心交付 | 商業價值 |
| :--- | :--- | :--- |
| **多租戶認證與 RBAC** | Google OAuth (Web Crypto RS256 JWKS) + Resend Email Magic Link + First-Party `HttpOnly; Secure; SameSite=Lax` Cookie + 邀請碼 (`invite_codes`) + `trip_members` (`owner`/`editor`/`viewer`) | 讓團隊安全共享行程、控管成員註冊名額並嚴格隔離個人全域資料 (`/api/v1/user/global`) |
| **20 人零衝突即時協作** | D1 項目列正規化 (`trips`, `trip_items`, `user_global_items`) + 單筆樂觀鎖 CAS (`PATCH /api/v1/trips/:ch/ops`) + 800ms 前端自動推送 (`autoPushSyncService`) | 徹底消除整包覆蓋 `409` 與 `900 KB` 上限；編輯後秒級同步至所有協作者 |
| **唯讀即時直播觀看** | `TripRoomDO` Hibernatable WS (`ping/pong` 零喚醒、在線 Presence、欄位軟鎖 `focus`) + `/live-share` / `/live-ops` | 未登入親友透過連結即可即時觀看行程更新，且後端強制剝離費用與預算確保隱私 |
| **可觀測性與成本防線** | Cloudflare AI Gateway (`default` + 直連回退)、每戶每日 AI 配額 (`ai_user_daily_usage`)、R2 每頻道 `50 MB` 配額 (`413`)、Analytics Engine (`light_trip_metrics`)、Traces (`10%`)、Cron 20 頻道批次上限 | 保障多租戶營運成本可控、AI 與同步延遲可追蹤，避免單一頻道或帳號耗盡額度 |
| **標準三語 i18n 與全地圖搜尋** | 獨立 JSON 語系檔 (`zh-TW` / `en` / `ja`) + 自動化對齊測試；4 大地圖視圖統一內建 `MapPlaceSearchBox` | 支援國際化團隊部署與跨語系一致體驗，任何地圖畫面皆可即時搜尋飛躍定位 |
| **行程時間順序防呆** | 工具列「依時間排序」按鈕（支援 `Ctrl+Z`）、可點擊 `⚠️ 時間順序倒掛` 排順膠囊、編輯視窗補齊 `HH:mm` 時間欄位、跨日移動 / JSON 合併 / AI 加入自動依時間插入 | 根治跨天搬移或合併匯入造成之時間倒掛，大幅降低排程錯誤率 |

---

### 2. 破壞性變更與相容性評估 (Breaking Changes & Compatibility)

- **無破壞性變更（Zero Breaking Changes）**：
  - 既有 **Master Token (`API_SECRET_TOKEN`)**、**Sub-Keys (`ltp_sk_*`)**、`/api/v1/ingest`、`/mcp`、`/share/:uuid`、Email Workers 與 Cron 推播皆 100% 向下相容。
  - 既有 D1 `channels` 舊格式頻道於首次存取 `/api/v1/trips/:channel/ops` 時，透過 `db.batch()` **自動原子懶遷移**至 `trip_items`，無需停機資料轉檔。

#### 環境相容性矩陣

| 元件 | 最低要求 / 建議版本 | 備註 |
| :--- | :--- | :--- |
| **前端瀏覽器** | Chrome / Edge 110+、Safari 16.4+ (iOS / macOS)、Firefox 115+ | Safari iOS 啟用 First-Party Cookie 需將 `VITE_FLIGHT_PROXY_URL` 設為同主網域子域（如 `https://trip-api.<domain>`） |
| **Node.js (CI/開發)** | Node.js `22+` | `d1Hybrid.test.mjs` 依賴內建 `node:sqlite` |
| **Cloudflare D1** | Migrations `0001` ～ `0005` | CI 自動執行 `wrangler d1 migrations apply --remote` |
| **Cloudflare Bindings** | `SHARED_TRIPS` (必備)；`TRIPS_DB`、`TRIP_MEDIA`、`AI`、`TRIP_ROOMS`、`ANALYTICS` (選配條件式) | 未設定選配項目時自動優雅降級，不阻斷服務 |

---

### 3. 升級檢查清單 (Upgrade Checklist · v3.x → v4.0.0)

1. **D1 資料庫遷移**：確認執行 `0003_phase1_quotas.sql`、`0004_item_rows_v4.sql`、`0005_multi_tenant_auth.sql`（透過 GitHub Actions 部署會自動執行）。
2. **Analytics Engine（選配）**：若需遙測指標，請於 Cloudflare Dashboard → **Analytics Engine** 建立 Dataset `light_trip_metrics`（Binding `ANALYTICS`），並於 GitHub Repository Variables 設定 `ENABLE_ANALYTICS_ENGINE=true`。
3. **First-Party Cookie 網域對齊（推薦）**：將 GitHub Variable `VITE_FLIGHT_PROXY_URL` 更新為與前端同主網域之 Custom Domain（例如 `https://trip-api.<domain>`）。
4. **多租戶選配 Secrets（於 Cloudflare Worker Settings）**：
   - `GOOGLE_CLIENT_ID`：啟用 Google OAuth 嚴格 `aud` 驗證。
   - `JWT_SECRET`（選填）：獨立 HS256 簽章金鑰（未設時回退 `MEDIA_SIGNING_SECRET` / `API_SECRET_TOKEN`）。
   - `TURNSTILE_SECRET_KEY`（選填）：強化 Magic Link 與匿名 `/share` 防機器人保護。
5. **部署後冒煙驗證**：
   - `GET /api/v1/health` → 確認 `"ok": true`、`"version": "4.0.0"` 與預期 Bindings 皆為 `true`。
   - `GET /api/v1/auth/me` → 確認回傳 HTTP `200` (`{"authenticated":false,"user":null}`)。
   - `GET /api/v1/openapi.json` → 確認 `"version": "4.0.0"` 且包含 29 個端點。
   - 開啟前端首頁頁腳 → 確認顯示 `Light Trip Plan v4.0.0` 且狀態為「已為最新版本」。

---

### 4. 回滾策略 (Rollback Plan)

- **Worker 快速回滾**：透過 Cloudflare Dashboard → Workers → **Deployments** 或 `wrangler rollback` 秒級切回前一穩定版本；`0003` ～ `0005` 為純新增資料表（Additive Migrations），回滾舊版 Worker 不會造成資料損毀。
- **前端回滾**：透過 Cloudflare Pages Deployments 一鍵 Rollback，或重跑上一版 GitHub Actions `deploy-pages`；使用者端頁腳 `BuildFooter` 偵測到 `version.json` 變更後可一鍵清除 PWA 快取。

---

### 5. 已知限制與營運注意事項 (Known Limitations)

- **Free Tier Cron 批次上限**：為遵守 Workers Free CPU 預算，每日 08:15 推播單次最多處理 20 個活躍頻道（`MAX_CRON_CHANNELS_PER_RUN = 20`）；若超過 20 個活躍團隊頻道，建議升級 Workers Paid 並調高上限或分批排程。
- **R2 單頻道配額**：預設每頻道媒體上限 `50 MB`（單檔 `10 MB`），超限將回傳 HTTP `413`；大於 10MB 之影片或憑證請改用 Google Drive 500MB 斷點續傳。
- **離線與即時協作衝突**：若兩位編輯者於離線狀態修改**同一筆**景點欄位，重新上線後將觸發單筆 CAS 衝突保護並提示使用者選擇保留版本；修改**不同筆**景點則完全自動合併零衝突。
