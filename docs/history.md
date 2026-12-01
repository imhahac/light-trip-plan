# 📜 版本升級紀錄 (Upgrade History · `docs/history.md`)

本文件集中記錄 **Light Trip Plan** 之重大架構演進與功能升級里程碑；最新操作與部署規格請一律以 [README.md](../README.md)、[deployment.md](./deployment.md)、[api-guide.md](./api-guide.md) 與 [cloudflare-deploy.md](./cloudflare-deploy.md) 為準。

---

## v3.0.1 — TREK 空間介面重構、頁腳版本檢查與 Workers Free 深度優化 · 2026-12-01

### UI/UX 與空間導覽升級（方案 A 混合版）
- **單一亮色全域頂部導覽列 (`TrekHeader.jsx` + `TripSwitcher.jsx`)**：將 5 大全域入口（`My Trips`｜`Vacay`｜`Atlas`｜`Collections`｜`Journey`）置於頂部置中膠囊，抽出獨立 `TripSwitcher.jsx` 並於 `My Trips` 內與 4 大工作台合併成單一情境列，釋放垂直視野。
- **4 大全頁空間視圖取代舊彈窗**：`VacayView.jsx`（12 個月週一起始互動日曆＋浮動筆刷列）、`AtlasView.jsx`（Esri 淺灰免費世界地圖＋頂部搜尋膠囊＋底部毛玻璃 HUD）、`CollectionsView.jsx`（三欄式口袋庫＋Esri 街圖）、`JourneyView.jsx`（大片封面 Hero Banner＋`ALL JOURNEYS` 卡片牆）。
- **頁腳靜態編譯版本檢查 (`BuildFooter.jsx` + `dist/version.json`)**：編譯期注入 Git Short SHA 與時間戳並輸出不被 SW precache 的 `version.json`，即時確認是否為最新靜態版本並支援一鍵清除 PWA 快取重整。
- **深色模式與紅隊加固**：補齊半透明亮色元件之 `html[data-theme="dark"]` 樣式、修正唯讀分享 (`?view=`) 強制離開個人全域 Hub、修正 `CollectionsView` 無座標點 Null Island `[0, 0]` 錯判與 `VacayView` 多日假重複疊加防呆，並清除 3 個已淘汰舊彈窗死碼。

### Cloudflare Workers Free Tier 規格優化與 OpenAPI 3.1 同步
- **`POST /api/v1/media/sign-batch` 單次 SQL `IN (...)` ＋ HMAC Key 複用**：將 D1 查詢由 50 次降至 1 次 Subrequest，大幅降低 10ms CPU 消耗；`GET /api/v1/media/:id` 新增 `ETag` / `304 Not Modified`。
- **雙 Cron Triggers (`15 0 * * *` + `0 3 * * SUN`)**：每週日 11:00 TW 自動批次清理 D1 過期 `idempotency_keys`、`ws_tickets`、`ai_daily_usage` 與 `cron_runs`。
- **安全上限與 Edge Cache**：`MAX_PAYLOAD_BYTES` 調高至 **`900 KB`**（精準 UTF-8 位元組檢查）、`AI_DAILY_LIMIT` 預設調高至 **`50` 次/日**、短網址 (`24h`) 與航班查詢 (`5m`) 啟用免費 `caches.default` Edge Cache（採用真實 Worker Origin），並同步補全 `/api/v1/openapi.json` 至 **`2.5.0`** 全部端點。

---

## v3.0.0 — TREK 全方位對標升級 (T1 ～ T3 · Worker v2.5.0 · IndexedDB v5) · 2026-12-01

### T3 梯次：世界足跡與旅途回憶錄
- **🗺️ Atlas 世界足跡統計 (`AtlasModal.jsx` + `atlasStatsService.js`)**：利用 7,917 離線機場庫自動計算總飛行公里數、繞地球圈數、造訪國家／機場、總出國天數與最常搭航空，支援願望清單 (`atlasBucket`) 與 `_global` 雲端同步。
- **📔 Journey 旅途日誌與回憶錄 PDF (`JourneyView.jsx` + `TripBrochureModal.jsx`)**：新增「行程工作台 → 旅途日誌」分頁與 A4 PDF 日誌章節；照片永久存不可變 `r2Id` 並透過 Worker **`POST /api/v1/media/sign-batch`** 自動續簽 24h URL（無 R2 自動回退離線壓縮 Base64）。

