# 🔌 Light Trip Plan API 與 MCP 串接指南 (`v0.5.1`)

本文件說明 Cloudflare Worker (`flight-api-proxy`) 提供的 REST API、多租戶認證機制、Google Maps 省錢按需代理與原生 MCP Server 規格。

預設端點範例：`https://trip-api.imcloud.dev`（完整 OpenAPI JSON 規格可由 `GET /api/v1/openapi.json` 取得）。

---

## 1. 認證方式（SSOT）

所有受保護的 `/api/v1/*` 與 `/mcp` 端點均透過 `authenticateApiRequest` 驗證，支援三種憑證：

| 憑證類型 | 傳遞方式 | 權限範圍 |
| :--- | :--- | :--- |
| **Master Admin Token** | `Authorization: Bearer <API_SECRET_TOKEN>` 或 `X-API-Key` | 全系統管理員（`read` / `write` / `delete` / `admin`）。若請求同時攜帶有效 `ltp_session` Cookie，會安全解析 `sessionUserId` 供新建頻道自動歸屬擁有者。 |
| **子金鑰（Sub-Key）** | `Authorization: Bearer ltp_sk_...` | 依簽發時指定之 `permissions`（`read` / `write` / `delete`）與 `allowedChannels` 嚴格隔離（Fail-Closed）。 |
| **團隊帳號 Session JWT** | First-Party HttpOnly Cookie `ltp_session` 或 `Authorization: Bearer <JWT>` | 依 `trips.owner_id` 與 `trip_members`（`owner` / `editor` / `viewer`）授權；不可存取 `_` 開頭系統保留頻道。 |

---

## 2. 核心 REST API 端點總覽

### 2.1 系統診斷與規格
- `GET /api/v1/health`：回報版本（`0.5.1`）、部署 ID、D1 / R2 / KV / DO / AI / AI Search / Workflows / Rate Limiter 綁定狀態，以及 `googleMapsProxyConfigured` 布林旗標。
- `GET /api/v1/openapi.json`：OpenAPI 3.1 規格。
- `GET /api/v1/whoami`：檢視目前憑證角色與權限。

### 2.2 行程同步與頻道管理
- `GET /api/v1/channels`（支援 `?meta=true`）：
  - 回傳目前憑證有權存取的頻道清單（排除 `_global` 等系統頻道）。
  - `?meta=true` 額外回傳 `items[]`：`{ channel, title, startDate, endDate, revision, updatedAt, ownerId, ownerName, myRole }`（**絕不暴露 `ownerEmail`**）。
- `GET /api/v1/ingest?channel=<ch>&sinceRevision=<n>`：強一致讀取整包行程資料（支援 `summaryOnly`、`type`、`date` 篩選）。
- `POST` / `PUT` / `PATCH /api/v1/ingest?channel=<ch>&mode=merge|replace`：寫入或合併行程資料（支援 `If-Match` / `baseRevision` 樂觀鎖與 `X-Idempotency-Key` 冪等鍵；新頻道自動寫入 `trips.owner_id` 與 `trip_members(owner)`）。
- `DELETE /api/v1/ingest?channel=<ch>&type=<type>&id=<id>`：單筆 Tombstone 刪除（清空整頻道限定 Master Admin）。
- `GET` / `PATCH /api/v1/trips/:channel/ops`：項目級細粒度增量讀寫（支援單筆 `baseVersion` CAS 衝突檢查）。
- `GET /api/v1/export?channel=<ch>&format=json|ics|gpx|csv`：直接匯出多種格式。

### 2.3 多租戶帳號、邀請碼與成員 RBAC
- `POST /api/v1/auth/google`：Google ID Token 登入／註冊（須驗證 `GOOGLE_CLIENT_ID` 受眾）。
- `POST /api/v1/auth/magic-link` & `GET /api/v1/auth/magic-link/verify`：Email 魔法連結登入。
- `GET /api/v1/auth/me` & `POST /api/v1/auth/logout`：查詢與登出目前 Session。
- `POST /api/v1/trips/:channel/invite-link`：為指定行程產生帶頻道與角色綁定之邀請碼（`LTP-XXXXXXXX`）。
- `GET` / `POST` / `DELETE /api/v1/trips/:channel/members`：查詢、指派或移除行程成員（移除時即時推播 Durable Object `member_revoked` 清除快取；禁止移除或降級原始擁有者）。

