# 🔌 外部寫入、即時協作、多租戶與 MCP API 使用指南 (`docs/api-guide.md` · v0.5.1 Full-Stack Cloudflare)

本系統透過 **Cloudflare Worker v0.5.1 + D1 (SQLite 列級正規化，含 `0005_recap_links.sql` ～ `0008_refresh_tokens.sql`) + KV + R2 + AI Gateway / Workers AI (`@cf/google/gemma-4-26b-a4b-it`) + AI Search + Native Rate Limiters + Workflows + Version Metadata + Analytics Engine + MCP Server (Protocol `2025-06-18` · 34 Tools w/ Annotations + Resources + Prompts) + Email Workers + Durable Objects (`TripRoomDO`) + 雙 Cron 多工排程** 提供強一致性認證 RESTful 寫入、**全端點 `X-Request-Id` 追蹤與統一錯誤碼 `{ error, code, requestId }`**、**`ETag`/`304` 條件式快取**、**20 人並發零衝突列級操作 (`/trips/:channel/ops`)**、**Google RS256 / Resend Magic Link 多租戶認證、一鍵行程邀請連結 (`?invite=&ch=`) 與 `trip_members` RBAC（含成員撤銷即時斷線淨化）**、**唯讀即時觀看 (`/live-share` / `/live-ops`)**、**嚴格白名單互動旅途回顧 (`POST/DELETE /api/v1/trips/:channel/recap`、`GET /api/v1/recap/:token`，防跨頻道 IDOR 與 PDF 外洩)**、R2 頻道附件清單 (`GET /api/v1/media?channel=`) 與 HMAC 簽名媒體單筆／批次續簽、免 Key Gemma 4 多模態收據 OCR／文章與多圖截圖（≤3 張）抽景點 (`/api/v1/ai/extract-places`，含逐跳 SSRF 防護) 與 6 輪記憶聊天助手與標準格式匯出接口（所有進階綁定均支援優雅降級）。
您可透過 `curl`、Python / Node.js 腳本、iOS 捷徑（Shortcuts）、n8n / Make 自動化流程、OpenAPI 3.1 或 **MCP 客戶端（Claude Desktop / Cursor / Windsurf）** 直接操作**機票、飯店、活動、景點、預訂、記帳、待辦、旅伴共筆、口袋景點庫與旅途日誌**；網頁端則透過 `autoPushSyncService`（800ms 去抖）與 `TripRoomDO` 即時雙向同步至所有編輯者與觀看者。

---

## 1. 運作流程架構（v0.5.1 多租戶認證 + 列級 CAS 即時協作 + 唯讀直播觀看 + MCP）

```mermaid
sequenceDiagram
    participant Auth as Google OAuth / Resend Email
    participant Editor as 編輯者瀏覽器 (Auto-Push 800ms)
    participant Worker as Cloudflare Worker v0.5.1 (trip-api.domain)
    participant D1 as Cloudflare D1 (trip_items / users / trip_members)
    participant DO as Durable Objects (TripRoomDO)
    participant Viewer as 唯讀即時觀看者 (?live=token)

    Note over Auth,Worker: 1. 多租戶認證 (或沿用 Master / Sub-Key Bearer)
    Editor->>Worker: POST /api/v1/auth/google 或 /magic-link/verify (+ inviteCode)
    Worker->>Auth: 驗證 Google RS256 JWKS (6h Edge快取) 或原子核銷 Magic Link
    Worker->>D1: 寫入 users / 核銷 invite_codes
    Worker-->>Editor: Set-Cookie ltp_session (HttpOnly, Secure, SameSite=Lax)

    Note over Editor,Viewer: 2. Hibernatable WebSocket 連線 (ping/pong 零喚醒)
    Editor->>Worker: POST /api/v1/realtime/ticket → GET /api/v1/realtime?ticket=
    Viewer->>Worker: GET /api/v1/realtime/viewer-ticket?liveToken= → WS 升級
    DO-->>Editor: 廣播 presence (N 人在線 + 編輯軟鎖 focus)

    Note over Editor,Viewer: 3. 唯一主庫 SSOT (trips + trip_items) 單批原子 CAS 與 MCP 秒同步
    Editor->>Worker: PATCH /api/v1/trips/:channel/ops 或 POST /mcp (patch_item / add_activity)
    Worker->>D1: 驗證 trip_members RBAC → 前置檢核＋單批原子 CAS 更新 trip_items
    Worker->>DO: 廣播 op_applied (含更新項目與連動 place_<actId>)
    DO-->>Editor: 秒級推送 op_applied (對齊 boundTripId ＋ 更新 DataContext & IndexedDB)
    DO-->>Viewer: 推送已剝離 price / expenses / tripBudgets 之即時更新
    Viewer->>Worker: GET /api/v1/trips/:channel/live-ops?liveToken=
    Worker-->>Viewer: 回傳即時行程（後端強制剝離 price / expenses / budget / tripBudgets）
```

---

## 2. 前置設定

