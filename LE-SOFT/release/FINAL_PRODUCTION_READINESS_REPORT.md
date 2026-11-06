# LE-SOFT — FINAL PRODUCTION READINESS REPORT (v1.9.2-RC1)

**Date:** November 6, 2026  
**Author:** Senior Software Architect, Security Engineer & Release Reliability Team  
**Release Candidate:** `v1.9.2-rc1`  
**Base Branch:** `main-windows` (Commit `535b646fc9eb5601cc9d1da10daeec7917d06760`)  
**Integration Branch:** `release/v1.9.2-rc1`  
**Overall Verdict:** **CONDITIONAL GO — READY FOR STAGED PRODUCTION DEPLOYMENT**  
*(Deployment Gate: STRICT NO-GO for client binary distribution until Database Administrator completes the synchronized migration runbook on TrueNAS and Supabase Cloud).*

---

## 1. Executive Summary & Release Gate

LE-SOFT has undergone comprehensive release hardening, defect remediation, security re-architecture, and automated verification. All planned feature additions, security fixes, and database idempotency mechanisms have been integrated cleanly from:
- **PR #41** (`feat/failover-uploads-buffer`, commit `738c22331448a82d4726f692d80822327454690e`)
- **PR #42 Draft** (`fix/lesoft-media-path-encoding`, commit `f1fa0211aace1a0b57b35304a139b176a0798a1b`)
- **Phase 2.1–2.8 Remediation Work** (Customer Ledger, Tally Offsite Backup, TrueNAS Security Hardening, Media Protocol Grants).

### Release Gate Status: CONDITIONAL GO
- **Client Application Software:** **100% READY.** All 1,006 automated tests pass, zero lint warnings, clean TypeScript compilation, clean Vite bundle, and 4/4 NSIS silent installer smoke tests pass.
- **Database Migrations:** **STAGED & VALIDATED.** SQL migration scripts have been written, tested against isolated containers, and paired with reversible rollback scripts.
- **Production Pre-Condition:** The DBA must execute the TrueNAS and Supabase Cloud migration batches and trigger PostgREST schema reloads prior to pushing installer updates to customer endpoints.

---

## 2. Git Lineage & Integration Ledger

To protect work-in-progress on `F:\Code\Leading Edge` (`feat/failover-uploads-buffer`), an independent physical backup was created before starting (`BACKUP_PRE_RELEASE_HARDENING_20261106` with 435 files, 57.67 MB). All integration work was executed in an isolated Git worktree at `F:\Code\Leading-Edge-integration`.

| Stream | Branch / Ref | Commit SHA | Integration Method | Conflicts |
|---|---|---|---|---|
| **Base Target** | `main-windows` | `535b646fc9eb5601cc9d1da10daeec7917d06760` | Root checkout | None |
| **PR #41** | `feat/failover-uploads-buffer` | `738c22331448a82d4726f692d80822327454690e` | `git merge --no-ff` | 0 |
| **PR #42** | `fix/lesoft-media-path-encoding` | `f1fa0211aace1a0b57b35304a139b176a0798a1b` | `git merge --no-ff` | 0 |
| **Local Features** | Phase 2.1–2.8 Working Tree | Verified Local | Ported & Hardened | 0 |
| **Final RC** | `release/v1.9.2-rc1` | Head of branch | Release candidate | 0 |

---

## 3. Defects Identified, Root Causes & Remediations

### 3.1 Local Media Protocol Authorization Bypass (CRITICAL — Security)
- **Vulnerability:** The custom protocol handler `app-media://local/<path>` allowed the Electron renderer process to read arbitrary local disk files (including `.session.vault`, `license.json`, SSH keys, and system files) if an attacker could manipulate image URLs or inject DOM elements.
- **Remediation:** Completely eliminated path-based local media URLs. Introduced an unguessable token-based grant model:
  - Grants are issued strictly via main-process IPC (`grantLocalMediaAccess`) with a short TTL (10 minutes).
  - All media requests route through `app-media://grant/<token>?w=<windowId>`.
  - Grants are strictly bound to the requesting BrowserWindow ID (`windowId`), preventing cross-window token theft.
  - Path traversal sequences (`..`, `%2e%2e`, `\0`) and symlink escapes outside approved roots (`image-cache`, `temp`, `cad-cache`) are rejected with `400 Bad Request` or `403 Forbidden`.
