# LE-SOFT ECOSYSTEM — PHASE 2.2 STAGING TEST REPORT

**Date:** November 4, 2026  
**Execution Environment:** Disposable Docker PostgreSQL 17.6 / PostgREST 14.12 / Storage API / PHP 8.3 CLI  
**Release Gate Verdict:** **STRICT NO-GO FOR PRODUCTION RELEASE**  

---

## 1. Test Execution Summary

| Test Category | Suite / Script | Target Engine | Total Tests | Passed | Failed | Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Storage RLS & Privileges** | `scripts/test-real-storage-rls.sql` | Docker PostgreSQL 17.6 | 7 | 7 | 0 | **PASSED** |
| **Storage Auth Matrix** | `storage-authorization-matrix.test.ts` | Vitest / Node.js | 11 | 11 | 0 | **PASSED** |
| **TrueNAS Hardening Proof** | `scripts/test-real-truenas-hardening.sql` | Docker PostgreSQL 17.6 | 6 | 6 | 0 | **PASSED** |
| **TrueNAS Read-Only Audit** | `scripts/verify-truenas-security-hardening.sql` | Docker PostgreSQL 17.6 | 11 checks | 11 | 0 | **PASSED** |
| **Supabase Cloud Read-Only Audit**| `scripts/verify-supabase-make-privileges.sql` | Docker PostgreSQL 17.6 | 6 checks | 6 | 0 | **PASSED** |
| **Replication & Natural Keys**| `nas-pull-replication-worker.test.ts` | Vitest / Node.js | 55 | 55 | 0 | **PASSED** |
| **Phase 3 Data Integrity** | `phase3-data-integrity.test.ts` | Vitest / Node.js | 8 | 8 | 0 | **PASSED** |
| **WordPress PHP Syntax** | `php -l` via `php:8.3-cli` | Docker PHP 8.3 | 3 files | 3 | 0 | **PASSED** |
| **Total Test Assertions** | **All Staging Suites** | **Staging Stack** | **107** | **107** | **0** | **100% PASS** |

---

## 2. Detailed Test Outcomes

### 2.1 Live Storage RLS Verification (`scripts/test-real-storage-rls.sql`)
Executed in container `supabase_db_le-soft-development`:
- **Test 1 (Anonymous Access):** Anon returned 0 storage objects; direct INSERT rejected with `42501` insufficient privilege. (**PASSED**)
- **Test 2 (Salesperson Alpha Isolation):** Salesperson sees own order invoice, catalog images, and own order drawing (even with NULL `owner_id`); cannot see Salesperson Beta's invoice or drawing; upload with own `owner_id` succeeds; upload with spoofed `owner_id` is rejected; UPDATE/DELETE on another user's object affects 0 rows; DELETE on own object succeeds. (**PASSED**)
- **Test 3 (Factory Manager Isolation):** Factory manager sees approved order drawings; unapproved order drawings and commercial invoices remain completely hidden. (**PASSED**)
- **Test 4 (Furniture Designer Isolation):** Designer sees all order drawings across both approved and unapproved orders; commercial customer invoices remain hidden. (**PASSED**)
- **Test 5 (Superadmin Global Access):** Superadmin sees all 5 test storage objects regardless of partition. (**PASSED**)
- **Test 6 (Unrelated Staff Member / Accountant):** Accountant sees catalog images; order drawings and customer invoices are denied. (**PASSED**)
- **Test 7 (RPC & PostgREST Spoofing Prevention):** Function `can_read_make_storage_object` confirmed absent from schema `public` and isolated in `app_private`; anonymous direct execution denied by ACL. (**PASSED**)

### 2.2 Storage Authorization Matrix Unit Suite (`tests/security/storage-authorization-matrix.test.ts`)
- Executed via Vitest 5.1.0: 11 tests covering all role permutations and object type path patterns (`orders/`, `costing/`, `catalog/`).
- **Result:** 11 passed in 4ms.

