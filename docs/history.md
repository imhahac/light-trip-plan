# 📜 Light Trip Plan 系統演進紀錄

本文件精簡紀錄 Light Trip Plan 自初期原型至 `v0.5.1` 的核心架構演進里程碑。

---

## `v0.5.1` — 混合地圖防爆強化、擁有者命名空間與成員中心（2026-12）
- **前端零 Google Key ＋ Pay-as-you-go 按需代理**：
  - 將 `TripMap.jsx` 升級為免 Key **MapLibre GL**（複用內嵌 Esri / OSM 樣式＋`style.load`/`ResizeObserver` 防卡死），並全面清空 `deploy.yml` 前端 `VITE_GOOGLE_MAPS_API_KEY`。
  - 新增 Cloudflare Worker `mapsProxyRoutes.js`（`GOOGLE_MAPS_SERVER_KEY`），實作按需 Places Pro 搜尋、Places Enterprise 單點營業與獨立 `googleRating` 富化、Routes Transit 單段日本轉乘與車資估算，搭配 Edge Cache ＋ D1 月／日雙層 **Fail-Closed** 配額護欄與 `/api/v1/maps/quota`。
- **擁有者命名空間與歸屬區分**：
  - 新建／首次綁定雲端頻道採用 `<ownerSlug>-<tripSlug>`，保留既有歷史頻道零破壞；Master Token + `ltp_session` Cookie 自動歸屬 `trips.owner_id` ＋ `trip_members(owner)`。
  - `/api/v1/channels?meta=true`、`TripSwitcher`、`TrekHeader` 與 MCP `list_channels` 全面支援擁有者與角色辨識（不洩漏 Email）。
- **整合式旅遊成員中心與多租戶穩定性**：
  - 推出 `TripMembersModal` 整合本機旅伴與雲端 RBAC，支援更名跨 6 表聯動、軟移除與公開分享隱私剝離。
  - 實作 Durable Objects 撤權即時清除快取、R2 附件同步、JSON 匯入去重、三種分享模式（靜態快照／即時直播／邀請碼共編）。
- **MCP 統一排程規則與時間軸自癒**：
  - `d1Storage` 移除 `days[].places` 冗餘快照；MCP `add_place(date)` 依時間自動排序、活動↔景點雙向連動、`initialize.instructions` 規範化。
  - 精簡 Worker Cron Triggers 為 2 組符合 Cloudflare Free Plan 上限；全套測試擴增至 **57 套 / 243 項**。

---

## `v0.5.0` — 旅程智慧化與深度模組拆分
- 推出 **營業時間與公休日離線預警**（支援多時段午休、跨夜營業與 OSM 查詢）、**雨天 Plan B 批次切換**、**停留時間骨牌順延**、**行程健檢** 與 **公路旅行排程模式**。
- 完成 `DayPlanTimeline` 模組拆分（`DayPlaceCard`、`DayTransitPanel`、`EditPlaceModal`、`useDayTimelineActions`），導入三語系預載零閃爍與 `lazyWithRetry` 首屏防白屏。

---

## `v0.4.x` — Cloudflare 全棧邊緣引擎與多租戶 RBAC
- 儲存引擎升級為 **D1 SQLite 正規化主庫 (`trips` / `trip_items`) ＋ KV 快照 ＋ R2 媒體 ＋ Durable Objects 即時協作室 ＋ Workflows 每日推播 ＋ Workers AI / AI Search**。
- 建立多租戶帳號認證（Google OAuth / Magic Link / 邀請碼 / HttpOnly Session Cookie）與 `authGuard.js` Fail-Closed 授權守門員。
- 導入原生 **MCP Server (`POST /mcp`, JSON-RPC 2.0)** 與多語系（繁中／英文／日文）。

---

## `v0.3.x` — 五大工作區整合與開源地圖轉型
- 擴充五大工作區：`My Trips`、`Vacay`（特休試算）、`Atlas`（旅遊足跡）、`Collections`（靈感口袋庫）、`Journey`（旅遊日誌）。
- 每日地圖導入免 Token **MapLibre GL**、**Photon + Nominatim** 融合搜尋、**OSRM** 道路路線與 **Transitous** 大眾運輸，奠定離線優先 PWA 架構。

---

## `v0.1.x` – `v0.2.x` — 離線機票與旅程管理原型
- 建立 React + Vite + IndexedDB 本地機票／住宿／活動管理、PDF／JSON 匯入、Google Drive 備份與基礎航班查詢代理。
