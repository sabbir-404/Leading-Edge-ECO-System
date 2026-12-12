# LE-SOFT `1.9.2-rc.1` Overnight Autonomous Engineering & Final Release Completion Report

**Generated:** 2026-11-21 (`Asia/Dhaka` / UTC+06:00) — **Superseded by Nov 25–26 Reconciliation (`TEST_RESULTS.md` & `REMAINING_BLOCKERS.md`)**  
**Target Workspace:** `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT`  
**Branch / Baseline:** `chore/phase1c4-jwt-fail-closed` @ `05af3c7355a2e24fe0365430035befecc004ffc3`  
**Release Candidate:** `1.9.2-rc.1` (`LESOFT-Setup-1.9.2-RC1.exe`)  
**Historical Nov 21 Snapshot:** **`ALL_FINAL_VERIFICATION_GATES_PASS=1`** | *Current Nov 25–26 verification & open `BLK-09` VM installer lifecycle gap tracked in [TEST_RESULTS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/TEST_RESULTS.md)*

---

## 1. Executive Release Decision (`NO-GO` / `PRODUCTION_CUTOVER_PENDING`)

**Live Production Verdict:** **`NO-GO` / `PRODUCTION_CUTOVER_PENDING`**  
**Engineering & Staging Verdict:** **`ENGINEERING_COMPLETE` / `STAGING_VERIFIED`**

All software engineering remediation, adversarial security fixes, PostgreSQL `008` hardening, desktop IPC/navigation fixes, cloud-sync deactivation checks, NAS storage upload hardening, symlink-safe JWT minter guards, isolated staging verification gates, and `1.9.2-rc.1` payload/cold-boot verification completed cleanly (while the 7-step disposable Windows VM NSIS installer lifecycle remains open acceptance gap **`BLK-09`**). Live deployment remains strictly paused until an authorized operator completes the P0/P1/gap gates in [FINAL_BLOCKERS_AND_OPERATOR_ACTIONS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/FINAL_BLOCKERS_AND_OPERATOR_ACTIONS.md) and [PRE_DEPLOYMENT_OPERATOR_RUNBOOK.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/PRE_DEPLOYMENT_OPERATOR_RUNBOOK.md):

1. **P0-1 — Live TrueNAS JWT Signing-Key Parity (`100.88.85.6`):** Execute `.\scripts\run-truenas-jwt-key-check.ps1` live and require exact stdout `JWT_SIGNING_KEYS_MATCH`.
2. **P0-2 — Live Cloud Auth Edge Function & TrueNAS->Cloud Sync Daemon:** Deploy `cloud-staff-admin-sync` (with server secret `CLOUD_SYNC_INTERNAL_SECRET`), deploy `truenas-cloud-sync-daemon` + hardened `nas-storage-server.js` (`6DE56F7E...`) on TrueNAS.
3. **P0-3 — Live Migrations `007` + `008` & PostgREST `authenticator` Cutover:** Capture fresh interactive backup + offsite restore verification first; stop `ix-postgres` cleanly before archiving its dataset; apply `007` + `008` (`C0E685FE...`, `ON_ERROR_STOP=1`); switch `lesoft-db-api-lesoft-db-api-1` to non-superuser `authenticator` + `web_anon`.
4. **P0-4 — Controlled Pilot JWT Issuance & Single-Workstation Pilot:** Only after P0-1..P0-3 pass, mint a 30–90d scoped `nas_authenticated` JWT (`mint-workstation-nas-jwt.cjs`) and provision one pilot workstation (`ws-pilot-01`) into `safeStorage` (`DPAPI v10`).

---

## 2. All Vulnerabilities & Defects Discovered and Fixed

