# Consolidated Test & Verification Results — LE-SOFT (`1.9.2-rc.1`)

**Verification Date:** `2026-11-25` (`Asia/Dhaka` / UTC+06:00)  
**Workspace:** `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT` (`chore/phase1c4-jwt-fail-closed` over `05af3c7355a2e24fe0365430035befecc004ffc3`)

> [!IMPORTANT]
> **Truthful Environment Separation:** All suites below executed cleanly on **local, mocked, disposable Docker, extracted binary, or isolated copy** environments with zero failures. **None of these automated runs constitute live production verification** against live TrueNAS (`100.88.85.6`), Supabase Cloud (`ildkkgjrolcjijwfokek`), Cloudflare Zero Trust, Hostinger WordPress (`portal.leadingedge.com.bd`), or real production workstations.

---

## 1. Exact Executed Verification Results (`2026-11-25`, Post-Final Code/Test Edit)

| Verification Gate | Execution Environment & Command | Exact Observed Scope & Counts | Exit / Verdict |
|---|---|---|---|
| **PowerShell 5.1 AST** | `[System.Management.Automation.Language.Parser]::ParseFile()` across `scripts/*.ps1` | All `5` ops scripts (`run-truenas-jwt-key-check.ps1`, `run-truenas-maintenance-session.ps1`, `sign-and-stage-pilot.ps1`, `tally-offsite-backup.ps1`, `wp-portal-ops.ps1`) | **`5/5` scripts, `0` parser errors** |
| **TypeScript Check** | `npx tsc --noEmit` | Electron main + preload + renderer | **Exit `0`** |
| **ESLint Check** | `npm run lint` (`--max-warnings 0`) | Full `ts` / `tsx` workspace | **Exit `0` (`0` warnings)** |
| **Main Vitest Suite** | `npm test` (`scripts/run-tests.cjs` vs disposable `truenas_db_staging :54333` & local mocks) | `97` test files (`1,305` tests) — includes `ipc-authorization` (`42/42`), `local-media-protocol-authorization` (`7/7`), `nas-storage-hardening.integration` (`4/4`), `truenas-maintenance-session` (`4/4`), `migration-008-and-role-cutover.e2e` (`5/5`), `cloud-staff-sync-and-replication` (`3/3`), `workstation-jwt-issuance` (`5/5`), `nas-pull-replication-worker` (`63/63`), `import-readiness-and-validation` (`5/5`, `Directive 3` `30s` integration timeout) | **`92 passed \| 5 skipped (97)` files; `1,254 passed \| 51 skipped (1,305)` tests; `0` failed** (`27.29s`) |
| **PostgreSQL Integration Suite** | `npm run test:pg` (ephemeral `postgres:16-alpine` container) | `inventory-decrement-idempotency` (`7/7`), `tombstone-authorization` (`8/8`), `supabase-quota-rpc` (`13/13`) | **`3 passed (3)` files; `28 passed (28)` tests; `0` failed** |
| **Disposable MySQL 8 Suite** | Ephemeral `mysql:8.0` container (`ALLOW_DISPOSABLE_MYSQL_TESTS=true`, `TEST_MYSQL_URL=mysql://root:...@127.0.0.1:<ephemeral_port>/lesoft_staging`) | `tests/integration/mysql-stock-idempotency.integration.test.ts` *(Note: probing pre-existing `lesoft-mysql8 :3307` with assumed password returned auth error `3/10` failed cleanly without mutating container; ephemeral disposable `mysql:8.0` executed all 10 tests cleanly)* | **`1 passed (1)` file; `10 passed (10)` tests; `0` skipped; `0` failed** (`1.83s`) |
| **Electron Real DPAPI (`v10`)** | `npm run test:electron:jwt` (`node_modules/electron/dist/electron.exe` isolated `userData` + local HTTP loopback) | OS `safeStorage` `v10` persistence across cold restart, fail-closed `decrypt_failed` (`0` requests), `expired` (`0` requests), valid `nas_authenticated` (`2` requests) | **`REAL_ELECTRON_DPAPI_INTEGRATION_PASS`** (exit `0`) |
| **Native Electron ABI `143` SQLite** | `ELECTRON_RUN_AS_NODE=1` + `TEST_REAL_SQLITE=true` via `electron.exe` + isolated `%APPDATA%` | `real-sqlite-outbox.integration.test.ts` (`9/9`, `25,000` WAL rows committed in `227.2 ms`) + `durable-upload-real-sqlite.integration.test.ts` (`1/1`) | **`2 passed (2)` files; `10 passed (10)` tests; `0` skipped** (`1.38s`) |
| **WordPress `PHP 8.3.36` (`le-portal-php-test:8.3-gd`)** | Isolated clean `3b04f32e` archive + `PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch` (`HEAD_3B_CHECK=0`) | Clean Hostinger-matching commit `3b04f32e` (`Dev-Leading-Edge` untouched) | **`PHP83_GD_LINT_OK=1` & `OK (192 tests, 959 assertions)`** (`exit 0`, `0` skipped) |
| **WordPress `PHP 8.3.36` (`le-portal-php-test:8.3-gd`, Tree)** | Isolated copy of `Dev-Leading-Edge` working tree (`core.autocrlf true`) + `PROPOSED_WP_PORTAL_HARDENING.patch` (`WP_HARD_CHECK=0`) | Unpatched `php:8.3-cli` without `gd` failed 2 in `SoftwareIdentityTest` & skipped 7 Dompdf; patched in `8.3-gd` passed all *(source repo untouched)* | **`PHP83_HARD_GD_LINT_OK=1` & `OK (204 tests, 1037 assertions)`** (`exit 0`, `0` skipped) |
| **Nov 25 Live Backup E2E + Rollback** | `verify_nov25_live_backup_e2e.mjs` (disposable clone of `20261125_104018` + `postgrest/postgrest:v12.2.0`) | Restore (`77\|true\|false`), atomic rollback preflight (`false\|false`), double `007->008` idempotency (`true\|0`), `authenticator` RFC 3986 cutover, RPC + WP `portal_authenticate_staff` compat, `007_and_008_rollback.sql` (`false\|false\|true`), backup SHA-256 unchanged | **`NOV25_E2E_AND_ROLLBACK_PASS=1`** (exit `0`) |
| **Off-NAS Restore Drill** | `run-truenas-maintenance-session.ps1 -Phase VerifyBackupRestore` on disposable temp copy of `20261125_104018` | `postgres:16-alpine` `--network none` `--tmpfs` restore & schema/row verification | **`OFF_NAS_RESTORE_VERIFIED=1`** (`PostgreSQL 16.15`, `77` tables, `207` constraints, `243` indexes, `12` users, `15` groups, `80` `make_products`, `4` `make_orders`) |
| **RC1 Payload & Cold GUI Boot** | Extracted `7za.exe` payload (`NoSpaces` & `Install With Spaces`) + `--user-data-dir` (`ELECTRON_RUN_AS_NODE` cleared) | `LESOFT-Setup-1.9.2-RC1.exe` (`182,737,122` B, `3EED9FE9...`, `NotSigned`), `283` packages matching `1.9.2`, `RC1_ASAR_PKG: {"name":"le-soft","version":"1.9.2-rc.1"}`, `{"sqlite":1,"sharp":"0.35.5","bcryptHashLen":60,"mysql2Ok":true,"updaterOk":true}`, `0` `service_role` JWTs, cold GUI boot alive 6.5s | **`RC1_VERIFICATION_SUMMARY` PASS** (`1.9.2` `FC0596C0...` untouched) |
| **Complete Candidate Patch** | `git apply --check` against clean `git archive` of `05af3c73` | `PROPOSED_LE_SOFT_RELEASE_CANDIDATE_COMPLETE.patch` (`897,098` B, `64` files, `FC5A21BB...`) | **`COMPLETE_PATCH_APPLY_CHECK=0`** |

