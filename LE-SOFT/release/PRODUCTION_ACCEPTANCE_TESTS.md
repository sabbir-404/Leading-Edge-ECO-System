# Production Acceptance Tests — LE-SOFT ERP & Leading Edge Portal

**Verification Date:** `2026-11-25 / 2026-11-26 +06:00` *(supersedes Nov 21 run; see canonical details in [TEST_RESULTS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/TEST_RESULTS.md) & [REMAINING_BLOCKERS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/REMAINING_BLOCKERS.md))*  
**Post-Final-Edit Suite Status:** **`NPM_TEST_EXIT=0` (`92/5` | `1,254/51`)** | **`TEST_PG_EXIT=0` (`28/28`)** | **`EPHEMERAL_MYSQL_EXIT=0` (`10/10`)** | **ABI `143` SQLite `10/10`** | **`NOV25_E2E_AND_ROLLBACK_PASS=1`** | **WP `PHP 8.3.36` `192/959` & `204/1037` PASS**  
**Overall Acceptance Verdict:** **`STAGING_VERIFIED` / `PRODUCTION_CUTOVER_PENDING`** *(Live Sessions 2–7 and **`BLK-09`** genuine disposable Windows VM 7-step NSIS lifecycle test remain pending)*

---

## 1. Automated Engineering & Staging Gate Results (Post-Final Edit)

| Check / Command | Scope | Result | Measured Details |
|---|---|---|---|
| Patch Check (`git apply --check` on `05af3c73`) | `PROPOSED_LE_SOFT_RELEASE_CANDIDATE_COMPLETE.patch` (`897,098` B, `64` files, `FC5A21BB...`) & `PROPOSED_NAS_PULL_WORKER_PRICING_FIX.patch` (`16,956` B, `A5A45CDE...`) | **PASS** | `COMPLETE_PATCH_APPLY_CHECK=0` & `PULL_PATCH_APPLY_CHECK=0` against clean `git archive` of `05af3c73` |
| PowerShell 5.1 AST Parser | `5` maintenance, key-check, pilot, backup & WP scripts (`Parser::ParseFile()`) | **PASS** | `5/5` scripts clean (`0` parser errors) |
| TypeScript (`npx tsc --noEmit`) | Full Electron + Renderer codebase | **PASS** | `TSC_EXIT=0` |
| ESLint (`npm run lint -- --max-warnings 0`) | `--ext ts,tsx --max-warnings 0` | **PASS** | `LINT_EXIT=0` |
| Full Vitest Suite (`npm test` -> `scripts/run-tests.cjs` + `truenas_db_staging :54333`) | `97` files (`1,305` tests) across IPC auth, `008` + `authenticator`, cloud sync, JWT minter, storage server, pull worker, failover, accounting, MAKE | **PASS** | **`92 passed \| 5 skipped (97)` files; `1,254 passed \| 51 skipped (1,305)` tests; `0` failed** (`27.29s`, `NPM_TEST_EXIT=0`) |
| PostgreSQL Integration (`npm run test:pg`) | Disposable `postgres:16-alpine` (`tombstone-authorization` `8/8`, `inventory-decrement-idempotency` `7/7`, `supabase-quota-rpc` `13/13`) | **PASS** | **`3 passed (3)` files; `28 passed (28)` tests** (`524ms`, `TEST_PG_EXIT=0`) |
| Disposable Ephemeral MySQL 8 (`mysql:8.0`) | `mysql-stock-idempotency.integration.test.ts` (`ALLOW_DISPOSABLE_MYSQL_TESTS=true`) | **PASS** | **`1 passed (1)` file; `10 passed (10)` tests; `0` skipped** (`1.83s`, `EPHEMERAL_MYSQL_EXIT=0`) |
| Native Electron ABI `143` Real SQLite (`ELECTRON_RUN_AS_NODE=1`) | `real-sqlite-outbox.integration.test.ts` (`9/9`) & `durable-upload-real-sqlite.integration.test.ts` (`1/1`) | **PASS** | **`2 passed (2)` files; `10 passed (10)` tests** (`1.38s`; 25,000-row WAL commit `227.2 ms`) |
| Real Electron Windows DPAPI Integration (`npm run test:electron:jwt`) | `scripts/verify-electron-jwt-safestorage-real.cjs` | **PASS** | `REAL_ELECTRON_DPAPI_INTEGRATION_PASS` (`dpapiMagic: "v10"`, `validRole: "nas_authenticated"`, `authHeadersOnValid: 2`, `corruptStatus: "decrypt_failed"`, `nov12CorruptRequestsSent: 0`, `expiredStatus: "expired"`, `expiredRequestsSent: 0`, `coldRestartPersisted: true`) |
| Nov 25 Live Backup E2E + Rollback (`verify_nov25_live_backup_e2e.mjs`) | Disposable PG 16 clone of `20261125_104018` + `007` + `008` + `authenticator` + `postgrest:v12.2.0` + `007_and_008_rollback.sql` + `-Phase VerifyBackupRestore` | **PASS** | **`NOV25_E2E_AND_ROLLBACK_PASS=1`** (`77` tables, `constraints=207`, `indexes=243`, atomic rollback, double `007->008` idempotency, WP & RPC auth checks) + **`OFF_NAS_RESTORE_VERIFIED=1`** |
| Rebuilt RC1 Payload & Cold GUI Boot (`verify_rc1_build_and_payload.cjs`) | `release/LESOFT-Setup-1.9.2-RC1.exe` (`182,737,122` B, `3EED9FE9...`, `NotSigned`) | **PASS *(Payload Only — `BLK-09` Open)*** | Isolated `7za.exe` extraction (`NoSpaces` & `Install With Spaces`), `283` pkgs matching `1.9.2`, native addons (`sqlite`, `sharp 0.35.5`, `bcrypt`, `mysql2`, `electron-updater`), and `--user-data-dir` cold GUI boot (`6.5s`) PASS; **7-step disposable VM NSIS lifecycle NOT run (`BLK-09`)** |
| WordPress Isolated Suite (`le-portal-php-test:8.3-gd`, `PHP 8.3.36`) | Clean `3b04f32e` archive + `HEAD_3b04f32e` patch AND isolated `Dev-Leading-Edge` tree + `HARDENING` patch | **PASS** | Clean `3b04f32e` (`4E87D5DF...`): **`OK (192 tests, 959 assertions)`**; `Dev-Leading-Edge` tree (`44693937...`, `core.autocrlf true`): **`OK (204 tests, 1037 assertions)`**; all `.php` `php -l` clean |

