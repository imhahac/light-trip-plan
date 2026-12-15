# 🚀 前端部署與 CI/CD 指南 (`v0.5.1`)

本專案透過 GitHub Actions（[.github/workflows/deploy.yml](../.github/workflows/deploy.yml)）實作單一流水線自動驗證與多目標部署：**GitHub Pages**、**Cloudflare Pages（`trip.imcloud.dev`）** 與 **Cloudflare Worker（`flight-api-proxy`）**。

---

## 1. CI/CD 品質門禁流程

每次推送至 `main` 分支時，流水線會依序執行：

1. **Build & Gate (`build`)**：
   - `npm ci`（Lockfile 鎖定依賴）
   - `npm audit --omit=dev --audit-level=high`（SCA 高危漏洞檢查）
   - `npm run lint`（前端 ESLint 0 warnings ＋ Worker `no-undef` 檢查）
   - `npm test`（Vitest 全套 **57 套測試檔 / 243 項測試** 必須全綠）
   - `npm run build`（打包 GitHub Pages 靜態資源與 PWA precache）
2. **Deploy to GitHub Pages (`deploy`)**：發佈免費開源靜態版本。
3. **Deploy Cloudflare Worker (`deploy-worker`)**：
   - 依 GitHub Variables 動態組裝 `wrangler.toml` 綁定
   - `wrangler deploy --dry-run` 驗證
   - `wrangler d1 migrations apply light-trip-plan-db --remote` 套用資料庫遷移
   - `wrangler deploy --keep-vars` 發佈並保留 Dashboard 手動變數
   - Post-Deploy `/api/v1/health` 冒煙檢查
4. **Deploy Cloudflare Pages (`deploy-pages`)**：
   - 以 `VITE_BASE_PATH=/` 重新打包並透過 `wrangler pages deploy` 發佈至自訂網域（如 `https://trip.imcloud.dev`）。

---

## 2. GitHub Repository 設定清單

前往 GitHub Repository → **Settings → Secrets and variables → Actions**：

### 2.1 Variables（純文字設定）
| 名稱 | 說明 |
| :--- | :--- |
| `VITE_FLIGHT_PROXY_URL` | Cloudflare Worker 公開網址（例：`https://trip-api.imcloud.dev`） |
| `VITE_GOOGLE_CLIENT_ID` | Google OAuth Client ID（供前端 Google 登入與日曆／雲端硬碟授權） |
| `CF_PAGES_PROJECT_NAME` | Cloudflare Pages 專案名稱（設定後自動啟用 Pages 部署） |
| `SHARED_TRIPS_KV_ID` | Cloudflare KV Namespace ID |
| `TRIPS_D1_DATABASE_ID` | Cloudflare D1 Database ID |
| `TRIP_MEDIA_R2_BUCKET` | Cloudflare R2 Bucket 名稱（選配） |
| `ENABLE_DURABLE_OBJECTS` | `true`（啟用即時協作室與在線人數） |
| `ENABLE_WORKFLOWS` | `true`（啟用每日推播 Workflow，選配） |
| `ENABLE_ANALYTICS_ENGINE` | `true`（啟用 Analytics Engine 指標，選配） |
| `AI_SEARCH_INSTANCE_NAME` | AI Search 實例名稱（選配） |

### 2.2 Secrets（加密金鑰）
| 名稱 | 說明 |
| :--- | :--- |
| `CLOUDFLARE_API_TOKEN` | 具 Workers / Pages / D1 / KV 部署權限之 Cloudflare API Token |
| `VITE_MAPBOX_API_KEY` | （選配）Mapbox Geocoding 回退金鑰，未設定時自動走免費 Nominatim |

> **重要安全說明**：
> - 前端（GitHub Pages 與 `trip.imcloud.dev`）已全面移除 `VITE_GOOGLE_MAPS_API_KEY`（`deploy.yml` 固定傳入空字串 `""`），地圖全面採免 Key **MapLibre GL**，請**不要**在 GitHub Secrets 保留前端 Google Maps Key，杜絕 Pay-as-you-go 未控管扣款。
> - Google Places / Routes 按需強化功能請統一將金鑰設定於 Cloudflare Worker Secret **`GOOGLE_MAPS_SERVER_KEY`**（詳見 [Cloudflare 全棧部署指南](cloudflare-deploy.md)）。

---

## 3. 本機開發與驗證指令

```bash
# 開發伺服器
npm run dev

# 完整品質檢查（與 CI 相同門禁）
npm run lint
npm test
npm run build

# Playwright E2E 測試
npm run test:e2e
```
