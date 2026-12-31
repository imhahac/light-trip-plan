import dns from 'node:dns'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { execSync } from 'node:child_process'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// 避免 CI / Linux 環境下 IPv6 (AAAA) 連線黑洞導致外部 API (如 Open-Meteo) 10 秒逾時
if (typeof dns.setDefaultResultOrder === 'function') {
    dns.setDefaultResultOrder('ipv4first')
}

// 支援雙軌部署：Cloudflare Pages 主站設 VITE_BASE_PATH=/；GitHub Pages 備援維持 /light-trip-plan/
const rawBasePath = (process.env.VITE_BASE_PATH || '/light-trip-plan/').trim()
const normalizedBasePath = rawBasePath.endsWith('/') ? rawBasePath : `${rawBasePath}/`

function resolveBuildSha() {
    const envSha = (process.env.GITHUB_SHA || process.env.CF_PAGES_COMMIT_SHA || '').trim()
    if (envSha) return envSha.slice(0, 7)
    try {
        return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().slice(0, 7) || 'local'
    } catch {
        return 'local'
    }
}

const pkgJson = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
const APP_VERSION = pkgJson.version || '4.0.0'
const BUILD_SHA = resolveBuildSha()
const BUILD_TIME = new Date().toISOString()

function emitVersionJsonPlugin() {
    return {
        name: 'emit-version-json',
        generateBundle() {
            this.emitFile({
                type: 'asset',
                fileName: 'version.json',
                source: JSON.stringify({
                    version: APP_VERSION,
                    commit: BUILD_SHA,
                    builtAt: BUILD_TIME,
                }, null, 2),
            })
        },
    }
}

