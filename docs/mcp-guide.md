# 🤖 Light Trip Plan MCP Server 詳細設定與使用手冊 (`docs/mcp-guide.md` · v0.5.1)

Light Trip Plan 內建零依賴 **Streamable HTTP MCP Server (`POST /mcp`, JSON-RPC 2.0 · 支援協定版本協商 `2025-06-18` / `2025-03-26` / `2024-11-05`)**，具備完整 **Tool Annotations**、**`structuredContent`**、**MCP Resources** 與 **MCP Prompts**；讓 **Claude Desktop、Claude Code、Cursor、Windsurf、Antigravity 與 Cloudflare AI / MCP Portal** 直接安全讀寫您的雲端行程，並透過 Durable Objects WebSocket 秒級同步到所有旅伴瀏覽器。

> **Streamable HTTP 合規行為**：`GET /mcp` 與 `DELETE /mcp` 回傳 `405 Method Not Allowed`（附 `Allow: POST, OPTIONS`）；無 `id` 的 JSON-RPC Notification（如 `notifications/initialized`）回傳 `202 Accepted`（空 Body）；所有回應標頭附帶協商後的 `MCP-Protocol-Version` 與 `X-Request-Id`。
>
> **模組化後端結構（v0.5.1）**：MCP 核心已由單體拆分為 [mcpHandler.js](../cloudflare-worker/lib/mcpHandler.js)（薄路由分發與具名匯出）、[mcpSchemas.js](../cloudflare-worker/lib/mcpSchemas.js)（**34 Tools** / Resources / Prompts 定義與 `instructions`）與 [mcpAnalytics.js](../cloudflare-worker/lib/mcpAnalytics.js)（嚴格座標／URI 消毒、健檢與統一預算引擎，含 `dailyPace`），並共用 `@shared`（`sharedFinance.js` / `sharedPure.js`）純函式。
>
> **Wave 1–4 新增商業級 MCP 2.0 工具（21 → 34 Tools）**：`manage_collections`、`manage_vacay_leaves`、`manage_atlas_bucket`（個人隔離 `user_global_items` 全域 CRUD）、`share_meeting_point`、`add_booking_reminder`、`list_booking_countdowns`、`manage_shopping_list`、`vote_place`、`add_place_comment`、`import_text_itinerary`、`manage_prep_tasks`、`simulate_schedule_recovery`、`list_public_templates`。

---

## 1. MCP 運作架構與秒同步流程

```mermaid
sequenceDiagram
    participant AI as AI 客戶端 (Claude / Cursor / Antigravity / MCP Portal)
    participant Worker as Cloudflare Worker v0.5.1 (POST /mcp)
    participant Guard as authGuard.js (Sub-Key / User RBAC / Rate Limit)
    participant D1 as Cloudflare D1 (trips + trip_items SSOT)
    participant DO as Durable Objects (TripRoomDO)
    participant Web as 旅伴瀏覽器 (Light Trip Plan)

    AI->>Worker: 1. initialize (取得 serverInfo + 寫入規範 instructions)
    AI->>Worker: 2. tools/call: list_channels (取得授權頻道與歸屬摘要)
    Worker->>Guard: 驗證 Bearer Token 與頻道白名單 (Fail-Closed)
    Guard-->>Worker: 通過 (僅回傳授權頻道，絕不洩漏他團)
    Worker-->>AI: { channels: [...], items: [{ channel, title, ownerName, ... }] }

    AI->>Worker: 3. tools/call: add_place / patch_item / add_activity
    Worker->>D1: 寫入 trip_items (依 HH:mm 自動排序 + 活動連動 place_<actId>)
    Worker->>DO: 廣播 op_applied 即時事件
    DO-->>Web: 秒級刷新時間軸與 DataContext (免重新整理)
    Worker-->>AI: 回傳新 revision 與操作結果
```

---

## 2. 一步步設定流程

### 步驟一：取得 MCP 端點網址
- 您的 Cloudflare Worker 端點加上 `/mcp`，例如：
  ```text
  https://trip-api.imcloud.dev/mcp
  ```
- 確認後端已啟用 MCP：存取 `https://trip-api.imcloud.dev/api/v1/health`，回應中應包含 `"mcpEnabled": true`、`"mcpToolsCount": 21`、`"mcpProtocolVersions": ["2025-06-18", "2025-03-26", "2024-11-05"]`、`"mcpResourcesEnabled": true`、`"mcpPromptsEnabled": true` 與 `"version": "0.5.1"`。