| Area | Finding / Vulnerability Fixed | File(s) Modified |
|---|---|---|
| **Auth Throttle DoS & Oracle (`008`)** | Shared `erp_client:desktop` rate-limit key allowed one brute-forcer to lock out unrelated workstations; password verification / clear-db checks lacked consistent HTTP `403` lockout persistence | [`database/postgresql/migrations/008_scoped_admin_rpcs.sql`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/database/postgresql/migrations/008_scoped_admin_rpcs.sql) |
| **Privilege Escalation (`008` & Cloud Sync)** | Non-superadmin could attempt `'Super Admin'` group assignment/creation/rename or target admin accounts; deactivated caller (`isActive=false`) with unexpired JWT was not rejected in Edge Function `resolveCaller()` | `008_scoped_admin_rpcs.sql`, [`supabase/functions/_shared/cloud-staff-admin-sync-core.ts`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/supabase/functions/_shared/cloud-staff-admin-sync-core.ts) |
| **Session Hygiene & Ledger Integrity (`008`)** | Password reset did not revoke prior `erp_operator_sessions`; `erp_delete_billing_customer` needed explicit SQLSTATE `23503` blocks when `bills`, `customer_payments`, or `exchange_orders` exist | `008_scoped_admin_rpcs.sql` |
| **Electron Unauthenticated IPCs** | Read/reporting/HRM/CRM/MAKE/media/backup IPC channels lacked `requireSession()` and role checks | [`electron/ipc-handlers.ts`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/electron/ipc-handlers.ts), [`electron/ipc/handlers/make.ts`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/electron/ipc/handlers/make.ts) |
| **PostgREST `.or()` Filter Injection** | Raw search strings interpolated directly into `.or()` filter expressions | `electron/ipc-handlers.ts`, `electron/ipc/handlers/make.ts` (`quotePostgrestValue()`) |
| **Path Traversal & Media Protocol Bug** | `restore-db-backup` allowed non-basename filenames; `resolve-image-src`/`grant-local-media-access`/`revoke-local-media-access` hit static-vs-instance `TypeError` and lacked `isUserDataRestrictedPath()` checks | `electron/ipc-handlers.ts` (`MediaProtocolService.getInstance()`) |
| **Config Persistence Split & Window Nav** | `save-ai-key`/`get-ai-key` bypassed unified `saveSupabaseConfig()`/`loadConfig()`; `BrowserWindow` lacked `setWindowOpenHandler`, `will-attach-webview`, and `will-navigate` restrictions | `electron/ipc-handlers.ts`, [`electron/main.ts`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/electron/main.ts) |
| **Voucher / Exchange Input Guards** | `create-voucher` & `create-exchange-order` needed finite non-negative/positive validation + entry-insert error rollback cleanup | `electron/ipc-handlers.ts` |
| **NAS Storage Upload Security** | `nas-storage-server.js` lacked extension whitelist (`415`), magic-byte verification, SVG script sanitization, safe URI decode (`400`), sandbox CSP, and forced `attachment` disposition for SVG/non-raster objects | [`scripts/nas-storage-server.js`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/nas-storage-server.js) |
| **JWT Minter Symlink Risk & Compose Host** | `mint-workstation-nas-jwt.cjs` did not reject symlinks on `--secret-file`/`--out-sealed-file`; `docker-compose-truenas.yml` `connection-manager` defaulted `PGHOST=127.0.0.1` instead of `host.docker.internal` | [`scripts/mint-workstation-nas-jwt.cjs`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/mint-workstation-nas-jwt.cjs), [`docker-compose-truenas.yml`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/docker-compose-truenas.yml) |

---

## 3. Migration `008` Deep Testing Results

- **Suite:** [`tests/security/migration-008-and-role-cutover.e2e.test.ts`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/tests/security/migration-008-and-role-cutover.e2e.test.ts) — **`5/5` PASS** against restored Nov 18 backup (`PostgreSQL 16.15`) + `007` + `008` + `postgrest/postgrest:v12.2.0` running on non-superuser `authenticator` (`PGRST_DB_ANON_ROLE=web_anon`).
- Verified atomic `ROLLBACK` purity of `008`, `007 -> 008 -> 008` idempotency, RFC 3986 special-character URI encoding, `SIGUSR1` schema-cache reload vs container recreate, `pg_stat_activity` (`usename = authenticator`), rollback to `admin`, and Section 4 adversarial tests across all 14 `erp_*` RPCs (per-login/device non-DoS lockout, uniform `403` lockout commits, `'Super Admin'` escalation blocks, active session revocation on password reset, and `23503` customer financial-ledger delete protection).

---

## 4. Cloud Auth, Edge Functions & Replication Verification