### 步驟一：於 Cloudflare Worker 設定環境變數與 Secrets
1. 登入 [Cloudflare Dashboard](https://dash.cloudflare.com) ➔ **Workers & Pages** ➔ 選擇您的 Worker（如 `flight-api-proxy`）。
2. 進入 **Settings** ➔ **Variables and Secrets**：
   - **`API_SECRET_TOKEN`**（必填，Secret）：高強度隨機字串，支援逗號分隔多組主管理金鑰（例如 `ltp_master_1,ltp_master_2`）。
   - **`ALLOWED_ORIGINS`**（選填）：逗號分隔 CORS 白名單（預設已放行 `https://imhahac.github.io` 與 `http://localhost:5173`）。
   - **`REQUIRE_PROXY_AUTH`**（選填）：設為 `"true"` 可強制 `?api=aviationstack|airlabs` 代理端點必須攜帶有效 Token。
3. 確認 **KV Namespace Bindings** 已綁定變數名稱 `SHARED_TRIPS`。

```bash
# 使用 wrangler CLI 設定主管理金鑰
npx wrangler secret put API_SECRET_TOKEN
```

### 步驟二：於網頁端啟用自動拉取與互動測試
1. 開啟網頁右上角 **「📤 匯入匯出 & 手冊」** ➔ 切換至 **「🔌 API 寫入接口」** 分頁。
2. 填入 **Worker API 端點網址**、**同步 Token（推薦使用限權子金鑰 `ltp_sk_...`）** 與 **雲端通道名稱 (`channel`)**。
3. 點擊 **「測試連線 & 檢查金鑰 (whoami)」** 確認連線與權限，預設拉取策略為安全的「合併同步 (`merge`)」；設定完成後，頂部導覽列會顯示 **☁️ 雲端同步狀態膠囊**（自動偵測 **D1 強一致 / KV**，啟用 Durable Objects 時同步顯示 `N 在線` 與背景即時同步），可隨時一鍵拉取或推送。

---

## 3. 認證機制、子金鑰與安全防護

所有受保護的 `/api/v1/*` 端點皆強制要求認證，支援以下 HTTP Headers：

| Header 名稱 | 格式範例 | 說明 |
| :--- | :--- | :--- |
| **`Authorization`** | `Authorization: Bearer <TOKEN>` | 標準 Bearer Token 認證（推薦） |
| **`X-API-Key`** | `X-API-Key: <TOKEN>` | 適合 API Gateway、iOS 捷徑或 Webhook 工具 |
| **`X-Idempotency-Key`** | `X-Idempotency-Key: act-20261225-01` | 選填（最長 64 字元）；重試相同 Key 時自動去重，避免重複寫入 |
| **`X-Request-Id`** | `X-Request-Id: trace_abc-123` | 選填（合法字元自動原樣回傳於回應標頭與錯誤 Body；否則自動產生 `req_<12hex>`） |
| **`If-None-Match`** | `If-None-Match: W/"ingest:tokyo:r5..."` | 選填；搭配 `/ingest`、`/export`、`/ops`、`/openapi.json` 之 `ETag` 啟用 `304 Not Modified` 省流量快取 |
| **`MCP-Protocol-Version`** | `MCP-Protocol-Version: 2025-06-18` | 選填；`/mcp` 端點支援 `2025-06-18` / `2025-03-26` / `2024-11-05` 協定版本協商 |

### 3.1 權限層級與安全防護
- **Master Admin Token (`API_SECRET_TOKEN`)**：全通道 `read / write / delete / admin` 權限，且有權呼叫 `/api/v1/keys`、`/api/v1/channels` 與 `/api/v1/invites`。
- **動態子金鑰 (`ltp_sk_...`)**：於 D1（未綁定時回退 KV）僅存 **SHA-256 雜湊值**，可細粒度限定 `permissions`（`read` / `write` / `delete`）、`allowedChannels` 與 `expiresInDays`；支援一鍵即時撤銷。
- **多租戶 User Session JWT (`ltp_session` Cookie 或 `Authorization: Bearer <jwt>`) ＋ 輪替 Refresh Token**：透過 Google OAuth（RS256 JWKS 驗證，強制 `GOOGLE_CLIENT_ID` Fail-Closed）或 Resend Email Magic Link（發信前預檢帳號／邀請碼、`redirectOrigin` 強制通過 `ALLOWED_ORIGINS` 白名單防釣魚）登入，核發 **30 分鐘 Access JWT** 與可撤銷輪替 **Refresh Token**（`ltp_refresh` Cookie / `POST /api/v1/auth/refresh`，支援 15 秒多分頁寬限期與重放偵測撤銷整族；`/auth/logout` 即時遞增 `users.token_version` 令既有 JWT 失效）；所有 Cookie 變更請求強制檢核 CSRF `Origin` 白名單；正式環境（`ENVIRONMENT="production"`）強制獨立 `JWT_SECRET` / `MEDIA_SIGNING_SECRET` 隔離並禁止 `localhost` CORS。針對單一行程受 `authGuard.js` **Fail-Closed RBAC** 管控，個人全域資料強制隔離於 `/api/v1/user/global`（含子金鑰 `read/write` 與 64KB 大小上限）。
- **唯一主庫 SSOT (`trips + trip_items`)、單批原子 SQL CAS 與離線刪除補送**：所有 `/ingest`、`/mcp`、`/ops` 與 Email Workers 統一寫入 `trips + trip_items`（無 `channels.payload_json` 雙寫與 1 MB 上限）；`mergeIngestPayload` 嚴格使用 `parseOptionalDayIndex` 隔離未排程景點（`dayIndex: null/""` 不會誤併入 Day 0）；`PATCH /api/v1/trips/:channel/ops` 採前置檢核＋單批原子 `db.batch()` CAS（`MAX_OPS_PER_BATCH = 80`）；前端 `autoPushSyncService` 追蹤 `_remoteVersion` / `baseVersion`，遇 `409` 觸發 `ConflictResolutionModal`、離線自動入列 `syncOutbox`（完整保留並補送 `deleteOps` 刪除操作）。
- **JSON 實際位元組上限防 DoS (`readJsonBodyWithLimit`)**：所有關鍵寫入／AI 端點皆於 `JSON.parse` 前同時驗證 `Content-Length` 與實際 UTF-8 `byteLength`（防範 chunked transfer encoding 繞過標頭攻擊），超限立即回傳 **`413 Payload Too Large`**：`/api/v1/ai/parse-receipt` (`4 MB`)、`/api/v1/ai/parse-booking` (`128 KB`)、`/api/v1/ai/extract-places` (`1 MB`)、`/api/v1/ai/parse-itinerary` (`128 KB`)、`/api/v1/ai/chat` (`64 KB`)、`/api/v1/ai/search` (`16 KB`)、`/api/v1/user/global` (`512 KB`)、`/api/v1/trips/:channel/ops` (`1 MB`)、`/mcp` (`512 KB`)、`/api/v1/ingest` (`900 KB`)。
- **公開範本市集 (`GET/POST /api/v1/templates`, `POST /api/v1/templates/:id/clone`, `DELETE /api/v1/templates/:id`)**：`GET` 公開瀏覽並回傳 `canDelete`（僅對擁有者或 Admin 為 `true`，不外洩 `author_user_id`）；`POST /:id/clone` 原子遞增 `clone_count` 並受 `API_RATE_LIMITER` 節流。
- **統一 LINE Messaging API 與自動化 Webhook (`/api/v1/trips/:channel/webhooks`)**：`provider: "line"` 直接共用 Worker `LINE_CHANNEL_ACCESS_TOKEN` 與 `sendLinePushMessage`，支援 `lineTarget: "default"`（`LINE_USER_ID`）或指定群組／個人 33 碼 ID（`U/C/R` 開頭）；`flight.alert` 預設目標與 Cron 推播自動去重，Discord／JSON 則維持 HTTPS SSRF 防護＋HMAC-SHA256 簽章。
- **防暴力破解速率限制 (Rate Limit)**：對同一真實來源 IP (`CF-Connecting-IP`) 在 60 秒內累積 20 次 `401` 認證失敗，自動回傳 **`429 Too Many Requests`**（附 `Retry-After: 60`）；Magic Link 另設 15 分鐘內同一信箱最多 2 封速率保護。
- **CORS 嚴格白名單與 Credentials 安全**：僅對白名單內之非萬用字元精確 Origin 回傳 `Access-Control-Allow-Credentials: true`，允許 `GET, POST, PUT, PATCH, DELETE, OPTIONS`；`Access-Control-Allow-Headers` 涵蓋 `If-None-Match, X-Request-Id, MCP-Protocol-Version, Mcp-Session-Id`，`Access-Control-Expose-Headers` 暴露 `ETag, X-Request-Id, Retry-After, MCP-Protocol-Version, X-API-Version`。

### 3.2 子金鑰管理 API (`/api/v1/keys`，僅限 Master Token)
```bash
# 1. 簽發新子金鑰 (POST /api/v1/keys)
curl -X POST "https://<YOUR_WORKER_URL>/api/v1/keys" \
  -H "Authorization: Bearer <YOUR_MASTER_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "label": "旅伴小明",
    "permissions": ["read", "write"],
    "allowedChannels": ["tokyo2026"],
    "expiresInDays": 30
  }'

# 2. 查詢已簽發子金鑰清單 (GET /api/v1/keys)
curl -X GET "https://<YOUR_WORKER_URL>/api/v1/keys" \
  -H "Authorization: Bearer <YOUR_MASTER_TOKEN>"

# 3. 立即撤銷指定子金鑰 (DELETE /api/v1/keys?id=key_xxxx)
curl -X DELETE "https://<YOUR_WORKER_URL>/api/v1/keys?id=key_xxxx" \
  -H "Authorization: Bearer <YOUR_MASTER_TOKEN>"
```

---

## 4. 完整 API 端點總覽 (v0.5.1)

| 方法 | 路徑 | 權限要求 | 用途說明 |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/v1/health` | 公開 | 健康檢查（版本、D1/KV/R2/AI/AI Gateway/DO/Analytics/Turnstile/Cron、`googleMapsProxyConfigured` 與 `mcpProtocolVersions`/`mcpToolsCount: 21`/`mcpResourcesEnabled`/`mcpPromptsEnabled`/`openapiUrl` 能力探索） |
| `GET` | `/api/v1/openapi.json` | 公開 | OpenAPI 3.1 規格書（完整 `components.schemas` + `components.headers` + `ETag`/`304`，可一鍵匯入 Postman / n8n / AI Agent） |
| `GET` | `/api/v1/whoami` | 任一有效憑證 | 查詢目前 Token / 子金鑰 / User JWT 之角色、權限、允許通道與到期日 |
| `GET` | `/api/v1/channels` | 任一有效憑證 | 列出有權限之活躍同步通道（支援 `?meta=true` 回傳標題／日期／版本／`ownerId`／`ownerName`／`myRole` 與 `authRole`，絕不回傳 `ownerEmail`，納入 `trip_members` ＋ `trips.owner_id` 並排除 `_` 系統鍵） |
| `GET` | `/api/v1/maps/quota` | 任一有效憑證 (`read`) | 查詢 Google Maps 代理本月與今日 3 個 SKU 桶（`places_pro` / `places_enterprise` / `routes_transit`）之已用次數與硬上限 |
| `POST` | `/api/v1/maps/places/search` | 任一有效憑證 (`read`) | 按需呼叫 **Google Places API (New) · Pro**（月上限 `4,000` / 日 `150`，嚴格最小 Pro FieldMask ＋ Edge Cache 24h ＋ Fail-Closed 配額） |
| `POST` | `/api/v1/maps/places/enrich` | 任一有效憑證 (`read`) | 按需呼叫 **Google Places API (New) · Enterprise**（月上限 `850` / 日 `30`，補齊結構化多時段營業時間與獨立 `googleRating`／`googleRatingCount`，絕不請求 `reviews`/`photos`） |
| `POST` | `/api/v1/maps/routes/transit` | 任一有效憑證 (`read`) | 按需呼叫 **Google Routes API · Transit**（月上限 `8,000` / 日 `300`，單段日本／全球大眾運輸轉乘、色票、起迄站與預估車資，自動省略過去時間防 400） |
| `GET` | `/api/v1/ingest` | `read` | 讀取通道資料（支援 `sinceRevision`、`summaryOnly`、`type`、`date` 與 `ETag` / `304 Not Modified`） |
| `POST` / `PUT` | `/api/v1/ingest` | `write` | 寫入／合併／覆寫資料（支援 `If-Match`、`X-Idempotency-Key`、`dryRun=true`、`createSnapshot=true`） |
| `PATCH` | `/api/v1/ingest` | `write` | 依 `id` 局部更新既有項目欄位（不覆蓋其他欄位） |
| `DELETE` | `/api/v1/ingest` | `delete` | 帶 `?type=&id=` 為**單筆 Tombstone 刪除**；未帶則清空整個通道 |
| `POST` | `/api/v1/ingest/compact` | `write` | 手動觸發指定通道 Inbox 壓縮合併回單一快照鍵 |
| `GET` | `/api/v1/trips/:channel/ops` | `read` + RBAC | 讀取項目列正規化（`trip_items`）資料與增量更新（支援 `sinceRevision` 與 `ETag` / `304 Not Modified`，首次自動 `db.batch()` 懶遷移） |
| `PATCH` | `/api/v1/trips/:channel/ops` | `write` + RBAC (`owner`/`editor`) | 項目列級 CAS 併發寫入（突破 900KB 上限、支援 20 人並發零 409 互蓋並廣播 `TripRoomDO`） |
| `POST` | `/api/v1/trips/:channel/live-share` | `admin` (`owner` / Master) | 產生或撤銷唯讀即時觀看 `liveToken`（撤銷時通知 `TripRoomDO` `/kick-viewers` 強制中斷既有觀看者 WS） |
| `POST / DELETE` | `/api/v1/trips/:channel/recap` | `owner` / Admin | 建立或撤銷嚴格白名單互動旅途回顧連結（`?recap=`，自動過濾護照 PDF、財務與 `place.notes`） |
| `GET` | `/api/v1/recap/:token` | 公開 (Recap Token) | 讀取公開互動旅途回顧內容並動態續簽精選 R2 照片（撤銷後回傳 HTTP `410`） |
| `GET` | `/api/v1/trips/:channel/live-ops` | `liveToken` | 唯讀即時觀看增量讀取（後端強制剝離 `expenses`、`price`、`budget` 與 `trip.memberProfiles` Email 隱私欄位） |
| `GET` | `/api/v1/realtime/viewer-ticket` | `liveToken` | 唯讀觀看者換取 60 秒一次性 WebSocket 票券（加入 `TripRoomDO` 唯讀監聽） |
| `POST` | `/api/v1/auth/google` | 公開 (+ 邀請碼) | 驗證 Google ID Token（Web Crypto RS256 JWKS）並簽發 30m `ltp_session` ＋ 輪替 `ltp_refresh` First-Party Cookie |
| `POST` | `/api/v1/auth/magic-link` | 公開 (+ Turnstile) | 發信前檢核帳號／邀請碼，透過 Resend 寄出 15 分鐘單次登入連結（每信箱 15 分鐘最多 2 封限流；正式環境絕不回傳 `debugToken`） |
| `POST` | `/api/v1/auth/magic-link/verify` | 公開 (+ 邀請碼) | 原子單次核銷 Magic Link Token（重放回 `401`）並簽發 `ltp_session` ＋ `ltp_refresh` Cookie |
| `POST` | `/api/v1/auth/refresh` | `ltp_refresh` Cookie | 輪替 Refresh Token 並續簽 30 分鐘 Access JWT（15 秒多分頁寬限期；偵測舊 Token 重放時立即撤銷整族 `family_id`） |
| `GET` / `POST` | `/api/v1/auth/me` · `/auth/logout` | 公開 / Cookie | 查詢目前多租戶登入狀態；登出時遞增 `users.token_version`、撤銷 Refresh Token 並清除 Cookies |
| `DELETE` | `/api/v1/auth/account` | User Session | **GDPR 自助刪除帳號**：自動將共同擁有行程移交其他 `owner`，單人行程級聯清空 D1 與 R2 檔案，並刪除帳號與全部工作階段 |
| `GET` | `/api/v1/admin/quotas` | Master Admin | 查詢全站 Google Maps / AI 每日與每月配額水位與 80% 成本預警儀表板 |
| `POST` | `/api/v1/telemetry/client-error` | 公開 (限流) | 接收前端 PII 遮罩後之錯誤堆疊與環境遙測（寫入 Analytics Engine / Logs，防敏感欄位外洩） |
| `GET / POST / DELETE` | `/api/v1/invites` | Master Admin / Owner | 管理多租戶註冊邀請碼（配額、期限、撤銷；Owner 可管理自己建立的邀請碼） |
| `POST` | `/api/v1/trips/:channel/invite-link` | `owner` / Admin | 產生綁定行程頻道與角色（`editor`/`viewer`）之一鍵邀請碼連結 (`?invite=&ch=`) |
| `POST` | `/api/v1/invites/accept` | User Session | 已登入成員兌換行程邀請碼並自動加入 `trip_members`（受 `AUTH_RATE_LIMITER` 保護） |
| `GET / POST / DELETE` | `/api/v1/trips/:channel/members` | `owner` / Admin | 管理單一行程成員角色（`owner` / `editor` / `viewer`；移除時保護 `owner_id` 並通知 `TripRoomDO` 即時踢出 `4003`） |
| `GET / PATCH` | `/api/v1/user/global` | User JWT | 嚴格依 `user_id` 隔離之個人全域資料（口袋景點庫、特休、世界足跡；`PATCH` 實際位元組上限 `512 KB`） |
| `GET` | `/api/v1/export` | `read` | 直接匯出標準檔案（`format=ics \| gpx \| csv \| json`，支援 `ETag` / `304 Not Modified`） |
| `GET / POST / DELETE` | `/api/v1/keys` | Master Admin | 子金鑰清單、簽發與撤銷 |
| `POST` | `/api/v1/notify/test` | Master Admin | 手動觸發／預覽 (`dryRun=true`) 每日 LINE & Resend 行程摘要推播 |
| `POST / GET / DELETE` | `/api/v1/media` | `write` / `read` / HMAC / `delete` | R2 憑證與附件上傳（單檔 ≤ 10MB、每頻道配額 `50MB` 超限回 `413`）、`?channel=` 列出頻道附件並簽發 24h `signedUrl`、HMAC 簽名讀取（支援 `ETag` / `304`）與刪除 |
| `POST` | `/api/v1/media/sign-batch` | `read` | 單次 SQL `IN (...)` ＋ HMAC Key 複用批次續簽最多 50 筆 R2 `r2Id`（強制頻道隔離） |
| `POST` | `/api/v1/ai/parse-receipt` | `write` | AI Gateway → Workers AI（`readJsonBodyWithLimit` 4MB；優先 `@cf/google/gemma-4-26b-a4b-it` 多模態 Data URI ＋ Magic Bytes MIME 判別 ＋ 舊視覺模型降級，回傳 `receipt.notes` 品項與免稅標記） |
| `POST` | `/api/v1/ai/parse-booking` | `write` | AI Gateway → Workers AI 訂房／機票文字抽取為標準化行程 JSON（上限 `128 KB`） |
| `POST` | `/api/v1/ai/chat` | `read` | AI Gateway → Workers AI 旅遊規劃助手（上限 `64 KB`，支援 `includeDocs: true` 融合 AI Search R2 憑證） |
| `POST` | `/api/v1/ai/search` | `read` + RBAC | Cloudflare AI Search 單頻道 R2 憑證與日誌語意檢索（上限 `16 KB`，強制鎖定 `folder = media/<channel>/`） |
| `GET` | `/api/v1/workflows/digest/:id` | Master Admin | 查詢 `DailyDigestWorkflow` 批次推播執行狀態（搭配 `POST /api/v1/notify/test?async=true`） |
| `POST` | `/mcp` | 任一有效 Token | Streamable HTTP MCP Server（JSON-RPC 2.0 · Protocol `2025-06-18` / `2025-03-26` / `2024-11-05`，限流＋512KB 上限，**34 Tools w/ Annotations + `structuredContent` + 5 Resources + 4 Prompts**；`GET`/`DELETE` → `405`、Notification → `202`） |
| `GET/POST/DELETE` | `/api/v1/templates` | GET 公開 / 寫刪需認證 | **F19 公開路線範本市集**（D1 `0009_templates_and_webhooks.sql`，強制去個資脫敏、256KB 上限、軟刪除） |
| `GET/POST/DELETE` | `/api/v1/trips/:channel/webhooks` | 需頻道讀寫權限 | **F21 自動化 Webhook 中心**（上限 3 組、HTTPS 白名單、SSRF 防護、HMAC-SHA256 簽章、`POST .../test` 測試推播） |
| `POST` | `/api/v1/realtime/ticket` | `read` | 申請 60 秒一次性 WebSocket 連線票券（存 D1 `ws_tickets`） |
| `GET (WS)` | `/api/v1/realtime?ticket=` | 一次性 Ticket | 升級為 Durable Objects (`TripRoomDO`) 即時廣播、在線 Presence 與欄位軟鎖 (`focus`) |

> 💡 `/api/v1/sync` 為 `/api/v1/ingest` 的完全等效別名。

---

## 5. 核心端點詳細規格

### 5.1 寫入與局部更新：`POST` / `PUT` / `PATCH /api/v1/ingest`

- **Query Parameters**：
  - `channel`（選填，預設 `default`）：`^[a-zA-Z0-9_-]{1,64}$`
  - `mode`（選填，預設 `merge`；`PUT` 預設 `replace`；`PATCH` 強制 `merge`）
  - `dryRun=true`（選填）：僅驗證格式並回傳預期 `projectedSummary`，**不寫入 D1 / KV**（零寫入額度消耗）
  - `createSnapshot=true`（選填，預設 `false`）：顯式要求時才建立 30 天免認證 `?magic=` / `?view=` 公開快照，避免機敏資料隱性暴露
- **Payload 大小上限**：`900 KB`（以 UTF-8 實際位元組數精準計算，安全低於 D1 單列 1 MB 上限）。

#### 支援的 Request Body 欄位（可混搭傳入）

| 單筆簡寫欄位 (Object) | 批量陣列欄位 (Array) | 說明 |
| :--- | :--- | :--- |
| `"ticket": { ... }` | `"tickets": [ ... ]` | 機票訂單（去回程日期、航班號、機場、票價） |
| `"hotel": { ... }` | `"hotels": [ ... ]` | 飯店住宿（`name`, `checkIn`, `checkOut`, `priceTotal`, `lat`, `lng`） |
| `"activity": { ... }` | `"activities": [ ... ]` | 活動／交通／景點（`title`, `startDate`, `time`, `lat`, `lng`, `notes`） |
| `"place": { ... }` | `"places": [ ... ]` | 每日排程景點（`name`, `dayIndex`, `lat`, `lng`, `rating`, `travelModeToNext`） |
| `"day": { ... }` | `"days": [ ... ]` | 每日主題與景點清單 |
| `"reservation": { ... }` | `"reservations": [ ... ]` | 16 種通用預訂憑證 |
| `"expense": { ... }` | `"expenses": [ ... ]` | 多幣別記帳支出（支援 `paidBy` 或多人 `payers`） |
| `"packingItem": { ... }` | `"packingItems": [ ... ]` | 行李清單項目（含 `bagName`, `weightGrams`, `isPacked`） |
| `"todo": { ... }` | `"todos": [ ... ]` | 行前待辦事項（含 `priority`, `dueDate`, `isDone`） |
| `"collabItem": { ... }` | `"collabItems": [ ... ]` | 旅伴共筆項目（`kind: note \| link \| poll \| next`） |
| `"collection": { ... }` | `"collections": [ ... ]` | 跨旅程口袋景點庫（通常同步於 `_global` 系統隔離頻道） |
| `"journalEntry": { ... }` | `"journalEntries": [ ... ]` | 旅途日誌項目（支援 R2 永久 `r2Id` 與批次簽名續期） |
| `"vacayLeave": { ... }` | `"vacayLeaves": [ ... ]` | 特休與連假規劃紀錄（通常同步於 `_global` 頻道） |
| `"atlasBucketItem": { ... }` | `"atlasBucket": [ ... ]` | 世界足跡 Bucket List（通常同步於 `_global` 頻道） |

> 🔒 **系統頻道隔離慣例 (`_global`)**：以底線 `_` 開頭的頻道（如 `_global`）用於跨旅程全域資料同步，Worker 會自動將其排除於 `GET /api/v1/channels` 列表與每日 Cron 推播外，不污染一般行程頻道。

---

### 5.2 讀取與篩選查詢：`GET /api/v1/ingest`

- **Query Parameters**：
  - `channel`（選填，預設 `default`）
  - `sinceRevision`（選填）：若雲端 `revision <= sinceRevision`，回傳 `hasUpdate: false`（不傳 `data`）。
  - `summaryOnly=true`（選填）：僅回傳 `revision`、`updatedAt`、`summary` 與 `tombstoneCount`（省流量與 AI Token）。
  - `type`（選填，逗號分隔）：例如 `type=activities,expenses`，僅回傳指定陣列。
  - `date`（選填，`YYYY-MM-DD`）：僅回傳符合該日期的項目。
- 帶入 `type` 或 `date` 時，回應將明確標記 **`"filtered": true`**，並於一般讀取回應附帶 **`"tombstones": [...]`** 供同步端識別已刪除項目。

---

### 5.3 單筆刪除與清空：`DELETE /api/v1/ingest`（需 `delete` 權限）

- **單筆 Tombstone 刪除（推薦）**：
  - `?channel=<ch>&type=<field>&id=<itemId>`
  - 不會清空整個通道；於 Inbox 記錄 Tombstone 並於讀取時濾除該筆項目。
- **清空整個通道**：
  - `?channel=<ch>`（不帶 `type` 與 `id`），將清空 D1 該頻道資料與 Tombstone（KV 回退模式則刪除該通道所有 KV 鍵）。

---

### 5.4 標準格式直接匯出：`GET /api/v1/export`（需 `read` 權限）

- **Query Parameters**：
  - `channel`（選填，預設 `default`）
  - `format`：`ics`（RFC 5545 行事曆）、`gpx`（GPX 1.1 航點）、`csv`（費用報表 UTF-8 BOM，自動防 Excel 公式注入）、`json`（預設）。

---

## 6. 實戰呼叫範例

### 範例一：單筆追加活動（含 `X-Idempotency-Key` 冪等保護）
```bash
curl -X POST "https://<YOUR_WORKER_URL>/api/v1/ingest?channel=tokyo2026&mode=merge" \
  -H "Authorization: Bearer <YOUR_TOKEN>" \
  -H "X-Idempotency-Key: act-20261225-dinner-01" \
  -H "Content-Type: application/json" \
  -d '{
    "activity": {
      "id": "act-2026-1225-dinner",
      "title": "六本木燒肉晚餐",
      "category": "dining",
      "startDate": "2026-12-25",
      "time": "19:30",
      "location": "六本木之丘",
      "currency": "JPY",
      "price": 8000,
      "priceTWD": 1760,
      "lat": 35.6604,
      "lng": 139.7292,
      "notes": "已預約 19:30 雙人位"
    }
  }'
