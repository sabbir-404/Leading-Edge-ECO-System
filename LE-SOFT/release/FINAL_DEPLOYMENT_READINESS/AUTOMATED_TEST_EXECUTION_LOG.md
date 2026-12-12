# LE-SOFT Automated Test & Gate Execution Log

**Verification Date:** `2026-11-25` (`Asia/Dhaka` / UTC+06:00)  
**Target Workspace:** `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT` (`chore/phase1c4-jwt-fail-closed` over baseline `05af3c7355a2e24fe0365430035befecc004ffc3`)

> **Environment Scope:** Synchronized with [TEST_RESULTS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/TEST_RESULTS.md). Every test below ran in **local, mocked, disposable container, or isolated extract** environments — zero live production tests executed.

---

## 1. Post-Final-Edit Suite Summary (`0` Failures)

| Suite / Gate | Harness / Command | Exact Observed Counts | Notes |
|---|---|---|---|
| **PowerShell 5.1 AST** | `Parser::ParseFile()` on `scripts/*.ps1` | **`5/5` scripts, `0` errors** | `run-truenas-jwt-key-check.ps1`, `run-truenas-maintenance-session.ps1`, `sign-and-stage-pilot.ps1`, `tally-offsite-backup.ps1`, `wp-portal-ops.ps1` |
| **TypeScript & ESLint** | `npx tsc --noEmit` & `npm run lint -- --max-warnings 0` | **Exit `0` (`0` warnings)** | Full `ts` / `tsx` codebase |
| **Main Vitest Suite** | `npm test` (`truenas_db_staging :54333`) | **`92 passed \| 5 skipped (97)` files; `1,254 passed \| 51 skipped (1,305)` tests; `0` failed** (`27.29s`) | Includes `ipc-authorization` `42/42`, `local-media-protocol-authorization` `7/7`, `nas-storage-hardening.integration` `4/4`, `truenas-maintenance-session` `4/4`, `migration-008-and-role-cutover.e2e` `5/5`, `cloud-staff-sync-and-replication` `3/3`, `workstation-jwt-issuance` `5/5`, `nas-pull-replication-worker` `63/63`, `import-readiness-and-validation` `5/5` (`30s` timeout on `Directive 3`) |
| **PostgreSQL Integration** | `npm run test:pg` (ephemeral `postgres:16-alpine`) | **`3 passed (3)` files; `28 passed (28)` tests** | `inventory-decrement-idempotency` (`7/7`), `tombstone-authorization` (`8/8`), `supabase-quota-rpc` (`13/13`) |
| **Disposable MySQL 8** | Ephemeral `mysql:8.0` container (`ALLOW_DISPOSABLE_MYSQL_TESTS=true`) | **`1 passed (1)` file; `10 passed (10)` tests; `0` skipped** (`1.83s`) | `mysql-stock-idempotency.integration.test.ts` (previous probe of `lesoft-mysql8 :3307` with assumed password failed auth `3/10` safely without changes) |
| **Real Electron `DPAPI v10`** | `npm run test:electron:jwt` | **`REAL_ELECTRON_DPAPI_INTEGRATION_PASS`** (exit `0`) | Chromium `safeStorage` `v10`, `decrypt_failed` (`0` req), `expired` (`0` req), valid `2` req, cold restart persisted |
| **Native Electron ABI `143` SQLite** | `ELECTRON_RUN_AS_NODE=1` + `TEST_REAL_SQLITE=true` (`electron.exe`) | **`2 passed (2)` files; `10 passed (10)` tests; `0` skipped** (`1.38s`) | `real-sqlite-outbox` (`9/9`, `25,000` WAL records in `227.2 ms`) + `durable-upload-real-sqlite` (`1/1`) |
| **WordPress `3b04f32e` (`PHP 8.3-gd`)** | Isolated archive of `3b04f32e` + `PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch` | **`PHP83_GD_LINT_OK=1`, `OK (192 tests, 959 assertions)`** (`exit 0`) | Clean Hostinger-matching baseline (`Dev-Leading-Edge` untouched) |
| **WordPress Dev Tree (`PHP 8.3-gd`)** | Isolated `Dev-Leading-Edge` copy (`core.autocrlf true`) + `PROPOSED_WP_PORTAL_HARDENING.patch` | **`PHP83_HARD_GD_LINT_OK=1`, `OK (204 tests, 1037 assertions)`** (`exit 0`) | Unpatched `php:8.3-cli` without `gd` failed 2 in `SoftwareIdentityTest` & skipped 7 Dompdf |
| **Nov 25 Live Backup E2E + Rollback** | `verify_nov25_live_backup_e2e.mjs` (disposable clone of `20261125_104018`) | **`NOV25_E2E_AND_ROLLBACK_PASS=1`** (exit `0`) | `77\|true\|false`, atomic rollback, double `007->008`, `postgrest:v12.2.0` `authenticator`, RPC + WP `portal_authenticate_staff`, `007_and_008_rollback.sql` (`false\|false\|true`), backup SHA-256 unchanged |
| **Off-NAS Restore Drill** | `-Phase VerifyBackupRestore` (temp copy of `20261125_104018`) | **`OFF_NAS_RESTORE_VERIFIED=1`** (exit `0`) | `PostgreSQL 16.15`, `77` tables, `207` constraints, `243` indexes, `12` users, `15` groups, `80` `make_products`, `4` `make_orders` |
| **RC1 Payload & Cold GUI Boot** | Extracted `7za.exe` payload (`NoSpaces` & `Install With Spaces`) | **`RC1_VERIFICATION_SUMMARY` PASS** (`283` packages, `NotSigned`) | **7-step disposable VM NSIS lifecycle remains open acceptance gap (`BLK-09`)** |
| **Complete Patch Check** | `git apply --check` on clean archive of `05af3c73` | **`COMPLETE_PATCH_APPLY_CHECK=0`** | `897,098` B, `64` files, SHA-256 `FC5A21BBC476BC41088AE621C63CDE64425DD851A0BF8B9B4B6BD3D2A782E233` |

---

## 2. Exact Accounting of All `51` Skipped Tests in Default `npm test`

- **`27` Live PG Skips -> Passed `28/28` in disposable `npm run test:pg`:** `inventory-decrement-idempotency` (`7`), `tombstone-authorization` (`8`), `supabase-quota-rpc` (`12` of `13`).
- **`10` Electron ABI `143` Real SQLite Skips -> Passed `10/10` directly in `electron.exe`:** `real-sqlite-outbox` (`9`) + `durable-upload-real-sqlite` (`1`).
- **`2` MySQL Skips -> Passed `10/10` against ephemeral `mysql:8.0`:** `mysql-stock-idempotency.integration.test.ts`.
- **`12` External / Live / VM-Gated Skips (`0` Silent Logic Failures — NOT Executed Live):**
  - `database-reconciliation.test.ts` (`4` skipped; `RUN_LOCAL_DB_RECONCILIATION` unset, `scratch/run_recon_loopback.cjs` absent; disposable Nov 25 clone cutover/rollback tested instead via `verify_nov25_live_backup_e2e.mjs` as a local substitute).
  - `real-e2e-recovery-workflow.integration.test.ts` (`6` of `7` skipped without local GoTrue/Storage flags).
  - `nas-supabase-data-flow.integration.test.ts` (`1` of `10` skipped protecting live TrueNAS `100.88.85.6:8081`).
  - `real-world-installed.test.ts` (`1` of `6` skipped — requires genuine disposable Windows VM NSIS install lifecycle, tracked as open gap `BLK-09`).