- **Suite:** [`tests/security/cloud-staff-sync-and-replication.test.ts`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/tests/security/cloud-staff-sync-and-replication.test.ts) — **`3/3` PASS**.
- Verified `cloud-staff-admin-sync` (`index.ts` + `_shared/cloud-staff-admin-sync-core.ts`), `truenas-to-supabase-sync-daemon.cjs`, wrong internal secret rejection, forged/deactivated caller JWT rejection (`isActive=false`), `'Super Admin'` group escalation block, concurrent updates, upstream/checkpoint crash recovery, and dead-letter retry exhaustion.
- [`tests/integration/nas-pull-replication-worker.test.ts`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/tests/integration/nas-pull-replication-worker.test.ts) — **`63/63` PASS** (preserving `NULL` unpriced vs explicit `0` pricing).
- [`docker-compose-truenas.yml`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/docker-compose-truenas.yml) updated so `connection-manager` uses `PGHOST=${PGHOST:-host.docker.internal}` with `extra_hosts: host.docker.internal:host-gateway`.

---

## 5. Workstation JWT Minting, `safeStorage` (`DPAPI v10`) & Session Separation

- **Suite:** [`tests/security/workstation-jwt-issuance.test.ts`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/tests/security/workstation-jwt-issuance.test.ts) — **`5/5` PASS** (`--secret-stdin` / `--secret-file`, refuses CLI `--secret`, rejects symlinks on `--secret-file` & `--out-sealed-file`, enforces `--compat-verified`, 1–90d expiry, unique `jti`, scoped `sub`, rejects 64-hex `erp_operator_sessions` tokens as PostgREST Bearer).
- **Real Electron Chromium Integration (`npm run test:electron:jwt`):** **`REAL_ELECTRON_DPAPI_INTEGRATION_PASS`** (`FINAL_ELECTRON_JWT_EXIT=0`):
  - `dpapiMagic: "v10"`, `validRole: "nas_authenticated"`, `authHeadersOnValid: 2`, `corruptStatus: "decrypt_failed"`, `nov12CorruptRequestsSent: 0`, `expiredStatus: "expired"`, `expiredRequestsSent: 0`, `coldRestartPersisted: true`.

---

## 6. ERP Functional Workflows (Real Nov 18 Staging DB)

- [`tests/integration/erp-modules-staging-workflow.e2e.test.ts`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/tests/integration/erp-modules-staging-workflow.e2e.test.ts) — **`1/1` PASS** exercising ERP modules end-to-end on real Nov 18 staging schema without superuser privileges (noting real Nov 18 schema excludes legacy absent `customer_addresses`/`fn_bills_no_hard_delete` while enforcing `007` direct-delete revocations + `008` `23503` billing-customer integrity guards).
- [`tests/security/ipc-authorization.test.ts`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/tests/security/ipc-authorization.test.ts) — **`40/40` PASS**.
- [`tests/qa/bug006_010_remediation.test.ts`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/tests/qa/bug006_010_remediation.test.ts) — **`17/17` PASS**; [`tests/make/import-readiness-and-validation.test.ts`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/tests/make/import-readiness-and-validation.test.ts) — **`5/5` PASS**.

---

## 7. Offline, Outbox, Upload & Multi-Workstation Fault Injection

- [`tests/integration/fault-injection-outbox-failover.integration.test.ts`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/tests/integration/fault-injection-outbox-failover.integration.test.ts) — **`5/5` PASS**.
- **Native Electron ABI `143` Real SQLite (`ELECTRON_RUN_AS_NODE=1`):** **`2 passed (2)` files; `10 passed (10)` tests** (`FINAL_REAL_SQLITE_EXIT=0`):
  - `real-sqlite-outbox.integration.test.ts` (**`9/9`**, 25,000-row WAL pressure committed in `222.7 ms`)
  - `durable-upload-real-sqlite.integration.test.ts` (**`1/1`**)
- [`tests/integration/real-multi-instance-failover.integration.test.ts`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/tests/integration/real-multi-instance-failover.integration.test.ts) — **`10/10` PASS**.

---

## 8. NAS Encrypted Storage Server & WordPress Integration