```

### 範例二：局部更新 (`PATCH`) 與寫入試跑 (`?dryRun=true`)
```bash
# 僅將待辦標記為完成，不覆蓋其他欄位
curl -X PATCH "https://<YOUR_WORKER_URL>/api/v1/ingest?channel=tokyo2026" \
  -H "Authorization: Bearer <YOUR_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{ "todo": { "id": "todo-jr-pass", "isDone": true } }'

# 試跑驗證 JSON 格式與合併筆數（零 D1 / KV 寫入）
curl -X POST "https://<YOUR_WORKER_URL>/api/v1/ingest?channel=tokyo2026&dryRun=true" \
  -H "Authorization: Bearer <YOUR_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{ "expense": { "id": "exp-1", "title": "拉麵", "amount": 1480, "currency": "JPY" } }'
```

### 範例三：單筆刪除 (`DELETE ?type=&id=`)
```bash
curl -X DELETE "https://<YOUR_WORKER_URL>/api/v1/ingest?channel=tokyo2026&type=activities&id=act-2026-1225-dinner" \
  -H "Authorization: Bearer <YOUR_DELETE_ENABLED_TOKEN>"
```

### 範例四：篩選查詢與一行匯出 `.ics` / `.csv` / `.gpx`
```bash
# 只看摘要筆數（省流量與 AI Token）
curl -s -H "Authorization: Bearer <YOUR_TOKEN>" \
  "https://<YOUR_WORKER_URL>/api/v1/ingest?channel=tokyo2026&summaryOnly=true"