### 步驟二：簽發專屬子金鑰 (`ltp_sk_...`)（強烈推薦，勿直接外流 Master Token）

前往網頁版右上角 **「📤 匯入匯出 & 手冊」 → 「🔌 API 寫入接口」 → 子金鑰管理**（或使用 `POST /api/v1/keys`），依使用情境選擇權限與通道白名單：

| 使用情境 | 建議 `permissions` | 建議 `allowedChannels` | 說明 |
| :--- | :--- | :--- | :--- |
| **單趟旅程共編（最安全）** | `["read", "write"]` | `["imhahac-osaka-2027", "_global"]` | AI 只能讀寫指定旅程與口袋庫，無法動到其他行程，也不能刪除整筆資料。 |
| **單趟旅程完整管理（含刪除）** | `["read", "write", "delete"]` | `["imhahac-osaka-2027", "_global"]` | 允許 AI 使用 `delete_item` 移除不要的景點／活動。 |
| **允許 AI 開新行程頻道** | `["read", "write", "delete"]` | `["*"]` | **重要**：若希望 AI 透過 MCP 建立**全新的雲端頻道**（例如 `imhahac-kyoto-2027`），`allowedChannels` **必須設為 `["*"]`**，否則寫入未列於白名單的新頻道會被 `authGuard` 攔截回 `403`。 |
| **純查詢唯讀助理** | `["read"]` | `["tokyo-2026"]` | 只可查詢行程、天氣、預算與搜尋 R2 憑證，所有寫入工具一律拒絕。 |

> 💡 **提示**：您也可以使用多租戶帳號登入後的 User Session JWT 作為 Bearer Token，權限將自動依 `trips.owner_id` 與 `trip_members`（`owner`/`editor`/`viewer`）控管。

---

## 3. 各大 AI 客戶端設定範例

### 3.1 Claude Desktop / Cursor / Windsurf / Antigravity
在對應的 MCP 設定檔（如 Claude Desktop `claude_desktop_config.json`、Cursor `.cursor/mcp.json` 或 Antigravity MCP 設定）加入：

```json
{
  "mcpServers": {
    "light-trip-plan": {
      "type": "http",
      "url": "https://trip-api.imcloud.dev/mcp",
      "headers": {
        "Authorization": "Bearer ltp_sk_your_subkey_here"
      }
    }
  }
}
```

### 3.2 Cloudflare AI / MCP Portal（支援 Gemini / Claude 網頁版）
1. 在 MCP Portal 新增 Remote MCP Server：
   - **Server URL**：`https://trip-api.imcloud.dev/mcp`
   - **Transport**：`Streamable HTTP`
   - **Authentication Header**：`Authorization: Bearer ltp_sk_your_subkey_here`
2. 連線後先讓 AI 執行一次 `list_channels`，確認只看到該子金鑰授權的頻道（系統已內建子金鑰過濾，不會回 `403` 也不會洩漏其他頻道）。

### 3.3 終端機 `curl` 快速驗證連線
```bash
# 1. 測試 initialize（應回傳 serverInfo v0.5.1 與內建寫入規範 instructions）
curl -s -X POST "https://trip-api.imcloud.dev/mcp" \
  -H "Authorization: Bearer ltp_sk_your_subkey_here" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}'

# 2. 列出可存取的頻道與擁有者歸屬摘要
curl -s -X POST "https://trip-api.imcloud.dev/mcp" \
  -H "Authorization: Bearer ltp_sk_your_subkey_here" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_channels","arguments":{}}}'
```

---

## 4. 完整 21 組 MCP Tools 規格總覽（全工具含 `annotations` 與 `structuredContent`）

> 所有工具皆標註 MCP 標準安全屬性（`readOnlyHint`、`destructiveHint`、`idempotentHint`、`openWorldHint`）；查詢類與非錯誤物件回傳同時包含 `content[0].text` 與結構化 `structuredContent`。

### 4.1 查詢與檢索類（需 `read` 權限）

