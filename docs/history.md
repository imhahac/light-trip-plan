# 📜 版本升級紀錄 (Upgrade History · `docs/history.md`)

本文件集中記錄 **Light Trip Plan** 之重大架構演進與功能升級里程碑；正式版本發布說明、升級／回滾檢查清單與最終使用者操作指引請參閱 [release-notes.md](./release-notes.md) 與 [user-guide.md](./user-guide.md)，最新部署與 API 規格請以 [README.md](../README.md)、[deployment.md](./deployment.md)、[api-guide.md](./api-guide.md) 與 [cloudflare-deploy.md](./cloudflare-deploy.md) 為準。

---

## v0.5.1 (Beta) — 商業級 24 項新功能全方面升級（Wave 1–4 · F01–F24 · MCP 34 Tools） · 2026-12-31

- **永久規範與商業標準落盤**：新增根目錄 [AGENTS.md](../AGENTS.md)，收錄商業級品質門禁與 22 條一句話踩雷鐵律。
- **Wave 1（F01–F06）**：在地語言一鍵朗讀 (`detectPlaceSpeechLang`、`DayPlaceCard`、`TaxiCardModal`)、今日戰情膠囊 (`TodayCockpitStrip`)、每日消費節奏儀表板 (`computeDailyBudgetPace` `@shared`＋`mcpAnalytics`)、離線 WakeLock 亮屏票券卡 (`SmartPassFullScreenModal`)、一次性 4h TTL 集合點 (`MeetingPointModal`＋JSON 對稱＋MCP)、搶票開搶倒數 (`BookingCountdownWidget`＋JR 新幹線 `-30d 10:00 JST`＋MCP)。
- **Wave 2（F07–F12）**：多日文字行程離線拆日＋Worker `POST /api/v1/ai/parse-itinerary`、免 CASA 確認信拖放解析中心 (`BookingDropzoneModal`)、購物＆代購願望清單 (`ShoppingListPanel`＋免稅湊單＋轉支出＋JSON 對稱)、景點卡片內嵌 `👍` 投票與純文字留言串、起飛當日航班追蹤連結、長輩／極簡大字模式 (`easyMode`)。
- **Wave 3（F13–F18）**：零成本三層瀑布縮圖 (`placeThumbnailService`)、雜誌風 Travel Book 排版 (`TripBrochureModal`)、Excel 多工作表財務報表 (`financeReportExporter`)、行前待辦旅伴分工篩選與分類、500m 順路雷達 (`nearbyRadarService`)、延誤／雨天應變重排 (`scheduleRecovery`，保護 `isLocked` 節點)。
- **Wave 4（F19–F24）**：10 大精選路線範本與去個資脫敏器 (`publicTemplatesCatalog`＋`privacySanitizer`＋`POST /api/v1/templates/:id/clone` 計數與 `canDelete` 刪除權限)、`?recap=` 動態足跡播放器、SSRF/HMAC Webhook 模組 (`webhookService`，`meeting_point.shared` 改採前後差異比對避免誤觸發)、PWA Web Share Target (`vite.config.js`＋`shareTarget`)、MCP 2.0 擴充至 **34 Tools**（新增 `manage_collections`、`manage_vacay_leaves`、`manage_atlas_bucket` 個人全域 CRUD、`get_global_collections` 對齊 `user_global_items`、`add_journal` 支援 `photos` 與 `syncToGlobal`、`list_journals` 支援 `scope: channel|global|all`）、離線 Auto-Journal 草稿產生器 (`autoJournalBuilder`)。
- **全站四大領域清零加固（2027-01-02）**：前端 `AiPlaceExtractorPanel` 正式接線 `POST /api/v1/ai/parse-itinerary`（含離線/認證優雅降級）、移除死碼 `syncFromAirTrail`、`PublicTemplateMarketPanel` 對齊 `canDelete` 與三語系、`ElevationProfileChart`／`SettleUpModal`／`RecapPublishModal`／`OfflineEmergencyCardModal`／`TripBrochureModal`／`ReservationManager`／`DayTransitPanel` 補齊 `dark:`、`readOnly`、`aria-label` 與三語系，並新增 `aiPlaceExtractService`、`gdprAndRecapServices`、`PublicTemplateMarketPanel` 與剩餘視圖 smoke 單元測試。
- **LINE 推播與 Webhook 雙軌整併（方案 A · 2027-01-02）**：`sendLinePushMessage` 擴充支援可選 `targetTo`，Webhook 選用 `provider: "line"` 時免填 URL 與 HMAC Secret，直接共用 Worker `LINE_CHANNEL_ACCESS_TOKEN` 並支援預設 `LINE_USER_ID` 或每趟旅程指定 LINE 群組（`C...`）／個人（`U...`）ID；`preFlightReminder` 與即時 `flight.alert` 對預設 `LINE_USER_ID` 自動防重複推播。
- **驗證門禁**：`npm run lint` **0/0**、`npm run test:coverage` **107 Suites / 471 Tests PASS（Lines `76.2%` / Branches `60.19%` / Statements `72.01%` / Functions `71.57%`）**、`npm run build` clean（PWA Precache **`73 entries · 2,502.09 KiB`**）。

---

## v0.5.1 (Beta) — 全棧升級、多租戶協作深化、Google 雙向同步、手機 UX v2、智慧導航與定位、Wave 1–4 模組化及深度 Code Review 修復 · 2026-12-07 ～ 2026-12-27

- **Phase 1（U1 / U2 / U3）**：升級 Workers AI 預設主力至 `@cf/google/gemma-4-26b-a4b-it`，補齊 AI 6 輪對話記憶、防 Prompt Injection、飛行中切換行程防串台、Gemini `systemInstruction` 嚴格角色交替、4 階段進度提示；`/api/v1/ai/parse-receipt` 升級 Gemma 4 多模態 Data URI（Magic Bytes MIME 判別 ＋ 舊視覺模型降級 ＋ 品項／免稅 `notes`）；全面導入 `lazyWithRetry` ＋ `en.json`/`ja.json` 零閃爍按需載入，首屏主包由 **878.4 KB 壓至 ~402 KB**。
- **Phase 2（F1 / F2 / F3 / F6）**：實作成員分帳連動與個人版 PDF 手冊／`.ics` 匯出；雨天（≥ 60%）Plan B 預覽勾選與 `Ctrl+Z` 原子批次切換；輕量離線旅遊包（穩定 Cache Key 免疫 24h R2 簽名過期 ＋ 離線計程車地址卡）；本地 0 成本 5 大規則行程健檢引擎（含複合公休日偵測、不同成員分組豁免、嚴格經緯度防 `(0,0)` Null Island 誤報、交通轉乘豁免與跨午夜修正）與按需 AI 修正建議。
- **Phase 3（U4 / U5 / U6 / F4 / F5）**：`DayPlanTimeline.jsx` 抽離 7 大元件／Hook（`DayPlaceCard`、`useDayTimelineActions`、`DayTabsStrip`、`DayTimelineToolbar`、`DayTransitPanel`、`PlaceAlternativesPanel`、`RainyPlanBBanner`），並抽離 `CostMemberFilterBar` 與 `ExportTabPanel`；建立前後端共用純函式 `cloudflare-worker/lib/sharedPure.js`（`@shared`）；MCP Server 擴充至 **17 工具**；改採 **雙 Cron 多工排程**（`15 0 * * *` 每日推播 + `0 * * * *` 每小時登機前 24h/3h IATA 時區提醒並於每週日 03:00 UTC 共用清理，省下 Free 帳號 Cron 配額）；新增 Playwright E2E 煙霧測試與非阻斷 CI。
- **Phase 4（多租戶協作實戰加固 · 2026-12-08 ～ 2026-12-09）**：
  - **一鍵行程邀請連結與三模式分享**：D1 新增 `0006_invite_trip_binding.sql`、`POST /api/v1/trips/:channel/invite-link` 與 `POST /api/v1/invites/accept`；`ShareButton` 升級三模式明確區分（團隊協作邀請／即時唯讀觀看含停用鈕／30 天靜態快照含 `places`）並補齊三語系與 Safari 複製；CI 自動注入 `GOOGLE_CLIENT_ID`。
  - **三層成員撤銷即時淨化與 SSOT 認證解析**：`TripRoomDO` 新增 `POST /revoke-member`（推播 `member_revoked` 並關閉 `4003`）、`DELETE /members` 保護 `owner_id`；新增 `revokedChannelPurge.js`（9-Store 級聯淨化，保護純本地草稿與擁有者行程）；抽出 `resolveSyncAuthContext()` 統一全站 Token/Cookie 優先序、`/api/v1/channels` 納入 `trips.owner_id` 並回傳 `authRole`、支援 `401` 自動回退 Cookie、`authGuard` 對齊 `legacy_channel`。
  - **整備中心 R2 附件跨裝置同步與同步去重／日期自癒**：Worker 新增 `GET /api/v1/media?channel=...`，`PackingAndTodoManager` 自動同步 JPEG/PNG/WebP/PDF/GPX 至 R2；`jsonTripImportService` 首次匯入保留原 ID、合併依內容鍵自癒重複項目、3 層優先序日期推導、`resolveDayIndex` 日期優先重算，以及 `DayPlanTimeline` 超界 `dayIndex` 自動歸位自癒。
  - **統一旅程成員中心 (`TripMembersModal` / `tripMemberService.js`) 與 MCP 規則全面統一**：旅程橫幅新增獨立「👥 成員」中心整合同行旅伴雙軌模型（`members` + `memberProfiles`）、雲端 RBAC 與一鍵邀請，實作防撞名全旅程級聯改名（含 `settlementLogs` 與 `expenses.shares`）、軟移除、全站工作台雙向回寫與公開分享／直播強制剝離 `memberProfiles` 防 Email 外洩；MCP 補齊 `initialize.instructions`、`add_place(date)` 時間序插入與去重、`patch_item(trips)` 修復、消除 D1 `days[].places` 舊快照遮蔽與外部活動秒級連動 `places`。