// https://vitejs.dev/config/
export default defineConfig({
    resolve: {
        alias: {
            '@shared': fileURLToPath(
                new URL('./cloudflare-worker/lib/sharedPure.js', import.meta.url)
            ),
            ...(process.env.VITEST === 'true'
                ? {
                    'cloudflare:workers': fileURLToPath(
                        new URL('./cloudflare-worker/test/mocks/cloudflareWorkers.mjs', import.meta.url)
                    ),
                }
                : {}),
        },
    },
    define: {
        __APP_VERSION__: JSON.stringify(APP_VERSION),
        __BUILD_SHA__: JSON.stringify(BUILD_SHA),
        __BUILD_TIME__: JSON.stringify(BUILD_TIME),
    },
    plugins: [
        react(),
        emitVersionJsonPlugin(),
        VitePWA({
            registerType: 'autoUpdate',
            injectRegister: 'auto',
            manifest: {
                id: normalizedBasePath,
                name: 'Light Trip Plan',
                short_name: 'LightTrip',
                description: 'Light Trip Plan - 智能離線旅遊規劃中心',
                start_url: normalizedBasePath,
                scope: normalizedBasePath,
                theme_color: '#4f46e5',
                background_color: '#ffffff',
                display: 'standalone',
                categories: ['travel', 'productivity', 'lifestyle'],
                share_target: {
                    action: `${normalizedBasePath}?tab=collections`,
                    method: 'GET',
                    params: {
                        title: 'title',
                        text: 'text',
                        url: 'url',
                    },
                },
                shortcuts: [
                    {
                        name: '每日行程規劃',
                        short_name: '行程',
                        url: `${normalizedBasePath}?tab=planner`,
                        icons: [{ src: 'pwa-192x192.png', sizes: '192x192' }],
                    },
                    {
                        name: '財務中心與分帳',
                        short_name: '記帳',
                        url: `${normalizedBasePath}?tab=costs`,
                        icons: [{ src: 'pwa-192x192.png', sizes: '192x192' }],
                    },
                    {
                        name: '票券與預訂憑證',
                        short_name: '票券',
                        url: `${normalizedBasePath}?tab=reservations`,
                        icons: [{ src: 'pwa-192x192.png', sizes: '192x192' }],
                    },
                ],
                icons: [
                    {
                        src: 'pwa-192x192.png',
                        sizes: '192x192',
                        type: 'image/png',
                    },
                    {
                        src: 'pwa-512x512.png',
                        sizes: '512x512',
                        type: 'image/png',
                        purpose: 'any maskable',
                    },
                ],
            },
            workbox: {
                globPatterns: ['**/*.{js,css,html,ico,png,svg}'],
                // P1-9：大型懶載入包（maplibre/airports/pdf/recharts/jszip）不納入初次 SW 預快取，改由下方 runtimeCaching 按需快取
                globIgnores: [
                    '**/assets/maplibre-*.js',
                    '**/assets/airports-*.js',
                    '**/assets/pdf-*.js',
                    '**/assets/pdf.worker*',
                    '**/assets/recharts-*.js',
                    '**/assets/jszip*.js',
                ],
                cleanupOutdatedCaches: true,
                navigateFallbackDenylist: [/\/assets\//, /\/api\//, /\/version\.json$/],
                runtimeCaching: [
                    {
                        urlPattern: /\/assets\/.*\.(js|mjs|css)$/i,
                        handler: 'CacheFirst',
                        options: {
                            cacheName: 'ltp-lazy-assets-cache',
                            expiration: { maxEntries: 60, maxAgeSeconds: 60 * 60 * 24 * 30 },
                            cacheableResponse: { statuses: [200] }
                        }
                    },
                    {
                        urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
                        handler: 'CacheFirst',
                        options: {
                            cacheName: 'google-fonts-cache',
                            expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 },
                            cacheableResponse: { statuses: [0, 200] }
                        }
                    },
                    {
                        urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
                        handler: 'CacheFirst',
                        options: {
                            cacheName: 'google-fonts-files-cache',
                            expiration: { maxEntries: 30, maxAgeSeconds: 60 * 60 * 24 * 365 },
                            cacheableResponse: { statuses: [0, 200] }
                        }
                    },
                    {
                        // 被動快取支援 CORS (status 200) 的 Esri / OSM / OpenFreeMap 開放圖磚與 Terrarium 地形，確保地下鐵離線可看圖
                        urlPattern: /^https:\/\/(server\.arcgisonline\.com|tile\.openstreetmap\.org|tiles\.openfreemap\.org|s3\.amazonaws\.com\/elevation-tiles-prod)\/.*/i,
                        handler: 'CacheFirst',
                        options: {
                            cacheName: 'ltp-map-tiles-cache',
                            expiration: { maxEntries: 600, maxAgeSeconds: 60 * 60 * 24 * 30 },
                            cacheableResponse: { statuses: [200] }
                        }
                    }
                ]
            }
        })
    ],
    // 支援 Cloudflare Pages (/) 與 GitHub Pages (/light-trip-plan/) 雙軌並存
    base: normalizedBasePath,
    server: {
        host: true,
        port: 5173,
        headers: {
            'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
            'Cross-Origin-Embedder-Policy': 'unsafe-none',
        }
    },
    preview: {
        headers: {
            'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
            'Cross-Origin-Embedder-Policy': 'unsafe-none',
        }
    },
    build: {
        target: 'es2020',
        rollupOptions: {
            output: {
                manualChunks(id) {
                    if (id.includes('node_modules/maplibre-gl')) return 'maplibre'
                    if (id.includes('node_modules/recharts') || id.includes('node_modules/d3-')) return 'recharts'
                    if (
                        id.includes('node_modules/react/') ||
                        id.includes('node_modules/react-dom/') ||
                        id.includes('node_modules/scheduler/')
                    ) {
                        return 'vendor'
                    }
                    if (
                        id.includes('node_modules/lucide-react') ||
                        id.includes('node_modules/sonner') ||
                        id.includes('node_modules/idb')
                    ) {
                        return 'ui-vendor'
                    }
                    return undefined
                }
            }
        }
    },
    test: {
        environment: 'jsdom',
        globals: true,
        exclude: process.env.RUN_LIVE_TESTS === 'true'
            ? ['**/node_modules/**', '**/dist/**', 'e2e/**']
            : [
                '**/node_modules/**',
                '**/dist/**',
                'e2e/**',
                'src/services/__tests__/realServicesVerification.test.js',
            ],
        coverage: {
            provider: 'v8',
            reporter: ['text', 'json-summary'],
            include: [
                'src/services/**/*.js',
                'src/utils/**/*.js',
                'cloudflare-worker/lib/**/*.js',
                'cloudflare-worker/routes/**/*.js',
                'cloudflare-worker/worker.js',
            ],
            exclude: ['**/__tests__/**', '**/*.test.*', '**/node_modules/**'],
            thresholds: {
                lines: 67,
                statements: 63,
                functions: 62,
                branches: 52,
            },
        },
    }
})