# 篩選特定日期的活動與費用
curl -s -H "Authorization: Bearer <YOUR_TOKEN>" \
  "https://<YOUR_WORKER_URL>/api/v1/ingest?channel=tokyo2026&type=activities,expenses&date=2026-12-25"

# 直接下載標準行事曆、費用 CSV 與 GPX 航跡
curl -fsSL -H "Authorization: Bearer <YOUR_TOKEN>" "https://<YOUR_WORKER_URL>/api/v1/export?channel=tokyo2026&format=ics" -o trip.ics
curl -fsSL -H "Authorization: Bearer <YOUR_TOKEN>" "https://<YOUR_WORKER_URL>/api/v1/export?channel=tokyo2026&format=csv" -o expenses.csv
curl -fsSL -H "Authorization: Bearer <YOUR_TOKEN>" "https://<YOUR_WORKER_URL>/api/v1/export?channel=tokyo2026&format=gpx" -o route.gpx
```

### 範例五：診斷端點、金鑰自檢與 OpenAPI 3.1
```bash
# 健康檢查 & OpenAPI 3.1 規格（無須認證）
curl -s "https://<YOUR_WORKER_URL>/api/v1/health"
curl -s "https://<YOUR_WORKER_URL>/api/v1/openapi.json"

# 檢驗目前憑證角色與權限
curl -s -H "Authorization: Bearer <YOUR_TOKEN>" "https://<YOUR_WORKER_URL>/api/v1/whoami"