- **Phase 5（擁有者命名空間 ＋ 免 Key 航線地圖 ＋ Pay-as-you-go Google Maps 按需代理 · 2026-12-10 ～ 2026-12-15）**：
  - **行程／頻道擁有者命名空間 (`<ownerSlug>-<tripSlug>`)**：`channelSlug.js` 支援 Email 前綴推導與防重複拼接；`auth.js` 支援 Master Token 同時攜帶 `ltp_session` Cookie 安全解析 `sessionUserId` 自動寫入 `trips.owner_id` ＋ `trip_members(owner)`；`/api/v1/channels?meta=true`、`TripSwitcher`、`TrekHeader` 與 MCP `list_channels` 全面補齊 `ownerName` / `myRole` 歸屬辨識（Admin 檢視他人頻道不誤標為「我的」）。
  - **前端零 Google Key 與 `TripMap.jsx` MapLibre GL 升級**：`TripMap.jsx` 改採 `MapLibreView` 內嵌 `MAP_STYLES[0]`（Esri 街圖）＋ `style.load` / `ResizeObserver` 防轉圈卡死；`deploy.yml` 全面清空 GitHub Pages 與 `trip.imcloud.dev` 前端 `VITE_GOOGLE_MAPS_API_KEY`。
  - **Cloudflare Worker Pay-as-you-go 防爆代理 (`mapsProxyRoutes.js`)**：實作 `/api/v1/maps/quota`、`/places/search`（Pro 4,000/月）、`/places/enrich`（Enterprise 850/月，獨立 `googleRating` 保留多時段 `ranges` 與 `googleMapsUri` 白名單防 XSS）、`/routes/transit`（Routes Transit 8,000/月，色票驗證與過去時間防呆）；採 Edge Cache ＋ D1 `WeakSet` 月／日雙層 **Fail-Closed** 配額護欄。
- **2026-12-15（手機端體驗大改造 ＋ 8 項深度優化 ＋ 6 大高價值差異化新功能 ＋ MCP 19 Tools）**：
  - **手機端零破版與地圖零白屏**：修復 `< lg` 地圖白屏、子分頁直排、Hero 按鈕裁切與底部導覽直切地圖，新增地圖底部 Peek 景點卡與 Playwright 390px E2E 回歸測試。
  - **8 項深度優化**：清除舊前端 `VITE_GOOGLE_MAPS_API_KEY` 分支、補齊成員中心 4 項邊界修復、雲端下拉 Google Maps 配額儀表板、`AddPlaceModal` 按需 Google 搜尋、Google 轉乘摘要持久化＋一鍵車資記帳、離線 Outbox 狀態透明化與一鍵補送、日期平移後自動公休日健檢。
  - **6 大高價值差異化功能 & MCP 19 Tools**：實作「今日隨身卡片模式」、「景點 ↔ 憑證離線秒開抽屜」、「日韓泰指指通＋JPY ¥5,500 免稅計算機＋行李限重配額」、「一鍵套用範本換日期」、「多圖截圖 Gemma 4 Vision 批次抽景點」、「嚴格白名單互動旅途回顧頁 `?recap=`（`0005_recap_links.sql` 防 IDOR/PDF 外洩＋撤銷 410）與 9:16 限動海報」；MCP 同步升級至 **19 Tools**（新增 `list_journals`/`add_journal` 與憑證／免稅欄位）。
  - **實戰穩定性、PWA 防白屏、批次同步與成員中心加固（2026-12-15 晚間）**：
    - **智慧最佳化與路網時間算法修復**：`tspService.js` 強化無座標防呆與起點鎖定、`routeService.js` 回傳逐段 `legs`、`placeDurationCascade.js` 優先採用實測轉乘／路網耗時（18 km/h 市區保底）並於 `useDayTimelineActions` / `DayPlanTimeline` 即時同步路網卡片；補齊 `placeItemRepo.getAll()`。
    - **PWA 發版過期 Chunk 與全白畫面 4 層自癒**：升級 `lazyWithRetry.js`（解除舊 SW ＋ 清除非票券快取並保留 `ltp-offline-pack-v1` ＋ `?_refresh` 強制重載）、`main.jsx` 攔截 `vite:preloadError`、`ErrorBoundary.jsx` 改顯友善新版本更新卡；新增 `index.html` 零依賴內建啟動守衛、`public/_headers` 防快取標頭與 `vite.config.js` `navigateFallbackDenylist`，根治 Cloudflare Pages SPA fallback 回傳 `text/html` 導致入口腳本被阻擋的全白問題。
    - **批次寫入 `saveBatch` Auto-Push 全面閉環**：`db/index.js` 抽出共用 `putItemsBatch()` 於 `tx.done` 後逐筆派發 `treklite:local-mutation`（遵守 `withRemoteSyncGuard` 零 Echo-Loop），補齊一鍵套用行李範本、一鍵結清債務、景點拖曳排序／2-opt／停留重算等 7 個 Repository 的自動雲端同步。
    - **旅程成員範圍隔離、內外計數統一與孤兒舊標籤清理**：`memberFilter.js` 新增 `filterItemsForTrip()` 防止其他歷史旅程票券／活動汙染成員清單；`SplitPlannerView.jsx` Banner 成員數統一對齊正式 `activeTrip.members`；`TripMembersModal.jsx` ＋ `tripMemberService.js` 新增未列管舊標籤偵測與一鍵「納入名單／合併至現有成員（`allowMerge`）／清除標籤」。