| Tool 名稱 | 必填參數 | 選填參數 | 功能說明 |
| :--- | :--- | :--- | :--- |
| **`list_channels`** | 無 | 無 | 列出憑證有權存取的頻道（排除 `_global`），同時回傳 `channels: string[]` 與經 RBAC 嚴格過濾之 `items[]`（含 `title`、`ownerName`、`startDate`、`endDate`、`revision`，絕不暴露 `ownerEmail`）。 |
| **`get_trip_summary`** | `channel` | 無 | 取得指定頻道的旅程標題、起迄日期、版本號與各類別項目總數。 |
| **`get_day_plan`** | `channel`, `date` (`YYYY-MM-DD`) | `member` | 讀取指定日期的景點、活動、住宿與待辦（使用 `parseOptionalDayIndex` 嚴格隔離未排程 `dayIndex: null` 站點，避免誤入 Day 0；`missingCoordPlaceIds` 改用 `@shared` `isCancelledItem` 排除已取消站點）；支援依 `member` 成員視角篩選。 |
| **`get_trip_health`** | `channel` | 無 | **唯讀行程健檢**：一次回傳缺座標站點（排除已取消站）、同日時間倒掛、缺住宿夜（排除已取消飯店）、未排日站點與 `0–100` `healthScore`。 |
| **`list_bookings`** | `channel` | `member` | 列出機票、飯店與各式預訂憑證（支援 `member` 視角篩選）。 |
| **`get_budget_summary`** | `channel` | 無 | 取得旅程總預算、手動支出與作用域內機票／住宿／活動／預訂合計（排除已取消與確認碼重複項；對非 TWD 行程正確換算 `totalExpenseTWD` 並修復 `rateToTripBase` 重複除匯率）。 |
| **`get_packing_and_todos`** | `channel` | `onlyIncomplete` | 讀取行李清單與行前待辦（設 `onlyIncomplete: true` 僅回傳未完成項目）。 |
| **`get_global_collections`** | 無 | 無 | 優先讀取登入使用者專屬隔離的 D1 `user_global_items`（含 `collections`、`vacayLeaves`、`atlasBucket`、`journalEntries`）；若該用戶無列紀錄則優雅回退舊版 `_global` 頻道。 |
| **`get_weather_forecast`** | `lat`, `lng` | 無 | 透過 Open-Meteo 查詢指定座標 7 天天氣預報（嚴格過濾空值與 `(0,0)`；`openWorldHint: true`）。 |
| **`search_trip_docs`** | `channel`, `query` | 無 | 透過 Cloudflare AI Search 語意檢索該頻道上傳至 R2 的 PDF 票券、訂房確認單與日誌（強制隔離單一頻道目錄 `media/<channel>/`）。 |
| **`list_journals`** | 無（`channel` 於 `channel`/`all` 必填） | `channel`, `scope` (`channel`/`global`/`all`) | 讀取單趟頻道、個人全域 `user_global_items` 或雙軌去重合併後的旅程日誌清單（`journalEntries`），可供 AI 整理遊記或挑選 `?recap=` 白名單回顧內容。 |

### 4.2 寫入、排程與刪除類（需 `write` / `delete` 權限）