# 列出所有活躍通道 (僅 Master Token) & 手動壓縮 Inbox
curl -s -H "Authorization: Bearer <YOUR_MASTER_TOKEN>" "https://<YOUR_WORKER_URL>/api/v1/channels"
curl -X POST -H "Authorization: Bearer <YOUR_TOKEN>" "https://<YOUR_WORKER_URL>/api/v1/ingest/compact?channel=tokyo2026"
```

### 範例六：使用 Python 腳本自動寫入行程
```python
import requests

WORKER_URL = "https://<YOUR_WORKER_URL>/api/v1/ingest"
API_TOKEN = "<YOUR_TOKEN>"

resp = requests.post(
    WORKER_URL,
    params={"channel": "tokyo2026", "mode": "merge"},
    headers={
        "Authorization": f"Bearer {API_TOKEN}",
        "X-Idempotency-Key": "act-20261226-nikko-01",
    },
    json={
        "activity": {
            "id": "act-2026-1226-nikko",
            "title": "日光東照宮參拜",
            "category": "attraction",
            "startDate": "2026-12-26",
            "time": "11:45",
            "location": "日光東照宮",
            "currency": "JPY",
            "price": 2200,
            "priceTWD": 484,
            "lat": 36.7581,
            "lng": 139.5988,
            "notes": "世界遺產巡遊巴士一日券 ¥600 + 門票 ¥1,600",
        }
    },
    timeout=10,
)
print(resp.status_code, resp.json())
```

### 範例七：連接輕量 MCP Server (`POST /mcp` · Streamable HTTP JSON-RPC 2.0)
> 🤖 **完整步驟教學、各 AI 客戶端設定法、21 工具參數對照表、Resources / Prompts 與排錯指南**，請參閱專篇手冊：**[MCP Server 詳細設定與使用手冊 (docs/mcp-guide.md)](./mcp-guide.md)**。

Worker 內建零依賴 MCP Server（Protocol `2025-06-18` · **21 組旅遊工具**含 `annotations` 與 `structuredContent`、新增 `batch_upsert_places` 與 `get_trip_health`，並提供 5 種 `trip://{channel}/...` Resources 與 4 組 Prompts），全面套用原生 `429` 速率限制與 Master / Sub-Key / User RBAC 細粒度權限控管：