- **2026-12-16（旅遊指指通 4 語 × 68 句、全站三語 i18n 連動與原生離線語音發音）**：
  - **語料庫與分類全面擴充 (`travelPhraseCards.js`)**：由 6 句大幅擴充至 **6 大實用分類、共 68 句**（打招呼 12、餐廳 12、住宿 12、交通 12、購物免稅 10、緊急求助 10），新增 **🇺🇸 English** 成為第 4 目標語言，補齊全 68 句繁中／英／日三語母語標題、日／韓／泰羅馬拼音發音提示、泰文男／女敬語同步轉換（`formatThaiPoliteText` / `formatThaiRomaji`）與 4 層目的地自動選語推導（`detectPhraseLangFromContext`）。
  - **原生離線語音引擎 (`speechService.js`)**：串接瀏覽器 Web Speech API（`ja-JP` / `ko-KR` / `th-TH` / `en-US`）提供零成本朗讀、正常／慢速（0.75x）語速切換、泰文男／女敬語發音、iOS Safari `onend` 15 秒保底計時器、語音清單預熱與缺語音包提醒。
  - **大字卡視窗全面升級 (`TaxiCardModal.jsx`)**：完整接入三語 `useI18n()`（地址大字卡＋旅遊指指通隨 App 語系即時切換）、`wasOpenRef` 單次目的地自動預選（免疫背景同步重渲染）、新增 **⭐ 常用收藏分頁**（集中持久化於 `STORAGE_KEYS.PHRASEBOOK_PREFS`）、全分類多語關鍵字快搜、羅馬拼音開關與泰文 `♂ ครับ / ♀ ค่ะ` 切換器；全倉自動化測試擴充至 **66 Suites / 276 Tests** 全綠。
- **2026-12-16（深度審計修復 ＋ GA 90%+ 企業級全維度升級 · Phase 1–3 & M1–M5）**：
  - **深度審計 6 項修復 (`deepAuditFixes.test.js`)**：`tripShiftService.js` 於交易提交後派發 `treklite:local-mutation`；`jsonTripImportService.js` 統一 `collabItems` (`detail`/`url`/`content`) 與去重鍵；`tripDuplicateService.js` 清空孤立 `linkedReservationIds`/`linkedMediaIds`；`imageSafety.js` 新增 `sanitizeSafeHref()` 協定白名單防 XSS；`CollabPanel.jsx` 補齊 Dark Mode、三語 i18n（`collab.*`）、高對比刪除鈕與 `dataVersion` 即時刷新；`STORAGE_KEYS` 收斂所有本機鍵。
  - **GA Phase 1–3 安全、同步、財務與合規加固 (`phase1GaSecurity` / `phase2GaHardening` / `phase3GaCompliance`)**：
    - **後端安全紅線**：修復 `mapsProxyRoutes.js` `checkNativeRateLimit` 簽章與原子 D1 配額；修復 `authAndTripsRoutes.js` Turnstile 參數序、移除正式環境 `debugToken` 外洩（僅 `ALLOW_DEBUG_MAGIC_TOKEN="true"` 放行）、`/api/v1/user/global` 補齊子金鑰 `read/write` 與 64KB 上限、`live-share` 升格 `"admin"` 並新增 `/kick-viewers` DO 強制斷線；未設 `CRON_NOTIFY_CHANNELS` 時阻斷跨租戶廣播；`?api=unshorten`、航班代理與 `POST /share` Fail-Closed ＋ IPv6 ULA/憑證 SSRF 修補；`TripRoomDO` 修復已認證 `viewer` 越權、50 連線與 4KB WS 上限；`POST /mcp` 限流與 JSON 解析前 512KB 上限；`MEDIA_SIGNING_SECRET` 隔離、全站 API 安全標頭（HSTS / `X-Frame-Options: DENY` / API CSP）與 Worker 頂層 `try/catch`（`requestId` + `URIError` 400）；`recapRoutes.js` 剝離 `place.notes` 與 `allowedMediaIds` 90 筆上限防 D1 參數爆表；128-bit 邀請碼與 `d1ClearChannel` 全表＋R2 級聯清除。
    - **前端韌性、金融與 SW 瘦身**：`index.html` 啟動守衛外置 `/boot-guard.js` 並於 `public/_headers` 套用嚴格 CSP；`AI_ASSISTANT_BYOK` 遷至 `sessionStorage`；`autoPushSyncService.js` 停止時落盤 `pendingOps`、`401/403` 保留佇列、`deleteItem()` 附帶 `tripId` 防跨行程誤刪；`TrekHeader.jsx` 修復 `keep-theirs` 衝突匯入並保護待補送 Outbox 不被 Auto-Pull 覆蓋；`offlineOutboxService.js` 導入並發互斥鎖、`X-Idempotency-Key` 與 4xx 毒丸隔離；`splitCalculator.js` 導入 `SCALE=100` 整數分計算；`unifiedExpenseAggregator.js` 統一外幣預訂換算與多付款人檢核；`geoImportService.js` 新增 10MB/20MB KMZ Zip-Bomb 防護；`vite.config.js` 瘦身 SW precache（**5,213 KiB → 2,146 KiB，−58.8%**）並設 `es2020` 目標。
    - **合規、無障礙與 SRE**：新增三語《隱私權政策與服務條款》視窗（`LegalComplianceModal.jsx`）、WCAG 2.1 AA 統一無障礙對話框（`AccessibleModal.jsx` / `useAccessibleDialog`）、PII 遮罩遙測上報（`errorReporter.js` → `POST /api/v1/telemetry/client-error`）與 GDPR 自助刪帳端點（`DELETE /api/v1/auth/account`）。
  - **GA 90%+ 企業級里程碑 M1–M5 (`m1SecurityGa` / `m2DataAndFinops` / `m3SreAndGdpr` / `m4M5GaGovernance`)**：
    - **M1（認證與零信任安全）**：新增 D1 Migrations **`0007_maps_quota_usage.sql`** 與 **`0008_refresh_tokens.sql`**（共 9 支 Migration 檔，含 `npm run check:migrations` 治理檢查）；實作 30 分鐘 Access JWT ＋ 可撤銷輪替 Refresh Token（`POST /api/v1/auth/refresh`，15 秒多分頁寬限期＋重放偵測撤銷整族）與 `/auth/logout` 即時遞增 `users.token_version`；Cookie 請求強制 CSRF `Origin` 白名單；`ENVIRONMENT === "production"` 嚴格密鑰隔離與禁 `localhost` CORS；Email Worker 寄件者對 `trip_members` RBAC 檢核；前端 `navigator.locks` 單飛靜默續期。
    - **M2（資料一致性與 FinOps）**：IndexedDB `blocking()`/`terminated()`、`BroadcastChannel('treklite-db-sync')` 跨分頁唯讀同步與 `QuotaExceededError` 事件；`TrekContext` 單調遞增 `refreshSeqRef`；`d1ListChannelsForUser` 單 SQL `UNION`；Google Maps 單用戶每日配額（`MAPS_PER_USER_DAILY_LIMIT`）＋ 80% 警示；Magic Link 發信前先驗證帳號／邀請碼防 Resend 燒額度；`GET /api/v1/admin/quotas`；`<TurnstileWidget />` 接入 `TeamAuthModal.jsx`。
    - **M3（SRE 災難復原與 GDPR）**：新增 `.github/workflows/d1-weekly-backup.yml`（每週 D1 匯出 → `verify-d1-backup.mjs` 驗證 → `gzip` 歸檔 R2）與 [`docs/disaster-recovery-runbook.md`](./disaster-recovery-runbook.md)；Email Worker 零 PII 稽核日誌；刪帳自動轉移共同擁有行程或級聯清理單人行程（D1＋R2）；新增 `gdprDataExportService.js` 個人資料可攜式 ZIP 匯出。
    - **M4 / M5（架構、漸進式 TypeScript 與企業級 CI/CD）**：新增 `tsconfig.json` ＋ `src/types/trip.ts`；`googleapis` 移至 `devDependencies`；`SectionErrorBoundary` ＋ 全站剩餘 12 處 `lazy()` 全面升級 `lazyWithRetry()`；新增 `.github/workflows/pr-ci.yml`（阻斷式 PR 門禁含 `check:migrations`、安全稽核與 Playwright 桌面＋手機 E2E）與 `wrangler.toml` `[env.staging]` 環境。
