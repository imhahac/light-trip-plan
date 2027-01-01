# Light Trip Plan — Project Rules & Commercial Standards

> Auto-loaded by Antigravity and coding agents on every session in this repository.
> Stay on `v0.5.1` unless explicitly asked to bump the version. Never run `git commit` or `git push` unless explicitly requested.

## 1. Commercial-Grade Product & Engineering Bar (絕不因免費而偷懶)

- Treat every change as a paid commercial SaaS product—never ship placeholders, half-baked states, brittle workarounds, or "good enough for free" shortcuts.
- Support all 3 locales (`zh-TW`, `en`, `ja`) for every user-facing string, paired Light + `dark:` high-contrast tokens (WCAG 2.1 AA), keyboard/ARIA accessibility (`aria-label` on icon buttons, focus-safe modals), and responsive layout across Desktop, iPhone (`390×844`), and Google Pixel (`412×915`).
- Enforce offline-first resilience and security-by-default: zero silent failures, strict input validation, safe request body byte limits, and graceful degradation when offline or when third-party APIs fail.
- Pass release gates before declaring any code task done: `npm run lint` (0 errors / 0 warnings), `npm run test:coverage` (or `npm test -- --run` for targeted checks), `npm run build`, and Playwright E2E on the built bundle whenever UI, routing, or lazy-loading changes.

## 2. One-Line Never-Repeat Rules (踩雷一次即成一行規則)

### Frontend / React / UX

1. Never call `event.preventDefault()` on `vite:preloadError`; always validate `mod?.default !== undefined` in `lazyWithRetry` with a single-flight recovery lock.
2. When extracting custom hooks or memos, verify every referenced state, memo, and prop is declared *above* the hook call to prevent production TDZ `ReferenceError`.
3. Always attach outside-click root attributes (`data-*-root`) to the common ancestor wrapping *both* the trigger and its popover so `mousedown` never unmounts options before `click`.
4. Store callback props (like `onClose`) in a `useRef` inside DOM-lifecycle `useEffect` hooks—never put unstable callbacks in `useEffect` deps or modals will steal focus on every keystroke.
5. Pair every surface, text, and input with explicit Light + `dark:` tokens (WCAG 2.1 AA) and give every icon-only button an `aria-label` and clear tooltip.
6. Guard async form submits with an `isSubmitting` lock and async modal lookups with a monotonic `sessionSeqRef` to prevent double-submits and stale-response overwrites.
7. Smart navigation must always follow `route (A→B)` → `prevPlace` → `morningHotel` → `current GPS` origin priority with a 1-click "use current location" fallback.
8. Never hardcode `localStorage` or `IndexedDB` key strings in app code or tests—always import from `src/constants/storageKeys.js`.

### Data / Finance / Sync

9. Never use bare `Number(val)` on nullable coordinates, `dayIndex`, or ratings (`Number(null) === 0` leaks into Day 0 or Null Island `(0,0)`)—use strict parsers (`parseOptionalDayIndex`, `parseValidCoordPair`, explicit `!= null && !== ''`).
10. Whenever changing a place's `dayIndex`, always update `sourceDate` (and `date` if present) and sync `activities.startDate` on export so cloud pull/import never teleports places back.
11. Align persisted `baseAmount` to `DECIMAL_CURRENCIES` scale (`scaledTotal / scale`) so `baseAmount === sum(shares)` strictly holds, and rescale multi-`payers` proportionally on 1:1 foreign-currency heals.
12. Never treat `rateToTripBase` as a TWD conversion rate when `baseCurrency !== 'TWD'`, and always convert `totalExpenseTWD` from `baseCurrency` to TWD.
13. Any new persisted field or schema shape must be wired symmetrically across write, export (`buildFullJsonExport`), import (`parseUnifiedJsonInput`/`executeUnifiedJsonImport`), and round-trip tests.
14. Exclude `isCancelledItem` in all health, tax-free, hotel, and deduplication checks; include `paidBy` in expense dedup; honor explicit `dayIndex` over stale `existing.sourceDate` in `batch_upsert_places`.

### Worker / MCP / Security

15. Every Worker JSON POST/PATCH route must parse via `readJsonBodyWithLimit(request, maxBytes)` enforcing actual UTF-8 `byteLength`, never raw `request.json()`.
16. Never hardcode `ENVIRONMENT = "production"` or a duplicate `[vars]` table in `wrangler.toml` without verifying remote Cloudflare Secrets (`JWT_SECRET`, `MEDIA_SIGNING_SECRET`) and `deploy.yml` injection compatibility first.
17. Keep MCP tools (`mcpHandler.js` / `mcpSchemas.js` / `mcpAnalytics.js`) in lockstep with frontend domain rules (coordinate linking to `places`, `dayIndex` validation, currency scaling, cancelled-item handling).

### CI / E2E / Docs

18. Include unique surrounding context in every `edit_file` target and validate all `.github/workflows/*.yml` for duplicate keys after editing.
19. Always invoke Playwright `install-deps` under `sudo env "PATH=$PATH"` in CI so Node 22 from `actions/setup-node` stays in `PATH`.
20. Short-circuit external fetches with `isEffectivelyOffline()` and deterministically stub all external origins with full CORS/`OPTIONS` headers in `e2e/fixtures.js`.
21. Never run `npm test` without coverage or weak `lint:worker` rules in CI—enforce full ESLint (0/0), coverage gates, and production build checks.
22. Keep all 9 `.md` project docs (`README.md`, `docs/history.md`, `docs/release-notes.md`, `docs/user-guide.md`, `docs/api-guide.md`, `docs/mcp-guide.md`, `docs/deployment.md`, `docs/cloudflare-deploy.md`, `docs/disaster-recovery-runbook.md`) synced whenever architecture, API/MCP, or UX changes ship.
23. Never defer or leave discovered bugs, gaps, or actionable tech-debt items for "next time"—fix every verified finding immediately in the same pass before declaring done.