**Claude Desktop / Claude Code / Cursor / Windsurf / Antigravity 設定範例：**
```json
{
  "mcpServers": {
    "light-trip-plan": {
      "type": "http",
      "url": "https://<YOUR_WORKER_URL>/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_SUB_KEY>"
      }
    }
  }
}
```
```bash
# 列出 MCP 工具清單
curl -s -X POST "https://<YOUR_WORKER_URL>/mcp" \
  -H "Authorization: Bearer <YOUR_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'

# 呼叫工具：查詢指定頻道摘要
curl -s -X POST "https://<YOUR_WORKER_URL>/mcp" \
  -H "Authorization: Bearer <YOUR_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_trip_summary","arguments":{"channel":"tokyo2026"}}}'
```

### 範例八：列級併發同步 (`/trips/:channel/ops`) 與多租戶邀請碼／RBAC
```bash
# 1. Admin 建立邀請碼（上限 20 人使用）
curl -s -X POST "https://<YOUR_WORKER_URL>/api/v1/invites" \
  -H "Authorization: Bearer <YOUR_MASTER_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"label":"2026東京團","maxUses":20,"expiresInDays":30}'

# 2. 寄出 Email Magic Link（需已設定 RESEND_API_KEY）
curl -s -X POST "https://<YOUR_WORKER_URL>/api/v1/auth/magic-link" \
  -H "Content-Type: application/json" \
  -d '{"email":"member@example.com"}'

# 3. 列級增量寫入單一景點（不覆蓋他人同時編輯的其他項目）
curl -s -X PATCH "https://<YOUR_WORKER_URL>/api/v1/trips/tokyo2026/ops" \
  -H "Authorization: Bearer <YOUR_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"ops":[{"op":"upsert","itemType":"places","itemId":"place-sensoji","baseVersion":0,"data":{"name":"淺草寺","time":"09:30","dayIndex":1}}]}'

# 4. 指派行程成員權限 (owner / editor / viewer)
curl -s -X POST "https://<YOUR_WORKER_URL>/api/v1/trips/tokyo2026/members" \
  -H "Authorization: Bearer <YOUR_MASTER_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"email":"member@example.com","role":"editor"}'
```

