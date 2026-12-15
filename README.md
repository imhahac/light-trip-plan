# ✈️ Light Trip Plan (`v0.5.1`)

**離線優先、多租戶協作、零前端地圖金鑰的智能旅遊規劃系統**

Light Trip Plan 是一套結合 **React 18 + Vite PWA（IndexedDB 離線優先）** 與 **Cloudflare Workers 全棧邊緣引擎（D1 / R2 / KV / Durable Objects / Workflows / Workers AI / MCP）** 的現代化旅遊管理平台。從請假試算、靈感口袋庫、每日時間軸排程、大眾運輸轉乘、旅伴分帳到旅遊日誌與 AI 助理，一站式涵蓋完整旅程生命週期。

---

## 🌟 核心亮點

### 1. 五大整合工作區
- **My Trips（行程規劃）**：
  - **行程工作台**：每日排程時間軸（拖曳排序、停留時間骨牌順延、2-opt TSP 路徑優化、雨天 Plan B 一鍵切換、營業時間／公休日預警）、旅程全景時間軸、預訂總覽、月曆視圖、免 Key 航線地圖（`TripMap`）。
  - **財務中心**：多幣別即時匯率換算、旅伴分帳結算演算法、預算進度儀表板、CSV 匯出。
  - **整備中心**：行李打包清單、行前待辦、R2 雲端附件檔案同步。
  - **票券憑證**：機票／高鐵／住宿／活動集中管理，支援 PDF 與 JSON 智慧匯入。
- **Vacay（特休規劃）**：台灣國定假日整合與請假連休最大化試算。
- **Atlas（旅遊足跡）**：已造訪國家／城市統計與年度旅遊里程總覽。
- **Collections（靈感口袋庫）**：地圖探索、美食／景點收藏，一鍵轉入指定行程日。
- **Journey（旅遊日誌）**：旅途心得、照片壓縮／R2 上傳與回憶封存。

### 2. 零前端 Google Key 地圖棧 ＋ Pay-as-you-go 防爆按需強化
- **預設 100% 免費開源引擎**：每日地圖（`MapLibreView`）與航線地圖（`TripMap`）全面採用免 Key **MapLibre GL**（內嵌 Esri / OSM 圖資樣式）、**Photon + Nominatim** 融合搜尋、**OSRM** 道路路線與 **Transitous** 大眾運輸，前端（GitHub Pages 與 `trip.imcloud.dev`）**完全不需要任何 Google Maps API Key**。
- **按需 Google Maps 代理（Cloudflare Worker）**：將 `GOOGLE_MAPS_SERVER_KEY` 封裝於 Worker 加密 Secret，僅在使用者明確點擊按鈕時觸發：
  - **Google Places API (New) · Pro**：`MapPlaceSearchBox` 底部「用 Google 精準搜尋（按需）」（月上限 4,000 / 日 150）。
  - **Google Places API (New) · Enterprise**：編輯景點 Modal「Google 補營業／評價」（月上限 850 / 日 30），自動寫入結構化多時段營業時間與獨立 `googleRating` / `googleRatingCount`（絕不覆寫使用者自評星等 `place.rating`）。
  - **Google Routes API (Transit)**：`DayTransitPanel` 單段按需「Google 轉乘估算」（月上限 8,000 / 日 300），顯示日本 JR／新幹線／地鐵路線色票、起迄站、停靠站數與預估車資（如 `¥240`）。
  - **Fail-Closed 雙層配額護欄**：Edge Cache 命中不扣次；D1 原子追蹤月／日用量，超額回 `429`、儲存層異常回 `503`，確保 Pay-as-you-go 實質帳單鎖定 **\$0/月**。

### 3. 多租戶協作、擁有者命名空間與旅遊成員中心
- **擁有者命名空間（`<ownerSlug>-<tripSlug>`）**：已登入帳號新建或首次綁定雲端頻道時，自動產生如 `imhahac-osaka-2027` 的專屬頻道代碼（既有歷史頻道如 `tokyo-2026` 100% 原名保留）；`TripSwitcher` 與 `TrekHeader` 即時顯示「我的」／「共享 · {{owner}} · 編輯／檢視」徽章。
- **整合式旅遊成員中心（`TripMembersModal`）**：統一管理旅遊成員名單與雲端 RBAC（`owner` / `editor` / `viewer`），支援成員更名跨 6 大 IndexedDB 表聯動更新、軟移除、邀請碼分享，並於公開唯讀分享自動剝除成員隱私欄位。
- **即時協作與撤權淨空**：Durable Objects WebSocket 即時同步與在線人數顯示；撤銷旅伴存取時即時推播 `member_revoked` 清除該裝置本機快取。

### 4. AI 規劃助理與原生 MCP Server
- 內建 **Cloudflare Workers AI** 旅遊顧問與行程健檢（零幻想座標／時間／交通衝突檢查）。
- 原生 **MCP Server (`POST /mcp`, Streamable HTTP JSON-RPC 2.0)**：讓 Claude Desktop / Cursor / Antigravity 直接讀寫行程（含 `list_channels` RBAC 歸屬摘要、`add_place(date)` 依時間自動排序插入、活動↔景點自動雙向同步）。

---

## 🛠️ 技術架構

| 層級 | 技術選型 |
| :--- | :--- |
| **前端框架** | React 18、Vite 7、Tailwind CSS、React Context + IndexedDB (`idb`)、PWA (`vite-plugin-pwa`) |
| **地圖與地理** | MapLibre GL 6（內嵌 Esri / OSM 樣式）、Photon + Nominatim、OSRM、Transitous、按需 Google Places / Routes Worker 代理 |
| **多語系** | 繁體中文 (`zh-TW`)、English (`en`)、日本語 (`ja`)（首屏預載零閃爍） |
| **邊緣後端** | Cloudflare Workers、D1 SQLite（強一致主庫）、R2（媒體附件）、KV（30 天分享快照）、Durable Objects（即時協作室）、Workflows（每日推播）、Native Rate Limiters |
| **品質門禁** | ESLint（前端＋Worker `no-undef` 0 warnings）、Vitest（**57 套測試檔 / 243 項測試**）、Playwright E2E、GitHub Actions CI/CD |

---

## 🚀 快速開始

```bash
# 1. 安裝依賴
npm ci

# 2. 啟動本機開發伺服器
npm run dev

# 3. 執行程式碼檢查與全套測試
npm run lint
npm test

# 4. 建置正式版 PWA
npm run build
```

---

## 📚 完整文件導覽

- 📖 [使用者操作手冊](docs/user-guide.md) — 五大工作區、成員中心、按需 Google 強化與離線協作完整教學
- 🔌 [API 與 MCP 串接指南](docs/api-guide.md) — REST API、多租戶認證、Google Maps 代理與 MCP Server 規格
- ☁️ [Cloudflare 全棧部署指南](docs/cloudflare-deploy.md) — Worker、D1、R2、KV、DO、Workflows 與 Pay-as-you-go 配額設定
- 🚀 [前端部署與 CI/CD 指南](docs/deployment.md) — GitHub Pages 與 Cloudflare Pages 自動部署設定
- 📝 [版本發佈說明 (`v0.5.1`)](docs/release-notes.md) — 最新版本重點功能與升級摘要
- 📜 [系統演進紀錄](docs/history.md) — 專案架構里程碑與功能演進總覽