---

## 2. Exact Accounting of All `51` Skipped Tests in Default `npm test` (`97` Files / `1,305` Tests)

None of the `51` skips below run against live production infrastructure in `npm test`, and **no disposable substitute test replaces live production acceptance**:

| Test File | Skips / Total in `npm test` | Why Skipped in Default `npm test` | Local / Disposable Coverage Status (Not Live Production) |
|---|---|---|---|
| `tests/integration/inventory-decrement-idempotency.pg-integration.test.ts` | `7 / 7` skipped | Requires disposable Docker PG (`run-pg-tests.cjs` env vars) | **Passed `7/7`** in local disposable `npm run test:pg` |
| `tests/integration/tombstone-authorization.pg-integration.test.ts` | `8 / 8` skipped | Requires disposable Docker PG | **Passed `8/8`** in local disposable `npm run test:pg` |
| `tests/integration/supabase-quota-rpc.pg-integration.test.ts` | `12 / 13` skipped | Requires disposable Docker PG (`1` safety-guard test runs in `npm test`) | **Passed `13/13`** in local disposable `npm run test:pg` |
| `tests/integration/real-sqlite-outbox.integration.test.ts` | `9 / 9` skipped | Skipped under host Node ABI `137` (`TEST_REAL_SQLITE=true` requires Electron ABI `143`) | **Passed `9/9`** directly under local Electron ABI `143` (`electron.exe`) |
| `tests/integration/durable-upload-real-sqlite.integration.test.ts` | `1 / 1` skipped | Skipped under host Node ABI `137` (`TEST_REAL_SQLITE=true` requires Electron ABI `143`) | **Passed `1/1`** directly under local Electron ABI `143` (`electron.exe`) |
| `tests/integration/mysql-stock-idempotency.integration.test.ts` | `2 / 10` skipped | Real MySQL tests opt-in via `ALLOW_DISPOSABLE_MYSQL_TESTS=true` (`8` mocked tests run in `npm test`) | **Passed `10/10`** (`0` skipped) against local ephemeral Docker `mysql:8.0` |
| `tests/security/database-reconciliation.test.ts` | `4 / 4` skipped | Opt-in via `RUN_LOCAL_DB_RECONCILIATION=true` *(and `scratch/run_recon_loopback.cjs` is not present in workspace)* | **Not run via Vitest harness** (`RUN_LOCAL_DB_RECONCILIATION` unset); local Nov 25 clone + PostgREST `v12.2.0` + `007`/`008`/rollback tested instead via `verify_nov25_live_backup_e2e.mjs` (local staging substitute, NOT live TrueNAS) |
| `tests/integration/real-e2e-recovery-workflow.integration.test.ts` | `6 / 7` skipped | Requires local GoTrue/Storage stack flags (`LE_RUN_LOCAL_SUPABASE_E2E`) | **NOT executed live** (disposable offline failover portions covered separately; full local GoTrue/Storage recovery remains gated/unexecuted here) |
| `tests/integration/nas-supabase-data-flow.integration.test.ts` | `1 / 10` skipped | Deliberate `it.skip` guard protecting live `100.88.85.6:8081` against unintended production upload mutation | **Live NAS storage write NOT executed**; local isolated upload server tested `4/4` in `nas-storage-hardening.integration.test.ts` |
| `tests/security/real-world-installed.test.ts` | `1 / 6` skipped | Deliberate `it.skip` installed-launch guard inside Vitest | **Outstanding Release Acceptance Gap (`BLK-09`)**: extracted NSIS payload + cold `--user-data-dir` boot passed on temp extract, while genuine 7-step disposable Windows VM NSIS install -> login -> upgrade -> uninstall -> reinstall lifecycle was **not executed** |
| **Total** | **`51 / 1,305` skipped** (`5` whole files = `29` + `5` partial files = `22`) | — | **`39` (`27` PG + `10` Electron SQLite + `2` MySQL)** verified via local/disposable runners; **`12`** remain environment/safety/live/VM-gated |

---

## 3. Live Production & Disposable-VM Installer Gaps Summary

1. **Live Production Checks NOT Performed:** Live TrueNAS `007`/`008`, `ix-postgres` archive, `authenticator` cutover, hardened `nas-storage-server.js` + `nas-pull-replication-worker.cjs` deploy, Supabase `ildkkgjrolcjijwfokek` billing/Edge Function/sync daemon, Cloudflare `storage.lenas.me` authenticated health check, live WordPress `enc:v1:` option save/portal workflows, and `ws-pilot-01` 24–48h live pilot observation remain **unexecuted**.
2. **Installer Lifecycle Gap (`BLK-09`):** Clean NSIS install, initial launch, login & credential persistence, `1.9.2 -> 1.9.2-rc.1` upgrade profile preservation, full uninstall, and reinstall were **not run in a genuine disposable Windows VM** because no safe disposable VM/Sandbox is available on this host and running NSIS on user `sabbi` touches real `SHGetFolderPath` `%APPDATA%\le-soft` & HKCU state. See [PACKAGING_AND_INSTALLER_VERIFICATION.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/PACKAGING_AND_INSTALLER_VERIFICATION.md).