- **NAS Storage Hardening ([`tests/security/nas-storage-hardening.integration.test.ts`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/tests/security/nas-storage-hardening.integration.test.ts)):** **`4/4` PASS** (`415` disallowed extension rejection, magic-byte/SVG active-script blocking `400`, path traversal & malformed `%` URI rejection, `AES-256-GCM` `LEF1` encrypted round-trip, `Content-Security-Policy` + `Content-Disposition: attachment` download safety).
- **WordPress Hardening (`PROPOSED_WP_PORTAL_HARDENING.patch`):**
  - Applied cleanly to isolated temporary copy of `F:\Repository\Dev-Leading-Edge` (original repository untouched).
  - *Historical Nov 21 XAMPP `PHP 8.0.28`:* `OK (204 tests, 992 assertions)` -> **Superseded Nov 25 by Docker `le-portal-php-test:8.3-gd` (`PHP 8.3.36`):** clean `3b04f32e` + `PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch` (`4E87D5DF...`) -> **`OK (192 tests, 959 assertions)`**; isolated `Dev-Leading-Edge` tree + `PROPOSED_WP_PORTAL_HARDENING.patch` (`44693937...`, `core.autocrlf true`) -> **`OK (204 tests, 1037 assertions)`**.
  - `php -l` syntax check clean across repo `wordpress-plugin/le-make-sales-portal/*.php` (`4/4`).

---

## 9. Exact Skipped Test Accounting (`Sec 10`)

- **Superseded Verification Pointer:** For final post-edit Nov 25 verification counts (`92 passed | 5 skipped (97)` / `1,254 passed | 51 skipped (1,305)`, `npm run test:pg` `28/28`, ephemeral MySQL 8 `10/10`, Electron ABI `143` SQLite `10/10`, PHP `8.3-gd` `192/959` & `204/1037`, Nov 25 E2E + rollback, `897,098` B patch `FC5A21BB...`, `NotSigned` RC1 `3EED9FE9...`, and open `BLK-09` VM installer lifecycle gap), see [TEST_RESULTS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/TEST_RESULTS.md) & [REMAINING_BLOCKERS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/REMAINING_BLOCKERS.md).
- **Nov 21 Historical Baseline Note:** Below was recorded during the Nov 21 run (`91 passed | 5 skipped (96)` files; `1,248 passed | 51 skipped (1,299)` tests); all current cutover gates use the Nov 25 counts and hashes.
- **41 / 51 Skips Executed & Passing in Dedicated Runners (Nov 21 snapshot; updated 49/51 in Nov 25 [TEST_RESULTS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/TEST_RESULTS.md)):**
  - `npm run test:pg`: `28/28` PASS across `3` files (`tombstone-authorization` `8/8`, `inventory-decrement-idempotency` `7/7`, `supabase-quota-rpc` `13/13` — resolves `15` whole-file skips + `12` partial skips = `27` skips; the `1` non-skipped unit guard in `supabase-quota-rpc` passed in both).
  - Electron ABI `143` Real SQLite: `10/10` PASS (`real-sqlite-outbox` `9/9` + `durable-upload-real-sqlite` `1/1` = `10` skips).
  - Loopback DB Reconciliation (`run_recon_loopback.cjs`): `database-reconciliation.test.ts` `4/4` PASS (`4` skips; `RECONCILIATION_LOOPBACK_ALL_PASS=1`).
- **10 / 51 Intentionally Environment-Gated Skips (`0` Silent Logic Failures):**
  - `real-e2e-recovery-workflow.integration.test.ts` (`6` of `7` skipped when `LE_RUN_LOCAL_SUPABASE_E2E !== '1'` local GoTrue/Storage stack unconfigured).
  - `mysql-stock-idempotency.integration.test.ts` (`2` of `10` skipped when live MySQL staging `ALLOW_DISPOSABLE_MYSQL_TESTS=true` unset).
  - `nas-supabase-data-flow.integration.test.ts` (`1` of `10` skipped `it.skip` live write probe against `100.88.85.6:8081` so tests never touch production TrueNAS storage).
  - `real-world-installed.test.ts` (`1` of `6` skipped `it.skip` installed binary launch inside Vitest worker — verified instead via `scratch/verify_rc1_installer.cjs`).

---

## 10. Packaging & Rebuilt RC1 Installer Verification (`1.9.2-rc.1`)

- **Rebuilt Post-Final-Edit (`2026-11-25`):** Clean non-junction staging build -> **`release/LESOFT-Setup-1.9.2-RC1.exe`** (`182,737,122` B, SHA-256 `3EED9FE917FA142E214E7BC5163CD2E554FE6C9297AF22E0CE3D94D073827CD4`, `NotSigned`).
- **Preserved Baseline Unchanged:** `release/LESOFT-Setup-1.9.2.exe` (`182,737,016` B, SHA-256 `FC0596C0F21899000E8D9799339B2F91DA7779B30C75BDC87111F156784788D8`).
- **ASAR & Secret Audit:** `283` `node_modules` packages matching baseline `1.9.2` (`better-sqlite3` `{ sqlite: 1 }`, `sharp` `0.35.5`, `bcryptjs`, `mysql2`, `electron-updater`); **`0` embedded `service_role` JWTs in `core/app-main.cjs` (`7,825,448` B)**.
- **Lifecycle & Payload Verification (`NoSpaces` & `Install With Spaces`):** NSIS extraction via `7za.exe`, `build/uninstall.nsh` `${ifNot} ${isUpdated}` guard, native addons, and cold isolated `--user-data-dir` GUI launch (`ELECTRON_RUN_AS_NODE` cleared) verified cleanly.

