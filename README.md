# 🧭 Light Trip Plan (智能離線旅遊規劃系統)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![Node.js Version](https://img.shields.io/badge/Node.js-22%2B-brightgreen)](https://nodejs.org/)
[![React 18](https://img.shields.io/badge/React-18.2-blue)](https://react.dev/)
[![Vite](https://img.shields.io/badge/Vite-7.3-purple)](https://vitejs.dev/)
[![Tests](https://img.shields.io/badge/Tests-33%20Test%20Suites-emerald)](https://vitest.dev/)
[![PWA Ready](https://img.shields.io/badge/PWA-Ready-orange)](https://web.dev/progressive-web-apps/)
[![IndexedDB](https://img.shields.io/badge/Storage-IndexedDB%20v5%20(23%20Stores)-indigo)](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API)
[![Worker API](https://img.shields.io/badge/Worker%20API-v4.1%2010--Bindings%20%2B%20Workflows%20%2B%20MCP-cyan)](./docs/api-guide.md)

> **Light Trip Plan (v4.1)** 是一套專為進階旅人、戶外健行/公路旅行玩家、商務出差與外站機票愛好者打造的 **100% Client-Side 離線優先 (Offline-First)** 智慧旅遊規劃、向量地圖路線求解與多幣別清帳平台。
> 全系統預設無中心資料庫依賴，隱私 100% 本地留存，支援標準 JSON 語系檔之 **繁體中文 / English / 日本語** 三語介面，內建 **全地圖通用地點搜尋**、**口袋景點庫 (Collections)**、**周邊景點探索 (Explore Nearby)**、**AI 旅遊規劃助手 (Apply/Discard 變更卡 + R2 憑證檢索)**、**特休連假規劃器 (Vacay)**、**世界足跡統計 (Atlas)** 與 **旅途日誌 (Journey)**；並提供選配之 **Cloudflare Worker v4.1 全棧多租戶即時協作架構**（支援 100+ 成員與 20 人並發即時編輯、D1 項目列正規化 `trip_items`、Durable Objects 即時 Presence / 軟鎖與唯讀同步觀看、**原生雙級 Rate Limiters (`20/60s` + `120/60s`)**、**Version Metadata**、**Cloudflare Workflows (`DailyDigestWorkflow`)**、**AI Search (`TRIP_SEARCH`) R2 憑證單頻道語意檢索**、AI Gateway + Workers AI、Workers Analytics Engine + Traces、Google RS256 / Resend Magic Link 多租戶認證與 `trip_members` RBAC、R2 50MB 頻道配額與 **Streamable HTTP MCP Server 13 工具**）。

🔗 **[線上體驗 Demo](https://imhahac.github.io/light-trip-plan/)** ｜ 📖 **[使用者手冊 (User Guide)](./docs/user-guide.md)** ｜ 🚀 **[Release Notes (v4.1.0)](./docs/release-notes.md)**

---

## 🌟 四大核心工作台與協作生態 (Core Workspaces)

```
┌────────────────────────────────────────────────────────────────────────────┐
│                         Light Trip Plan (Light TREK)                       │
├───────────────────┬───────────────────┬────────────────┬───────────────────┤
│  🗺️ 行程與地圖     │   💰 財務與清帳    │   🎒 整備與協作 │  🎟️ 票券與憑證    │
│  - 雙欄拖曳/跨日  │   - 多幣別匯率凍結 │   - 分袋重量滾動 │  - 16 種通用預訂  │
│  - 3D 向量地圖    │   - 多人墊付分帳   │   - 待辦到期提醒 │  - 多段航班/轉機  │
│  - 逐段 OSRM/公車 │   - 個人花費統計   │   - 500MB 續傳   │  - PKPass / PDF   │
│  - 2-opt TSP 演算 │   - 結算日誌       │   - 旅伴協作看板 │  - 匯入審閱步驟   │
│  - GPX 坡度/收藏  │   - BYOK AI 收據   │   - 離線衝突解決 │  - 外站票閉環拆解 │
└───────────────────┴───────────────────┴────────────────┴───────────────────┘
```

### 1. 🗺️ 智能行程規劃與戶外向量地圖 (Planning & Map Workspace)
* **MapLibre GL JS + OpenFreeMap 3D 向量圖資 + 全地圖通用搜尋**：免商業 Token、支援 **3D DEM 地形起伏**、地標聚類、實拍照片標記（Photo Markers）與點擊地圖 POI 一鍵加入指定日程；4 大地圖視圖（行程 3D 地圖、經典地圖、口袋景點庫、世界足跡 Atlas）全面內建 `MapPlaceSearchBox`（OSM Nominatim 即時搜尋飛躍定位）。
* **原生拖曳排序、時間順序防呆與貼心管家**：支援同日/跨日拖曳排序 + IndexedDB 持久化 Undo / Redo；全站日期統一顯示**三語系星期與週末色標**（六藍／日紅）及出發倒數；當日自動提示**今晚住宿與換宿日提醒**、**景點時間緊湊／倒掛預警**（點擊警示膠囊或工具列「依時間排序」一鍵排順；跨日移動、編輯時間、JSON 合併匯入與 AI 加入皆自動依 `HH:mm` 插入正確順位），並內建一鍵複製地址／確認號與 **「🚕 給計程車司機看」全螢幕大字地址卡**。
* **Per-Leg OSRM 逐段實際路徑 & 跨鎖定時段 2-opt TSP 最佳化**：逐段支援 **開車 / 大眾運輸 / 步行 / 單車** 4 選 1 直選氣泡與實際道路距離/耗時計算（逾時自動降級 Haversine），並可一鍵以 **2-opt TSP（保留已鎖定時間景點不動）** 最佳化當日動線。
* **口袋景點庫 (Collections) & 周邊景點探索 (Explore Nearby)**：地圖支援 7 大類周邊 POI 探索（景點、咖啡、餐飲、觀景、超市、飯店、購物），一鍵「📌 存入口袋景點庫」跨旅程收藏、搜尋篩選並排入任意日程（支援 Worker `_global` 頻道跨裝置同步）。
* **AI 旅遊規劃助手 (Apply/Discard 變更卡片)**：支援 **Cloudflare Workers AI 免 Key** 與 **BYOK (Gemini / OpenAI)** 對話規劃行程，AI 產出結構化提案卡片後由使用者逐筆確認「✅ 套用」或「捨棄」（附 15 分鐘一鍵撤銷 Undo）。
* **Transitous 多段大眾運輸轉乘 & 7 大導航跳轉**：自動查詢每段連續點對點之大眾運輸轉乘路線，並支援 Google Maps、Apple Maps、Naver Maps、KakaoMap、高德、OsmAnd、Maps.me 一鍵外部導航。
* **GPX 專業戶外工具與 Saved Tours 收藏庫**：純前端解析 GPX 1.1 / KML / KMZ 與 Google / Naver Maps 短網址；支援 **GPX 坡度著色**、海拔剖面圖、多軌跡比對、**沿途 500m 走廊 POI 搜尋**，以及持久化 GPX 軌跡收藏庫 (`savedTours`)。
* **TREK 空間介面與單一頂部全域導覽列**：頂部採清爽亮色 5 膠囊全域導覽（`My Trips`｜`Vacay`｜`Atlas`｜`Collections`｜`Journey`），進入 `My Trips` 後將旅程切換器 (`TripSwitcher`) 與 4 大工作台合併於單一情境列，大幅釋放地圖與排程視野；頁腳內建 **`BuildFooter` ＋ `version.json`** 即時比對遠端靜態編譯版本並支援一鍵清除 PWA 快取更新。
* **旅途日誌 (Journey)、特休連假規劃 (Vacay) & 世界足跡統計 (Atlas)**：**📔 Journey** 採大片封面 Hero Banner + `ALL JOURNEYS` 卡片牆與撰寫工作台（R2 `r2Id` 自動 24h 批次續簽與離線 Base64 備援，可勾選印入 A4 回憶錄 PDF）；**🗓️ Vacay** 提供 12 個月週一起始互動日曆與底部浮動筆刷列（內建 2025–2027 台灣國定假日 + Nager.Date 多國連假與「請 X 休 Y」橋接建議）；**🗺️ Atlas** 採全螢幕 Esri 淺灰世界地圖＋頂部搜尋膠囊＋底部毛玻璃統計 HUD（飛行公里數、繞地球圈數、去過機場／國家與 Bucket List）。
* **手機專屬底部導覽列 (`MobileBottomNav`)**：`< md` 行動裝置自動呈現 5 格底部固定導覽列（支援 iOS `safe-area-inset-bottom` 安全區與「更多」抽屜）。
* **Open-Meteo 16 天氣象與歷史回溯** + **維基百科圖文富化** + **可自訂章節（含旅途日誌回憶錄）之出版級 A4 PDF 手冊 / Markdown 匯出**。

### 2. 💰 多幣別財務與智慧清帳 (Finance Workspace)
* **Frankfurter API 匯率凍結**：記帳當下即時鎖定國際匯率（Frozen Rate），支援預訂費用自動連動。
* **多付款人分帳 & 最大餘數法 (Largest Remainder Method)**：支援多人同時墊付、自訂分攤對象，精準計算至最小貨幣單位不留尾差。
* **個人花費統計 & Settle-up 結算日誌**：即時檢視各成員「已墊付 / 應負擔 / 淨差額」，並提供最小轉帳次數撮合演算法與歷史結算紀錄 (`settlementLogs`)。
* **AI 收據掃描（Cloudflare Workers AI 免 Key / BYOK）**：支援透過 **☁️ Cloudflare Workers AI**（免填外部 API Key，內建 D1 每日額度保護）或自備金鑰（Gemini / OpenAI，金鑰僅存本機）拍照辨識收據金額、幣別與品項。
* **預算水位條與行內編輯**：旅程橫幅與財務頁卡片皆內建預算使用率進度條（綠／琥珀／紅警示）與**行內一鍵設定／修改總預算**。
* **UTF-8 BOM CSV 匯出**：相容繁體中文 Excel 一鍵匯出開銷明細。

### 3. 🎒 整備中心、離線同步與非同步協作 (Preparation & Collab)
* **智慧分袋行李清單**：內建氣候範本、三層能見度過濾與**分袋重量滾動統計**。
* **行前待辦任務 (Todos)**：支援負責人指派、優先級分類與**每次工作階段到期自動提醒**。
* **非同步旅伴協作看板 (`CollabPanel`)**：支援留言討論、投票提案與狀態追蹤，並可透過 Worker API 同步。
* **離線優先同步、800ms 即時自動推送與多人在線協作**：頂部導覽列提供 **☁️ 雲端同步安心狀態膠囊**（自動偵測 **D1 強一致 / KV**，啟用 Durable Objects 時顯示 **`N 在線`** 與成員軟鎖聚焦狀態）；本地寫入透過 `autoPushSyncService` 800ms 去抖自動推送至列級 `/api/v1/trips/:channel/ops`（含 Local Dirty Guard 與遠端防迴圈保護），他人於編輯端或唯讀即時觀看端秒級同步；另內建離線寫入佇列 (`syncOutbox`)、**手動離線模式**、CORS 安全圖磚快取與 **`Keep-Mine / Keep-Theirs`** 衝突決策視窗。
* **細粒度唯讀分享 (`shareScopes`) 與即時觀看（後端隱私剝離）**：分享連結時可自訂暴露範圍（行程、住宿、票券、費用等），`live-share` 即時唯讀觀看於 Worker 後端強制剝離費用與預算欄位，確保價格隱私不外洩。
* **500MB 大檔直傳 Google Drive + 軟刪除垃圾桶 (`fileTrash`)**：採用 Google Drive Resumable API 斷點續傳與一鍵還原。

### 4. 🎟️ 雙軌票券憑證與個人化體驗 (Tickets & Personalization)
* **16 種通用預訂 + 匯入前審閱步驟 (Review Step)**：純前端解析 Apple Wallet `.pkpass` 與 PDF 憑證，匯入前提供欄位預覽、自然鍵 (`confirmationCode`) 查重與費用連動勾選。
* **多段航班時區與轉機時間**：內建 7,917+ 全球機場離線座標與 IANA 時區庫（懶載入），自動計算實際飛行時長與跨航段轉機（Layover）時間，並支援外站票閉環拆解。
* **三語系與深度個人化**：完整支援 **繁體中文 / English / 日本語**；提供深淺色主題 (`Light / Dark / System`)、7 種強調色、字體大小/排版密度/減少動態效果、可自訂儀表板元件，以及 `?` 快捷鍵說明視窗。

---

## 🏗️ 系統架構概念 (System Architecture · App v4.0 / Worker v4.0)

```mermaid
flowchart TD
    UI["Light Trip Plan v4.0 SPA / PWA (CF Pages / GH Pages)"] --> Context["React Context / Undo-Redo / 800ms Auto-Push / Offline Outbox"]
    UI --> V4Modules["i18n JSON (zh-TW/en/ja) / 全地圖搜尋 / Collections / AI Chat / Vacay / Atlas / Journey"]
    Context --> DB[("IndexedDB v5 - 23 Stores 本地優先 + Dirty Guard")]
    Context --> OfflineAirport[("7,917+ 全球機場離線庫 - Lazy IANA")]

    UI --> MapEngine["MapLibre 3D + MapPlaceSearchBox + OSRM + Transitous + 2-opt TSP + 依時間排序"]
    UI --> Ingestion["PKPass / PDF / GPX / KML / BYOK or Workers AI"]

    Context -.->|"First-Party Cookie JWT / 列級 /ops / 一次性 Ticket WS"| CFWorker["Cloudflare Worker v4.0 (trip-api.domain)"]
    CFWorker --> D1[("Cloudflare D1 TRIPS_DB - 5 Migrations: trip_items 列級 CAS / users / trip_members RBAC")]
    CFWorker --> KV[("Cloudflare KV SHARED_TRIPS - 30 天唯讀快照 / 回退")]
    CFWorker --> R2[("Cloudflare R2 TRIP_MEDIA - 50MB/頻道配額 + 24h HMAC 批次續簽 + ETag 304")]
    CFWorker --> AIGW["AI Gateway (default) → Workers AI (每戶每日額度 + 自動直連回退)"]
    CFWorker --> DO["Durable Objects TripRoomDO - Hibernatable WS / Presence / 軟鎖 / 唯讀即時觀看"]
    CFWorker --> AE["Analytics Engine (light_trip_metrics) + Workers Traces (10% 取樣)"]

    MCPClients["Claude Desktop / Cursor / Windsurf"] -.->|"POST /mcp JSON-RPC 2.0 (12 Tools)"| CFWorker
    ExtClients["cURL / AI Agents / Shortcuts"] -.->|"Bearer / Sub-Keys / Google RS256 / Magic Link"| CFWorker
    EmailIn["Email Workers (trip-in.domain) - 白名單 + DKIM/SPF 轉寄入庫"] --> CFWorker
    CFWorker -.->|"雙 Cron: 每日 08:15 推播 (上限20頻道/次) + 週日 11:00 D1 清理"| Notify["LINE Messaging API + Resend (trip-mail.domain)"]
    CFWorker -.->|"匿名 /share 與 Magic Link 人機驗證"| Turnstile["Cloudflare Turnstile"]
    CFWorker -.->|"Edge Cache (24h/5m) + SSRF 防禦"| ExtAPI["Aviation / AirLabs / Unshorten"]

    Context -.->|"OAuth 2.0 直連"| GDrive[("Google Drive 加密備份 / 500MB 續傳")]
    Context -.->|"匯出"| ExportEngine["A4 PDF 回憶錄手冊 / .ics / GPX 1.1 / CSV"]
```

### 資料儲存核心 (`treklite_db` — IndexedDB v5 / 23 Stores)
全系統採用 `idb` 封裝與跨 Store 原子交易，徹底突破 `localStorage` 5MB 上限：
* **核心行程與日程**：`trips`、`dayPlans`、`placeItems`、`dayNotes`、`savedTours`（GPX 軌跡收藏庫）
* **探索、日誌與旅遊規劃 (v3.0 新增)**：`collections`（跨旅程口袋景點庫）、`journalEntries`（旅途日誌與 R2 媒體 ID）、`vacayLeaves`（特休假單紀錄）、`atlasBucket`（世界足跡 Bucket List）
* **票券與憑證**：`reservations`、`tickets`、`hotels`、`activities`
* **財務與清帳**：`expenses`、`settlementLogs`
* **整備與檔案**：`packingItems`、`todos`、`attachedFiles`、`fileTrash`
* **同步、協作與設定**：`syncOutbox`、`collabItems`、`backups`、`appSettings`

---

## 🛠️ 開發與環境建置 (Quick Start)

### 1. 本地啟動
```bash
# 安裝依賴
npm install

# 啟動本地開發伺服器 (Vite)
npm run dev

# 執行生產打包測試
npm run build
```

### 2. 品質門禁與自動化測試 (CI Gate)
本專案透過 `.github/workflows/deploy.yml` 執行嚴格發布門禁（通過後才會部署 GitHub Pages 與 Cloudflare Worker）：
```bash
# 靜態代碼檢查 (強制 0 錯誤、0 警告)
npm run lint

# 單元與整合測試 (33 個測試套件)
npm test

# Worker 腳本語法檢查
node --check cloudflare-worker/worker.js && node --check cloudflare-worker/lib/mimeParser.js && node --check cloudflare-worker/lib/mcpHandler.js
```

---

## 🔐 隱私、資安與 Cloudflare Worker API v4.0

1. **零追蹤、零中心儲存**：未啟用雲端同步時，旅客之航班、護照、住宿與花費 100% 留存於個人裝置 IndexedDB，BYOK AI 金鑰僅存本機不經中繼。
2. **Cloudflare Worker 全棧多租戶即時協作閘道 (v4.0)**：
   * **多租戶認證、邀請碼與 `trip_members` RBAC**：支援 **Google OAuth（Web Crypto RS256 JWKS Edge 快取驗證）** 與 **Resend Email Magic Link（Turnstile + 15 分鐘 2 封限流 + 原子單次核銷）**，核發 First-Party `HttpOnly; Secure; SameSite=Lax` Session Cookie (`ltp_session`) 與 HS256 JWT，完整相容既有 Master Token 與 Sub-Keys；透過 `invite_codes` 控管註冊、`trip_members`（`owner` / `editor` / `viewer`）控管行程權限，並以 `/api/v1/user/global` 嚴格隔離個人全域資料。
   * **D1 項目列正規化 (`trip_items`) 與 20 人零衝突併發**：`GET / PATCH /api/v1/trips/:channel/ops` 採單列樂觀鎖 CAS 與 `db.batch()` 原子懶遷移，突破既有單格 JSON `900 KB` 上限並支援 20 人同時編輯不同景點零 `409` 互蓋；同時保留 `/api/v1/ingest` 完整向下相容與 `_global` 系統隔離頻道。
   * **Durable Objects 即時協作與唯讀直播觀看 (`TripRoomDO`)**：支援 Hibernatable WebSockets、`ping`/`pong` 零喚醒心跳、成員在線 Presence 與欄位軟鎖 (`focus`)；`/api/v1/trips/:channel/live-share` 與 `/live-ops` 讓未登入旅伴秒級同步觀看行程並於後端自動剝離費用與預算欄位。
   * **AI Gateway、Analytics Engine 與 Traces 可觀測性**：Workers AI 經 Cloudflare AI Gateway (`default`) 路由（異常自動直連回退）並具每戶每日額度保護 (`ai_user_daily_usage`)；R2 實施每頻道 `50 MB` 配額保護 (`413`) 與單次 SQL `IN (...)` 批次續簽；整合 Workers Analytics Engine (`light_trip_metrics`) 與 `10%` 取樣 Traces。
   * **輕量 Streamable HTTP MCP Server (`POST /mcp`)**：零外部依賴 JSON-RPC 2.0 實作，內建 12 組旅遊工具供 Claude Desktop / Cursor / Windsurf 直接讀寫 D1 行程、景點與開銷，完整套用 `429` 速率限制與 Master / Sub-Key 細粒度權限控管。
   * **Email Workers 防偽收信與 Cron 批次保護**：子網域 `trip-in.<domain>` 強制寄件者白名單 + DKIM/SPF 驗證後自動入庫並透過 Resend 回信；每日 08:15 TW (`15 0 * * *`) 推播 LINE 與 Resend 摘要（單次上限 20 頻道防逾時），每週日 11:00 TW (`0 3 * * SUN`) 自動批次清理過期 D1 紀錄與 `auth_sessions`。
3. **崩潰自癒與診斷包**：Error Boundary 提供一鍵下載除錯診斷包（含 IndexedDB 健康狀態與錯誤堆疊）與強制清除重設機制。

---

## 📖 商業文件中心：使用者手冊、Release 說明、部署與 API 規格
* 👉 **[使用者手冊 (docs/user-guide.md)](./docs/user-guide.md)** — 最終使用者與團隊管理員操作手冊（快速上手、RBAC 權限、即時協作、AI 助手、離線備份與 FAQ）
* 👉 **[版本發布說明 / Release Notes (docs/release-notes.md)](./docs/release-notes.md)** — SemVer 發布政策、`v4.0.0` GA 商業價值、相容性矩陣、升級檢查清單與回滾 Runbook
* 👉 **[完整生產環境部署指南 (docs/deployment.md)](./docs/deployment.md)**
* 👉 **[外部寫入、即時協作、多租戶與 MCP API v4.0 使用指南 (docs/api-guide.md)](./docs/api-guide.md)**
* 👉 **[Cloudflare Worker v4.0 全棧部署與驗證手冊 (docs/cloudflare-deploy.md)](./docs/cloudflare-deploy.md)**
* 👉 **[完整開發演進紀錄 (docs/history.md)](./docs/history.md)**

---

## 授權條款
本專案採用 [MIT License](https://opensource.org/licenses/MIT) 授權。