- **2026-12-17 ～ 2026-12-22（Actions Node 24 升級、Google Calendar/Tasks 雙向同步、手機 UX v2、五大視角 Wave 1–3 升級與地圖標記 3 項根治）**：
  - **GitHub Actions 現代化與安全性修補**：全站工作流升級至 `actions/checkout@v7`、`actions/setup-node@v6`、`actions/cache@v6`、`cloudflare/wrangler-action@v4` 與 `FORCE_JAVASCRIPT_ACTIONS_TO_NODE24: true`；修正 `d1-weekly-backup.yml` R2 變數（`TRIPS_R2_BUCKET_NAME`）與 `verify-d1-backup.mjs` 空 SQL／0 表拒收檢查；停用舊版 `line-bot-cron.yml` 排程改由 Cloudflare Worker Cron 統一負責；修補 `mapsProxyRoutes.js` 單用戶配額前置檢查、`auth.js` Refresh Token 條件式 CAS、`teamAuthService.js` 靜默續期與 `TurnstileWidget.jsx` 監聽器清理。
  - **Google Calendar ＋ Google Tasks 雙向同步（方案 A）**：新增 `src/utils/googleSync/syncState.js`、`src/utils/googleSync/tasks.js`（每趟獨立清單、完成狀態三向合併、RFC 3339 到期日、403 自動引導補授 `tasks` 權限），升級 `calendar.js`（分頁抓取、404/410 自動重建、指紋比對略過重複寫入、待辦同步）；於 `TrekHeader` 新增同步歷史面板，於 `PackingAndTodoManager` 整合 Tasks / Calendar / Keep 快捷操作與同步狀態徽章（新增 `calendarAndTasksSync.test.js` 6 tests）。
  - **手機版 UI/UX v2 全站深度升級（iPhone `390×844` ＋ Google Pixel `412×915` / `448×998`）**：`TripCalendar` 行動端改版為高密度圓點月曆＋智慧當日行程卡＋方向鎖定手勢左右滑換月＋完整深色模式（新增 `TripCalendar.test.jsx` 5 tests）；`AccessibleModal` 支援行動端 Bottom Sheet 與計數式捲動鎖；`AiAssistantDrawer` 新增行動端捲動避讓浮球；`index.css` 補齊 `.pb-safe` / `.touch-target` / 16px 防自動放大輸入框；`playwright.config.js` 與 `pr-ci.yml` 新增 `chromium-mobile-pixel` 專案。
  - **五大視角深度審查 Wave 1 ～ Wave 3 全量落地 (`wave1Wave2Fixes.test.js` / `wave3Features.test.js`)**：
    - **Wave 1 (P0)**：修正 Google Drive 還原確認前過早覆寫 IndexedDB；新增 `fetchWithTeamAuthRetry()` 統一 401 靜默續期重試並接入 `ingestApiService` 與 `googleMapsProxyService`；補齊 `tailwind.config.js` `darkMode: 'class'`、`index.html` `viewport-fit=cover`；修復隨身模式 `freezeExchangeRate()` 與 `unifiedExpenseAggregator` 正規化；更新 `vite.config.js` Workbox 圖磚正則至 Esri ＋ OSM；加固 `e2e/smoke.spec.js` 移除假綠條件判斷。
    - **Wave 2 (P1)**：`STORES.RESERVATIONS` 全面橋接至 `TripCalendar` 與 `AtlasView`（搭配 `Intl.DisplayNames`）；`CostManager` 支援持久化即時匯率（4 秒逾時保護）、自訂匯率覆寫、`paymentMethod`（`cash`/`card`/`ic`）與 `useAccessibleDialog`；隨身模式新增目的地雙時區時鐘；`openapiSpec.js` 補齊 10 條缺漏端點達 100% 同步；移除死碼 `BottomNav.jsx` 與重複行李進度條。
    - **Wave 3 (P2)**：新增 `delayDominoService.js`（隨身模式 `+30m / +1h / +2h` 延誤骨牌順延與鎖定／打烊衝突警示）、`emergencyInfoService.js` ＋ `OfflineEmergencyCardModal.jsx`（100% 本機不入雲緊急聯絡／保險／護照卡＋一鍵 `tel:` 撥號）、`starterTemplatesService.js`（空白旅程頁 3 套熱門路線一鍵開局）、`activityFeedService.js`（`CollabPanel` 協作活動動態流）。
  - **跨區地圖標記 3 項根治與縮放回彈修復 (`MapLibreView.jsx` / `mapMarkerLayout.js`)**：新增左下角座標覆蓋狀態條（`📍 已標記 X / Y 站`）、可點擊 `⚠️ N 站缺座標` 展開補座標清單與 > 30 km 跨區縮放提示；實作選中標記置頂 (`zIndex: 40`)、重疊座標放射狀微偏移展開 (`0.00018°`)、透過 `lastFitKeyRef` 根治點擊站點地圖縮放回彈 Bug 並自動平滑 `flyTo` 至 `zoom >= 14`；補齊聚合泡泡 (`places-clusters`) 點擊自動展開（新增 `mapMarkerLayout.test.js` 2 tests）。全倉自動化測試擴充至 **80 Suites / 340 Tests** 100% 通過、`npm audit --omit=dev` **0 vulnerabilities**。
- **2026-12-23 ～ 2026-12-26（40 項前後端深度審查修復、智慧 Google Maps 搜尋、跨區地圖縮放堆疊與 CSP 修正）**：
  - **深度安全／可靠性與手機體驗修復**：修復 E2E 外部 Wikipedia 404 誤報、補齊 Cloudflare Web Analytics (`static.cloudflareinsights.com`) CSP `script-src` 放行、修正 `mcpHandler.js` 外部 MCP 改座標時自動連動 `places` 與多項前後端邊界／防呆缺陷；移除多餘硬編碼文字與跨分頁同步盲區。
  - **智慧 Google Maps 搜尋 (`buildPlaceSearchQuery`)**：點擊站點地址或位置座標跳轉 Google Maps 時，優先採用真實 `lat,lng` 或智慧清洗後的地標名稱（避免誤搜「步行約 3 分」等描述性文字）；補齊相關單元測試防回歸。
  - **Zoom 感知跨區地圖縮放堆疊 (`groupPlacesByScreenProximity` / `clusterGeographicZones`)**：針對東京／湯澤等跨區行程在低縮放層級重疊標記與誤將多站壓縮問題，改採依畫面像素距離與地理群集動態分組渲染數字徽章與點擊自動放大展開。
- **2026-12-26（商業級網站與高質感 UI/UX `/goal` 全面升級 · commit `0da6eed`）**：
  - **視覺系統、字體與深色模式拋光**：補齊 Tailwind v3 語意 Token 與微互動動畫，導入 `Plus Jakarta Sans` + `Noto Sans TC` 與 `tabular-nums` 等寬數字；全站 Dark Mode 眩光與低對比邊框清零，升級 SEO/OG metadata 與零閃爍 CSS 啟動骨架屏。
  - **核心畫面商業級打磨**：Hero 標題滿寬呈現並收斂操作至 `⋯` 選單；擴充 **4 套精選範本開局**（新增首爾 4 日）；地圖升級單排工具列＋`圖層` Popover；每日行程重塑清晰垂直時間軸與 `DayPlaceCard` 階層細節；周遊券面板預設收合並置頂 KPI 摘要；新增頁首信任與合規頁腳。
  - **高效率快捷操作與 3 語系對齊**：新增 **`⌘K / Ctrl+K` 全域指令面板 (`CommandPaletteModal.jsx`)** 與 **`⌘J / Ctrl+J` AI 助理快問晶片**；繁中／英文／日文 **1,144 個翻譯鍵 100% 對齊**；實機通過 Playwright E2E **27/27 PASS**（Desktop + iPhone 390px + Google Pixel 412px）。
