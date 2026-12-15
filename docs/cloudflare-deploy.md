# ☁️ Cloudflare 全棧部署指南 (`v0.5.1`)

本指南說明如何將 Light Trip Plan 後端 Worker（`flight-api-proxy`）與全套 Cloudflare 免費方案服務（D1、R2、KV、Durable Objects、Workers AI、Workflows、AI Search）部署上線，並設定 **Pay-as-you-go 零帳單防爆版 Google Maps 代理**。

---

## 1. Cloudflare 資源綁定清單

| 服務 | Binding 名稱 | 用途 | Free Plan 注意事項 |
| :--- | :--- | :--- | :--- |
| **D1 SQLite** | `TRIPS_DB` | 強一致主庫（`trips` / `trip_items` / `users` / `trip_members` / `sub_keys` / `maps_quota_usage`） | 建議建於 APAC 區；CI 自動套用 `migrations/` |
| **KV Namespace** | `SHARED_TRIPS` | `/share/:uuid` 30 天唯讀分享快照與無 D1 時之回退儲存 | 每日寫入上限 1,000 次（Google Maps 快取已改走 Edge Cache 不耗 KV） |
| **R2 Bucket** | `TRIP_MEDIA` | 行程附件、票券 PDF 與照片原檔儲存 | 10 GB 免費儲存、零流出費 |
| **Durable Objects** | `TRIP_ROOMS` | 即時協作室 WebSocket 推播、在線人數、撤權淨空通知 | SQLite-backed DO 相容 Free Plan |
| **Workers AI** | `AI` | AI 旅遊顧問與行程解析 | 搭配 AI Gateway 監控用量 |
| **AI Search** | `TRIP_SEARCH` | R2 票券與行程文件語意檢索（選配） | 需先於 Dashboard 建立實例 |
| **Workflows** | `DIGEST_WORKFLOW` | 每日行程推播耐久任務（LINE / Resend） | 選配啟用 |
| **Rate Limiters** | `AUTH_RATE_LIMITER` / `API_RATE_LIMITER` | 邊緣雙級限流（Auth 20/60s、API 120/60s） | 內建於 `wrangler.toml` |
| **Cron Triggers** | `[triggers]` | 每日 08:15 TW 推播 (`15 0 * * *`) ＋ 每小時登機提醒暨週日清理 (`0 * * * *`) | 精簡為 **2 組**，符合帳號 5 Cron Free 上限 |

---

## 2. `wrangler.toml` 關鍵設計

[cloudflare-worker/wrangler.toml](../cloudflare-worker/wrangler.toml) 已內建：
- `keep_vars = true`（且 CI 執行 `wrangler deploy --keep-vars`）：確保您在 Cloudflare Dashboard 手動設定的純文字 Variables **不會**在下次自動部署時被清空。
- 動態綁定佔位符：CI 會自動依 GitHub Variables（`SHARED_TRIPS_KV_ID`、`TRIPS_D1_DATABASE_ID`、`TRIP_MEDIA_R2_BUCKET`、`ENABLE_DURABLE_OBJECTS`、`ENABLE_WORKFLOWS`、`ENABLE_ANALYTICS_ENGINE`、`AI_SEARCH_INSTANCE_NAME`）附加對應設定，避免將真實 ID 提交進版本庫。

---

## 3. Worker Secrets 與 Variables 設定

前往 Cloudflare Dashboard → **Workers & Pages** → **`flight-api-proxy`** → **Settings** → **Variables and Secrets**：

### 3.1 必填 Secrets（Type 選 **Secret** 加密儲存）
| 名稱 | 說明 |
| :--- | :--- |
| `API_SECRET_TOKEN` | Master Admin 金鑰（支援逗號分隔多組輪替） |
| `JWT_SECRET` | 團隊多租戶 Session JWT 獨立簽章密鑰（建議 32+ 字元隨機字串） |

### 3.2 選配功能 Secrets
| 名稱 | 說明 |
| :--- | :--- |
| **`GOOGLE_MAPS_SERVER_KEY`** | **按需 Google Places / Routes 代理金鑰**（僅於後端使用，絕不外洩至前端） |
| `AIRLABS_API_KEY` / `AVIATIONSTACK_API_KEY` | 航班動態查詢代理金鑰 |
| `LINE_CHANNEL_ACCESS_TOKEN` / `LINE_USER_ID` | LINE 每日行程推播 |
| `RESEND_API_KEY` | Resend 信件（Magic Link 與每日推播） |
| `TURNSTILE_SECRET_KEY` | 公開分享防機器人驗證 |

### 3.3 常用純文字 Variables
| 名稱 | 範例／預設值 | 說明 |
| :--- | :--- | :--- |
| `ALLOWED_ORIGINS` | `https://trip.imcloud.dev,https://...` | CORS 白名單（精確比對，支援 Cookie Credentials） |
| `GOOGLE_CLIENT_ID` | `xxx.apps.googleusercontent.com` | Google 登入受眾驗證（也可由 GitHub Var 自動注入） |
| `ALLOWED_EMAIL_SENDERS` | `you@gmail.com` | Email 轉寄自動匯入白名單 |
| `GOOGLE_MAPS_PRO_DAILY_CAP` / `MONTHLY_CAP` | `150` / `4000` | Places Pro 搜尋日／月硬上限（官方免費 5,000/月） |
| `GOOGLE_MAPS_ENT_DAILY_CAP` / `MONTHLY_CAP` | `30` / `850` | Places Enterprise 單點富化日／月硬上限（官方免費 1,000/月） |
| `GOOGLE_MAPS_ROUTES_DAILY_CAP` / `MONTHLY_CAP` | `300` / `8000` | Routes Transit 日／月硬上限（官方免費 10,000/月） |

---

## 4. Google Cloud Console（Pay-as-you-go 零帳單雙重保險）

若啟用 `GOOGLE_MAPS_SERVER_KEY`，請於 GCP Console 同步設定：

1. **Keys & Credentials → API restrictions**：
   - 選擇 **Restrict key**，**只勾選**：`Places API (New)`、`Routes API`。
   - **取消勾選**舊版 `Places API`、`Geocoding API`、`Maps JavaScript API`、`Directions API`（本專案皆不呼叫）。
   - **Application restrictions**：選 **None**（Cloudflare Worker 伺服器端呼叫無固定瀏覽器 Referrer）。
2. **Quotas 每日硬上限**：
   - `Places API (New)` → `GetPlaceRequest per day` 設 **`30`**、`SearchTextRequest per day` 設 **`100`**。
   - `Routes API` → `Directions - ComputeRoutes per request quota per day` 設 **`200`**。
3. **Billing Budget Alert**：設定 **\$1 USD** 預算警示通知。

---

## 5. 上線健康驗證

部署完成後存取 `GET https://trip-api.imcloud.dev/api/v1/health`，確認回傳：
- `"ok": true`、`"version": "0.5.1"`
- `"d1Bound": true`、`"r2Bound": true`、`"doBound": true`
- `"googleMapsProxyConfigured": true`（設定 `GOOGLE_MAPS_SERVER_KEY` 後即為 `true`）
- 已登入帳號可呼叫 `GET /api/v1/maps/quota` 隨時檢視本月與今日各 SKU 剩餘免費額度。
