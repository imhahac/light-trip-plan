# 📝 版本發佈說明 — Light Trip Plan `v0.5.1`

本版本聚焦於 **Pay-as-you-go 零帳單防爆版 Google Maps 混合強化**、**前端全面免地圖金鑰**、**擁有者頻道命名空間**、**整合式旅遊成員中心**，以及 **MCP 統一排程規則與多租戶協作穩定性**。

---

## ✨ 重點新功能與升級

### 1. 前端全面免 Google Key ＋ Pay-as-you-go 防爆按需代理
- **航線地圖 `TripMap.jsx` 升級免 Key MapLibre GL**：複用 `MapLibreView` 內嵌 Esri / OSM 圖資樣式，支援大圓航線弧線、機場／飯店／活動標記、OSRM 當日路線與 `MapPlaceSearchBox` 定位；徹底移除對 `VITE_GOOGLE_MAPS_API_KEY` 與外部向量樣式阻塞之依賴。
- **`deploy.yml` 雙部署清空前端 Google Key**：GitHub Pages 與 Cloudflare Pages (`trip.imcloud.dev`) 皆零前端 Google Key，杜絕瀏覽器端未控管呼叫 Maps JS / Geocoding / Directions API。
- **Cloudflare Worker Google Maps 按需代理 (`mapsProxyRoutes.js`)**：
  - `POST /api/v1/maps/places/search`（Places API New · **Pro** FieldMask，月硬上限 4,000 / 日 150）→ 整合於 `MapPlaceSearchBox` 底部按需按鈕。
  - `POST /api/v1/maps/places/enrich`（Places API New · **Enterprise** FieldMask，月硬上限 850 / 日 30）→ 整合於編輯景點 Modal，補齊多時段結構化營業時間與獨立 `googleRating` / `googleRatingCount`（絕不覆寫使用者自評 `place.rating`），卡片顯示經協定白名單驗證之評分徽章。
  - `POST /api/v1/maps/routes/transit`（Routes API · **Transit**，月硬上限 8,000 / 日 300）→ 整合於 `DayTransitPanel` 單段按需按鈕，呈現日本 JR／新幹線／地鐵路線色票、起迄站、停靠站數與預估車資（例：`¥240`），並自動省略過去時間避免 400。
  - `GET /api/v1/maps/quota` ＋ `/api/v1/health` `googleMapsProxyConfigured` 狀態回報；採用 Edge Cache 命中不扣次 ＋ D1 `WeakSet` 隔離建表 ＋ 月／日雙層 **Fail-Closed** 配額護欄。

### 2. 行程／頻道 ID 擁有者命名空間與歸屬區分
- **擁有者前綴 `<ownerSlug>-<tripSlug>`**（[channelSlug.js](../src/utils/channelSlug.js)）：已登入帳號新建或首次綁定雲端頻道自動帶入 Email `@` 前綴（例：`imhahac-osaka-2027`），Master Token 管理員可解鎖自訂；既有歷史頻道（如 `tokyo-2026`）100% 原名保留零中斷。
- **後端自動歸屬與防孤兒頻道**：Master Token 同時攜帶有效 `ltp_session` Cookie 建立新頻道時，自動解析 `sessionUserId` 寫入 `trips.owner_id` 與 `trip_members(owner)`；過期 Cookie 隔離忽略不干擾認證。
- **全方位歸屬標示**：`/api/v1/channels?meta=true` 回傳 `ownerId`、`ownerName`（不洩漏 Email）、`myRole`（Admin 檢視他人頻道不誤標為「我的」）；`TripSwitcher` 與 `TrekHeader`（含 60 秒快取）即時顯示「我的」／「共享 · {{owner}} · 編輯／檢視」徽章；MCP `list_channels` 同步附帶經 RBAC 嚴格過濾之 `items`。

### 3. 整合式旅遊成員中心與多租戶協作強化
- **旅遊成員中心（`TripMembersModal`）**：整合本機旅伴名單與雲端 RBAC 管理，雙軌 `members` ＋ `memberProfiles`，支援更名跨 6 大 IndexedDB 表聯動更新、軟移除、跨工作區寫回；公開分享連結自動剝除成員隱私資訊。
- **撤權即時淨空與過往行程防誤清**：撤銷旅伴存取時透過 Durable Objects 推播 `member_revoked` 即時清除對方快取；修正擁有者裝置 `reconcile_missing` 誤清與 `legacy_channel` 查詢。
- **R2 附件同步與 JSON 匯入去重**：`PackingAndTodoManager` 整合 `GET /api/v1/media?channel=...` 同步雲端附件；JSON 匯入保留原 ID 並防重複寫入。

### 4. MCP 統一規則與時間軸自癒
- MCP `initialize` 附帶明確 `instructions`；`add_place(date)` 依時間順序自動插入並防同日重複；`activities` 增刪改自動雙向同步對應 `places`；`d1Storage` 去除 `days[].places` 冗餘快照避免舊資料復活。
- `DayPlanTimeline` 自動修復超出範圍之 `dayIndex`；行程健檢修正無座標 `(0,0)`、交通項目與跨午夜誤報。

### 5. 前端架構與可靠性優化
- 拆分 `DayPlaceCard.jsx`、`DayTransitPanel.jsx`、`EditPlaceModal.jsx` 與 `useDayTimelineActions.js`；導入 `lazyWithRetry` 首屏防白屏與三語系預載零閃爍。
- Worker Cron Triggers 精簡為 2 組，完全相容 Cloudflare Workers Free 帳號 5 Cron 上限。

---

## ✅ 驗證狀態（`v0.5.1`）
- `npm run lint`（前端 ＋ Worker `no-undef`）：**0 errors / 0 warnings**
- `npx vitest run`：**57 套測試檔 / 243 項測試全數通過**
- `npm run build`：**成功**（PWA precache 84 entries）
