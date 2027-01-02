# 🚀 Release Notes & 版本發布說明 (`docs/release-notes.md`)

本文件為 **Light Trip Plan** 商業開發專案之正式版本發布說明（Release Notes），涵蓋版本分級規範、重大新功能、破壞性變更評估、升級與回滾檢查清單（Upgrade & Rollback Runbook）、相容性矩陣與已知限制。

> 📚 相關文件：[使用者手冊 (User Guide)](./user-guide.md) ｜ [完整部署指南 (Deployment)](./deployment.md) ｜ [API 規格 (API Guide)](./api-guide.md) ｜ [Cloudflare 部署手冊](./cloudflare-deploy.md) ｜ [災難復原演練手冊 (DR Runbook)](./disaster-recovery-runbook.md) ｜ [完整開發歷程 (History)](./history.md)

---

## 📌 版本發布與支援政策 (Release Policy)

- **目前階段**：**Pre-1.0 公開測試版 (`v0.5.1` Beta)**；正式 `v1.0.0 GA` 須經專案負責人最終核准後發布。
- **版本編號規範**：遵循 [Semantic Versioning 2.0.0](https://semver.org/)（`0.MINOR.PATCH`）。
  - `0.MINOR.0`：新功能模組、架構升級或 API 端點擴充。
  - `0.MINOR.PATCH`：缺陷修復、體驗微調與安全修補。
- **單一版號來源（Single Source of Truth）**：前端以 [package.json](../package.json) `version` 為唯一來源，建置期自動注入 `__APP_VERSION__`、`BuildFooter` 與 `dist/version.json`；後端 Worker 於 `/api/v1/health`、`/api/v1/openapi.json` 與 MCP `serverInfo` 同步宣告一致版號。
- **發布品質門禁 (Release Gate)**：每次 PR（`.github/workflows/pr-ci.yml`）與發布（`.github/workflows/deploy.yml`）皆須通過 `npm audit --omit=dev --audit-level=moderate`（**0 vulnerabilities**）、`npm run lint`（含強化版 `lint:worker`，**0 errors / 0 warnings**）、`npm run check:migrations`（10 份 D1 Migration 治理驗證）、`npm run test:coverage`、 `npm run build` 與阻斷式 Playwright E2E 測試（涵蓋 Desktop、iPhone `390×844` 與 Google Pixel `412×915` 雙裝置手機回歸鎖）。

### 商業級 24 項新功能升級 (Wave 1–4 · F01–F24 · 2026-12-31)
- **Wave 1（旅途實戰速贏，F01–F06）**：景點／計程車大字卡在地語音朗讀 (`speechService.js` `detectPlaceSpeechLang`)、旅程進行中可折疊「今日戰情膠囊」(`TodayCockpitStrip.jsx`)、前後端共用「每日消費節奏儀表板」(`computeDailyBudgetPace`)、離線高對比全螢幕 WakeLock 亮屏票券卡 (`SmartPassFullScreenModal.jsx`)、一次性 4 小時 TTL 旅伴集合點 (`MeetingPointModal.jsx`)、行前搶票／預約開搶倒數引擎 (`BookingCountdownWidget.jsx`，含 JR 新幹線 `-30d 10:00 JST`)。
- **Wave 2（零摩擦建置與購物，F07–F12）**：多日文字行程離線拆日與 Worker `POST /api/v1/ai/parse-itinerary` (`textItineraryParser.js` + `AiPlaceExtractorPanel.jsx`)、免 CASA 確認信拖放解析中心 (`BookingDropzoneModal.jsx`)、購物戰利品 & 親友代購清單連動免稅湊單與記帳 (`ShoppingListPanel.jsx`)、景點卡片內嵌 👍 投票與純文字留言串、起飛當日航班動態追蹤深連結與標記 (`flightStatusHelper.js`)、長輩／極簡大字模式 (`easyMode` in `ThemeContext.jsx`)。
- **Wave 3（商業顏值與專業財務，F13–F18）**：零成本三層瀑布縮圖解析 (`placeThumbnailService.js`)、雜誌風 Travel Book 排版切換 (`TripBrochureModal.jsx`)、多工作表 Excel 相容財務報表匯出 (`financeReportExporter.js`)、行前待辦旅伴分工篩選與分類 (`PackingAndTodoManager.jsx`)、500m 順路雷達 (`nearbyRadarService.js`)、延誤／雨天一鍵應變重排 (`scheduleRecovery.js`，保護 `isLocked` 節點)。
- **Wave 4（社群擴散與開放生態，F19–F24）**：10 大亞洲／日本精選公開路線範本與強制去個資脫敏器 (`publicTemplatesCatalog.js` + `privacySanitizer.js` + `POST /api/v1/templates/:id/clone` 計數與 `canDelete` 刪除權限)、`?recap=` 動態足跡飛躍回顧播放器 (`TripRecapView.jsx`)、SSRF 防護＋HMAC-SHA256 Webhook 服務 (`webhookService.js`，`meeting_point.shared` 改採集合點前後差異比對)、PWA Web Share Target (`vite.config.js` + `shareTarget.js`)、**MCP 2.0 擴充至 34 個工具**（新增 `manage_collections`、`manage_vacay_leaves`、`manage_atlas_bucket` 與 10 組讀寫／模擬工具，完整對齊 5 大空間與 `user_global_items` 全域資料及日誌照片／跨軌查詢）、離線 Auto-Journal 草稿產生器 (`autoJournalBuilder.js`)。
- **全站清零加固（2027-01-02）**：`AiPlaceExtractorPanel` 接線 `POST /api/v1/ai/parse-itinerary`、移除死碼 `syncFromAirTrail`、補齊剩餘元件深色模式／唯讀分享防護／`aria-label`／三語系與單元測試。
- **LINE 推播整合（方案 A · 2027-01-02）**：Webhook `LINE` 與 Worker 每日／航班推播整併為單一官方 LINE Messaging API 管道，支援每趟旅程指定 LINE 群組 ID（`C...`）／個人 ID（`U...`）或共用預設 `LINE_USER_ID`，並自動對預設目標的 `flight.alert` 去重。

---

## 🚀 v0.5.1 (Beta) — 商業級 UI/UX、API & MCP 2025-06-18、Gemma 4 AI、Google 雙向同步、手機 UX v2 與安全加固

- **更新日期**：2026-12-07 ～ 2026-12-27
- **定位**：100% 向下相容既有 IndexedDB v5 與 D1 資料，全面完成系統升級（U1–U6）、功能擴充（F1–F6）與多租戶協作可靠性加固。
- **核心亮點**：
  1. **U1 / U2 — Workers AI 升級 Gemma 4 (`@cf/google/gemma-4-26b-a4b-it`)、6 輪對話記憶與多模態收據 OCR**：
     - AI 對話支援最近 6 輪（12 則）記憶、嚴格防 `system`/`tool` Prompt Injection、切換行程自動清空與飛行中請求防跨行程串台、4 階段即時進度提示，以及 Gemini BYOK `systemInstruction` 嚴格交替角色。
     - `/api/v1/ai/parse-receipt` 升級 Gemma 4 多模態 `image_url` Data URI（Magic Bytes 自動辨識 JPEG/PNG/WebP），失敗獨立降級至 Llama 3.2 Vision，並新增 `receipt.notes` 自動回填前 3–5 項品項與免稅／含稅標記。
  2. **U3 / U4 / U5 / U6 — 首屏主包瘦身至 379.7 KB、元件模組化、前後端共用純函式與 Playwright E2E**：
     - 將 `SplitPlannerView`、`MapLibreView`、`TripTimeline`、`ReservationManager`、`TripBrochureModal`、`TabContent` 與舊表單全數改為 `lazyWithRetry`（支援發版 `ChunkLoadError` 15 秒冷卻安全重整），並將 `en.json`/`ja.json` 改為零閃爍按需預載；主入口 `index-*.js` 由 **878.4 KB 大幅壓至 379.7 KB（gzip 119.9 KB，−56.8%）**。
     - `DayPlanTimeline.jsx` 拆出 7 大單一職責模組（`DayPlaceCard`、`useDayTimelineActions`、`DayTabsStrip`、`DayTimelineToolbar`、`DayTransitPanel`、`PlaceAlternativesPanel`、`RainyPlanBBanner`），行數由 2,447 行降至 **1,258 行（−48.6%）**；`CostManager` 與 `ExportImportModal` 同步抽離 `CostMemberFilterBar` 與 `ExportTabPanel`。
     - 建立 `cloudflare-worker/lib/sharedPure.js`（前端透過 Vite `@shared` 別名共用），統一收斂 AI 回覆清理與成員視角純函式；新增 Playwright E2E 煙霧測試（桌面 ＋ 手機 390px ＋ 英文語系零中文檢查）與非阻斷 CI（`.github/workflows/e2e-smoke.yml`）。
  3. **F1 / F2 / F3 / F6 — 四大旅客實用新功能**：
     - **F1 成員分帳與個人手冊／ICS**：`CostManager` 連動 `activeTrip.members` 預填 `participants` 與成員快篩；`TripBrochureModal` 與 `.ics` 匯出皆支援「個人專屬版本」。
     - **F2 雨天 Plan B 一鍵切換**：降雨機率 ≥ 60% 時自動浮出預覽勾選清單（預設最高票／第一筆備案），確認後單步寫入 `undoManager` 支援 `Ctrl+Z` 全部復原。
     - **F3 輕量離線旅遊包（5–30 MB）**：`OfflinePackCard` 以正規化穩定 Key（`https://offline-pack.local/media/<mediaId>`）快取 R2 憑證（免疫 24h 簽名過期，支援 Team Auth Cookie/JWT），並封存大字體離線計程車地址卡。
     - **F6 本地 0 成本行程健檢引擎**：`TripHealthCheckModal` 即時掃描漏訂住宿夜、>15 km 跨區折返、時間倒流／轉場偏緊、單日與複合公休日（`週一、二公休`/`月・火定休`）與逾期待辦（自動排除不同成員分組），提供一鍵跳轉修正與按需「詢問 AI 修正建議」。
  4. **F4 / F5 — MCP 擴充至 17 工具 ＋ 每小時登機前 24h/3h 提醒 Cron**：
     - `mcpHandler.js` 新增 `add_place`、`reorder_day_places`（R7 無損保留未列成員景點與欄位）、`add_expense`、`get_packing_and_todos`（共 17 組工具）。
     - `wrangler.toml` 採 **雙 Cron 多工排程**（僅佔 2 個帳號 Cron 配額，符合 Workers Free 帳號 5 Cron 上限）：`15 0 * * *` 每日摘要推播 + `0 * * * *` 每小時登機前 24h/3h 提醒（40+ 機場 IATA 時區偏移 ＋ D1 `cron_runs` 去重），並於每週日 `03:00 UTC` 自動共用觸發 D1/R2 孤兒檔清理。
  5. **多租戶協作邀請、三層撤銷淨化、R2 附件同步與排程防漂移自癒（2026-12-08 ～ 2026-12-09）**：
     - **一鍵協作邀請連結與三模式分享選單**：D1 新增 `0006_invite_trip_binding.sql`、`POST /api/v1/trips/:channel/invite-link` 與 `POST /api/v1/invites/accept`；`ShareButton` 明確區分「團隊協作邀請」「即時唯讀觀看（含停用鈕）」「30 天靜態快照（含 `places` 與費用剝離）」並補齊繁中／英／日三語系與 Safari 複製框；CI 自動注入 `GOOGLE_CLIENT_ID`。
     - **三層成員撤銷即時淨化 (`revokedChannelPurge.js`) 與 SSOT 認證解析 (`resolveSyncAuthContext`)**：移除成員時由 `TripRoomDO` 即時廣播 `member_revoked` 並關閉連線 (`4003`)，搭配伺服器 `authRole === 'user'` 對帳與 403 淨化本機 IndexedDB（9-Store 級聯刪除 + `SYNC_OUTBOX` + `lastSyncedRevision` 歸零，絕不誤刪純本地草稿或擁有者裝置行程）；`/api/v1/channels` 同步納入 `trips.owner_id` 並支援 `401` 自動回退 Cookie；`authGuard` 補齊 `legacy_channel` 查詢。
     - **整備中心附件 R2 跨裝置同步**：Worker 新增 `GET /api/v1/media?channel=...`，`PackingAndTodoManager` 自動合併／上傳（JPEG/PNG/WebP/PDF/GPX ≤ 10 MB）／刪除 R2 附件並修復 `FormData` 標頭與 Cookie 認證。
     - **同步去重、日期自癒與超界 `dayIndex` 自動歸位**：首次匯入保留雲端原 ID、合併依內容鍵自癒既有重複待辦／行李／預訂／花費；`resolveDayIndex` 改以日曆日期優先重算、`DayPlanTimeline` 自動自癒超界 `dayIndex` 景點並補寫 `sourceDate`；行程健檢修復空座標 `(0,0)` Null Island、交通項目與跨午夜誤報。
     - **統一旅程成員中心 (`TripMembersModal` / `tripMemberService.js`)**：於旅程橫幅獨立「👥 成員」入口整合同行旅伴（含無帳號家人）與雲端 RBAC（`owner`/`editor`/`viewer` ＋ 一鍵邀請連結）；採用向下相容雙軌模型（`members` ＋ `memberProfiles`），支援改名全旅程級聯更新（含 `expenses.shares`、`settlementLogs`、`reservations.travellers`）、軟移除保留歷史帳務、財務／景點新增自動回寫、整備中心負責人連動，以及公開分享／直播強制剝離 `memberProfiles` 防 Email 外洩。
     - **MCP 寫入規則全面統一 (`mcpHandler.js` / `d1Storage.js` / `sharedUtils.js`)**：`initialize` 下發標準 `instructions`；`add_place` 支援 `date (YYYY-MM-DD)`、同日同名去重與 `HH:mm` 時間順序自動插入；修復 `patch_item(type: "trips")` 寫入旅程元資料與 `lat/lng: null` 防 `(0,0)`；消除 D1 `days[].places` 舊快照遮蔽並讓所有外部活動異動自動連動 `places` 與 WebSocket 秒級廣播。
  6. **擁有者頻道命名空間、前端零 Google Key 與 Pay-as-you-go 混合強化（2026-12-10 ～ 2026-12-15）**：
     - **擁有者命名空間 (`<ownerSlug>-<tripSlug>`)**：`channelSlug.js` 新增 `deriveOwnerSlug` / `composeOwnerChannel` / `stripOwnerPrefix`；新建與首次綁定頻道自動帶入 Email `@` 前綴（Master Token 可解鎖自訂），既有歷史頻道 100% 原名保留；`auth.js` 支援 Master Token 同時攜帶 `ltp_session` Cookie 安全解析 `sessionUserId` 自動歸屬 `trips.owner_id` ＋ `trip_members(owner)`；`/api/v1/channels?meta=true` 回傳 `ownerId` / `ownerName` / `myRole`（Admin 檢視他人頻道不誤標為「我的」），`TripSwitcher`、`TrekHeader`（60 秒快取）與 MCP `list_channels`（RBAC 過濾 `items`）全面支援歸屬辨識。
     - **航線地圖 `TripMap.jsx` 免 Key MapLibre GL 升級 ＋ `deploy.yml` 全面移除前端 Google Key**：`TripMap.jsx` 改用內嵌 `MAP_STYLES[0]`（Esri 街圖）搭配 `style.load` / `load` / `ResizeObserver` 防卡死，GitHub Pages 與 `trip.imcloud.dev` 前端皆清空 `VITE_GOOGLE_MAPS_API_KEY`，零前端地圖金鑰暴露。
     - **Cloudflare Worker Pay-as-you-go 零帳單防爆代理 (`mapsProxyRoutes.js`)**：新增 `GET /api/v1/maps/quota`、`POST /api/v1/maps/places/search`（Pro 4,000/月）、`POST /api/v1/maps/places/enrich`（Enterprise 850/月，補齊多時段營業時間與獨立 `googleRating`／`googleRatingCount`，絕不覆寫自評 `place.rating`，`googleMapsUri` 嚴格白名單防 XSS）、`POST /api/v1/maps/routes/transit`（Routes Transit 8,000/月，含路線色票／起迄站／車資與過去時間防呆）；採 Edge Cache 命中不扣次 ＋ D1 `WeakSet` 隔離建表 ＋ 月／日雙層 **Fail-Closed** 配額護欄。
   - **手機端 UX 全面升級、8 項深度打磨與 6 大高價值差異化功能（含 MCP 19 Tools 升級）**：
     - **手機端零破版與零白屏**：根治 `< lg` 地圖切換白屏（Lazy-Once + Visibility + `100dvh`）、子分頁橫向防直排、Hero 緊湊收合 + Action Sheet、地圖底部橫向 Peek 景點卡與精巧 44px AI 浮球，並以 Playwright `390×844` E2E 鎖定無水平溢位。
     - **8 項現有功能深度打磨**：徹底移除前端舊 `VITE_GOOGLE_MAPS_API_KEY`／Geocoder 分支、補齊 `TripMembersModal` 雲端優先撤銷與離線 `viewer` 回退、頂部 Google Maps 免費配額儀表板、`AddPlaceModal` 接入按需 Google 精準搜尋、Google 轉乘 `<200B` 持久化＋24h 快取＋一鍵車資記帳、離線 Outbox `⏳ N` 徽章與一鍵補送、日期平移後自動公休日健檢。
     - **6 大高價值差異化新功能**：① 旅途進行中「今日隨身卡片模式」（NOW/NEXT ＋ 天氣營業燈號 ＋ 3 秒快記花費）；② 景點 ↔ 預訂憑證雙向關聯抽屜（離線旅遊包優先快取秒開 QR/PDF）；③ 多圖截圖（≤3 張）Gemma 4 Vision 批次抽景點；④ 嚴格白名單互動旅途回顧頁（`?recap=`，`0005_recap_links.sql` 防跨頻道 IDOR 與 PDF 外洩＋隨時撤銷 410）與純前端 Canvas 9:16 限動海報 PNG；⑤ `?view=` 一鍵套用為我的範本（全量重編 UUID＋清個資＋平移公休健檢）；⑥ 日本／亞洲自由行百寶箱（JPY ¥5,500 免稅湊單計算機、日韓泰指指通大字卡、託運 23kg＋手提 7kg 行李限重配額）。
     - **MCP 升級至 19 Tools**：新增 `list_journals` / `add_journal`，並於 `add_place` 支援憑證與 Google Place 關聯、`add_expense` 支援免稅店標記。
     - **實戰穩定性、PWA 防全白、批次 Auto-Push 與成員中心強化**：
       - **智慧最佳化／路線時間演算法修復**：修復 `tspService.js` 無座標防呆與起點鎖定、`routeService.js` 逐段 `legs` 回傳、`placeDurationCascade.js` 優先採用實測轉乘／路網耗時並即時同步至時間軸路網統計；補齊 `placeItemRepo.getAll()`。
       - **PWA 發版過期 Chunk 與全白畫面 4 層自癒**：升級 `lazyWithRetry.js`（解除舊 SW、清除非票券快取並保留 `ltp-offline-pack-v1`、`?_refresh` 重載）、`main.jsx` 監聽 `vite:preloadError`、`ErrorBoundary.jsx` 新版本更新降級卡；補上 `index.html` 零依賴啟動守衛、`public/_headers` 防快取標頭與 `vite.config.js` `navigateFallbackDenylist`。
       - **批次寫入 `saveBatch` Auto-Push 閉環**：`db/index.js` 統一 `putItemsBatch()` 於交易提交後派發 `treklite:local-mutation`（遵守 `withRemoteSyncGuard` 防 Echo-Loop），一鍵套用行李範本、一鍵結清債務、景點拖曳排序／2-opt／停留重算皆即時自動同步至雲端。
       - **旅程成員範圍隔離與孤兒舊標籤清理**：`filterItemsForTrip()` 隔離跨旅程票券／活動標籤、Banner 成員數對齊正式 `activeTrip.members`、`TripMembersModal` 新增未列管舊標籤偵測與一鍵「納入名單／合併至現有成員／清除標籤」。
     - **旅遊指指通全面升級（4 語 × 68 句、三語 i18n 連動與原生離線語音發音 · 2026-12-16）**：
       - **語料擴充與英文版**：`travelPhraseCards.js` 擴充至 **6 大實用分類、共 68 句**（打招呼 12、餐廳 12、住宿 12、交通 12、購物免稅 10、緊急求助 10），新增 **🇺🇸 English** 與全 68 句繁中／英／日三語標題、日／韓／泰羅馬拼音發音提示、泰文男／女敬語同步轉換與 4 層目的地自動選語推導。
       - **原生離線語音朗讀 (`speechService.js`)**：支援日／韓／泰／英 4 語零成本 Web Speech 發音、1.0x / 0.75x 慢速切換、泰文男／女敬語朗讀、iOS Safari 15 秒保底計時器與缺語音包提醒。
       - **互動體驗與三語同步 (`TaxiCardModal.jsx`)**：地址大字卡與旅遊指指通全面接入 `useI18n()` 即時跟隨 App 語系切換，新增 **⭐ 常用收藏分頁**（`STORAGE_KEYS.PHRASEBOOK_PREFS`）、全分類多語快搜、羅馬拼音開關與泰文 `♂ ครับ / ♀ ค่ะ` 切換器。
  7. **深度審計修復 ＋ GA 90%+ 企業級全方位升級（Phase 1–3 & M1–M5 · 2026-12-16）**：
     - **零信任認證與後端資安紅線（M1 / Phase 1）**：新增 D1 Migrations **`0007_maps_quota_usage.sql`** 與 **`0008_refresh_tokens.sql`**；導入 **30 分鐘 Access JWT ＋ 可撤銷輪替 Refresh Token**（`POST /api/v1/auth/refresh`，15 秒多分頁寬限期＋重放偵測撤銷整族）與 `/auth/logout` 即時遞增 `users.token_version`；Cookie 請求強制 CSRF `Origin` 白名單；`ENVIRONMENT === "production"` 嚴格密鑰隔離（`JWT_SECRET` / `MEDIA_SIGNING_SECRET`）與禁 `localhost` CORS；修復 `mapsProxyRoutes` 限流與原子配額、`TripRoomDO` 認證 `viewer` 越權與 50 連線／4KB 上限、`POST /mcp` 限流與 512KB 上限、Email Worker 寄件者對 `trip_members` RBAC 檢核、Fail-Closed 代理與 SSRF 防護、全站安全標頭（HSTS / CSP / `X-Frame-Options: DENY`）與前端 `/boot-guard.js` 外置 CSP 化。
     - **資料一致性、金融精度與 FinOps（M2 / Phase 2）**：IndexedDB `blocking()`/`terminated()` ＋ `BroadcastChannel('treklite-db-sync')` 跨分頁同步 ＋ `QuotaExceededError` 警示；`offlineOutboxService` 導入並發互斥鎖、`X-Idempotency-Key` 與 4xx 毒丸隔離；`autoPushSyncService` 停止落盤、`deleteItem` 綁定 `tripId` 與 `tripShiftService` 自動推播；`splitCalculator` 整數分計算與 `unifiedExpenseAggregator` 外幣預訂換算；KMZ Zip-Bomb 防護；Google Maps 單用戶每日配額（`MAPS_PER_USER_DAILY_LIMIT`）＋ 80% 警示、`GET /api/v1/admin/quotas`、Magic Link 發信前帳號／邀請碼檢查與 `<TurnstileWidget />` 接入；SW precache 瘦身 **−58.8%**（`5,213 KiB → 2,146 KiB`）。
     - **SRE 災難復原、GDPR 合規與無障礙（M3 / Phase 3）**：每週 D1 自動備份至 R2（`.github/workflows/d1-weekly-backup.yml` ＋ `verify-d1-backup.mjs`）與完整 [`docs/disaster-recovery-runbook.md`](./disaster-recovery-runbook.md)；三語《隱私權政策與服務條款》視窗（`LegalComplianceModal`）、WCAG 2.1 AA 統一對話框（`AccessibleModal` / `useAccessibleDialog`）、PII 遮罩遙測上報（`POST /api/v1/telemetry/client-error`）、GDPR 自助刪帳（`DELETE /api/v1/auth/account`，自動移交共同行程或級聯清理 D1＋R2）與可攜式個人資料 ZIP 匯出（`gdprDataExportService.js`）。
     - **架構演進、漸進式 TypeScript 與企業級 CI/CD（M4 / M5）**：新增 `tsconfig.json` ＋ `src/types/trip.ts`、`SectionErrorBoundary` 與全站 `lazyWithRetry()`、`CollabPanel` Dark Mode＋三語化、`sanitizeSafeHref()` XSS 協定白名單、阻斷式 PR 門禁（`.github/workflows/pr-ci.yml` 含 `npm run check:migrations` 與 Playwright 桌面＋iPhone＋Pixel E2E）與 `wrangler.toml` `[env.staging]` 環境。
  8. **Google Calendar / Tasks 雙向同步、手機 UX v2、五大視角 Wave 1–3 與地圖標記 3 項修復（2026-12-17 ～ 2026-12-22）**：
     - **Google Calendar ＋ Tasks 雙向同步**：支援每趟獨立 Google Tasks 清單、完成狀態三向合併、RFC 3339 到期日、Calendar 分頁同步＋404/410 重建＋指紋略過、403 自動引導補授 `tasks` 權限與頂部同步歷史面板。
     - **手機版 UI/UX v2（iPhone `390×844` ＋ Google Pixel `412×915`）**：月曆視圖行動端圓點網格＋智慧當日行程卡＋手勢左右滑換月＋Dark Mode、`AccessibleModal` 行動端 Bottom Sheet、AI 浮球捲動避讓、`viewport-fit=cover` 與 Pixel E2E 驗證。
     - **五大視角審查 Wave 1–3 落地**：修復 Drive 還原前覆寫風險、`fetchWithTeamAuthRetry()` 靜默續期重試、Workbox Esri/OSM 離線圖磚、預訂資料橋接至月曆與足跡、自訂匯率與 `cash/card/ic` 支付方式追蹤、隨身模式**雙時區時鐘／一鍵 `+30m/+1h/+2h` 延誤骨牌順延／100% 本機離線 SOS 緊急聯絡卡**、空白頁 3 套熱門路線一鍵範本、`CollabPanel` 協作動態流與 OpenAPI 3.1 全端點同步。
     - **跨區地圖標記修復 (`MapLibreView.jsx` / `mapMarkerLayout.js`)**：新增座標覆蓋狀態條與缺座標站點一鍵補齊清單、> 30 km 跨區提示、選中標記置頂＋重疊微偏移展開、修正點擊站點縮放回彈 Bug 並自動 `flyTo` 放大至 `zoom >= 14`，以及聚合泡泡點擊自動展開。
  9. **深度前後端安全與可靠性加固、智慧地圖搜尋與跨區地圖縮放堆疊（2026-12-23 ～ 2026-12-26）**：
     - **40 項前後端審查修復**：強化 D1 原子 CAS 與 100-param 分批上限、`rotateRefreshToken` 並發撤銷保護、JWKS 輪替重試、Topmost `Authentication-Results` 防偽造、SSRF 尾端點／IPv6 封鎖、`mapsProxyRoutes` 失敗回滾配額、前端 `blob:` MIME 白名單、外幣預訂雙重計算修復與 `stripPriceFields` 巢狀價格剝離。
     - **智慧 Google Maps 搜尋 (`buildPlaceSearchQuery`)**：自動辨識「熱海站步行約 3 分」等描述性備註，改以店名／地標＋地區精準導航搜尋；同步修復 Dark Mode `.force-light` / `.bg-amber-400` 對比、手機隱藏地圖零背景抓圖與 Modal `z-[80]` 層級。
     - **Zoom 感知螢幕像素堆疊與跨區快跳膠囊 (`mapMarkerLayout.js`)**：新增 `groupPlacesByScreenProximity`（28px 像素距離合併顯示如 `2·3·4·6` 並支援點擊自動放大展開）與 `clusterGeographicZones`（跨區快速飛躍按鈕，如 `全景 164km` / `越後湯澤 (4)` / `東京 (2)`）。
  10. **商業級網站與高質感 UI/UX 全方位升級（2026-12-26）**：
      - **設計系統與 Dark Mode 工藝**：補齊 Tailwind v3 失效 Token（`shadow-2xs/xs`、`backdrop-blur-xs`、`border-3`、`scrollbar-none`、純 CSS `animate-in`）；導入 `Plus Jakarta Sans` + `Noto Sans TC`、`tabular-nums`、全域 `:focus-visible`、深色主題眩光清零與動態 `<meta name="theme-color">`。
      - **SEO / PWA / 無障礙**：補齊 OG/Twitter Meta、CSS 品牌載入骨架（`#ltp-boot-shell`）、繪製前深色防 FOUC、`public/robots.txt`、PWA `shortcuts` / `maskable`、Skip-to-Content、`<main id="main-content">`、動態 `document.title` 與 `BuildFooter` 信任頁腳（隱私權條款＋快捷鍵）。
      - **規劃器／地圖／財務介面精煉**：桌面 Hero 標題滿寬＋`⋯` 收合選單並修復預算進度條漏算手動記帳；商業級 Onboarding 歡迎頁＋**4 套漸層精選範本（新增首爾 4 日潮流美食之旅）**；地圖浮動工具列收斂為單排＋`圖層` Popover；時間軸加入垂直連接線與滿寬標題卡片；周遊券 `0 張` 預設收合讓 3 張 KPI 置頂首屏；新增 **`⌘K` 快速跳轉指令面板 (`CommandPaletteModal`)** 與 `⌘J` AI 快問晶片。
  11. **API & MCP 2025-06-18 商業級強化升級（2026-12-26）**：
      - **REST API 標準化**：全端點導入 `X-Request-Id`、`X-API-Version: 0.5.1`、統一錯誤結構 `{ error, code, requestId }`、CORS `Expose-Headers` 完整暴露；`GET /api/v1/ingest`、`GET /api/v1/export`、`GET /api/v1/trips/:channel/ops` 與 `GET /api/v1/openapi.json` 支援 **`ETag` / `If-None-Match` → `304 Not Modified`**；完整補齊 OpenAPI 3.1 `components.schemas` 與標準錯誤回應。
      - **MCP Server 升級（`2025-06-18` · 19 → 21 Tools + Resources + Prompts）**：支援 `2025-06-18` / `2025-03-26` / `2024-11-05` 向下協商、`GET`/`DELETE /mcp` → `405`、Notification → `202`；全部 21 個工具附標準 `annotations` 與 `structuredContent`；新增 **`batch_upsert_places`**（單次 Revision 批次排程）與 **`get_trip_health`**（唯讀行程健檢）；新增 **5 種唯讀 MCP Resources (`trip://{channel}/...`)** 與 **4 組專家 MCP Prompts**。
      - 全倉自動化驗證達 **100 Suites / 407 Tests PASS（`71.48%` lines）**、Playwright E2E **27/27 PASS**、`npm audit --omit=dev` **0 vulnerabilities**。
  12. **智慧起訖點導航 × 多階段定位、Wave 1–4 模組化瘦身與深度 Code Review 修復（2026-12-26 ～ 2026-12-27）**：
      - **智慧導航與自動定位**：`transitousService.js` 支援 `→`/`->`/`=>`/`>` 路線卡拆解與雜訊清洗；`navigationLinks.js` 支援單站／起訖導航與「從上一站出發」（含無座標 `A → B` 上一站自動取終點 `B`）；`placeSearchService.js` 強化繁中→日文新字體、單字 `站→駅` 與 `buildGeocodeQueryQueue`，並為 `enrichPlaceWithWikipedia` 補上離線短路。
      - **Wave 1–4 `@shared` 收斂與巨型元件模組化**：新增 `sharedFinance.js`（由 `@shared` 統一匯出）；`mcpHandler.js`（`1,752 → 968` 行）拆出 `mcpSchemas.js` / `mcpAnalytics.js`；`jsonTripImportService.js` 抽離 `entityNormalizers.js`；前端拆出 `useEditPlaceModalState.js`、`TaxFreeTrackerCard.jsx`、`ExpenseListItem.jsx`、`SettleUpModal.jsx`、`SystemStatusModal.jsx`、`EditTripModal.jsx`；`DayPlanTimeline` 5 個重型 Modal／視圖改採 `lazyWithRetry()` + `ui-vendor` 分包，使 `index-*.js` 降至 **`457.70 kB`**、`SplitPlannerView-*.js` 降至 **`226.05 kB`**，PWA Precache 精簡至 **`70 entries` (`2,391.99 KiB`)**。
      - **P0–P2 深度 Code Review 修復與安全強化**：修復 `DayPlaceCard` 路段模式選單 `data-leg-picker-root` 無法點擊與 `AccessibleModal` 輸入框失焦（`onCloseRef`）；修正 `jsonTripImportService` 保留 `settlementLogs.transactions`、`data.packing`、`trip.baggageAllowance` 及景點 `status`/`cancelled`/`googleEnrichedAt`；跨日移動同步更新 `sourceDate`；修正 `useEditPlaceModalState` Null-Island `(0,0)` 誤查與競態；`CostManager`／`LiveTripCompanionView` 對齊 `baseAmount` 與 `shares`、防雙擊鎖、動態 `baseCurrency`、限縮一鍵結清與深色模式對比；`taxFreeCalculator` 排除已取消項目；`sharedFinance` 新增 `parseOptionalDayIndex` 與去重 `buildBalancedShares`；MCP 全面排除未排程 `dayIndex: null` 滲入 Day 0、`batch_upsert_places` 支援 `dayIndex` 改日與 ID 去重、`patch_item` 嚴格驗證 `dayIndex`、`add_expense` 區分 `paidBy` 並排除已取消、`computeBudgetSummary` 正確換算非 TWD `totalExpenseTWD` 且不重複除匯率、`computeTripHealth` 排除已取消住宿；Worker `sharedUtils.js` 新增 `readJsonBodyWithLimit` 防 chunked DoS 套用至 `aiRoutes.js` 與 `authAndTripsRoutes.js`。
      - **CI/CD 與測試覆蓋率躍升**：`deploy.yml` 改跑 `npm run test:coverage`、`deploy-cf-pages` 補 `cache: 'npm'`、三份 workflow Playwright 安裝補 `sudo env "PATH=$PATH"`、`e2e-smoke.yml` 補失敗 artifact 上傳、`package.json` 強化 `lint:worker` 規則；新增 `ingestApiServiceExtended.test.js`、`routeServiceExtended.test.js`、`uncoveredServicesCoverage.test.js` 與 `codeReviewFixes.test.jsx`，最終達 **105/105 Suites · 452/452 Tests PASS（Lines `76.11%` / Stmts `71.96%` / Funcs `70.91%` / Branches `60.24%`）** 與 Playwright Chromium E2E **27/27 PASS**。

---

## 🚀 v0.5.0 (Beta) — 五大智慧規劃、全景時間軸重構、資安審計加固與全棧模組化

- **發布日期**：2026-12-03 ～ 2026-12-04
- **定位**：**Pre-1.0 公開測試版（Beta）**，100% 向下相容既有 IndexedDB v5 與 D1 頻道資料（所有新欄位皆為可選屬性）。
- **核心亮點**：
  1. **五大智慧規劃核心功能（#1 / #2 / #3 / #4 / #8）**：
     - **停留時間連動「骨牌式時間軸重算」（#1）**：景點支援 `durationMin` 快選（`30/60/90/120` 分＋自訂），工具列新增 **「⏱️ 依停留重算」**（鎖定點不動並重置錨點、撞期亮橘燈、全程支援 `Ctrl+Z` 復原），同步升級時間緊湊警示納入停留耗時與可捲動暗色編輯 Modal。
     - **雨天／臨時備案 Plan B ＋ 旅伴去重投票（#2）**：單景點可掛載折疊式 **「☂️ Plan B」** 清單（無備案零視覺佔用），支援 👍 旅伴去重投票與 **「⇄ 切換為主行程」** 一鍵無損對調（保留原時間與鎖定狀態，`Ctrl+Z` 復原）。
     - **貼文章／公開 URL「AI 批次抽景點」（#3）**：後端新增 `POST /api/v1/ai/extract-places`（Workers AI 萃取最多 25 筆＋逐跳 `redirect: "manual"` SSRF 防護＋200 KB 串流截斷＋防反爬引導），整合於「匯入匯出 → 景點匯入」與「Collections 口袋庫」，支援 `1100ms` 限速 Nominatim 定位、進度條取消與未定位保留。
     - **景點營業時間＆公休日離線預警（#4）**：雙態相容既有 OSM `opening_hours` 字串與結構化欄位，支援 `24/7`、跨夜營業（`18:00–02:00`）、每週公休日與免費 OSM Overpass 自動查詢（7 天快取、3.5 秒逾時降級）。
     - **天氣穿搭建議連動行李 ＋ 交通周遊券回本計算機（#8）**：`weatherService` 補齊 `wmoCode`，點擊每日天氣徽章展開分層穿搭建議與「一鍵加入行李清單」（依 `itemName` 去重寫入 `packingRepo`）；財務中心新增 `TransitPassCalculator` 多張周遊券試算（同步修復 `CostManager` 既有行內預算儲存 Bug，並完整納入 JSON 匯入匯出保留）。
  2. **旅程全景時間軸（Trip Panorama Timeline）全面升級（Phase 1–3 ＋ 審查修復 B-01 ～ B-08）**：
     - 改為 **頂部緊湊摘要條＋下方滿寬可折疊卡片**，解放雙欄模式 224px 寬度並補齊全元件 Dark Mode；超支時顯示真實百分比（如 `150% · 超支`）並支援 `Escape` 取消編輯。
     - **UTC 連續日曆骨架 (`useTripSchedule.js`)**：補齊中間自由日與 `stayingHotels`（續住飯店），長天期外站票（> 45 天或空白 > 7 天）自動折疊間隔條防 DOM 爆炸；區分「自由日」與「此日項目已篩選隱藏」。
     - **登機證風格 `FlightItem`**：呈現跨時區真實飛行時長（未填抵達時間絕不捏造 2 小時）、紅眼跨夜 `+1` 自動推算、轉機等候膠囊與 Inline `⋯` 管理列（顯示可讀 `tripLabels`、不受 `overflow-hidden` 裁切）。
     - **雙向地圖連動與每日行程整合**：修復雙入口（`SplitPlannerView` / `TabContent`）飯店與趟次地圖定位、手機 `<1024px` 自動切換至地圖視圖；依**絕對日期（`YYYY-MM-DD`）**掛載當日景點摘要與「每日行程 Day X →」跳轉，並支援景點名稱本地搜尋與空狀態 CTA。
  3. **全棧架構與資安審計 8 項修復（F-01 ～ F-08）**：
     - 抽出 `cloudflare-worker/lib/authGuard.js` 落實 `role === "user"` **Fail-Closed RBAC**（預設 `allowedChannels: []`），全數 12 條傳統路由與 `mcpHandler.js` 改走 `checkTripMemberAccess` 並校驗 `channels` 表防搶佔（F-01 / F-02）。
     - 重寫 `d1ApplyTripOps` 為條件式原子 SQL CAS（`WHERE version = ?` / `INSERT OR IGNORE`、`RETURNING revision`、`MAX_OPS_PER_BATCH = 80`）（F-03）。
     - 前端 `autoPushSyncService` ＋ `TrekHeader` 納入 `STORES.TRIPS`、追蹤 `_remoteVersion`/`baseVersion`，遇 `409` 觸發 `ConflictResolutionModal`、離線自動入列 `syncOutbox`（F-04 / F-05）。
     - `.github/workflows/deploy.yml` 設 `cancel-in-progress: false` 並加入 `/api/v1/health` 部署後冒煙驗證；升級 `qs@6.17.1` 達成正式依賴 **0 vulnerabilities**（F-06 / F-08）。
  4. **後端 Worker SSOT 架構收斂、MCP 秒同步與前端效能／技術債清償**：
     - **D1 唯一主庫 SSOT (`trips + trip_items`) ＋ MCP WebSocket 秒同步**：所有 `/ingest`、`/mcp`、`/ops` 與 Email Workers 統一寫入 `trips + trip_items`（零 `channels.payload_json` 雙寫，永久解除 1 MB 單列上限）；MCP `patch_item` / `add_activity` / `delete_item` 改發 `op_applied` 廣播，前端 `autoPushSyncService.applyRemoteOps` 強制對齊本機 `boundTripId`、即時更新 `DataContext` 並原地刷新 `place_<actId>` 卡片（附回前景自動補齊）。
     - **資安與資料完整性深化加固**：封鎖 Magic Link `redirectOrigin` Open Redirect 釣魚漏洞、強制 `GOOGLE_CLIENT_ID` Fail-Closed、修補新頻道併發雙 `owner` 競態與邀請碼併發名額外洩、離線 `syncOutbox` 完整保留並補送 `deleteOps`、`CostManager` 接入 `calculateSettleUpReport` 外幣精度與不平衡警示、R2 上傳失敗防孤兒檔＋每週 Cron 孤兒對帳清理。
     - **模組拆分與 Bundle 瘦身**：Worker 重構為 **18 檔案 ESM 模組**（`d1Storage.js` 抽離 `kvLegacyReplay.js`、`d1SubKeysRepo.js`、`types.js` 並納入 `npm run lint:worker`；`d1ApplyTripOps` 升級前置檢核＋單批原子 CAS）；前端對 `CostManager`、`PackingAndTodoManager`、`ExportImportModal`、`TeamAuthModal` 實作 `React.lazy` 並獨立 `recharts` chunk，主入口 `index-*.js` 由 `1,469 KB` 大幅瘦身至 **`829 KB`（-43.5%）**。
     - **地點搜尋雙引擎升級與全地圖修復**：`placeSearchService` 升級 Photon + Nominatim 雙引擎融合與去重排序、`AddPlaceModal` 3 分頁連續新增、`CollectionsView` 富資訊氣泡與 `AtlasView` 移除已造訪國家（`status: 'excluded'`），並徹底修復 `DayPlanTimeline` Undo/Redo 卡死與 `TeamAuthModal` 401 問題。

---

## 🚀 v0.4.2 (Beta) — 旅程與雲端頻道 1:1 自動綁定、雲端旅程探索與 8 項競態安全加固

- **發布日期**：2026-12-03
- **發布類型**：Pre-1.0 Beta Minor Update（100% 向下相容 `v0.4.1`，既有主旅程自動繼承原同步頻道）
- **重點交付**：
  1. **旅程與頻道 1:1 自動綁定 (`Trip.syncChannel`)**：新增 `channelSlug.js`（50+ 熱門城市中→英轉寫、英文／年份推導、碰撞 `-2` 去重）；新建旅程預設勾選雲端同步並自動開通專屬頻道，切換旅程時頂部狀態膠囊、Auto-Push、Durable Object WS 與 RBAC 頻道自動同步切換。
  2. **純本地草稿安全隔離**：未綁定 `syncChannel` 之草稿旅程自動暫停 Auto-Push 與 WS 連線（顯示「本地模式」膠囊並支援一鍵開啟同步），`App.jsx` 開頁自動拉取亦自動略過草稿，徹底杜絕跨旅程誤覆蓋；複製旅程與匯入分享副本強制清空 `syncChannel`。
  3. **「☁️ 雲端其他旅程」一鍵拉取與 `GET /api/v1/channels?meta=true`**：後端以 SQLite 原生 `json_extract` 聯集查詢 `channels` 與 `trips` 兩表，並依 `admin` / `subkey` / `user` 嚴格過濾權限；前端展開 `TripSwitcher` 自動按需探索（60 秒快取），點擊以 `merge + new + withRemoteSyncGuard` 安全拉取不覆蓋他趟訂票。
  4. **MCP `list_channels` 子金鑰安全過濾**：子金鑰透過 Cloudflare MCP Portal（如 Gemini / Claude）呼叫 `list_channels` 時僅回傳已授權頻道，不再回 `403` 且絕不洩漏未授權頻道（**34 Suites / 128 Tests**、OpenAPI `0.4.2` 31 個端點）。

---

## 🚀 v0.4.1 (Beta) — Cloudflare 11 Bindings、Workers AI 機票解析、整合帳號選單與全站三語完成

- **發布日期**：2026-12-03
- **發布類型**：Pre-1.0 Beta Minor Update（100% 向下相容 `v0.4.0`，全數支援 Cloudflare Workers Free Plan）
- **重點交付**：
  1. **Cloudflare 11 Bindings 全棧升級**：完成 `CF_VERSION_METADATA`、原生雙級 Rate Limiter（`AUTH 20/60s` + `API 120/60s`）、`DailyDigestWorkflow` 耐久推播工作流，以及 `TRIP_SEARCH` AI Search 單頻道 R2 憑證檢索（含 MCP 第 13 個工具 `search_trip_docs`）。
  2. **票券 PDF 雙層智慧解析**：`pdf.worker.min.mjs` 改為 Vite 本地打包、修正 `check-in` 誤判飯店與多語日期／機場 Regex，並串接 Workers AI `/api/v1/ai/parse-booking` 與審核視窗微調。
  3. **整合式「帳號與雲端」選單**：將團隊登入（Google RS256 / Magic Link）與 Google Drive & 日曆漸進授權合併為單一下拉入口，自動帶入 Gmail `hint` 並支援精準登出。
  4. **地圖搜尋體驗與三語 i18n 補齊**：關閉搜尋氣泡自動清除臨時標記；補齊 `ExportImportModal` 全部 6 個分頁與系統狀態視窗之繁中／英／日三語字典（**33 Suites / 122 Tests**、OpenAPI `0.4.1` 31 個端點）。

---

## 🧪 v0.4.0 (Beta) — 多租戶即時協作、列級併發引擎與商業級體驗升級

- **發布日期**：2026-12-02
- **發布類型**：Pre-1.0 Beta Milestone（向後相容既有資料與 Master / Sub-Key 憑證）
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
| **Cloudflare D1** | Migrations `0001` ～ `0008`（共 9 份） | CI 自動執行 `npm run check:migrations` 與 `wrangler d1 migrations apply --remote` |
| **Cloudflare Bindings** | `SHARED_TRIPS` (必備)；`TRIPS_DB`、`TRIP_MEDIA`、`AI`、`TRIP_ROOMS`、`ANALYTICS` (選配條件式) | 未設定選配項目時自動優雅降級，不阻斷服務 |

---

### 3. 升級檢查清單 (Upgrade Checklist · v0.4.x → v0.5.1)

1. **D1 資料庫遷移**：確認執行 `0003_phase1_quotas.sql` ～ `0006_invite_trip_binding.sql`（透過 GitHub Actions 部署會自動執行）。
2. **Analytics Engine（選配）**：若需遙測指標，請於 Cloudflare Dashboard → **Analytics Engine** 建立 Dataset `light_trip_metrics`（Binding `ANALYTICS`），並於 GitHub Repository Variables 設定 `ENABLE_ANALYTICS_ENGINE=true`。
3. **First-Party Cookie 網域對齊（推薦）**：將 GitHub Variable `VITE_FLIGHT_PROXY_URL` 更新為與前端同主網域之 Custom Domain（例如 `https://trip-api.<domain>`）。
4. **多租戶選配 Secrets（於 Cloudflare Worker Settings）**：
   - `GOOGLE_CLIENT_ID`：啟用 Google OAuth 嚴格 `aud` 驗證。
   - `JWT_SECRET`（選填）：獨立 HS256 簽章金鑰（未設時回退 `MEDIA_SIGNING_SECRET` / `API_SECRET_TOKEN`）。
   - `TURNSTILE_SECRET_KEY`（選填）：強化 Magic Link 與匿名 `/share` 防機器人保護。
5. **部署後冒煙驗證**：
   - `GET /api/v1/health` → 確認 `"ok": true`、`"version": "0.5.1"` 與預期 Bindings 皆為 `true`。
   - `GET /api/v1/auth/me` → 確認回傳 HTTP `200` (`{"authenticated":false,"user":null}`)。
   - `GET /api/v1/openapi.json` → 確認 `"version": "0.5.1"` 且包含全部最新端點（含 `/api/v1/ai/extract-places`、`/api/v1/trips/:channel/invite-link` 與 `/api/v1/invites/accept`）。
   - 開啟前端首頁頁腳 → 確認顯示 `Light Trip Plan v0.5.1` 且狀態為「已為最新版本」。

---

### 4. 回滾策略與 D1 Time Travel 復原 SOP (Rollback Plan · RTO < 15 分鐘)

- **Worker 程式碼秒級回滾**：透過 Cloudflare Dashboard → Workers → **Deployments** 或執行 `cd cloudflare-worker && npx wrangler rollback` 秒級切回前一穩定版本；`0003` ～ `0005` 為純新增資料表（Additive Migrations），回滾舊版 Worker 不會造成資料損毀。
- **D1 資料庫 Time Travel 時間點還原（防誤刪／資料損毀，F-06）**：
  1. 查詢還原目標書籤：`npx wrangler d1 time-travel info light-trip-plan-db --timestamp="<ISO8601 UTC 時間>"`
  2. 執行還原：`npx wrangler d1 time-travel restore light-trip-plan-db --bookmark="<BOOKMARK_ID>"`
  3. 還原後以 `GET /api/v1/health` 與關鍵頻道 `GET /api/v1/trips/<channel>/ops` 核對資料完整性。
- **前端回滾**：透過 Cloudflare Pages Deployments 一鍵 Rollback，或重跑上一版 GitHub Actions `deploy-pages`；使用者端頁腳 `BuildFooter` 偵測到 `version.json` 變更後可一鍵清除 PWA 快取。

---

### 5. 已知限制與營運注意事項 (Known Limitations)

- **Free Tier Cron 批次上限**：為遵守 Workers Free CPU 預算，每日 08:15 推播單次最多處理 20 個活躍頻道（`MAX_CRON_CHANNELS_PER_RUN = 20`）；若超過 20 個活躍團隊頻道，建議升級 Workers Paid 並調高上限或分批排程。
- **R2 單頻道配額**：預設每頻道媒體上限 `50 MB`（單檔 `10 MB`），超限將回傳 HTTP `413`；大於 10MB 之影片或憑證請改用 Google Drive 500MB 斷點續傳。
- **離線與即時協作衝突**：若兩位編輯者於離線狀態修改**同一筆**景點欄位，重新上線後將觸發單筆 CAS 衝突保護並提示使用者選擇保留版本；修改**不同筆**景點則完全自動合併零衝突。