---

## 11. Operator Runbooks & Post-Cutover Verification

- Blockers & Sequence: [FINAL_BLOCKERS_AND_OPERATOR_ACTIONS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/FINAL_BLOCKERS_AND_OPERATOR_ACTIONS.md)
- Step-by-Step Maintenance Runbook: [PRE_DEPLOYMENT_OPERATOR_RUNBOOK.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/PRE_DEPLOYMENT_OPERATOR_RUNBOOK.md)
- Live Cutover Checklist: [POST_DEPLOYMENT_VERIFICATION_CHECKLIST.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/POST_DEPLOYMENT_VERIFICATION_CHECKLIST.md)
- Rollback & DR Plan: [ROLLBACK_AND_DISASTER_RECOVERY_PLAN.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/ROLLBACK_AND_DISASTER_RECOVERY_PLAN.md)

---

## 12. Key Artifact, Patch & Protected Workspace Integrity Summary

- **Candidate Complete Patch:** [PROPOSED_LE_SOFT_RELEASE_CANDIDATE_COMPLETE.patch](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/PROPOSED_LE_SOFT_RELEASE_CANDIDATE_COMPLETE.patch) (`897,098` B, SHA-256 `FC5A21BBC476BC41088AE621C63CDE64425DD851A0BF8B9B4B6BD3D2A782E233`, `64` files, `git apply --check` exit `0` against `05af3c73`)
- **NAS Pull Worker Patch:** [PROPOSED_NAS_PULL_WORKER_PRICING_FIX.patch](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/PROPOSED_NAS_PULL_WORKER_PRICING_FIX.patch) (`16,956` B, SHA-256 `A5A45CDE3E4977361C117E0E5F73F5189B3A98FEBCFD0EE2527A764FE63B1C77`, `2` files, `git apply --check` exit `0`)
- **WordPress Hardening Patches:** [`PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch) (`73,042` B, `4E87D5DF...`, `192/959` PASS on clean `3b04f32e`) & [`PROPOSED_WP_PORTAL_HARDENING.patch`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/PROPOSED_WP_PORTAL_HARDENING.patch) (`20,438` B, `44693937...`, `204/1037` PASS on `Dev-Leading-Edge` tree in `le-portal-php-test:8.3-gd`)
- **Full Checksum Manifest:** [ARTIFACT_AND_PATCH_MANIFEST.sha256](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/ARTIFACT_AND_PATCH_MANIFEST.sha256) (regenerated after `2026-11-25` reconciliation and verified `0` mismatches).
- **Nov 25 Reconciliation Closure Note:** Final `2026-11-25` verification closed all remaining engineering fixes (`ipc-authorization` `42/42`, `nas-storage-server.js` `6DE56F7E...`, `build/uninstall.nsh` upgrade preservation, local `007` + `007_and_008_rollback.sql`, `Directive 3` timeout fix, Nov 25 live backup `20261125_104018` E2E + rollback, PHP `8.3-gd` `192/959` & `204/1037`, RC1 `3EED9FE9...` `283` packages, `npm test` `92/5` / `1,254/51`, `test:pg` `28/28`, ephemeral MySQL 8 `10/10`, Electron ABI `143` SQLite `10/10`) while preserving `BLK-01..BLK-12` including `BLK-09` (disposable VM installer lifecycle gap) — see [TEST_RESULTS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/TEST_RESULTS.md) & [REMAINING_BLOCKERS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/REMAINING_BLOCKERS.md).
- **Protected Workspaces:** `Leading-Edge-integration`, `Leading Edge`, and `Dev-Leading-Edge` preserved cleanly with zero modifications; live TrueNAS (`100.88.85.6`), Hostinger WordPress, Supabase Cloud, Cloudflare, and `%APPDATA%\LESOFT` untouched.