### T2 梯次：智慧規劃、特休連假與輕量 MCP Server
- **🤖 內建 AI 旅遊規劃助手 (`AiAssistantDrawer.jsx` + `POST /api/v1/ai/chat`)**：支援 Workers AI（免 Key）＋ BYOK（Gemini / OpenAI），所有修改必經 **Apply / Discard 確認卡片**並保留 15 分鐘一鍵復原。
- **🗓️ Vacay 特休假與連假規劃器 (`VacayModal.jsx` + `holidayService.js`)**：內建 **台灣 2025–2027 國定假日與補假表**（100% 離線）＋ Nager.Date 日本／多國假日，自動推薦「請 X 休 Y」連假並一鍵轉建旅程。
- **🔌 Worker 輕量 MCP Server (`POST /mcp` + `cloudflare-worker/lib/mcpHandler.js`)**：標準 JSON-RPC 2.0 Streamable HTTP，提供 12 核心 Tools，納入 `429` 限流與 Sub-Key 權限／頻道隔離。

### T1 梯次：出遊實用核心
- **IndexedDB v4 → v5（19 → 23 Stores）與 `_global` 頻道隔離**：新增 `collections`、`journalEntries`、`vacayLeaves`、`atlasBucket`；`deleteTrip` 級聯清理日誌並解除特休綁定；Worker 擴充 `ALLOWED_ITEM_TYPES` 並使 Cron 排除 `_global`。
- **地圖 7 分類探索周邊 ＋ TSP 跨鎖定槽位最佳化**：`MapLibreView.jsx` 支援一鍵存入口袋庫；`tspService.js` 支援跨鎖定節點交換以降低真實總距離。
- **📌 Collections 口袋景點庫 ＋ 📱 手機版 5 格底部導覽列**：獨立跨旅程收藏庫（`React.lazy`）與適配 iOS safe-area 之單手底部列。

---

## v2.4.0 — Cloudflare 全棧升級 (Phase CF-1 ～ CF-4) · 2026-11-30

全階段採**專案專屬單層子網域**（`trip` / `trip-api` / `trip-in` / `trip-mail`）與 **CI 條件式綁定**（未設定時自動降級，完全相容 Cloudflare Free Plan）。

### Phase CF-4：Durable Objects 即時廣播室 ＋ Turnstile 公開分享防護
- **Durable Objects (`TripRoomDO`)**：採用 SQLite-backed (`new_sqlite_classes`) 與 Hibernatable WebSockets (`ctx.acceptWebSocket`) 達成待機零耗時即時推播；前端先透過 `POST /api/v1/realtime/ticket` 申請 60 秒一次性 D1 票券，再以 `GET /api/v1/realtime?ticket=` 核銷升級（防重放、不在 URL 暴露長效密鑰）。
- **即時在線人數與無聲自動拉取**：D1 / KV / Email 寫入後自動廣播 `revision_bumped`；頂部同步膠囊即時顯示 `N 在線` 並背景拉取最新版本。
- **Cloudflare Turnstile 防護**：於 `POST /share` 支援選配 `TURNSTILE_SECRET_KEY` 驗證匿名請求；攜帶有效 API Bearer Token 或 `SHARE_SECRET_TOKEN` 自動放行。
- **CI 條件式開關**：`.github/workflows/deploy.yml` 新增 `ENABLE_DURABLE_OBJECTS=true` 條件注入。

### Phase CF-3：Email Workers 防偽收信 ＋ Cloudflare Pages 雙軌主站
- **零依賴 MIME 解析器 (`cloudflare-worker/lib/mimeParser.js`)**：支援 RFC 2047 UTF-8 Base64 / Quoted-Printable 主旨解碼、`multipart` 擷取與 `+` 子地址／主旨 `[channel]` 頻道路由。
- **三重防偽收信 (`worker.email`)**：`ALLOWED_EMAIL_SENDERS` Fail-Closed 白名單 + `Authentication-Results` (`dkim=pass` / `spf=pass`) + 選配 `EMAIL_INGEST_PIN`；解析後自動寫入 D1 並由 Resend 回寄確認信。
- **雙軌主站路徑 (`vite.config.js`)**：透過 `VITE_BASE_PATH` 同時支援 Cloudflare Pages (`/` · `trip.<domain>`) 與 GitHub Pages (`/light-trip-plan/`)。