- **2026-12-26（API & MCP 2025-06-18 商業級強化升級）**：
  - **REST API 可觀測性、契約與快取**：全站回應統一附加 `X-Request-Id` 並於 CORS `Allow-Headers`/`Expose-Headers` 暴露追蹤與條件標頭（防 Log Injection 消毒）；錯誤格式標準化為 `{ error, code, requestId }`；`/api/v1/ingest`、`/api/v1/trips/:channel/export`、`/api/v1/trips/:channel/ops` 與 `/api/v1/openapi.json` 全面支援 `ETag` / `If-None-Match` → **`304 Not Modified`**；`openapiSpec.js` 補齊 OpenAPI 3.1 `components.schemas`。
  - **MCP Server 升級 `2025-06-18`（21 Tools + 5 Resources + 4 Prompts）**：支援多版本協定協商（`2025-06-18` / `2025-03-26` / `2024-11-05`）、Streamable HTTP 規範（`GET`/`DELETE /mcp` → `405 Method Not Allowed`、Notification → `202 Accepted`、`MCP-Protocol-Version` 回傳標頭）；工具擴充至 **21 項**（新增 `batch_upsert_places` 與 `get_trip_health`），全工具附帶 `annotations` 與 `structuredContent`；新增 **5 個唯讀 Resources**（`trip://{channel}/...`）與 **4 個 Prompts**（行程規劃、健檢、花費稽核、隨身手冊）；新增 `apiMcpCommercialUpgrade.test.mjs`，全倉驗證達 **100 Suites / 407 Tests PASS（`71.48%` lines）**、`npm run lint` 0/0、`npm run build` clean（88 precache entries）。
- **2026-12-26 ～ 2026-12-27（Header 雙主題修正、財務精準對帳、WebKit E2E、智慧起訖點導航 × 多階段定位、Wave 1–4 模組化與深度 Code Review 修復）**：
  - **Header 雙主題與財務精度對帳 (`4a3b32e` / `779c402` / `fb55010`)**：修正 `TrekHeader.jsx` 白底下拉與系統狀態視窗之深淺雙主題高對比樣式；修復 `unifiedExpenseAggregator.js`、`splitCalculator.js`、`jsonTripImportService.js`、`mcpHandler.js` 與 `CostManager.jsx` 外幣 1:1 自癒、缺漏 `shares` 補齊、已取消排除、確認碼去重與 Hero 預算 SSOT；並清理實盤重複 `exp_mcp_*` 資料。
  - **WebKit E2E Fixture 強化 (`4d06118`)**：`e2e/fixtures.js` 補齊 CORS/`OPTIONS` preflight、良性外部 CORS `pageerror` 過濾與天氣 API 確定性 stub。
  - **智慧起訖點導航 × 多階段自動定位 (`c9aa87d`)**：升級 `transitousService.js`（支援 `→/➔/->/=>/⇒/➡/➜/⟶/>/＞` 等路線拆解與文字清洗）、`navigationLinks.js`（`getPlaceDirectionsUrl` / `getPlaceNavigationContext` 支援路線起訖導航與「從上一站出發」）、`placeSearchService.js`（繁中→日文新字體、單字 `站→駅` 轉換、`buildGeocodeQueryQueue`），並連動 `DayPlaceCard`、`DayPlanTimeline`、`EditPlaceModal`、`LiveTripCompanionView` 與三語 i18n。
  - **Wave 1–4 深度重構與覆蓋率提升**：
    - 建立前後端 `@shared` 財務／地理純函式 SSOT [sharedFinance.js](../cloudflare-worker/lib/sharedFinance.js)（由 `sharedPure.js` 統一匯出）；`DayPlanTimeline` 5 個重型 Modal／視圖改採 `lazyWithRetry()` + `<Suspense>` 並於 `vite.config.js` 拆分 `ui-vendor` chunk，主入口 `index-*.js` 由 `509.49 kB` 壓至 **`457.70 kB`**、`SplitPlannerView-*.js` 由 `369.04 kB` 壓至 **`226.05 kB`**，PWA Precache 由 `88` 精簡為 **`70 entries` (`2,391.99 KiB`)**。
    - 模組化拆解：`DayPlanTimeline.jsx` 抽離 `useEditPlaceModalState.js`；`CostManager.jsx` 抽離 `TaxFreeTrackerCard.jsx`、`ExpenseListItem.jsx`、`SettleUpModal.jsx`；`TrekHeader.jsx` 抽離 `SystemStatusModal.jsx`；`SplitPlannerView.jsx` 抽離 `EditTripModal.jsx`；`mcpHandler.js`（`1,752 → 968` 行）拆出 `mcpSchemas.js` 與 `mcpAnalytics.js`；`jsonTripImportService.js` 抽離 `entityNormalizers.js`。
    - 補齊 `ingestApiServiceExtended.test.js`、`routeServiceExtended.test.js`、`uncoveredServicesCoverage.test.js` 與 `codeReviewFixes.test.jsx`，並以 E2E 捕獲並修復 `DayPlanTimeline.jsx` 兩處 TDZ 宣告順序問題。
  - **雙軌深度 Code Review P0–P2 修復與 CI/CD 加固**：
    - **P0**：修復 `DayPlaceCard.jsx` `data-leg-picker-root` 位置使交通模式選單恢復可點；修復 `AccessibleModal.jsx` `useAccessibleDialog` 改用 `onCloseRef` 杜絕輸入框每打一字失焦。
    - **P1/P2 前端**：修復 `jsonTripImportService.js` 保留 `settlementLogs.transactions`、`data.packing`、`trip.baggageAllowance` 與景點 `status`/`cancelled`/`googleEnrichedAt`；跨日移動同步更新 `sourceDate`；`useEditPlaceModalState.js` 防 Null-Island `(0,0)` OSM 誤查、加入 `modalSessionRef` 防競態並清除過期 Google 評分；`CostManager.jsx` 與 `LiveTripCompanionView.jsx` 對齊 `baseAmount` 與 `shares` 尺度、補齊 `isSubmittingExpense` 防雙擊、動態 `baseCurrency`、`handleSettleAll` 限縮當前旅程與深色模式樣式；`taxFreeCalculator.js` 排除已取消項目；`entityNormalizers.js` / `unifiedExpenseAggregator.js` 補齊多付款人 `1:1` 修復縮放並防非 TWD 行程重複除以 `baseToTwd`；`SplitPlannerView`/`EditTripModal` 阻擋 `endDate < startDate`、補齊 12 幣別並監聽 `treklite:expense-updated`；`TrekHeader` `testNotify` 改走 `resolveSyncAuthContext`；`navigationLinks` 處理無座標 `A → B` 上一站；`placeSearchService` `enrichPlaceWithWikipedia` 離線短路。
    - **Worker / MCP / CI**：`sharedFinance` `buildBalancedShares` 成員去重並新增 `parseOptionalDayIndex` 杜絕未排程 `dayIndex: null/""` 滲入 Day 0；`mcpHandler` 修復 `batch_upsert_places` 支援 `dayIndex` 改日與同批 ID 去重、`patch_item` 嚴格驗證 `dayIndex`、`add_expense` 區分 `paidBy` 且排除已取消；`mcpAnalytics` 修正 `totalExpenseTWD` 非 TWD 換算與排除已取消住宿；`sharedUtils.js` 新增 `readJsonBodyWithLimit` 套用至 `aiRoutes.js` 與 `authAndTripsRoutes.js` 防 chunked DoS；`deploy.yml` 改跑 `npm run test:coverage`、`deploy-cf-pages` 補 `cache: 'npm'`、三份 workflow Playwright 安裝補 `sudo env "PATH=$PATH"`、`e2e-smoke.yml` 補失敗 artifact 上傳、`package.json` 強化 `lint:worker` 規則。
    - 最終驗證：**`npm run lint` 0/0**、**`npm run check:migrations` OK**、**`105/105 Suites · 452/452 Tests PASS`（Lines `76.11%` / Stmts `71.96%` / Funcs `70.91%` / Branches `60.24%`）**、**Playwright Chromium E2E `27/27 PASS`**。

---

## v0.5.0 (Beta) — SSOT 唯一主庫收斂、MCP 秒同步、五大智慧規劃、全景時間軸重構與全棧技術債清償 · 2026-12-03 ～ 2026-12-04

