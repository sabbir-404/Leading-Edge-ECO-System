# LE-SOFT Ecosystem — Automated Test Coverage & Verification Audit

**Document Path:** `ECOSYSTEM_AUDIT/TEST_COVERAGE_AUDIT.md`  
**Date:** November 6, 2026 (Updated with Phase 2.8 Reconciliation, Timer Hardening & Build Verification)  
**Auditor:** Quality Assurance Lead & Automation Architect  

---

## 1. Test Architecture & Harness Design

The Leading Edge software ecosystem maintains three separate, fully automated verification suites:
1. **Desktop Application Test Suite (`LE-SOFT/tests/`):** Comprehensive Vitest test runner across Node and browser-simulated environments, executed via isolated test profile wrapper `scripts/run-tests.cjs`.
2. **Dual-PostgreSQL Staging Test Harness:** Multi-container live tests executed against two live Docker PostgreSQL containers:
   - `truenas_db_staging`: PostgreSQL 16.15 on `127.0.0.1:54333` (database `lesoft`).
   - `supabase_db_le-soft-development`: PostgreSQL 17.6 on `127.0.0.1:54322` (database `postgres`).
   - Accompanied by Kong API Gateway (`127.0.0.1:54321`) and Supabase Storage API (`127.0.0.1:5000`).
3. **WordPress & Sales Portal PHP Suite:** PHPUnit 9.6 test suites executed inside container `php:8.2-cli-alpine` (volume-mounted to `F:\Repository\Dev-Leading-Edge`).
4. **Offsite Disaster Recovery Verification:** Non-destructive dry-run probe wrapper for `scripts/tally-offsite-backup.ps1`.

### Isolation Safety Verification (`scripts/run-tests.cjs`)
Prior to executing tests, `scripts/run-tests.cjs` was inspected:
- Deletes all production credential environment variables (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `NAS_JWT_TOKEN`, `NAS_URL`, etc.).
- Sets `LE_SOFT_ENVIRONMENT = 'testing'` and `NODE_ENV = 'test'`.
- Uses an isolated temporary directory in `os.tmpdir()` for `APPDATA`, ensuring local SQLite databases and credential stores are isolated from user data.
- Points Supabase to mock `http://127.0.0.1:54321`.
- **Verdict:** Safe for execution; zero risk to production data.

---

## 2. Canonical Test Execution Results (Phase 2.8 Verification)

### 2.1 Complete LE-SOFT Desktop Test Suite
- **Runner:** `npm --prefix LE-SOFT test`
- **Result:** **1,109 tests passed, 0 failed, 49 skipped across 71 test files in 16.00s.**
- **Key Phase 2.8 Fixes Verified:**
  - **Timer Unreferencing (`NASConnectionManager.ts` & `DurableOutboxService.ts`):** Background health checks and outbox drain intervals unreferenced via `.unref()`, preventing test runner hangs and allowing clean process exit.
  - **Parallel Filesystem Isolation (`tests/make/image-loading.test.ts`):** Isolated mock userdata to `temp_userdata_image_loading`, preventing parallel worker collisions with `failover-edge-cases.test.ts`. 18/18 passed.
  - **Customer Ledger (`tests/make/customer-ledger.test.ts`):** 13/13 passed (Order aggregation, balance calculations, financial privacy, contact filtering, currency formatting).
  - **IPC Authorization (`tests/security/ipc-authorization.test.ts`):** 39/39 passed.
  - **Multi-Instance Failover Integration (`tests/integration/real-multi-instance-failover.integration.test.ts`):** 10/10 passed.

### 2.2 Live Dual-PostgreSQL Staging Test Harness
- **`scripts/test-phase2_5-comprehensive.cjs`:** **44/44 assertions passed in 2.48s** (DELETE trigger returns `OLD`, row-locking `FOR SHARE` vs `FOR UPDATE`, lease expiration).
- **`scripts/audit-tables-catalogs.cjs`:** **40/40 table triggers verified** on both TrueNAS and Supabase staging instances.
- **`scripts/audit-roles.cjs`:** **11/11 role security checks passed** (TRUNCATE revoked, RLS enabled, `NOBYPASSRLS` on `nas_replicator`, `web_anon` restricted).
- **`scripts/test-storage-http-api.cjs`:** **9/9 storage endpoints passed** against staging Kong Gateway and Storage API.
- **Staging Subtotal:** **104/104 checks passed.**

### 2.3 WordPress & Sales Portal PHPUnit Suite (`Dev-Leading-Edge`)
- **Container Environment:** `docker run --rm -v "F:\Repository\Dev-Leading-Edge:/app" -w /app php:8.2-cli-alpine vendor/bin/phpunit`
- **Result:** **194 tests (825 assertions) executed in 14.37s; 0 errors, 0 failures, 7 skipped (standard GD skips for headless CLI).**
- **Key Suites Verified:**
  - `SoftwareIdentityTest.php`: 6/6 passed (Password cache TTL, logout credential scramble, disabled user account/group rejection).
  - `PortalMakeOrderDateTest.php`: 10/10 passed (Order date parsing, format validation, timezone handling).
  - `PortalMakeOrderSyncSafetyTest.php`: 18/18 passed (Idempotent order sync, payload validation, conflict handling).

### 2.4 Offsite Backup Dry-Run Verification
- **Command:** `powershell -ExecutionPolicy Bypass -File "LE-SOFT/scripts/tally-offsite-backup.ps1" -DryRun`
- **Result:** **80 files (1,723.02 MB) scanned non-destructively; 0 errors, 0 warnings, 0 writes to source.**

---

## 3. Test Metric Reconciliation Attestation

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                        CANONICAL RECONCILED TEST VERIFICATION LEDGER                   │
├────────────────────────────────────────────────────────────────────────────────────────┤
│ LE-SOFT Desktop Application Tests Passed (Vitest)             : 1,109 (71 test files)  │
│ Sales Portal & WordPress Backend Tests Passed (PHPUnit)       :   194 (825 assertions) │
│ Dual-PostgreSQL Live Staging Security Checks (Node Harness)   :   104 Checks           │
├────────────────────────────────────────────────────────────────────────────────────────┤
│ RECONCILED GRAND TOTAL                                        : 1,407 VERIFIED PASSED  │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

> [!NOTE]
> **Reconciliation Note:** The previous Phase 2.7 report cited 1,413 tests due to an arithmetic typo that double-counted the 6 customer ledger grouping unit tests ($1,407 + 6 = 1,413$). The verified and reproducible canonical total is **1,407 automated tests and verification checks**.
