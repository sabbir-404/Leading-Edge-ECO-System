# LE-SOFT Production Release Candidate Readiness Status

**Branch:** `feat/make-production-workflow` (branched from `fix/lesoft-production-readiness` @ `d590315c5cd42c9f2f1f215226c7d2433c7691e8`, base `chore/phase1c4-jwt-fail-closed` @ `79dcf3f4efd07e2bb9731339c21eef259982a264`)  
**Application Baseline:** LE-SOFT `v1.9.2` (frozen baseline artifacts preserved untouched)  
**Last Verified:** `2026-12-14` (macOS Apple Silicon `arm64`, Node `v24.21.0`, Electron `40.10.2`, Docker `29.10.1`)  
**Overall Production Release Verdict:** **`NO-GO FOR LIVE PRODUCTION CUTOVER — STAGE A LOCAL VERIFIED PASS; STAGE B/C BLOCKED ON EXTERNAL/OPERATOR GATES`**

---

## 1. Software & Engineering Readiness (Verified Locally — Stage A)

| Domain | Verification Command | Observed Result |
| --- | --- | --- |
| ESLint | `cd LE-SOFT && npm run lint` | **PASS** (0 errors, 0 warnings) |
| Renderer TypeScript + Vite | `cd LE-SOFT && npm run build:check` | **PASS** (0 TS errors, 2,756 modules bundled) |
| Electron Main Strict TypeScript | `cd LE-SOFT && npx tsc --noEmit -p tsconfig.electron.json` | **PASS** (0 errors) |
| Electron Main/Preload esbuild | `cd LE-SOFT && npm run electron:build:main` | **PASS** (`core/app-main.cjs` 7.4 MB, `core/preload.cjs` 40.9 KB; cross-platform JS API) |
| Vitest Unit & Security Suite | `cd LE-SOFT && npm test` | **PASS** (99 passed, 9 justified skips / 108 files; 1,281 passed, 81 skipped; 0 failures — includes 14/14 in `tests/make/make-workflow-integrity.test.ts`) |
| Isolated Docker PG 17 Suite | `cd LE-SOFT && npm run test:pg` | **PASS** (3/3 files, 28/28 tests) |
| Real Electron OS `safeStorage` JWT | `cd LE-SOFT && npm run test:electron:jwt` | **PASS** (real macOS Keychain `v10`, cold restart persistence, fail-closed on corrupt/expired JWT) |
| Real Desktop ↔ PostgREST ↔ Portal Sync | `cd LE-SOFT && npm run dev:db:reset && npm run test:make:sync` | **PASS** (8/8 scenario groups / 11 cross-system proofs with Electron ABI native `better-sqlite3`, local PG 17 / PostgREST v12.2.0, and Docker PHP 8.3 running actual `LEMakeNasDbClient` & `LEMakeApiController`) |
| Real Native SQLite (Electron ABI 143) | `TEST_REAL_SQLITE=true ELECTRON_RUN_AS_NODE=1 Electron vitest` | **PASS** (2/2 files, 10/10 tests, 25k WAL batch in 98.8 ms; verified on `fix/lesoft-production-readiness`) |
| Offline Authenticated Dev E2E | `dev:db:up` + `dev:license` + live Electron Playwright | **PASS** (0 console errors, 0 page errors; verified on `fix/lesoft-production-readiness`) |
| macOS Packaging Verification | `electron-builder --mac --dir --publish never` (to scratch dir) | **PASS** (5 native `arm64` ABI 143 `.node` binaries verified; `LE-SOFT/release/` untouched) |
| Mobile Customer (`Expo 55`) | `npx tsc --noEmit` + `expo export --platform android` | **PASS** (0 TS errors; 3,051/3,051 modules bundled to Hermes `.hbc`) |
| Mobile Staff (`Expo 54`) | `npx tsc --noEmit` + `expo export --platform android` | **PASS** (0 TS errors; 3,247/3,247 modules bundled to Hermes `.hbc`) |
| WordPress Plugin (`le-make-sales-portal`) | Docker PHP 8.3 `php -l` + `wordpress-plugin-boundaries.test.ts` + `test:make:sync` | **PASS** (5/5 PHP files syntax-clean; 0 `password_hash` reads; 6/6 boundary tests + 8/8 cross-system sync proofs passed) |
| Git History & Secret Hygiene | Tracked secret scan + clean-ref history audit | **PASS** (0 secrets tracked; `le_soft_backup.dump` & `Employee Profile Report*` absent from `HEAD`, `main`, `staging`, `chore/phase1c4-jwt-fail-closed`) |