### 0. 架構收斂 (`trips / trip_items` SSOT)、MCP WebSocket 秒同步、資安紅隊加固與技術債清償（TD-01 ～ TD-10）
- **D1 唯一主庫 SSOT 與 MCP 即時秒同步**：將 `/api/v1/ingest`、`/mcp`、`/api/v1/trips/:channel/ops` 與 Email Workers 全面收斂至 `trips + trip_items`（免新 SQL Migration，淘汰 `channels.payload_json` 雙寫與 1 MB 單列上限；舊 `channels` 與 KV 退居一次性唯讀懶遷移）。MCP 寫入／刪除直接向 `TripRoomDO` 廣播精準 `op_applied`；前端 `autoPushSyncService.applyRemoteOps` 強制對齊本機 `boundTripId`、透過 `onGlobalDataOps` 即時更新 `DataContext`（`activities / hotels / tickets`）並原地連動刷新本機 IndexedDB `place_<actId>` 卡片（另含 `visibilitychange` 休眠回前景補齊）。
- **深度資安與資料完整性修復**：封鎖 `POST /api/v1/auth/magic-link` 的 `redirectOrigin` Open Redirect 釣魚漏洞；`verifyGoogleIdToken` 強制 `GOOGLE_CLIENT_ID` Fail-Closed；修復 `authGuard.js` 新頻道併發雙 `owner` 競態與 KV 搶佔、`auth.js` 邀請碼併發名額外洩、`authAndTripsRoutes.js` `trip_members.trip_id` SQL 欄位修正；離線 `syncOutbox` 完整保留並補送 `deleteOps`；`CostManager` 接入 `calculateSettleUpReport` 外幣小數位與不平衡警示；`d1ApplyTripOps` 升級前置檢核＋單批原子 `db.batch()` CAS；R2 上傳失敗自動刪檔＋每週日 Cron 清理 >1h 孤兒檔。
- **Worker 18 檔模組化、ESLint 防線與前端 Bundle 瘦身 43.5%**：`d1Storage.js` 拆出 `kvLegacyReplay.js`、`d1SubKeysRepo.js` 與 JSDoc DTO 合約 `types.js`；`package.json` 新增 `lint:worker` 涵蓋全 18 支 Worker 模組；前端對 `CostManager`、`PackingAndTodoManager`、`ExportImportModal`、`TeamAuthModal` 實作 `React.lazy` 並獨立 `recharts` chunk，主入口 `index-*.js` 由 `1,469 KB` 降至 **`829 KB`**（全倉達 **45 Suites / 178 Tests** 100% 通過）。
- **地點搜尋雙引擎升級與全地圖修復**：`placeSearchService.js` 升級 Photon + Nominatim 雙引擎融合、台灣防誤轉、座標/短網址直解與 OSM `extratags`；`AddPlaceModal` 升級 3 分頁連續新增；修復 `DayPlanTimeline` 全部 `undoManager` `execute:` 卡死 Bug、`CollectionsView` 富資訊氣泡與 `AtlasView` 移除造訪國 (`status: 'excluded'`)。

### 1. 旅程全景時間軸 (`TripTimeline`) 介面重構（Phase 1–3）與 8 項審查修復（B-01 ～ B-08）
- **連續日曆骨架 (`src/hooks/useTripSchedule.js`)**：改採純 UTC 日期遞增（免疫 DST／時區偏移），自動補齊中間自由日與 `stayingHotels`（續住飯店），內建安全折疊閾值（總跨距 > 45 天或空白 > 7 天折疊為間隔條，防止跨年外站票 DOM 爆炸），並依**絕對日期（`YYYY-MM-DD`）**掛載當日景點杜絕跨趟污染。
- **滿寬可折疊卡片與登機證航段卡 (`TripCard` / `TripCostPanel` / `FlightItem`)**：移除雙欄模式下壓縮 224px 的左側欄與浮動遮擋徽章，改為「頂部摘要條＋下方滿寬時間軸」並補齊全元件 Dark Mode；`FlightItem` 升級為登機證風格（跨時區真實飛行時長、未填抵達時間絕不捏造 2 小時、紅眼跨夜 `+1` 自動推算、轉機等候膠囊、Inline `⋯` 展開管理列顯示可讀 `tripLabels`）。
- **雙入口地圖連動與跨分頁整合 (`SplitPlannerView` / `TripTimelineView` / `TripCategoryView` / `HotelStayCard`)**：補齊 `HotelStayCard` `onClick`/`className` 與 Dark Mode；統一傳遞 `(hotel.id, comboKey)` 修復雙入口飯店定位；實作趟次與本日景點地圖聚焦（手機 `< 1024px` 自動切換至地圖視圖）與「每日行程 Day X →」一鍵跳轉。
- **8 項審查修復與回歸測試 (B-01 ～ B-08)**：修復舊版 `localStorage` 首次點擊「景點」開關無效、紅眼航班無 `arrivalDate` 時長與轉機誤算、關閉篩選誤標「自由日」（改顯「此日項目已篩選隱藏」）、本地搜尋補齊景點名稱、虛擬行程不誤撈全旅程景點、超支顯示真實百分比（如 `150% · 超支`）＋ `Escape` 取消、全景新增 POI 即時刷新與手機自動切地圖；新增 `useTripSchedule.test.js`（4 tests）與 `TripTimeline.test.jsx`（6 tests），全倉達 **42 Suites / 158 Tests** 全綠。

### 2. 後端 Cloudflare Worker 與前端 `DayPlanTimeline` 模組化重構
- **Cloudflare Worker 15 檔案 ESM 模組化**：將原 5,782 行單體 `cloudflare-worker/worker.js` 精簡為 **258 行**入口與路由分發層（完整保留 `TripRoomDO`、`DailyDigestWorkflow` 與測試具名匯出），拆分為 9 個核心模組（`cloudflare-worker/lib/`：`authGuard.js`、`auth.js`、`d1Storage.js`、`mediaAndAi.js`、`notifyAndDurable.js`、`openapiSpec.js`、`sharedUtils.js`、`mcpHandler.js`、`mimeParser.js`）與 5 個領域路由／排程模組（`cloudflare-worker/routes/`：`realtimeAndMediaRoutes.js`、`aiRoutes.js`、`authAndTripsRoutes.js`、`ingestAndKeysRoutes.js`、`cronAndEmailHandlers.js`）。
- **`DayPlanTimeline.jsx` 純 UI 子元件抽離**：由 2,654 行精簡至 **2,077 行**，不動核心狀態與 IndexedDB 接線，抽離 4 個純 UI 子元件至 `src/components/trek/timeline/`（`DayWeatherAndHotelHeader.jsx`、`DayReservationsBanner.jsx`、`AddPlaceModal.jsx`、`EditPlaceModal.jsx`）。

### 3. 全棧架構與資安審計 8 項修復（F-01 ～ F-08）與實機缺陷修補
- **後端 RBAC 與原子併發加固 (F-01 ～ F-03)**：抽出 `cloudflare-worker/lib/authGuard.js` 落實 `role === "user"` Fail-Closed（`allowedChannels: []`），全數 12 條傳統路由與 `mcpHandler.js` 切換至 `checkTripMemberAccess` 並檢查 `channels` 表防搶佔；`d1ApplyTripOps` 重寫為條件式原子 SQL CAS（`WHERE version = ?` / `INSERT OR IGNORE`、`RETURNING revision`、`MAX_OPS_PER_BATCH = 80`）；`d1Hybrid.test.mjs` 擴充至 21 項整合測試。
- **前端 409 衝突與離線佇列閉環 (F-04 / F-05)**：`autoPushSyncService.js` 與 `TrekHeader.jsx` 納入 `STORES.TRIPS` 追蹤 `_remoteVersion`/`baseVersion`，遇 `409` 觸發 `ConflictResolutionModal`、離線失敗自動入列 `syncOutbox`（新增 `autoPushSyncService.test.js` 3 tests）。
- **CI/CD 與 SCA 加固 (F-06 / F-08)**：`.github/workflows/deploy.yml` 設 `cancel-in-progress: false` 並新增部署後 `/api/v1/health` 冒煙檢查；補齊 D1 Time Travel 復原 SOP；升級 `qs@6.17.1` 使 `npm audit --omit=dev --audit-level=moderate` 達 **0 vulnerabilities**。
- **實機操作缺陷修復**：修復 Day 3 活動未自動轉入時間軸（`jsonTripImportService.js` 逐日檢查＋`DayPlanTimeline` 一鍵「同步本日 / 整趟全部同步」）、修復地圖搜尋加入錯誤天數（`useLocalStorage.js` 新增 `queueMicrotask` `treklite:ls-sync` 同分頁即時同步＋`useLocalStorage.test.jsx`）、清除殘留 `v4.0` 字串、修復 `PackingAndTodoManager` 讀錯 `isPacked` 與 `routeService` 空座標過濾。