---

## 7. HTTP 狀態碼與錯誤排解

| 狀態碼 | 原因 | 解決方式 |
| :--- | :--- | :--- |
| **`200 OK`** | 操作成功 | 回傳 JSON 內含 `revision` 與 `summary`（或匯出檔案），並附 `X-Request-Id`、`X-API-Version` 與 `ETag`（支援讀取端點） |
| **`202 Accepted`** | Notification / 非同步工作已受理 | 無 `id` 之 MCP Notification 或 `?async=true` Workflow 任務 |
| **`304 Not Modified`** | 條件式快取命中 | `If-None-Match` 與目前資源 `ETag` 相符，空 Body 節省流量 |
| **`400 Bad Request`** | JSON 語法錯誤或參數不合法 | 回傳 `{ error, code: "BAD_REQUEST", requestId }` |
| **`401 Unauthorized`** | 缺少認證標頭、Token 不符或子金鑰已撤銷／過期 | 回傳 `{ error, code: "UNAUTHORIZED", requestId }`；可用 `/api/v1/whoami` 檢查 |
| **`403 Forbidden`** | 子金鑰缺少對應權限（`read`/`write`/`delete`）、跨通道存取或非 Master 呼叫管理端點 | 回傳 `{ error, code: "FORBIDDEN", requestId }` |
| **`405 Method Not Allowed`** | HTTP 方法不支援（例如對 `/mcp` 送 `GET`） | 回傳 `{ error, code: "METHOD_NOT_ALLOWED", requestId }` 與 `Allow` 標頭 |
| **`409 Conflict`** | 樂觀鎖 `revision` / `baseVersion` 衝突 | 回傳 `{ error, code: "CONFLICT", requestId }`，請重新拉取後重試 |
| **`413 Payload Too Large`** | 單次請求超過 `900 KB`（MCP `512 KB`） | 回傳 `{ error, code: "PAYLOAD_TOO_LARGE", requestId }` |
| **`429 Too Many Requests`** | 觸發原生速率限制或同 IP 60 秒內認證失敗達 20 次 | 回傳 `{ error, code: "RATE_LIMITED", requestId }` 與 `Retry-After` 標頭 |
| **`500 Internal Server Error`** | 儲存綁定未就緒或未預期例外 | 回傳 `{ error, code: "INTERNAL_ERROR", requestId }` 供日誌追蹤 |
| **`503 Service Unavailable`** | Worker 尚未設定 `API_SECRET_TOKEN` 或對應 Binding | 回傳 `{ error, code: "SERVICE_UNAVAILABLE", requestId }` |