### 2.4 即時協作、分享與媒體
- `POST /api/v1/realtime/ticket` & `GET /api/v1/realtime?ticket=<wst_...>`：核發與核銷一次性 WebSocket 連線票券。
- `POST /api/v1/trips/:channel/live-share` & `GET /api/v1/live-ops?channel=<ch>&token=<live_...>`：啟用／撤銷即時唯讀直播分享（自動剝除 `memberProfiles` 等隱私欄位）。
- `POST /share` & `GET /share/:uuid`：建立與讀取 30 天 TTL 靜態分享快照。
- `GET` / `POST` / `DELETE /api/v1/media`：R2 附件清單、上傳與刪除（簽章下載連結）。

### 2.5 Google Maps 省錢按需代理（Pay-as-you-go Fail-Closed 防爆）
所有端點皆強制要求登入認證（Sub-Key 須具 `read` 權限）＋ `API_RATE_LIMITER` ＋ Edge Cache 優先命中（HIT 不扣次）＋ D1 原子「月＋日雙層硬上限」（無 D1/KV 或寫入失敗回 `503` Fail-Closed；超額回 `429`）：

| 端點 | 對應 Google SKU | 預設月上限 / 日上限 | 說明 |
| :--- | :--- | :---: | :--- |
| `GET /api/v1/maps/quota` | — | — | 查詢本月與今日 3 個 SKU 桶之 `{ dayUsed, dayLimit, monthUsed, monthLimit }` 與 `configured` 狀態。 |
| `POST /api/v1/maps/places/search` | Places API (New) · **Pro**（官方免費 5,000/月） | `4,000` / `150` | 鎖定最小 Pro FieldMask（`id, displayName, formattedAddress, location, googleMapsUri, primaryTypeDisplayName`），Edge Cache 24h。 |
| `POST /api/v1/maps/places/enrich` | Places API (New) · **Enterprise**（官方免費 1,000/月） | `850` / `30` | 單點補齊結構化 `openingHours`（含多時段 `ranges` 與 `closedDays`）、`googleRating`、`googleRatingCount`、`googlePlaceId`、`googleMapsUri`；**絕不請求高價 `reviews` / `photos`**。Edge Cache 24h。 |
| `POST /api/v1/maps/routes/transit` | Routes API · **Transit**（官方免費 10,000/月） | `8,000` / `300` | 單段大眾運輸轉乘估算（含路線色票、起迄站、停靠站數與預估車資）；自動省略過去時間避免 400。Edge Cache 15m。 |

---

## 3. 原生 MCP Server (`POST /mcp`)

採用 **Streamable HTTP JSON-RPC 2.0**（協定版本 `2024-11-05`，`serverInfo: light-trip-plan-mcp v0.5.1`），嚴格共用既有 Bearer Token 認證與頻道 RBAC 隔離。

### 內建操作規則（`initialize.instructions`）
1. 修改前先讀：`list_channels` → `get_trip_summary` → `get_day_plan`，確認精確 ID 與 `startDate`。
2. 每日時間軸單一真相源（SSOT）為 `places`：優先使用 `add_place`（傳入 `date: YYYY-MM-DD` 與 `time: HH:mm` 自動依時間順序插入）或 `patch_item(type: 'places')` / `reorder_day_places`。
3. `activities` 寫入／更新／刪除會自動連動對應 `places`，請勿重複新增。
4. 嚴禁於 `days` 物件中嵌入冗餘 `places` 陣列。
5. 開新行程頻道時建議採 `<ownerSlug>-<tripSlug>` 命名，並先呼叫 `patch_item(type: 'trips', item: { id: 'default', title, startDate, endDate })`。

### 常用 MCP Tools
- **查詢類**：`list_channels`（回傳 `channels: string[]` ＋ 經 RBAC 過濾之 `items` 歸屬摘要）、`get_trip_summary`、`get_day_plan`（支援 `member` 視角篩選）、`get_weather_forecast`、`search_trip_docs`。
- **寫入／排程類**：`add_place`、`add_activity`、`add_expense`、`add_todo`、`patch_item`、`delete_item`、`reorder_day_places`。

### 客戶端設定範例（Claude Desktop / Cursor）
```json
{
  "mcpServers": {
    "light-trip-plan": {
      "url": "https://trip-api.imcloud.dev/mcp",
      "headers": {
        "Authorization": "Bearer ltp_sk_your_subkey_here"
      }
    }
  }
}
```
