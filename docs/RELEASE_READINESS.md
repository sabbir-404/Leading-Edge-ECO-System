# LE-SOFT Production Release Candidate Readiness Status

**Branch:** `fix/lesoft-production-readiness` (branched from `chore/phase1c4-jwt-fail-closed` @ `79dcf3f4efd07e2bb9731339c21eef259982a264`)  
**Application Baseline:** LE-SOFT `v1.9.2` (frozen baseline artifacts preserved untouched)  
**Last Verified:** `2026-12-13` (macOS Apple Silicon `arm64`, Node `v24.21.0`, Electron `40.10.2`, Docker `29.10.1`)  
**Overall Production Release Verdict:** **`SOFTWARE ENGINEERING READY FOR RC BUILD — PRODUCTION CUTOVER BLOCKED BY EXTERNAL/NAS GATES (NO-GO FOR LIVE ROLLOUT)`**

---

## 1. Software & Engineering Readiness (Verified Locally)

| Domain | Verification Command | Observed Result |
| --- | --- | --- |
| ESLint | `cd LE-SOFT && npm run lint` | **PASS** (0 errors, 0 warnings) |
| Renderer TypeScript + Vite | `cd LE-SOFT && npm run build:check` | **PASS** (0 TS errors, 2,756 modules bundled) |
| Electron Main Strict TypeScript | `cd LE-SOFT && npx tsc --noEmit -p tsconfig.electron.json` | **PASS** (0 errors — resolved ~40 prior strict TS errors) |
| Electron Main/Preload esbuild | `cd LE-SOFT && npm run electron:build:main` | **PASS** (`core/app-main.cjs` 7.4 MB, `core/preload.cjs` 40.8 KB; cross-platform JS API) |
| Vitest Unit & Security Suite | `cd LE-SOFT && npm test` | **PASS** (98 passed, 9 justified skips / 107 files; 1,267 passed, 81 skipped; 0 failures, 0 unhandled errors) |
| Isolated Docker PG 17 Suite | `cd LE-SOFT && npm run test:pg` | **PASS** (3/3 files, 28/28 tests) |
| Real Electron OS `safeStorage` JWT | `cd LE-SOFT && npm run test:electron:jwt` | **PASS** (real macOS Keychain `v10`, cold restart persistence, fail-closed on corrupt/expired JWT) |
| Real Native SQLite (Electron ABI 143) | `TEST_REAL_SQLITE=true ELECTRON_RUN_AS_NODE=1 Electron vitest` | **PASS** (2/2 files, 10/10 tests, 25k WAL batch in 98.8 ms) |
| Offline Authenticated Dev E2E | `dev:db:up` + `dev:license` + live Electron Playwright | **PASS** (0 console errors, 0 page errors; Login -> Dashboard -> MAKE catalog -> genuine offline `.session.vault` -> logout fail-closed) |
| macOS Packaging Verification | `electron-builder --mac --dir --publish never` (to scratch dir) | **PASS** (5 native `arm64` ABI 143 `.node` binaries verified; `LE-SOFT/release/` untouched) |
| Mobile Customer (`Expo 55`) | `npx tsc --noEmit` + `expo export --platform android` | **PASS** (0 TS errors — down from 44; 3,051/3,051 modules bundled to Hermes `.hbc`) |
| Mobile Staff (`Expo 54`) | `npx tsc --noEmit` + `expo export --platform android` | **PASS** (0 TS errors; 3,247/3,247 modules bundled to Hermes `.hbc`) |
| WordPress Plugin (`le-make-sales-portal`) | Docker PHP 8.3 `php -l` + `wordpress-plugin-boundaries.test.ts` | **PASS** (5/5 PHP files syntax-clean; 6/6 security boundary tests passed) |
| Git History & Secret Hygiene | Tracked secret scan + clean-ref history audit | **PASS** (0 secrets tracked; `le_soft_backup.dump` & `Employee Profile Report*` absent from `HEAD`, `main`, `staging`, `chore/phase1c4-jwt-fail-closed`) |

---

## 2. External & Platform Blockers Preventing Live Production Cutover

All items below remain **OPEN / NOT COMPLETED** (authoritatively tracked in [`LE-SOFT/release/REMAINING_BLOCKERS.md`](../LE-SOFT/release/REMAINING_BLOCKERS.md)) and cannot be closed from an offline macOS workstation:

1. **`BLK-01` (TrueNAS PostgreSQL / PostgREST Cutover):** Apply migrations `007 -> 008 -> 009`, reconcile bcrypt hashes, switch `lesoft-db-api` to non-superuser `authenticator`, and archive/stop crash-looping `ix-postgres` after fresh off-NAS verified backup.
2. **`BLK-02` (Supabase Quota & Sync Daemon):** Resolve Supabase Cloud `ildkkgjrolcjijwfokek` `402` egress block (or finalize retirement), configure `CLOUD_SYNC_INTERNAL_SECRET`, deploy `cloud-staff-admin-sync`, and start `truenas-to-supabase-sync-daemon.cjs` if retained.
3. **`BLK-03` (Cloudflare Access Policy):** Configure Service Auth policy for `https://storage.lenas.me/health` (currently returning HTTP `403` from Hostinger).
4. **`BLK-04` (Hostinger WordPress Live Deployment):** Backup live WordPress, deploy hardened plugin + post-007 `portal_authenticate_staff` auth cutover, re-save encrypted Cloudflare secrets (`enc:v1:`), and verify end-to-end against live TrueNAS.
5. **`BLK-05` (Windows RC1 Rebuild & Authenticode Signing):** Rebuild Windows NSIS RC1 installer on Windows x64 incorporating all commits on `fix/lesoft-production-readiness`, and sign + RFC 3161 timestamp with the organizational Authenticode certificate.
6. **`BLK-07` (TrueNAS Hardware & UPS Reliability):** Address low free RAM (`7.6 GiB` / `0 B` swap), unmirrored striped `data_pool`, and inactive `NUT` UPS monitoring.
7. **`BLK-09` (Disposable Windows VM 7-Step NSIS QA):** Execute full clean install / first-run / upgrade / data-persistence / uninstall validation on a genuine disposable Windows VM.
8. **`BLK-10` (TrueNAS Storage & Pull Worker Cutover):** Deploy hardened `nas-storage-server.js` and `nas-pull-replication-worker.cjs` onto live TrueNAS after `BLK-01`.