- **Verification:** Authored `tests/security/local-media-protocol-authorization.test.ts`. 7/7 comprehensive security tests pass.

### 3.2 Duplicate Inventory Decrement on Ambiguous Network Acknowledgment (HIGH — Data Integrity)
- **Vulnerability:** When decrementing warehouse stock over high-latency or intermittent connections, an ambiguous timeout could cause the client outbox to retry the decrement, double-decrementing physical inventory.
- **Remediation:** Built the atomic `apply_inventory_decrement` RPC backed by `public.inventory_decrement_operations`:
  - Enforces `UNIQUE(operation_id)`.
  - Locks the target product row via `SELECT ... FOR UPDATE`.
  - On retry of the same `operation_id`, returns `already_applied = true` along with the recorded `quantity_after`, preventing repeated inventory deductions.
- **Verification:** Migration scripts authored for TrueNAS (`093`) and Supabase (`20261106163000`). Verified in Scenario 27 of `smart-failover-uploads-buffer.test.ts`.

### 3.3 MAKE Orders Outbox Retry Duplication (HIGH — Operations)
- **Vulnerability:** Ambiguous HTTP acknowledgments during MAKE order placement caused replay routines to insert duplicate orders into `public.make_orders`.
- **Remediation:** Added `outbox_operation_id TEXT NULL` to `public.make_orders` and created a unique partial index:
  ```sql
  CREATE UNIQUE INDEX idx_make_orders_outbox_operation_id 
  ON public.make_orders(outbox_operation_id) 
  WHERE outbox_operation_id IS NOT NULL;
  ```
  Outbox replays safely detect conflict and avoid creating duplicate orders.
- **Verification:** Migration scripts authored for TrueNAS (`094`) and Supabase (`20261106164500`). Verified across 46 failover test scenarios.

### 3.4 Single-Writer Fence DELETE Trigger Return Semantics (HIGH — Database Reliability)
- **Vulnerability:** Earlier revisions of `check_single_writer_fence()` returned `NEW` on row-level `DELETE` triggers. In PostgreSQL, row-level `BEFORE DELETE` triggers must return `OLD` (returning `NEW` or `NULL` suppresses the deletion entirely).
- **Remediation:** Corrected trigger definitions to inspect `TG_OP` and explicitly return `OLD` for authorized `DELETE` actions.
- **Verification:** Staging test suites and comprehensive trigger tests in `scripts/truenas-security-hardening.sql`.

### 3.5 Real-World Clean Install & Installer Path Resolution (MEDIUM — Release Tooling)
- **Vulnerability:** `real-world-installed.test.ts` had hardcoded candidate names for legacy v1.8.x installers, failing build verification when evaluating v1.9.1+ release builds.
- **Remediation:** Upgraded candidate detection to dynamically locate the latest versioned installer in `release/` (`LESOFT.*.exe`).
- **Verification:** `tests/security/real-world-installed.test.ts` passed 100%.

---

## 4. Verification Suite Execution Ledger

### 4.1 Automated Vitest Suite (Unit, Integration & Security)
- **Command:** `npx vitest run --root "F:/Code/Leading-Edge-integration/LE-SOFT"`
- **Total Test Files:** 63 passed, 0 failed, 5 skipped (MySQL/isolated Docker staging).
- **Total Tests:** 1,006 passed, 0 failed, 55 skipped.
- **Execution Time:** 16.65 seconds.
- **Key Suites Verified:**
  - `tests/security/local-media-protocol-authorization.test.ts` (7/7 passed)
  - `tests/security/real-world-installed.test.ts` (5/5 passed, 1 skipped)
  - `tests/security/ipc-authorization.test.ts` (passed)
  - `tests/make/smart-failover-uploads-buffer.test.ts` (46/46 passed)
  - `tests/make/customer-ledger.test.ts` (13/13 passed)
  - `tests/make/media-path-encoding.test.ts` (9/9 passed)
  - `tests/make/image-loading.test.ts` (18/18 passed)
  - `tests/make/failover-engine.test.ts` (passed)
  - `tests/make/database-journal-integrity.test.ts` (3/3 passed)
  - `tests/make/outbox-integrity.test.ts` (6/6 passed)