### 4. 五大智慧規劃核心功能（#1 / #2 / #3 / #4 / #8）
- **#1 停留時間與骨牌式時間軸重算**：新增 `src/utils/placeDurationCascade.js` 與測試，於 `DayPlanTimeline.jsx` 加入 `durationMin` 快選、工具列「⏱️ 依停留重算」（鎖定點不動並重置錨點、支援 `Ctrl+Z`）、編輯時間可選順延後續站點，並升級 `isTransferTight` 納入停留耗時與可捲動暗色編輯 Modal。
- **#2 雨天備案 Plan B ＋ 旅伴投票**：新增 `src/utils/placeAlternatives.js` 與測試，於景點卡片支援折疊式 Plan B 清單、依帳號/裝置去重 👍 投票與「⇄ 切換為主行程」一鍵對調。
- **#3 貼文章／URL AI 批次抽景點**：Worker 新增 `POST /api/v1/ai/extract-places`（逐跳 `redirect: "manual"` SSRF 防護、200 KB 串流截斷、Workers AI 萃取上限 25 筆），前端新增 `aiPlaceExtractService.js`（1100ms Nominatim 節流＋取消鈕）與 `AiPlaceExtractorPanel.jsx` 嵌入 `ExportImportModal` 與 `CollectionsView`。
- **#4 景點營業時間＆公休日預警**：新增 `src/services/places/openingHoursService.js` 與測試，雙態相容既有 OSM `opening_hours` 字串、支援 `24/7` 與跨夜營業（`18:00–02:00`）、免費 Overpass 查詢（7 天快取）與純離線黃/紅燈預警。
- **#8 天氣穿搭建議連動行李 ＋ 周遊券回本計算機**：`weatherService.js` 補回傳 `wmoCode`，新增 `outfitAdvisorService.js` 與天氣徽章點擊展開穿搭卡（一鍵去重寫入 `packingRepo`）；新增 `TransitPassCalculator.jsx` 嵌入 `CostManager.jsx`，並修復 `CostManager` 既有行內預算儲存雙參數 Bug 與 `jsonTripImportService.js` 匯入匯出欄位保留。

---

## v0.4.2 (Beta) — 旅程與雲端頻道 1:1 自動綁定、雲端旅程探索與 8 項競態安全加固 · 2026-12-03

- **旅程與頻道 1:1 自動綁定 (`Trip.syncChannel` + `channelSlug.js`)**：新建旅程預設勾選同步並自動依城市／英文／年份推導可編輯頻道代碼（自動 `-2` 去重）；既有主旅程首次升級無感繼承原頻道；切換旅程即時切換頂部雲端膠囊、Auto-Push、Durable Objects WS 與 `TeamAuthModal` RBAC 頻道。
- **純本地草稿安全隔離與 8 項紅隊防線 (R-01 ～ R-08)**：未綁定草稿暫停 Auto-Push／WS 並顯示「本地模式」膠囊（一鍵開啟同步）；`App.jsx` 開頁自動拉取略過草稿；`autoPushSyncService` 綁定不可變 `tripId + channel` 過濾跨旅程事件；`TrekHeader` WS 拉取防切換競態；複製旅程與分享副本強制清空 `syncChannel`。
- **「☁️ 雲端其他旅程」一鍵拉取與 `GET /api/v1/channels?meta=true`**：後端以 SQLite 原生 `json_extract` 聯集查詢 `channels` 與 `trips` 兩表並嚴格依 `admin` / `subkey` / `user` 過濾權限；前端 `TripSwitcher` 展開自動按需掃描（60 秒快取），點擊以 `merge + new + withRemoteSyncGuard` 安全拉取。
- **MCP `list_channels` 子金鑰安全過濾與測試擴充**：支援子金鑰於 Cloudflare MCP Portal 呼叫 `list_channels` 僅回傳已授權頻道；全倉測試擴充至 **34 Suites / 128 Tests**、OpenAPI 升級至 `0.4.2`。

---

## v0.4.1 (Beta) — Cloudflare 11 Bindings、Workers AI 機票解析、整合帳號選單與完整三語 i18n · 2026-12-03

### Cloudflare 11 Bindings 全棧升級（100% 相容 Free Plan）
- **Version Metadata (`CF_VERSION_METADATA`)**：自動注入真實部署 `id` / `timestamp` 至 `/api/v1/health` (`workerDeployment`)，並於頂部雲端狀態面板即時顯示 `Worker v0.4.1 · #<shortId>`。
- **原生雙級 Rate Limiters (`AUTH_RATE_LIMITER` 20/60s + `API_RATE_LIMITER` 120/60s)**：保護登入端點（明確豁免唯讀 `GET /api/v1/auth/me` 防辦公室 NAT 誤殺）與 `/api/v1/ai/*`、`/mcp`（依 `userId || keyId || ip` 分桶），未綁定時優雅回退並於超限回傳標準 `429` + `Retry-After: 60`。
- **Cloudflare Workflows (`DailyDigestWorkflow`)**：`scheduled()` 優先派發耐久型批次推播（每步處理 5 頻道 + 3 次指數退避重試 + `cron_runs` 冪等防重 + 安全吞掉 `10405` 重複 ID）；新增 `GET /api/v1/workflows/digest/:id` 與 `POST /api/v1/notify/test?async=true`（CI 條件開關 `ENABLE_WORKFLOWS=true`）。
- **AI Search (`TRIP_SEARCH` · 條件開關 `AI_SEARCH_INSTANCE_NAME`)**：新增 `POST /api/v1/ai/search`、`/api/v1/ai/chat` `includeDocs` 檢索增強與 MCP 第 13 組工具 **`search_trip_docs`**，強制於後端鎖定 `filters: { type: "eq", key: "folder", value: "media/<channel>/" }` 杜絕跨團資料外洩；前端 `AiAssistantDrawer` 新增「📎 同步檢索本行程憑證與日誌」開關與來源晶片。
- **部署與測試加固**：`wrangler.toml` 升級 `compatibility_date = "2026-03-27"` 並加上 `deploy.yml` `--keep-vars`；`vite.config.js` 加入 Vitest 專用 `cloudflare:workers` mock alias；`d1Hybrid.test.mjs` 擴充至 18 項整合測試（全倉 **33 Suites / 122 Tests** 通過），OpenAPI 同步升級至 `0.4.1`（31 個端點）。

### 票券 PDF 智慧解析、整合帳號選單與三語收尾
- **PDF 雙層解析升級**：改用 Vite 本地打包 `pdf.worker.min.mjs?url` 解決跨網域 Worker 錯誤，修正 `check-in` 誤判飯店與多語日期／機場 Regex，並串接 Workers AI `/api/v1/ai/parse-booking` 與審核視窗欄位微調。
- **整合式「帳號與雲端」選單**：將團隊登入（`TeamAuthModal`）與 Google Drive & 日曆漸進授權合併為單一下拉入口，自動帶入 Gmail `hint` 並提供精準登出選項；補齊 `ShareButton` Live Share 連結與 `?live=&ch=` 唯讀即時觀看橫幅。
- **地圖搜尋與全站三語 i18n 補齊**：關閉地圖搜尋氣泡自動清除臨時標記；補齊 `ExportImportModal` 全部 6 個分頁與系統狀態視窗之繁中／英／日三語 JSON 翻譯（`locales.test.js` 100% 對齊）。

---