---

## 2. Live Infrastructure Observations & External Blockers (Stage B/C)

Read-only live checks on `2026-12-13`/`2026-12-14` confirmed TrueNAS `100.88.85.6` is **reachable via Tailscale** (`:8081/health` HTTP `200`, `:3001/` PostgREST v12.2.0 HTTP `200`, anon `/users` & `/make_products` HTTP `401`) and Hostinger `portal.leadingedge.com.bd` (`u844765482`, site `31018051`) is **live** on `le-make-sales-portal` **v1.8.21** + `le-portal-core` **v1.2.15**. All live production gates below remain **OPEN / NOT COMPLETED** (authoritatively tracked in [`LE-SOFT/release/REMAINING_BLOCKERS.md`](../LE-SOFT/release/REMAINING_BLOCKERS.md) and [`docs/MAKE_PORTAL_SYNC_CONTRACT.md`](MAKE_PORTAL_SYNC_CONTRACT.md)):

1. **`BLK-01` (TrueNAS SSH Auth, Off-NAS Backup & Migrations):** Requires interactive SSH/sudo authentication to `truenas_admin@100.88.85.6` to inspect live schema/migrations (`007–009`, `094`, `portal_authenticate_staff`, 72-product catalog & Product `2331`), capture & restore-verify an off-NAS backup (`OFF_NAS_RESTORE_VERIFIED=1`), apply missing migrations, switch `lesoft-db-api` to non-superuser `authenticator`, and archive/stop `ix-postgres`.
2. **`BLK-02` (Supabase Quota & Retirement/Sync Daemon):** Live Hostinger logs confirm Supabase Cloud `ildkkgjrolcjijwfokek` returns `402 exceed_egress_quota`; Stage C portal cutover removes Supabase-first writes & auth fallbacks so TrueNAS is the sole authoritative MAKE store.
3. **`BLK-03` (Cloudflare Access Policy):** `https://storage.lenas.me/health` still returns HTTP **`403`**; Cloudflare Zero Trust Service Auth policy matching `le_make_cf_client_id` must be configured before live portal media cutover.
4. **`BLK-04` (Hostinger WordPress Live Forward-Port & Deployment):** Live `portal.leadingedge.com.bd` runs `le-make-sales-portal` **v1.8.21** + `le-portal-core` **v1.2.15** (ahead of repo `1.8.15`). Never downgrade live `1.8.21` to `1.8.15`; Stage C must forward-port the verified Stage A fixes onto live `v1.8.21` + `le-portal-core` `v1.2.15` after fresh backup, `BLK-01`/`BLK-03`, user approval, WP Admin encrypted secret re-save (`enc:v1:`), and LiteSpeed cache purge.
5. **`BLK-05` (Windows RC1 Rebuild & Authenticode Signing):** Rebuild Windows NSIS RC1 installer on Windows x64 incorporating all commits on `feat/make-production-workflow`, and sign + RFC 3161 timestamp with the organizational Authenticode certificate.
6. **`BLK-07` (TrueNAS Hardware & UPS Reliability):** Address low free RAM (`7.6 GiB` / `0 B` swap), unmirrored striped `data_pool`, and inactive `NUT` UPS monitoring.
7. **`BLK-09` (Disposable Windows VM 7-Step NSIS QA):** Execute full clean install / first-run / upgrade / data-persistence / uninstall validation on a genuine disposable Windows VM.
8. **`BLK-10` (TrueNAS Storage & Pull Worker Cutover):** Deploy hardened `nas-storage-server.js` and `nas-pull-replication-worker.cjs` onto live TrueNAS after `BLK-01`.