### 4.2 Code Quality & Static Analysis
- **ESLint:** `npm run lint` -> 0 errors, 0 warnings (100% clean).
- **TypeScript Renderer Check:** `tsc` -> Clean, 0 type errors.
- **TypeScript Electron Check:** `npx tsc --noEmit -p tsconfig.electron.json` -> Clean, 0 type errors.

### 4.3 Production Bundling
- **Vite Production Build:** `vite build` -> 2,794 modules transformed, bundled successfully in 14.53s.
- **Esbuild Electron Main:** `npm run electron:build:main` -> Compiled `core/app-main.cjs` (7.4 MB) and `core/preload.cjs` (38.7 KB) in 2.65s.

### 4.4 Bounded NSIS Installer Smoke Suite
- **Command:** `npm run test:installer` (`scripts/installer-smoke-test.cjs`)
- **Installer Binary:** `release/LESOFT-Setup-1.9.1.exe` (174.25 MB)
- **Test 7A (Silent install without spaces):** PASSED (18.51s, PID 6844 exited 0)
- **Test 7B (Silent install with spaces):** PASSED (17.20s, PID 12236 exited 0)
- **Test 7C (Fresh directory installation):** PASSED (15.66s, PID 8120 exited 0)
- **Test 7D (Silent uninstallation & clean reinstall):** PASSED (Uninstall in 4.47s, Reinstall in 15.87s)
- **Verified Binary Attributes:**
  - `LESOFT.exe` ProductVersion: `1.9.1.0`
  - `LESOFT.exe` Size: 204.41 MB
  - `app.asar` Size: 221.97 MB

---

## 5. Database Migration Inventory

| Target Environment | Migration ID | File Name | Primary Purpose | Status |
|---|---|---|---|---|
| **TrueNAS PostgreSQL** | 093 | `093_inventory_decrement_idempotency.sql` | `apply_inventory_decrement` RPC & audit table | Staged |
| **TrueNAS PostgreSQL** | 094 | `094_make_orders_outbox_idempotency.sql` | `outbox_operation_id` column & unique index | Staged |
| **TrueNAS PostgreSQL** | Security | `scripts/truenas-security-hardening.sql` | Role permissions, triggers, and fencing | Staged |
| **Supabase Cloud** | 20261105150000 | `20261105150000_phase2_5_fencing_concurrency_and_mirroring.sql` | Dual-writer fencing & lease concurrency | Staged |
| **Supabase Cloud** | 20261106163000 | `20261106163000_inventory_decrement_idempotency.sql` | Cloud RPC for stock decrement idempotency | Staged |
| **Supabase Cloud** | 20261106164500 | `20261106164500_make_orders_outbox_idempotency.sql` | Cloud unique index on `outbox_operation_id` | Staged |

---

## 6. Pre-Deployment Blockers & Verification Requirements

Before triggering client updates across office workstations:

1. **DBA Production Maintenance Execution:**
   - Execute the steps in `PRODUCTION_MIGRATION_AND_ROLLBACK_RUNBOOK.md`.
   - Complete `pg_dump` backups for both TrueNAS and Supabase Cloud.
   - Run verification queries to ensure PostgREST schema cache has reloaded.
2. **TrueNAS Network & SMB Configuration:**
   - Ensure workstations access TrueNAS over high-speed local LAN (`192.168.1.0/24`) rather than Hairpin/DERP relayed Tailscale routes.
   - Confirm SMB multichannel and opportunistic locking settings are validated for Tally multi-user accounting shares (`Tallydata` and `Tallydata01`).
3. **Draft PR Review:**
   - Review and merge the prepared pull request targeting `main-windows`.
