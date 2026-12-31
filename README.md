# 🧭 Light Trip Plan (智能離線旅遊規劃系統)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![Node.js Version](https://img.shields.io/badge/Node.js-22%2B-brightgreen)](https://nodejs.org/)
[![React 18](https://img.shields.io/badge/React-18.2-blue)](https://react.dev/)
[![Vite](https://img.shields.io/badge/Vite-7.3-purple)](https://vitejs.dev/)
[![Tests](https://img.shields.io/badge/Tests-105%20Suites%20%C2%B7%20452%20Tests-emerald)](https://vitest.dev/)
[![PWA Ready](https://img.shields.io/badge/PWA-Ready-orange)](https://web.dev/progressive-web-apps/)
[![IndexedDB](https://img.shields.io/badge/Storage-IndexedDB%20v5%20(23%20Stores)-indigo)](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API)
[![Version](https://img.shields.io/badge/Version-v0.5.1%20(Beta)-blue)](./docs/release-notes.md)
[![Worker API](https://img.shields.io/badge/Cloudflare%20Worker-11%20Bindings%20%2B%2021%20MCP%20Tools-cyan)](./docs/api-guide.md)

> **Light Trip Plan (`v0.5.1` Beta)** 是一套 **離線優先（Offline-First）** 的智慧旅遊規劃、3D 向量地圖路線與多幣別分帳平台。
> 預設 100% 本地隱私儲存，支援 **繁體中文 / English / 日本語** 三語介面、旅程與雲端頻道 1:1 自動綁定、AI 旅遊規劃助手、PDF 機票自動辨識與 A4 旅遊手冊匯出；並可選配 **Cloudflare Worker 全棧後端**，啟用多人即時協作、唯讀直播分享與外部 AI MCP 串接。

🔗 **[線上體驗 Demo](https://trip.imcloud.dev/)** ｜ 📖 **[使用者手冊 (User Guide)](./docs/user-guide.md)** ｜ 🚀 **[Release Notes (v0.5.1)](./docs/release-notes.md)**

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
* **零前端 Google Key 全免費用地圖棧 ＋ Pay-as-you-go 按需 Google 強化**：每日地圖（`MapLibreView`）與航線地圖（`TripMap`）全面採用免 Key **MapLibre GL**（內嵌 Esri / OSM 圖資樣式，零外部樣式阻塞，並內建**座標覆蓋狀態條與缺座標站點清單、Zoom 感知螢幕像素重疊堆疊 `groupPlacesByScreenProximity` 與跨區快跳膠囊 `clusterGeographicZones`、選中置頂自動 `flyTo` 放大與聚合泡泡點擊自動展開**）、**智慧起訖點導航 (`getPlaceDirectionsUrl` / `getPlaceNavigationContext`，支援 `→`/`->`/`>` 等路線卡自動拆解與「從上一站出發」)**、**多階段自動定位 (`buildGeocodeQueryQueue`，繁中→日文新字體、單字 `站→駅` 轉換與候選清單重設保護)**、**Photon + Nominatim** 融合搜尋、**OSRM** 路線與 **Transitous** 大眾運輸，前端（GitHub Pages 與 `trip.imcloud.dev`）完全無須 `VITE_GOOGLE_MAPS_API_KEY`；並提供 Cloudflare Worker 加密代理（`GOOGLE_MAPS_SERVER_KEY`）於使用者明確點擊時按需觸發 **Google Places Pro 精準搜尋**、**Enterprise 單點營業時間／獨立 `googleRating` 富化**（不覆寫自評 `place.rating`）與 **Google Routes 日本大眾運輸轉乘估算（含色票／站名／車資）**，搭配 Edge Cache ＋ D1 月／日 Fail-Closed 雙層配額護欄。
* **行程／頻道擁有者命名空間（`<ownerSlug>-<tripSlug>`）**：已登入帳號新建或首次綁定雲端頻道自動帶入 Email `@` 前綴（例：`imhahac-osaka-2027`），既有歷史頻道（如 `tokyo-2026`）100% 原名保留；`TripSwitcher` 與 `TrekHeader` 即時顯示「我的」／「共享 · {{owner}} · 編輯／檢視」徽章；Master Token 攜帶有效 `ltp_session` Cookie 建立新頻道自動寫入 `trips.owner_id` 與 `trip_members(owner)`。
* **原生拖曳排序、時間順序防呆與貼心管家**：支援同日/跨日拖曳排序 + IndexedDB 持久化 Undo / Redo；全站日期統一顯示**三語系星期與週末色標**（六藍／日紅）及出發倒數；當日自動提示**今晚住宿與換宿日提醒**、**景點時間緊湊／倒掛預警**（點擊警示膠囊或工具列「依時間排序」一鍵排順；跨日移動、編輯時間、JSON 合併匯入與 AI 加入皆自動依 `HH:mm` 插入正確順位），並內建一鍵複製地址／確認號與 **「🚕 給計程車司機看」全螢幕大字地址卡**。
* **Per-Leg OSRM 逐段實際路徑 & 跨鎖定時段 2-opt TSP 最佳化**：逐段支援 **開車 / 大眾運輸 / 步行 / 單車** 4 選 1 直選氣泡與實際道路距離/耗時計算（逾時自動降級 Haversine），並可一鍵以 **2-opt TSP（保留已鎖定時間景點不動）** 最佳化當日動線。
* **口袋景點庫 (Collections) & 周邊景點探索 (Explore Nearby)**：地圖支援 7 大類周邊 POI 探索（景點、咖啡、餐飲、觀景、超市、飯店、購物），一鍵「📌 存入口袋景點庫」跨旅程收藏、搜尋篩選並排入任意日程（支援 Worker `_global` 頻道跨裝置同步）。
* **AI 旅遊規劃助手 (6 輪記憶 ＋ 事實防幻覺 ＋ Apply/Discard 變更卡片)**：預設升級 **Cloudflare Workers AI (`@cf/google/gemma-4-26b-a4b-it`)** 與 **BYOK (Gemini / OpenAI)**；支援最近 6 輪對話記憶（嚴格防 Prompt Injection、切換行程自動清空與防串台）、4 階段即時進度、D1/Transitous/OSM 實地防幻覺查核，所有修改皆由使用者逐筆確認「✅ 套用」（附 15 分鐘一鍵撤銷 Undo）。
* **本地 0 成本行程健檢引擎 (`TripHealthCheckModal`) & 雨天 Plan B 批次切換**：一鍵本地即時掃描漏訂住宿夜、跨區 >15 km 折返、時間倒流／轉場偏緊、單日與複合公休日（如「週一、二公休」「月・火定休」）與逾期待辦（自動排除不同成員分組），提供一鍵修正跳轉與按需「詢問 AI 修正建議」；降雨機率 ≥ 60% 時自動提示雨天 Plan B 預覽勾選與一鍵批次切換（支援 `Ctrl+Z` 復原）。
* **統一旅程成員中心 (`TripMembersModal`)、多人分組視角與輕量離線旅遊包 (`OfflinePackCard`)**：於旅程橫幅獨立「👥 成員」入口統一管理同行旅伴（含無帳號家人標籤）與雲端 RBAC（`owner`/`editor`/`viewer` ＋ 一鍵邀請連結），支援改名全旅程級聯更新（景點／預訂／帳務／結算日誌／整備負責人）、軟移除保留歷史帳務、財務／景點新增自動回寫，以及公開分享／直播強制剝離 `memberProfiles` 防 Email 外洩；另提供全站成員視角篩選、個人版 PDF 手冊與 `.ics` 匯出，以及 5–30 MB 離線旅遊包。
* **Transitous 多段大眾運輸轉乘 & 7 大導航跳轉**：自動查詢每段連續點對點之大眾運輸轉乘路線，並支援 Google Maps、Apple Maps、Naver Maps、KakaoMap、高德、OsmAnd、Maps.me 一鍵外部導航。
* **GPX 專業戶外工具與 Saved Tours 收藏庫**：純前端解析 GPX 1.1 / KML / KMZ 與 Google / Naver Maps 短網址；支援 **GPX 坡度著色**、海拔剖面圖、多軌跡比對、**沿途 500m 走廊 POI 搜尋**，以及持久化 GPX 軌跡收藏庫 (`savedTours`)。
* **TREK 空間介面與單一頂部全域導覽列**：頂部採清爽亮色 5 膠囊全域導覽（`My Trips`｜`Vacay`｜`Atlas`｜`Collections`｜`Journey`），進入 `My Trips` 後將旅程切換器 (`TripSwitcher`) 與 4 大工作台合併於單一情境列，大幅釋放地圖與排程視野；頁腳內建 **`BuildFooter` ＋ `version.json`** 即時比對遠端靜態編譯版本並支援一鍵清除 PWA 快取更新。
* **旅途日誌 (Journey)、特休連假規劃 (Vacay) & 世界足跡統計 (Atlas)**：**📔 Journey** 採大片封面 Hero Banner + `ALL JOURNEYS` 卡片牆與撰寫工作台（R2 `r2Id` 自動 24h 批次續簽與離線 Base64 備援，可勾選印入 A4 回憶錄 PDF）；**🗓️ Vacay** 提供 12 個月週一起始互動日曆與底部浮動筆刷列（內建 2025–2027 台灣國定假日 + Nager.Date 多國連假與「請 X 休 Y」橋接建議）；**🗺️ Atlas** 採全螢幕 Esri 淺灰世界地圖＋頂部搜尋膠囊＋底部毛玻璃統計 HUD（飛行公里數、繞地球圈數、去過機場／國家與 Bucket List）。
* **旅程全景時間軸 (`TripTimeline`) 全面升級**：採「頂部摘要條＋下方滿寬時間軸」可折疊卡片與完整深色模式，內建 **UTC 連續日曆骨架**（自動標示續住飯店、空白自由日單行顯示、長天期外站票安全折疊間隔條）、**登機證風格航段卡**（跨時區真實飛行時長、紅眼跨夜 `+1` 自動推算、轉機等候膠囊、Inline `⋯` 管理列）、依絕對日期精準整合每日景點摘要與「每日行程 Day X →」一鍵跳轉，並完整雙向連動右側 3D 地圖（手機版定位自動切換地圖視圖）。
* **手機版 UI/UX v2 與行動專屬體驗**：`< md` 行動裝置提供 5 格底部導覽列（`MobileBottomNav`，支援 Dark Mode 與 iOS `viewport-fit=cover` 安全區）、月曆視圖行動端圓點網格＋智慧當日行程卡＋手勢左右滑換月、`AccessibleModal` 行動端 Bottom Sheet 與防捲動鎖、AI 浮球捲動避讓，並以 Playwright 覆蓋 **iPhone (`390×844`) 與 Google Pixel (`412×915`)** 雙裝置 E2E 回歸驗證。
* **商業級 UI/UX 工藝、`⌘K` 指令面板與無障礙（WCAG 2.1 AA）**：採用 `Plus Jakarta Sans` + `Noto Sans TC` 字體與 `tabular-nums` 數值對齊，全面清除 Dark Mode 粉彩眩光與亮白 hover；桌面 Hero 標題滿寬＋`⋯` 收合選單、地圖覆蓋列精簡為單排＋`圖層` Popover、時間軸具垂直連接線與滿寬標題卡片、財務中心周遊券預設收合讓 3 張 KPI 置頂首屏；內建 **`⌘K` 快速跳轉指令面板 (`CommandPaletteModal`)**、**`⌘J` AI 助手快問晶片**、4 套漸層精選範本（含首爾 4 日）、SEO/OpenGraph/預繪深色主題防 FOUC 啟動骨架與含隱私權條款／快捷鍵的商業信任頁腳。
* **隨身模式進階工具（雙時區／延誤順延／離線 SOS 卡／零門檻範本）**：隨身模式內建**台灣／目的地雙時區時鐘**、行程延誤一鍵 **+30m / +1h / +2h 骨牌順延**（自動警示鎖定與打烊衝突）、100% 本機隔離不入雲之**離線緊急聯絡卡 (`OfflineEmergencyCardModal`)** 與一鍵 `tel:` 報警急救撥號，以及空白頁 4 套熱門路線一鍵範本開局。
* **Open-Meteo 16 天氣象與歷史回溯** + **維基百科圖文富化** + **可自訂章節（含旅途日誌回憶錄）之出版級 A4 PDF 手冊 / Markdown 匯出**。

### 2. 💰 多幣別財務與智慧清帳 (Finance Workspace)
* **Frankfurter API 匯率凍結、自訂匯率與支付方式追蹤**：記帳當下即時鎖定國際匯率（Frozen Rate，含 4 秒逾時保護與持久化快取），支援手動覆寫自訂匯率、標記支付方式（`現金 / 刷卡 / 交通卡 IC`）與預訂費用自動連動。
* **多付款人分帳 & 最大餘數法 (Largest Remainder Method)**：支援多人同時墊付、自訂分攤對象，精準計算至最小貨幣單位不留尾差。
* **個人花費統計 & Settle-up 結算日誌**：即時檢視各成員「已墊付 / 應負擔 / 淨差額」，並提供最小轉帳次數撮合演算法與歷史結算紀錄 (`settlementLogs`)。
* **AI 收據掃描（Gemma 4 多模態免 Key / BYOK）**：優先透過 **☁️ Cloudflare Workers AI (`@cf/google/gemma-4-26b-a4b-it`)** 多模態 Data URI（Magic Bytes 自動判別 MIME、失敗自動降級 Llama 3.2 Vision）或自備金鑰拍照辨識收據金額、幣別、類別與品項／免稅備註，並連動旅程成員自動預填分帳對象與成員明細快篩。
* **預算水位條與行內編輯**：旅程橫幅與財務頁卡片皆內建預算使用率進度條（綠／琥珀／紅警示）與**行內一鍵設定／修改總預算**。
* **UTF-8 BOM CSV 匯出**：相容繁體中文 Excel 一鍵匯出開銷明細。

### 3. 🎒 整備中心、離線同步與非同步協作 (Preparation & Collab)
* **智慧分袋行李清單**：內建氣候範本、三層能見度過濾與**分袋重量滾動統計**。
* **行前待辦任務 (Todos) 與 Google Calendar / Tasks 雙向同步**：支援負責人指派、優先級分類與到期提醒，並整合 **Google Calendar**（分頁抓取、404/410 自動重建、指紋略過不重複建立）與 **Google Tasks**（每趟獨立任務清單、完成狀態三向合併、RFC 3339 到期日與 403 權限自動補授），於頂部面板提供完整同步歷史紀錄。
* **非同步旅伴協作看板 (`CollabPanel`) 與動態時間軸**：支援留言討論、投票提案、狀態追蹤與即時協作活動流 (`activityFeedService`)，並可透過 Worker API 同步。
* **離線優先同步、800ms 即時自動推送與多人在線協作**：頂部導覽列提供 **☁️ 雲端同步安心狀態膠囊**（自動偵測 **D1 強一致 / KV**，啟用 Durable Objects 時顯示 **`N 在線`** 與成員軟鎖聚焦狀態）；本地寫入透過 `autoPushSyncService` 800ms 去抖自動推送至列級 `/api/v1/trips/:channel/ops`（含 Local Dirty Guard 與遠端防迴圈保護），他人於編輯端或唯讀即時觀看端秒級同步；另內建離線寫入佇列 (`syncOutbox`)、**手動離線模式**、CORS 安全圖磚快取與 **`Keep-Mine / Keep-Theirs`** 衝突決策視窗。
* **細粒度三模式分享 (`ShareButton`) 與三層成員撤銷即時淨化**：明確區分「團隊協作邀請連結 (`?invite=&ch=`)」「唯讀即時觀看 (`?live=`)」「30 天靜態快照 (`?view=`)」三種模式（完整三語系與 Safari 複製支援）；後端強制剝離費用與預算欄位；移除成員時透過 `TripRoomDO` WebSocket (`4003`) ＋ `authRole` 對帳 ＋ 403 即時淨化本機 IndexedDB 快取（絕不誤刪純本地草稿與擁有者行程）。
* **整備中心附件 R2 跨裝置同步 ＋ 500MB Google Drive 續傳**：JPEG / PNG / WebP / PDF / GPX（≤ 10 MB）自動同步至 Cloudflare R2（支援 24h `signedUrl` 與團隊 Cookie 認證）；大檔採用 Google Drive Resumable API 斷點續傳與軟刪除垃圾桶 (`fileTrash`)。

### 4. 🎟️ 雙軌票券憑證與個人化體驗 (Tickets & Personalization)
* **16 種通用預訂 + 匯入前審閱步驟 (Review Step)**：純前端解析 Apple Wallet `.pkpass` 與 PDF 憑證，匯入前提供欄位預覽、自然鍵 (`confirmationCode`) 查重與費用連動勾選。
* **多段航班時區與轉機時間**：內建 7,917+ 全球機場離線座標與 IANA 時區庫（懶載入），自動計算實際飛行時長與跨航段轉機（Layover）時間，並支援外站票閉環拆解。
* **三語系與深度個人化**：完整支援 **繁體中文 / English / 日本語**；提供深淺色主題 (`Light / Dark / System`)、7 種強調色、字體大小/排版密度/減少動態效果、可自訂儀表板元件，以及 `?` 快捷鍵說明視窗。

---

## 🏗️ 系統架構概念 (System Architecture · v0.5.1 Beta)

```mermaid
flowchart TD
    UI["Light Trip Plan SPA / PWA (lazyWithRetry · ui-vendor · 2.34 MB SW Precache / 70 entries · 嚴格 CSP ＋ 語系按需載入)"] --> Context["React Context / Undo-Redo / 800ms Auto-Push / Outbox 並發鎖 / BroadcastChannel 多分頁同步"]
    UI --> V4Modules["i18n JSON (zh-TW/en/ja) / @shared (sharedPure + sharedFinance) / 行程健檢 / 雨天 Plan B / 旅遊指指通 / WCAG 2.1 AA / GDPR 匯出"]
    Context --> DB[("IndexedDB v5 - 23 Stores 本地優先 + Dirty Guard + tripId 對齊")]
    Context --> OfflineAirport[("7,917+ 全球機場離線庫 - Lazy IANA")]

    UI --> MapEngine["免 Key MapLibre (內嵌 Esri/OSM) + TripMap 航線地圖 + MapPlaceSearchBox + OSRM + Transitous + 2-opt TSP"]
    UI --> Ingestion["PKPass / PDF / GPX / KML / KMZ (Zip-Bomb 防護) / BYOK or Workers AI"]

    Context -.->|"30m Access JWT + 輪替 Refresh Token / CSRF Origin / 列級 /ops / 一次性 Ticket WS / Google Maps 代理"| CFWorker["Cloudflare Worker v0.5.1 (ESM 模組化 · trip-api.domain)"]
    CFWorker --> D1[("Cloudflare D1 TRIPS_DB - 唯一主庫 SSOT: trips + trip_items / users / refresh_tokens / trip_members / maps_quota_usage")]
    CFWorker --> KV[("Cloudflare KV SHARED_TRIPS - 30 天唯讀快照 / 唯讀歷史遷移")]
    CFWorker --> R2[("Cloudflare R2 TRIP_MEDIA - 50MB/頻道配額 + 24h HMAC 批次續簽 + 週清孤兒檔")]
    CFWorker --> AIGW["AI Gateway (default) → Workers AI (每戶每日額度 + 自動直連回退)"]
    CFWorker --> DO["Durable Objects TripRoomDO - Hibernatable WS / op_applied 即時廣播 / Presence / 軟鎖 / 唯讀直播"]
    CFWorker --> AE["Analytics Engine (light_trip_metrics) + Workers Traces (10% 取樣)"]
    CFWorker -.->|"Edge Cache + D1 月/日 Fail-Closed 配額 (PAYG 防爆)"| GMaps["Google Places (New) Pro/Enterprise + Routes Transit"]

    MCPClients["Claude Desktop / Cursor / Windsurf"] -.->|"POST /mcp JSON-RPC 2.0 (2025-06-18 · 31 Tools + Resources + Prompts)"| CFWorker
    ExtClients["cURL / AI Agents / Shortcuts"] -.->|"Bearer / Sub-Keys / Google RS256 (Fail-Closed) / Magic Link (白名單導向)"| CFWorker
    EmailIn["Email Workers (trip-in.domain) - 白名單 + DKIM/SPF 轉寄入庫"] --> CFWorker
    CFWorker -.->|"雙 Cron 多工 (2 額度): 每日 08:15 推播 + 每小時登機前 24h/3h 提醒（週日 11:00 共用清理）"| Notify["LINE Messaging API + Resend (trip-mail.domain)"]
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

* **模組化架構與 Bundle 瘦身（v0.5.1）**：前後端共用純函式集中於 `cloudflare-worker/lib/sharedFinance.js`＋`sharedPure.js`（前端透過 `@shared` 引用）；後端 MCP 拆分為 `mcpHandler.js`、`mcpSchemas.js` 與 `mcpAnalytics.js`；前端匯入器抽離 `entityNormalizers.js`，巨型元件拆出 `useEditPlaceModalState.js`、`TaxFreeTrackerCard.jsx`、`ExpenseListItem.jsx`、`SettleUpModal.jsx`、`SystemStatusModal.jsx`、`EditTripModal.jsx`；搭配 `ui-vendor` 分包與延遲載入 5 個重型彈窗，主入口 `index-*.js` 壓至 **`457.70 kB`**、`SplitPlannerView-*.js` 壓至 **`226.05 kB`**（PWA Precache **`70 entries` / `2,391.99 KiB`**）。

### 2. 品質門禁與自動化測試 (CI Gate)
本專案透過 `.github/workflows/pr-ci.yml`（PR 阻斷式門禁，含 Playwright 桌面＋iPhone `390×844`＋Google Pixel `412×915` 手機 E2E，全面升級 `actions/checkout@v7` / `setup-node@v6` / Node 24 與 `sudo env "PATH=$PATH"`）與 `.github/workflows/deploy.yml`（`cancel-in-progress: false`，執行 `npm run test:coverage`、`deploy-cf-pages` `cache: 'npm'`，通過後部署 Pages 與 Worker 並執行 `/api/v1/health` 冒煙檢查）執行嚴格發布門禁，並透過 `.github/workflows/d1-weekly-backup.yml` 每週自動將 D1 匯出驗證歸檔至 R2：
```bash
# 靜態代碼檢查 (含前端 ESLint ＋ 強化版 Worker ESM lint:worker，強制 0 錯誤、0 警告)
npm run lint

# D1 Migration 命名與排序治理檢查
npm run check:migrations

# 單元與整合測試 + 覆蓋率 (105 個測試套件 · 452 項測試 · Lines 76.11% / Branches 60.24%)
npm run test:coverage

# 正式依賴弱點掃描 (0 vulnerabilities)
npm audit --omit=dev --audit-level=moderate

# Worker 模組化腳本語法檢查
node --check cloudflare-worker/worker.js && for f in cloudflare-worker/lib/*.js cloudflare-worker/routes/*.js; do node --check "$f"; done
```

---

## 🔐 隱私、資安與 Cloudflare Worker API (v0.5.1)

1. **零追蹤、零中心儲存與 GDPR 合規**：未啟用雲端同步時，旅客之航班、護照、住宿與花費 100% 留存於個人裝置 IndexedDB，BYOK AI 金鑰僅存於 `sessionStorage` 不經中繼；內建三語《隱私權政策與服務條款》視窗（`LegalComplianceModal`）、GDPR 自助刪帳（`DELETE /api/v1/auth/account`，自動移交共同行程或級聯清理 D1＋R2）與可攜式個人資料 ZIP 匯出。
2. **Cloudflare Worker 全棧多租戶即時協作閘道 (v0.5.1)**：
   * **多租戶零信任認證、30 分鐘 JWT ＋ 輪替 Refresh Token 與 `trip_members` RBAC**：支援 **Google OAuth（Web Crypto RS256 JWKS Edge 快取驗證，強制 `GOOGLE_CLIENT_ID` Fail-Closed）** 與 **Resend Email Magic Link（Turnstile + 15 分鐘 2 封限流 + 發信前帳號／邀請碼預檢 + `ALLOWED_ORIGINS` 白名單防釣魚轉址 + 原子單次核銷）**，核發 30 分鐘 Access JWT（`ltp_session` `HttpOnly; Secure; SameSite=Lax`）與可撤銷輪替 Refresh Token（`POST /api/v1/auth/refresh`，15 秒多分頁寬限期＋重放偵測撤銷整族，`/auth/logout` 即時遞增 `users.token_version`）；Cookie 請求強制 CSRF `Origin` 白名單；正式環境（`ENVIRONMENT="production"`）強制獨立 `JWT_SECRET` / `MEDIA_SIGNING_SECRET` 隔離並禁止 `localhost` CORS。
   * **D1 唯一主庫 SSOT (`trips + trip_items`) 與單批原子 CAS**：所有端點（`/api/v1/trips/:channel/ops`、`/api/v1/ingest`、`/mcp`、Email Workers）全面收斂直連 `trips + trip_items`（徹底移除 `channels.payload_json` 雙寫與 1 MB 單列上限），前置版本檢核＋單批原子 `db.batch()` CAS 支援 20 人並發零衝突；舊 `channels` 與 KV 僅保留一次性唯讀懶遷移。
   * **Durable Objects 即時協作、MCP 秒同步與唯讀直播觀看 (`TripRoomDO`)**：支援 Hibernatable WebSockets（50 連線與 4KB 訊息上限、認證 `viewer` 防越權與 `/kick-viewers` 強制斷線）、`ping`/`pong` 零喚醒心跳、成員在線 Presence、欄位軟鎖 (`focus`) 與回前景自動補齊；MCP 與 `/ingest` 異動直接廣播 `op_applied`，前端即時更新 `DataContext` 並連動原地刷新 `place_<actId>` 時間軸卡片（自動對齊本機 `tripId`）；`/live-share` 與 `/live-ops` 於後端強制剝離費用、單價與 `tripBudgets`。
   * **AI Gateway、Analytics Engine 與 Traces 可觀測性**：Workers AI 經 Cloudflare AI Gateway (`default`) 路由（異常自動直連回退）並具每戶每日額度保護 (`ai_user_daily_usage`)；R2 實施每頻道 `50 MB` 配額保護 (`413`) 與單次 SQL `IN (...)` 批次續簽；整合 Workers Analytics Engine (`light_trip_metrics`)、`10%` 取樣 Traces 與 `POST /api/v1/telemetry/client-error` PII 遮罩前端錯誤回報。
   * **商業級 REST API 標準與 OpenAPI 3.1**：全端點附帶 **`X-Request-Id` 請求追蹤**、**`X-API-Version: 0.5.1`** 與統一錯誤碼 **`{ error, code, requestId }`**；`GET /api/v1/ingest`、`GET /api/v1/export`、`GET /api/v1/trips/:channel/ops` 與 `GET /api/v1/openapi.json` 支援 **`ETag` / `If-None-Match` → `304 Not Modified`** 條件式快取，並於 `/api/v1/openapi.json` 提供完整 `components.schemas` 與標準錯誤定義。
   * **Streamable HTTP MCP Server (`POST /mcp` · Protocol `2025-06-18`)**：零外部依賴 JSON-RPC 2.0 實作（支援 `2025-06-18` / `2025-03-26` / `2024-11-05` 向下協商、`GET`/`DELETE` → `405`、Notification → `202`、限流＋解析前 512KB 載荷防護），提供 **21 組旅遊工具**（全數附標準 `annotations` 與 `structuredContent`，新增 `batch_upsert_places` 單次原子批次排程與 `get_trip_health` 行程健檢）、**5 種唯讀 MCP Resources (`trip://{channel}/...`)** 與 **4 組專家 MCP Prompts** 供 Claude / Gemini / Cursor / Windsurf / Antigravity 直接讀寫 D1 行程。
   * **Email Workers 防偽收信與雙 Cron 多工保護**：子網域 `trip-in.<domain>` 強制寄件者白名單 + DKIM/SPF + `trip_members` RBAC 檢核（零 PII 稽核日誌）後自動入庫並透過 Resend 回信；每日 08:15 TW (`15 0 * * *`) 推播 LINE 與 Resend 摘要（須明示 `CRON_NOTIFY_CHANNELS`，防跨租戶廣播），每小時 (`0 * * * *`) 執行登機前 24h/3h IATA 時區提醒並於每週日 11:00 TW (`03:00 UTC`) 自動共用觸發過期 D1 紀錄、R2 孤兒檔與 `auth_sessions` 批次清理（僅佔 2 個 Cron 配額）。
3. **崩潰自癒、區段容錯與災難復原**：根節點 `ErrorBoundary` 與主要分頁 `SectionErrorBoundary` 提供一鍵下載除錯診斷包與局部恢復；完整備份還原與災難復原 SOP 請參閱 [`docs/disaster-recovery-runbook.md`](./docs/disaster-recovery-runbook.md)。

---

## 📖 商業文件中心：使用者手冊、Release 說明、部署與 API 規格
* 👉 **[使用者手冊 (docs/user-guide.md)](./docs/user-guide.md)** — 最終使用者與團隊管理員操作手冊（快速上手、RBAC 權限、即時協作、AI 助手、離線備份與 FAQ）
* 👉 **[版本發布說明 / Release Notes (docs/release-notes.md)](./docs/release-notes.md)** — SemVer 發布政策、`v0.5.1 (Beta)` 更新摘要、相容性矩陣、升級檢查清單與回滾 Runbook
* 👉 **[完整生產環境部署指南 (docs/deployment.md)](./docs/deployment.md)**
* 👉 **[外部寫入、即時協作、多租戶與 MCP API 使用指南 (docs/api-guide.md)](./docs/api-guide.md)**
* 👉 **[MCP Server 詳細設定與 21 工具、Resources 與 Prompts 操作手冊 (docs/mcp-guide.md)](./docs/mcp-guide.md)** — Claude / Cursor / Antigravity / MCP Portal 串接教學、子金鑰權限配置與排錯指南
* 👉 **[Cloudflare Worker 全棧部署與驗證手冊 (docs/cloudflare-deploy.md)](./docs/cloudflare-deploy.md)**
* 👉 **[災難復原與備份演練手冊 (docs/disaster-recovery-runbook.md)](./docs/disaster-recovery-runbook.md)** — RPO / RTO 目標、每週 D1 自動備份 R2 與 Time Travel 還原 SOP
* 👉 **[完整開發演進紀錄 (docs/history.md)](./docs/history.md)**

---

## 授權條款
本專案採用 [MIT License](https://opensource.org/licenses/MIT) 授權。