---

## 2. Exact Skipped Test Accounting (`51` Skipped in System-Node `npm test`)

- **49 / 51 Resolved or Superseded by Dedicated Runs:**
  - `27` resolved by `npm run test:pg` (`inventory-decrement-idempotency` `7`, `tombstone-authorization` `8`, `supabase-quota-rpc` `12` skipped of `13` -> `28/28` PASS).
  - `10` resolved under Electron ABI `143` (`real-sqlite-outbox` `9`, `durable-upload-real-sqlite` `1` -> `10/10` PASS).
  - `2` resolved against ephemeral `mysql:8.0` (`mysql-stock-idempotency` -> `10/10` PASS).
  - `4` `database-reconciliation.test.ts` (Nov 25 live-backup E2E + `007_and_008_rollback.sql` verified via `verify_nov25_live_backup_e2e.mjs` -> `NOV25_E2E_AND_ROLLBACK_PASS=1`).
  - `6` of `7` `real-e2e-recovery-workflow.integration.test.ts` (`LE_RUN_LOCAL_SUPABASE_E2E` local GoTrue/Storage stack unset).
- **2 / 51 Hard Protection / Environment Guards:**
  - `1` of `10` `nas-supabase-data-flow.integration.test.ts`: live `100.88.85.6:8081` protection guard (`it.skip`).
  - `1` of `6` `real-world-installed.test.ts`: live installed launch guard -> **tracks open disposable VM NSIS lifecycle gap (`BLK-09`)**.

---

## 3. Live Production Read-Only Probes & Open Live Acceptance Gates

| Probe Target | Result Observed (`2026-11-21 +06:00`) | Status |
|---|---|---|
| TrueNAS `http://100.88.85.6:3001/` | HTTP `200` (`885ms`), `PostgREST v12.2.0` (`55` paths exposed pre-`007`) | Pre-Cutover Live (`007`+`008`+`authenticator` pending) |
| TrueNAS `http://100.88.85.6:8081/health` | HTTP `200` (`249ms`, `protectedStorage: true`, `encryption: "AES-256-GCM"`) | Running older `12,465` B `nas-storage-server.js` |
| TrueNAS `http://100.88.85.6:8085/health` | HTTP `200` (`216ms`) | Running older `158,221` B pull worker |
| `https://portal.leadingedge.com.bd/` | HTTP `200` (`2145ms`, `PHP/8.3.37`, `Server: cloudflare`) | Active on `Dev-Leading-Edge HEAD` (`3b04f32e`) |
| Hostinger WP -> `https://db.lenas.me/make_product_colors?select=id&limit=1` | HTTP `200` (`[{"id":33}]`, `/le-make/v1/system-status` `nas_online: true`) | Operational pre-`007` |
| Hostinger WP -> `https://storage.lenas.me/health` (with CF tokens) | HTTP **`403`** (Cloudflare Access `App AUD: f7396a57...`) | **Blocked Externally** |
| Hostinger WP -> `https://ildkkgjrolcjijwfokek.supabase.co/rest/v1/make_product_colors` | HTTP **`402`** (`exceed_egress_quota`) | **Blocked Externally** |
| `https://portal.leadinged.ge.com.bd/` | DNS `NXDOMAIN` (`11ms`) | Typo domain does not exist (`portal.leadingedge.com.bd` is authoritative) |