### 2.3 Live TrueNAS Hardening Proof (`scripts/test-real-truenas-hardening.sql`)
Executed in container `supabase_db_le-soft-development`:
- **Scenario 1:** `web_anon` denied on `public.users`, `public.make_orders`, and `public.billing_customers`. (**PASSED**)
- **Scenario 2:** Salesperson Alpha can see own assigned order 88801; Salesperson Beta's order 88802 is strictly filtered by RLS. (**PASSED**)
- **Scenario 3:** Furniture Designer attempted to set `admin_approval_status = 'approved'`; trigger `trg_enforce_make_order_role_boundaries` intercepted and threw `42501 Access denied: Only administrators can decide production release requests`. (**PASSED**)
- **Scenario 4:** Factory Manager attempted to set `sale_price = 999999`; trigger intercepted and threw `42501 Access denied: Factory managers cannot modify commercial order pricing`. (**PASSED**)
- **Scenario 5:** Staff JWT attempted to write into `nas_replication_checkpoints`; denied by RLS policy. (**PASSED**)
- **Scenario 6:** Replication identity (`nas_replicator`) successfully committed replication checkpoints and mirrored orders across all salespersons with RLS bypass. (**PASSED**)

### 2.4 TrueNAS Read-Only Privilege Audit (`scripts/verify-truenas-security-hardening.sql`)
Verified:
- 0 unauthenticated privileges on schema `public` tables/views.
- 0 unauthenticated privileges on schema `public` sequences.
- Exactly 7 columns granted on `public.users` to `nas_authenticated` (no password hash).
- Default privileges configured for cataloged creator roles.
- `nas_replicator` granted DML on 12 replication tables.
- RLS enabled on `make_orders`, `make_costing_requests`, `nas_replication_checkpoints`.
- Trigger `trg_enforce_make_order_role_boundaries` verified active.

### 2.5 Supabase Read-Only Privilege Audit (`scripts/verify-supabase-make-privileges.sql`)
Verified:
- 0 privileges for `PUBLIC`, `anon`, and `authenticated` on `make_*` tables.
- RLS enabled on all 20 `make_*` tables.
- All RLS policies restricted to `service_role`.
- `app_private.can_read_make_storage_object` verified `SECURITY DEFINER` and absent from `public`.
- Storage policies on `make-order-files` active and enforced.

### 2.6 Pull Replication Worker & Data Integrity (`nas-pull-replication-worker.test.ts` & `phase3-data-integrity.test.ts`)
- 55 pull-replication tests passed in 267ms, confirming:
  - Strict dependency ordering (parent before child).
  - On-demand parent resolution.
  - Multi-cycle idempotency.
  - SHA-256 binary validation and atomic disk write.
  - Supabase business row preservation (zero deletion).
  - Quota management and cloud pruning safety.
  - Compound watermark updates on order modifications.
  - Natural key reconciliation on product/category code collisions.
- 8 Phase 3 data integrity tests passed in 8ms.

### 2.7 WordPress PHP 8.3 CLI Syntax Validation
Verified inside docker container `php:8.3-cli`:
- `class-software-identity.php`: No syntax errors detected.
- `class-nas-db-client.php`: No syntax errors detected.
- `class-api-controller.php`: No syntax errors detected.

---

## 3. Explicit Inventory of Tests NOT Run on Production

Under the mandatory Phase 2 safety constraints, direct execution against production infrastructure was prohibited. The following actions could **NOT** be executed against production during this phase:

1. **Production TrueNAS SQL Hardening:**
   `scripts/truenas-security-hardening.sql` was **NOT** executed on `100.88.85.6`. It remains an administrative artifact ready for controlled execution.
2. **Production Supabase Storage Migration:**
   `supabase/migrations/20261104_secure_storage_policies.sql` was **NOT** applied to Supabase Cloud project `ildkkgjrolcjijwfokek`.
3. **Production Data Recovery Execution:**
   `scripts/proposed_production_recovery.sql` was **NOT** applied to production. No recovery batches were committed or rolled back.
4. **Live WordPress Plugin Deployment:**
   The modified PHP files in `Dev-Leading-Edge` were **NOT** deployed or activated on `portal.leadingedge.com.bd` or `leadingedge.com.bd`.
5. **Live Desktop Binary Distribution:**
   No installers were generated, tagged, or published to staff.

---

## 4. Release Gate Decision

### **VERDICT: STRICT NO-GO FOR PRODUCTION RELEASE**

**Justification:**
While all 107 automated and live tests pass with 100% success in disposable staging, production authorization requires that an authorized system administrator review the git manifest, apply the verified hardening scripts to TrueNAS and Supabase Cloud during a scheduled maintenance window, and verify system metrics before release.