## v0.4.0 (Beta) — 多租戶即時協作架構升級 (Phase 1 ～ 4)、標準三語 i18n、全地圖搜尋與時間順序防呆 · 2026-12-02

全面升級至支援 **100+ 成員與 20 人並發即時編輯／同步觀看** 的 Cloudflare 全棧多租戶架構（6 Bindings + 5 D1 Migrations），並同步完成前端國際化、全地圖搜尋與行程時間排序防呆：

### Phase 4：多租戶身分認證、邀請碼控管與 `trip_members` RBAC
- **D1 Migration `0005_multi_tenant_auth.sql`**：新增 `users`、`invite_codes`、`auth_sessions`、`trip_members` 四張表與索引。
- **Google OAuth (Web Crypto RS256 JWKS) + Resend Email Magic Link**：新增 `/api/v1/auth/google`（Edge 快取 Google JWKS 6 小時）、`/api/v1/auth/magic-link`（Turnstile + 15 分鐘 2 封速率限制）與 `/api/v1/auth/magic-link/verify`（原子單次核銷、重放回 `401`），核發 First-Party `HttpOnly; Secure; SameSite=Lax` Session Cookie (`ltp_session`) 與 HS256 JWT，100% 向下相容 Master Token 與 Sub-Keys。
- **邀請碼、RBAC 與個人全域隔離**：新增 `/api/v1/invites`、`/api/v1/trips/:channel/members`（`owner` / `editor` / `viewer`）並套用於 `/trips/:channel/ops` 與 `/live-share`；新增 `/api/v1/user/global` 嚴格依 `user_id` 隔離個人全域資料。
- **Cron 批次保護**：設定 `MAX_CRON_CHANNELS_PER_RUN = 20` 防止大量頻道逾時，每週排程同步清理過期 `auth_sessions`。

### Phase 3：Durable Objects 即時協作、唯讀同步觀看與 800ms Auto-Push
- **`TripRoomDO` 即時協作升級**：新增 `setWebSocketAutoResponse("ping", "pong")` 零喚醒心跳、防休眠 `serializeAttachment` 成員 Presence 與編輯欄位軟鎖 (`focus`)。
- **唯讀即時觀看（後端隱私剝離）**：新增 `POST /api/v1/trips/:channel/live-share`、`GET /api/v1/realtime/viewer-ticket` 與 `GET /api/v1/trips/:channel/live-ops`，後端強制剝離費用與預算欄位。
- **前端 800ms 自動推送 (`autoPushSyncService.js`)**：於 `db/index.js` 單點派發 `treklite:local-mutation` 並以 `withRemoteSyncGuard()` 防止遠端回寫死循環，內建 Local Dirty Guard 保護未推送變更，整合至 `TrekHeader.jsx`。

### Phase 2：D1 項目列正規化 (`trip_items`) 與 20 人零衝突併發
- **D1 Migration `0004_item_rows_v4.sql`**：新增 `trips`、`trip_items`、`user_global_items` 三張正規化表。
- **列級 CAS 端點 (`GET / PATCH /api/v1/trips/:channel/ops`)**：透過 `db.batch()` 從舊版 `channels` 單格 JSON 原子懶遷移至項目列，徹底突破 900KB 上限並實現 20 人同時編輯不同景點零 `409` 互蓋。

### Phase 1：AI Gateway、配額安全防護、Traces 與 Analytics Engine
- **AI Gateway (`default`) + 自動直連回退**：Workers AI 優先經 Cloudflare AI Gateway 路由，異常時無縫回退直連；新增 `0003_phase1_quotas.sql` (`ai_user_daily_usage`) 實施每戶每日 AI 額度控管，並修正 Workers AI 回應之 `\'` 跳脫與預解析物件處理。
- **R2 頻道配額與 CORS 加固**：R2 強制每頻道 `50 MB` 上限（超限回 `413`）；僅對白名單精確來源回傳 `Access-Control-Allow-Credentials: true`。
- **可觀測性與遙測**：啟用 `[observability.traces]`（`head_sampling_rate = 0.1`）與 Workers Analytics Engine（Dataset `light_trip_metrics` / Binding `ANALYTICS`，CI 條件開關 `ENABLE_ANALYTICS_ENGINE=true`）。

### 前端體驗升級：標準三語 i18n、全地圖搜尋與時間順序防呆
- **業界標準 JSON 三語系重構 (`src/i18n/locales/zh-TW.json` / `en.json` / `ja.json`)**：10 個核心元件全面改用 `t('namespace.key', params)`，同步更新 `document.documentElement.lang`，並新增 `locales.test.js` 守門（100% Key 與佔位符對齊）；順手修復 `VacayView.jsx` 之 `sug.totalDaysOff` 顯示錯漏與 AI 模型下拉選單名稱。
- **全地圖通用地點搜尋 (`MapPlaceSearchBox.jsx`)**：統一接入 4 大地圖視圖（`MapLibreView`、`CollectionsView`、`AtlasView`、`TripMap`），支援 OSM Nominatim 即時搜尋定位。
- **行程時間順序防呆 (`placeTimeSort.js` + `DayPlanTimeline.jsx`)**：工具列新增「依時間排序」按鈕（支援 `Ctrl+Z` 復原）、`⚠️ 時間順序倒掛` 警示膠囊可直接點擊一鍵排順、「修改景點資訊」補上預計時間 (`HH:mm`) 欄位；跨天移動、修改時間、JSON 合併匯入與 AI 新增景點皆自動依時間插入正確順位，2-opt 最佳化產生倒掛時亦主動提示。

---

## v0.3.1 (Beta) — TREK 空間介面重構、頁腳版本檢查與 Workers Free 深度優化 · 2026-12-01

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

## v0.3.0 (Beta) — TREK 全方位對標升級 (T1 ～ T3 · IndexedDB v5) · 2026-12-01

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

## v0.2.4 (Beta) — Cloudflare 全棧升級 (Phase CF-1 ～ CF-4) · 2026-11-30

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

## v0.2.2 (Beta) — Hybrid D1 + KV 強一致同步與高質感 UI/UX 升級 · 2026-11-29

- **Cloudflare D1 Hybrid 引擎 (`0001_init.sql`)**：`/api/v1/*` 寫入改走 D1 SQLite ACID 交易與 `If-Match` 樂觀併發控制；未綁定 D1 時自動回退 KV（並修正同毫秒單調排序鍵 `nextMonotonicInboxKey`），既有 KV 頻道於首次存取自動懶遷移至 D1。
- **前端同步引擎感知 UI**：頂部狀態膠囊與匯出設定頁自動偵測線上 Worker 實際引擎（`D1 強一致` / `KV`），並透過 `treklite:sync-revision-updated` 事件即時同步全站 `vN` 版本號。
- **UI/UX 深度打磨**：全站三語星期與週末色標、換宿提醒、景點時間緊湊／倒掛預警、全螢幕計程車地址卡、`CostManager` 行內預算編輯與雙分頁簡化，以及 Google Auth `localStorage` 持久化自動續期。
- **測試強化**：將 `cloudflare-worker/test/d1Hybrid.test.mjs` 納入 Vitest 真實 `node:sqlite` 整合測試套件。

---

## v0.2.1 (Beta) — 外部認證 API、大眾運輸路線與離線核心 · 2026-11-27

- **Cloudflare Worker REST API**：提供 `/api/v1/ingest`（`POST`/`PUT`/`PATCH`/`DELETE`）、單筆 Tombstone 刪除、`?dryRun=true`、`X-Idempotency-Key` 冪等防重、`/api/v1/keys` 分權子金鑰、`/api/v1/export`（`ics`/`gpx`/`csv`/`json`）與 `/api/v1/openapi.json`（OpenAPI 3.1）。
- **行程與地圖核心**：IndexedDB v4（19 Stores）離線優先儲存、MapLibre 3D 向量圖資、逐段 OSRM / Transitous 大眾運輸 / 2-opt TSP 路徑最佳化、GPX 坡度與走廊 POI、7,917+ 全球離線機場時區庫。