| Tool 名稱 | 權限 | 必填參數 | 選填參數 | 功能說明 |
| :--- | :---: | :--- | :--- | :--- |
| **`add_place`** | `write` | `channel`, `name` | `date` (`YYYY-MM-DD`, **推薦**), `dayIndex`, `time` (`HH:mm`), `address`, `notes`, `lat`, `lng`, `durationMin`, `category`, `status`, `members`, `linkedReservationIds`, `linkedMediaIds`, `googlePlaceId`, `googleMapsUri` | **每日時間軸首選寫入工具（SSOT）**：傳入 `date` 與 `time` 會自動換算 `dayIndex`、標記 `sourceDate`、依時間順序插入正確順位，並支援 `category`（`attraction`/`food`/`transport`/`lodging`/`shopping`/`other`）、`status`（`active`/`cancelled`）、憑證綁定與嚴格 Google Maps URI 白名單。 |
| **`batch_upsert_places`** | `write` | `channel`, `places` (1–50 筆) | 每筆支援 `id`, `date`, `dayIndex`, `orderIndex`, `name`, `time`, `address`, `notes`, `lat`, `lng`, `durationMin`, `category`, `status`, `members`, `googlePlaceId`, `googleMapsUri` | **單次原子批次排程**：將建立一整天行程從多次寫入壓縮為 **1 次 Revision**，支援既有站點直接傳入新 `dayIndex` 改日並重算 `sourceDate`、同批次重複 `id` 以 Map 去重（last-write-wins）、嚴格排除未排程 `dayIndex: null` 滲入 Day 0、過濾 `(0,0)` 與非法 URI。 |
| **`reorder_day_places`** | `write` | `channel`, `dayIndex`, `orderedPlaceIds` | 無 | 依指定 ID 順序重排當日景點，**無損保留**未列於清單中的其他成員景點及 `members` / `alternatives` 等所有欄位。 |
| **`add_activity`** | `write` | `channel`, `title`, `startDate` | `time`, `location`, `notes`, `lat`, `lng`, `members` | 新增票券／活動項目，後端會**自動同步建立對應的 `place_<actId>` 景點卡片**並同步有效座標（請勿重複再呼叫 `add_place`）。 |
| **`add_hotel`** | `write` | `channel`, `name`, `checkIn`, `checkOut` | `address`, `confirmationNo`, `lat`, `lng`, `members` | 新增或合併住宿紀錄（支援嚴格座標與指派特定成員分房）。 |
| **`add_todo`** | `write` | `channel`, `title` | `dueDate`, `priority` (`low`/`medium`/`high`) | 新增行前待辦事項。 |
| **`add_expense`** | `write` | `channel`, `title`, `amount` | `currency`, `category`, `paidBy`, `participants`, `date`, `notes`, `isTaxFree`, `taxFreeStore` | 新增旅途花費分帳紀錄（支援多幣別、`buildBalancedShares` 成員去重等額分攤與日本 JPY 免稅店湊單標記；內建依 `title + date + amount + currency + paidBy` 冪等防重並排除已取消支出，不覆寫不同付款人亦不復活已取消紀錄）。 |
| **`manage_collections`** | `read`/`write`/`delete` | `action` (`list`/`add`/`update`/`delete`) | `id`, `name`, `listName`, `category`, `status` (`want`/`visited`), `address`, `lat`, `lng`, `rating` (1–5), `notes`, `googleMapsUri`, `filterListName`, `filterStatus` | 管理跨旅程口袋景點庫（優先讀寫個人隔離 D1 `user_global_items`，無 D1 時回退 `_global`）。嚴格過濾 `(0,0)` 座標與非法 URI，並強制驗證 `subkey` 的 `read`/`write`/`delete` 權限、`allowedChannels` 與 64KB 單筆上限。 |
| **`manage_vacay_leaves`** | `read`/`write`/`delete` | `action` (`list`/`add`/`delete`) | `id`, `year`, `title`, `startDate`, `endDate`, `daysUsed`, `leaveType` (`annual`/`comp`/`half`), `halfDay` (`none`/`am`/`pm`), `linkedTripId`, `filterYear` | 管理跨旅程年度特休／補休／半天假紀錄（優先讀寫個人隔離 D1 `user_global_items`，嚴格驗證 `subkey` 權限與 `allowedChannels`）。 |
| **`manage_atlas_bucket`** | `read`/`write`/`delete` | `action` (`list`/`upsert`/`delete`) | `countryCode` (2 碼 ISO), `name`, `status` (`bucket`/`visited`/`excluded`), `filterStatus` | 管理跨旅程世界足跡／願望清單國家（優先讀寫個人隔離 D1 `user_global_items`，嚴格驗證 `subkey` 權限與 `allowedChannels`）。 |
| **`add_journal`** | `write` | `channel`, `title` | `date` (`YYYY-MM-DD`), `mood` (`amazing`/`happy`/`foodie`/`tired`/`rainy`), `bodyMarkdown`, `photos` (`[{ r2Id?, url?, caption? }]`), `syncToGlobal` | 新增一篇旅途日誌（`journalEntries`），同步寫入 `bodyMarkdown` 與 `content`、驗證照片（僅允許 `r2Id` 或 `https://` URL，最多 20 張），可選 `syncToGlobal: true` 同步至個人 `user_global_items`，並透過 Durable Objects WebSocket 秒級同步。 |
| **`patch_item`** | `write` | `channel`, `type`, `item` (含 `id`) | — | 局部更新任意項目欄位（支援 `places`、`trips`、`activities`、`tickets`、`hotels`、`reservations`、`todos`、`expenses`）。`places` 嚴格驗證 `dayIndex`（僅允許 `0～3650` 整數或 `null`，否則回 `-32602`）；更新 `type: "trips"`（`id: "default"`）可建立／修改旅程標題、起迄日、預算與成員；更新 `activities` 會自動同步其對應景點（含座標）。 |
| **`delete_item`** | `delete` | `channel`, `type`, `id` | 無 | 以 Tombstone 刪除單筆項目（`destructiveHint: true`）；刪除 `activities` 時會自動連動軟刪除關聯的 `places` 卡片。 |

---

## 4.5 MCP Resources 與 Prompts（2025-06-18 擴充能力）

