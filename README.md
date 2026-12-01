# 🧭 Light Trip Plan (智能離線旅遊規劃系統)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![Node.js Version](https://img.shields.io/badge/Node.js-22%2B-brightgreen)](https://nodejs.org/)
[![React 18](https://img.shields.io/badge/React-18.2-blue)](https://react.dev/)
[![Vite](https://img.shields.io/badge/Vite-7.3-purple)](https://vitejs.dev/)
[![Tests](https://img.shields.io/badge/Tests-30%20Test%20Suites-emerald)](https://vitest.dev/)
[![PWA Ready](https://img.shields.io/badge/PWA-Ready-orange)](https://web.dev/progressive-web-apps/)
[![IndexedDB](https://img.shields.io/badge/Storage-IndexedDB%20v5%20(23%20Stores)-indigo)](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API)
[![Worker API](https://img.shields.io/badge/Worker%20API-v2.5%20Full--Stack%20%2B%20MCP-cyan)](./docs/api-guide.md)

> **Light Trip Plan (v3.0)** 是一套專為進階旅人、戶外健行/公路旅行玩家、商務出差與外站機票愛好者打造的 **100% Client-Side 離線優先 (Offline-First)** 智慧旅遊規劃、向量地圖路線求解與多幣別清帳平台。
> 全系統無中心資料庫依賴，隱私 100% 本地留存，支援 **繁體中文 / English / 日本語** 三語介面，內建 **口袋景點庫 (Collections)**、**周邊景點探索 (Explore Nearby)**、**AI 旅遊規劃助手 (Apply/Discard 變更卡)**、**特休連假規劃器 (Vacay)**、**世界足跡統計 (Atlas)** 與 **旅途日誌 (Journey)**，並提供選配之 **Cloudflare Worker 全棧架構 v2.5**（D1 強一致同步與 `_global` 全域隔離頻道、R2 HMAC 批次簽名媒體、Workers AI 免 Key 辨識與聊天、**Streamable HTTP MCP Server 12 工具**、Email Workers 轉寄入庫、Cron 每日 LINE/Resend 推播、Durable Objects 即時廣播室與 Turnstile 公開分享防護）。

🔗 **[線上體驗 Demo](https://imhahac.github.io/light-trip-plan/)**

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
* **MapLibre GL JS + OpenFreeMap 3D 向量圖資**：免商業 Token、支援 **3D DEM 地形起伏**、地標聚類、實拍照片標記（Photo Markers），以及點擊地圖 POI 一鍵加入指定日程。
* **原生拖曳排序、時間防呆與貼心管家**：支援同日/跨日拖曳排序 + IndexedDB 持久化 Undo / Redo；全站日期統一顯示**三語系星期與週末色標**（六藍／日紅）及出發倒數；當日自動提示**今晚住宿與換宿日提醒**、**景點時間緊湊／倒掛預警**，並內建一鍵複製地址／確認號與 **「🚕 給計程車司機看」全螢幕大字地址卡**。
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
* **離線優先同步、頂部雲端狀態膠囊與即時廣播**：頂部導覽列提供 **☁️ 雲端同步安心狀態膠囊**（自動偵測 **D1 強一致 / KV** 並支援一鍵拉取／推送，啟用 Durable Objects 時同步顯示 **`N 在線`** 並背景即時拉取更新）；內建離線寫入佇列 (`syncOutbox`)、**手動離線模式**、CORS 安全圖磚快取，以及同步衝突時之 **`Keep-Mine / Keep-Theirs`** 視覺化決策視窗。
* **細粒度唯讀分享 (`shareScopes`)**：分享連結時可自訂暴露範圍（行程、住宿、票券、費用等），唯讀檢視者畫面會自動隱藏未授權分頁。
* **500MB 大檔直傳 Google Drive + 軟刪除垃圾桶 (`fileTrash`)**：採用 Google Drive Resumable API 斷點續傳與一鍵還原。

### 4. 🎟️ 雙軌票券憑證與個人化體驗 (Tickets & Personalization)
* **16 種通用預訂 + 匯入前審閱步驟 (Review Step)**：純前端解析 Apple Wallet `.pkpass` 與 PDF 憑證，匯入前提供欄位預覽、自然鍵 (`confirmationCode`) 查重與費用連動勾選。
* **多段航班時區與轉機時間**：內建 7,917+ 全球機場離線座標與 IANA 時區庫（懶載入），自動計算實際飛行時長與跨航段轉機（Layover）時間，並支援外站票閉環拆解。
* **三語系與深度個人化**：完整支援 **繁體中文 / English / 日本語**；提供深淺色主題 (`Light / Dark / System`)、7 種強調色、字體大小/排版密度/減少動態效果、可自訂儀表板元件，以及 `?` 快捷鍵說明視窗。

---

## 🏗️ 系統架構概念 (System Architecture · App v3.0 / Worker v2.5)

```mermaid
flowchart TD
    UI["Light Trip Plan v3.0 SPA / PWA (CF Pages / GH Pages)"] --> Context["React Context / Undo-Redo / Offline Outbox"]
    UI --> V3Modules["v3.0 Modules: Collections / Explore / AI Chat / Vacay / Atlas / Journey / Mobile Bar"]
    Context --> DB[("IndexedDB v5 - 23 Stores 本地優先")]
    Context --> OfflineAirport[("7,917+ 全球機場離線庫 - Lazy IANA")]

    UI --> MapEngine["MapLibre 3D + OSRM + Transitous + 跨鎖定時段 2-opt TSP"]
    UI --> Ingestion["PKPass / PDF / GPX / KML / BYOK or Workers AI"]

    Context -.->|"REST + _global + 批次續簽 + 一次性 Ticket WS"| CFWorker["Cloudflare Worker v2.5 (trip-api.domain)"]
    CFWorker --> D1[("Cloudflare D1 TRIPS_DB - 強一致同步 / _global 隔離 / 冪等 / 額度")]
    CFWorker --> KV[("Cloudflare KV SHARED_TRIPS - 30 天唯讀快照 / 回退")]
    CFWorker --> R2[("Cloudflare R2 TRIP_MEDIA - 24h HMAC 單次批次續簽 + ETag 304")]
    CFWorker --> WAI["Workers AI - 收據 / 訂房解析 / AI 規劃助手 (50次/日)"]
    CFWorker --> DO["Durable Objects TripRoomDO - Hibernatable WS 即時廣播"]

    MCPClients["Claude Desktop / Cursor / Windsurf"] -.->|"POST /mcp JSON-RPC 2.0 (12 Tools)"| CFWorker
    ExtClients["cURL / AI Agents / Shortcuts"] -.->|"Bearer / Sub-Keys / OpenAPI 3.1"| CFWorker
    EmailIn["Email Workers (trip-in.domain) - 白名單 + DKIM/SPF 轉寄入庫"] --> CFWorker
    CFWorker -.->|"雙 Cron: 每日 08:15 推播 + 週日 11:00 D1 清理"| Notify["LINE Messaging API + Resend (trip-mail.domain)"]
    CFWorker -.->|"匿名 /share 人機驗證"| Turnstile["Cloudflare Turnstile"]
    CFWorker -.->|"Edge Cache (24h/5m) + SSRF 防禦 / 900KB UTF-8 上限"| ExtAPI["Aviation / AirLabs / Unshorten"]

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

# 單元與整合測試 (30 個測試套件)
npm test

# Worker 腳本語法檢查
node --check cloudflare-worker/worker.js && node --check cloudflare-worker/lib/mimeParser.js && node --check cloudflare-worker/lib/mcpHandler.js
```

---

## 🔐 隱私、資安與 Cloudflare Worker API v2.5

1. **零追蹤、零中心儲存**：旅客之航班、護照、住宿與花費 100% 留存於個人裝置 IndexedDB，BYOK AI 金鑰僅存本機不經中繼。
2. **Cloudflare Worker 全棧安全閘道 (v2.5)**：
   * **Hybrid D1 + KV 多頻道同步與 `_global` 隔離**：優先走 Cloudflare D1 強一致 ACID 交易（未綁定自動回退 KV Append-Only Inbox）；支援 `POST` / `PUT` / `PATCH` / `DELETE`、`?dryRun=true`、`X-Idempotency-Key` 冪等防重、樂觀鎖 (`If-Match` / `baseRevision`)，以及跨旅程 `_global` 全域隔離頻道（不污染 `/channels` 與每日 Cron 推播）。
   * **輕量 Streamable HTTP MCP Server (`POST /mcp`)**：零外部依賴 JSON-RPC 2.0 實作，內建 12 組旅遊工具供 Claude Desktop / Cursor / Windsurf 直接讀寫 D1 行程、景點與開銷，完整套用 `429` 速率限制與 Master / Sub-Key 細粒度權限控管。
   * **R2 HMAC 媒體批次續簽與 Workers AI 規劃助手**：`/api/v1/media` 與 `/api/v1/media/sign-batch` 採單次 SQL `IN (...)` ＋ HMAC `CryptoKey` 複用核發 24 小時簽名 URL（嚴格隔離跨頻道存取，讀取支援 `ETag` / `304 Not Modified`）；`/api/v1/ai/parse-receipt`、`/api/v1/ai/parse-booking` 與 `/api/v1/ai/chat` 內建 D1 每日 50 次免費保護額度。
   * **Email Workers 防偽收信與雙 Cron 排程**：子網域 `trip-in.<domain>` 強制寄件者白名單 + DKIM/SPF 驗證後自動入庫並透過 Resend 回信；每日 08:15 TW (`15 0 * * *`) 推播 LINE 與 Resend 摘要，每週日 11:00 TW (`0 3 * * SUN`) 自動批次清理過期 D1 紀錄。
   * **Durable Objects 即時廣播室與 Turnstile 防護**：`TripRoomDO` 採 60 秒一次性 Ticket 認證 + Hibernatable WebSockets 零待機耗時廣播；匿名 `POST /share` 可啟用 Turnstile 防濫用。
   * **分權子金鑰、Edge Cache 與邊緣加固**：支援 `/api/v1/keys` 限權 Sub-Key、`/api/v1/export?format=csv|ics|gpx`、完整 `/api/v1/openapi.json` (v2.5.0)、**900KB UTF-8 位元組上限**、`?api=unshorten` (24h) / 航班代理 (5m) 免費 Edge Cache、`ALLOWED_ORIGINS` 白名單、`429` 速率限制與 SSRF 內網阻斷。
3. **崩潰自癒與診斷包**：Error Boundary 提供一鍵下載除錯診斷包（含 IndexedDB 健康狀態與錯誤堆疊）與強制清除重設機制。

---

## 📖 部署與 API 使用文件
詳細之 Cloudflare Worker v2.5、Cloudflare Pages / GitHub Pages 雙軌主站、Google OAuth 憑證、Cron LINE & Resend 推播、MCP Server 與外部 API 規格，請參閱：
* 👉 **[完整生產環境部署指南 (docs/deployment.md)](./docs/deployment.md)**
* 👉 **[外部寫入、MCP 與雲端自動同步 API v2.5 使用指南 (docs/api-guide.md)](./docs/api-guide.md)**
* 👉 **[Cloudflare Worker 全棧部署與驗證手冊 (docs/cloudflare-deploy.md)](./docs/cloudflare-deploy.md)**
* 👉 **[版本升級紀錄 (docs/history.md)](./docs/history.md)**

---

## 授權條款
本專案採用 [MIT License](https://opensource.org/licenses/MIT) 授權。