### Phase CF-2：R2 HMAC 簽名媒體儲存 ＋ Workers AI 免 Key 收據／訂房辨識
- **R2 媒體憑證 (`/api/v1/media`)**：支援 MIME 白名單與 ≤ 10MB 上傳，以 Web Crypto HMAC-SHA256 簽發 24 小時簽名 URL；`DayPlanTimeline.jsx` 偵測 `r2Bound: true` 自動走 R2，否則無縫回退 Base64。
- **Workers AI (`/api/v1/ai/parse-receipt` & `/api/v1/ai/parse-booking`)**：內建 D1 `ai_daily_usage` 每日額度保護（觸頂回 `429`）；`CostManager.jsx` 新增「☁️ Workers AI（免填 Key）」選項並保留 BYOK Gemini / OpenAI 備援。
- **CI 條件式開關**：新增 `TRIPS_R2_BUCKET_NAME` 與 `ENABLE_WORKERS_AI=true`。

### Phase CF-1：Observability ＋ D1 擴充表 ＋ Cron 雙軌每日推播
- **D1 Migration `0002_ops_and_media.sql`**：新增 `cron_runs`、`ai_daily_usage`、`media_files`、`ws_tickets` 四張擴充表。
- **Worker Observability & Cron (`15 0 * * *`)**：每日 08:15 台灣時間讀取 D1 活躍頻道，依 `cron_runs` 去重後並行發送 **LINE Messaging API** 與 **Resend HTML 卡片信**，並順手清理過期冪等鍵與 WS 票券。
- **即時測試端點**：新增 Master 專用 `POST /api/v1/notify/test?channel=&dryRun=true|false`。

---

## v2.2.0 — Hybrid D1 + KV 強一致同步與高質感 UI/UX 升級 · 2026-11-29

- **Cloudflare D1 Hybrid 引擎 (`0001_init.sql`)**：`/api/v1/*` 寫入改走 D1 SQLite ACID 交易與 `If-Match` 樂觀併發控制；未綁定 D1 時自動回退 KV（並修正同毫秒單調排序鍵 `nextMonotonicInboxKey`），既有 KV 頻道於首次存取自動懶遷移至 D1。
- **前端同步引擎感知 UI**：頂部狀態膠囊與匯出設定頁自動偵測線上 Worker 實際引擎（`D1 強一致` / `KV`），並透過 `treklite:sync-revision-updated` 事件即時同步全站 `vN` 版本號。
- **UI/UX 深度打磨**：全站三語星期與週末色標、換宿提醒、景點時間緊湊／倒掛預警、全螢幕計程車地址卡、`CostManager` 行內預算編輯與雙分頁簡化，以及 Google Auth `localStorage` 持久化自動續期。
- **測試強化**：將 `cloudflare-worker/test/d1Hybrid.test.mjs` 納入 Vitest 真實 `node:sqlite` 整合測試套件。

---

## v2.1.0 — 外部認證 API、大眾運輸路線與離線核心 · 2026-11-27

- **Cloudflare Worker REST API**：提供 `/api/v1/ingest`（`POST`/`PUT`/`PATCH`/`DELETE`）、單筆 Tombstone 刪除、`?dryRun=true`、`X-Idempotency-Key` 冪等防重、`/api/v1/keys` 分權子金鑰、`/api/v1/export`（`ics`/`gpx`/`csv`/`json`）與 `/api/v1/openapi.json`（OpenAPI 3.1）。
- **行程與地圖核心**：IndexedDB v4（19 Stores）離線優先儲存、MapLibre 3D 向量圖資、逐段 OSRM / Transitous 大眾運輸 / 2-opt TSP 路徑最佳化、GPX 坡度與走廊 POI、7,917+ 全球離線機場時區庫。