### MCP Resources（唯讀，全程嚴格沿用頻道 RBAC）
支援 `resources/templates/list`、`resources/list`（依憑證授權過濾）與 `resources/read`：

| URI Template | 說明 |
| :--- | :--- |
| `trip://{channel}/summary` | 旅程基本資訊、成員名單、版本號與各類數量摘要 |
| `trip://{channel}/day/{date}` | 指定 `YYYY-MM-DD` 的景點、活動、住宿與待辦 |
| `trip://{channel}/bookings` | 機票、飯店與預訂總覽 |
| `trip://{channel}/budget` | 預算上限、基準幣別與花費統計 |
| `trip://{channel}/packing` | 行李清單與行前待辦 |

### MCP Prompts（內建專家旅遊工作流）
支援 `prompts/list` 與 `prompts/get`：

| Prompt 名稱 | 參數 | 用途 |
| :--- | :--- | :--- |
| `trip_health_audit` | `channel` | 執行行程健檢並產出優先順序修復建議 |
| `optimize_day_route` | `channel`, `date` | 保留鎖定站點並最佳化單日停靠順序 |
| `rainy_day_plan_b` | `channel`, `date` | 針對戶外景點建議室內雨天備案 |
| `budget_review` | `channel` | 檢視預算消耗、外幣風險與拆帳公平性 |

---

## 5. AI 寫入規範（`initialize.instructions` 內建規則）

Worker 在 MCP `initialize` 握手階段會自動下發以下 5 條規則給 AI 客戶端，確保寫入資料與網頁版 100% 相容：

1. **先讀後寫**：修改前先呼叫 `list_channels` → `get_trip_summary` → `get_day_plan`，掌握精確 `id` 與旅程 `startDate`。
2. **以 `places` 為每日排程唯一真相源（SSOT）**：新增停靠點優先用 `add_place`（帶 `date` 與 `time`），修改用 `patch_item(type: "places")`，調順序用 `reorder_day_places`。
3. **勿重複建立活動與景點**：`add_activity` / `patch_item(activities)` / `delete_item(activities)` 都會自動連動 `places`，不要對同一個行程點同時呼叫 `add_activity` 與 `add_place`。
4. **禁止寫入 `days[].places`**：每日景點一律存於頂層 `places`，切勿於 `days` 物件內嵌入冗餘 `places` 陣列。
5. **開新行程頻道命名規範**：建議採用擁有者前綴 `<ownerSlug>-<tripSlug>`（例如 `imhahac-osaka-2027`）避免跨帳號撞名，並先呼叫 `patch_item(type: "trips", item: { id: "default", title, startDate, endDate })` 初始化旅程元資料後再加入景點。

---

## 6. 常見問題與排錯 (Troubleshooting)

| 症狀 / 錯誤碼 | 常見原因 | 解決方式 |
| :--- | :--- | :--- |
| **`401 Unauthorized`** | Token 填錯、子金鑰已過期或被撤銷。 | 確認 Header 為 `Authorization: Bearer ltp_sk_...` 且無多餘空白，並用 `GET /api/v1/whoami` 驗證金鑰狀態。 |
| **`403 Forbidden`（無法開新頻道）** | 子金鑰的 `allowedChannels` 只列了舊頻道（如 `["tokyo-2026"]`），未授權新頻道。 | 重新簽發一把 `allowedChannels: ["*"]` 且具 `read + write` 權限的子金鑰，或把新頻道代碼加入白名單。 |
| **`429 Too Many Requests`** | 觸發 Cloudflare 原生速率限制（`API_RATE_LIMITER` 120 次/60 秒，或連續 401 失敗超過 20 次）。 | 稍候 60 秒再試；檢查是否帶入無效金鑰造成重複 401。 |
| **AI 說已寫入，但網頁沒看到新行程** | 1. AI 寫到了不同的 `channel`。<br>2. 網頁端尚未切到該頻道或處於離線模式。 | 1. 讓 AI 回報實際寫入的 `channel` 與 `revision`。<br>2. 確認網頁頂部雲端膠囊顯示相同頻道與最新版本號，或點擊膠囊中的「立即從雲端拉取同步」。 |
| **`search_trip_docs` 回報未啟用** | Worker 尚未綁定 Cloudflare AI Search (`TRIP_SEARCH`)。 | 依 [Cloudflare 全棧部署指南](./cloudflare-deploy.md) 建立 AI Search 實例並設定 `AI_SEARCH_INSTANCE_NAME`。 |
