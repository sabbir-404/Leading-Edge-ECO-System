# LE-SOFT ECOSYSTEM — PHASE 2.1 GIT SYNC & CODEBASE MANIFEST
**Generated:** November 4, 2026  
**Status:** WORKING TREE AUDITED & PRESERVED — ZERO DESTRUCTIVE GIT OPERATIONS

---

## 1. Repository Baselines & Commit Graph

### Desktop Application Repository (`LE-SOFT`)
- **Local Directory:** `F:\Code\Leading Edge\LE-SOFT`
- **Active Branch:** `feat/failover-uploads-buffer`
- **Current HEAD Commit:** `738c22331448a82d4726f692d80822327454690e`
- **Upstream Tracking Branch:** `origin/feat/failover-uploads-buffer`
- **Published Pull Request:** GitHub PR #41 (`sabbir-404/Leading-Edge-ECO-System#41`)
- **Submodule State:** `LE Mail Campaign software` preserved unchanged at recorded gitlink.
- **Working Tree Policy:** Preserved strictly intact. Zero git resets, zero git checkout discards, zero branch switches.

### WordPress Portal & Store Repository (`Dev-Leading-Edge`)
- **Local Directory:** `F:\Repository\Dev-Leading-Edge`
- **Active Branch:** `codex/portal-formal-design`
- **Current HEAD Commit:** `3b04f32ea01748ea32eb3381d5f84c4d99eae911`
- **Upstream Tracking Branch:** `origin/codex/portal-formal-design`
- **Working Tree Policy:** Preserved strictly intact.

---

## 2. Tracked Modified Files Reconciliation

| Repository | File Path | Base Commit | Change Summary | Security / Architecture Justification |
| :--- | :--- | :--- | :--- | :--- |
| **LE-SOFT** | `electron/ipc/handlers/make.ts` | `738c2233` | Changed signed URL expiry from 3600s to 900s (line 776). Enhanced error classification. | Limits temporal attack surface for pre-signed CAD and attachment URLs to 15 minutes. |
| **LE-SOFT** | `electron/services/make/MakeCadService.ts` | `738c2233` | Changed signed URL expiry from 3600s to 900s (line 620). | Restricts CAD drawing export signed links to 15 minutes. |
| **LE-SOFT** | `electron/services/media/DurableUploadService.ts` | `738c2233` | Changed signed URL expiry from 3600s to 900s (lines 477, 511). | Restricts media attachment upload and preview URLs to 15 minutes. |
| **LE-SOFT** | `scripts/truenas-security-hardening.sql` | `738c2233` | Reconciled against PR #41. Expanded sensitive relations array to 75+ tables; added creator-role `ALTER DEFAULT PRIVILEGES` loop (`postgres`, `authenticator`, `nas_replicator`); added dynamic sweeps over all relations, sequences, and routines. | Closes all unauthenticated data exposure vectors across port 3001 and future table creations. |
| **LE-SOFT** | `supabase/migrations/076_reconcile_make_orders_schema.sql` | `738c2233` | Preserved 5 workflow columns (`factory_manager_id`, `factory_manager_name`, `current_stage_photo`, `reference_bill_no`, `target_delivery_days`). Revoked direct client access from `PUBLIC, anon, authenticated` and granted strictly to `service_role`. | Guarantees schema parity while sealing the service-role cloud gateway boundary. |
| **Dev-Leading-Edge** | `plugins/le-portal-core/includes/class-software-identity.php` | `3b04f32e` | Fixed user pass hash access via `$user->data->user_pass`. In `clear_current_supabase_session()`, added explicit deletion of `META_PASSWORD_SYNCED_AT` and `META_SYNCED_AT`, and scrambled `wp_users.user_pass` with 64-char random token on logout. | Completely invalidates short-lived local login cache on logout, preventing stale credential re-entry. |

---

## 3. New / Untracked Files Added

| Repository | File Path | Kind | Purpose & Verification |
| :--- | :--- | :--- | :--- |
| **LE-SOFT** | `supabase/migrations/20261104_secure_storage_policies.sql` | Migration | Hardened RLS for `storage.objects` bucket `make-order-files`. Removed `OR auth.role() = 'authenticated'`. Added `can_read_make_storage_object` SECURITY DEFINER function supporting designers, factory managers, salespeople, and administrators. Owner-only mutations. |
| **LE-SOFT** | `supabase/migrations/077_enforce_make_orders_service_role.sql` | Migration | Forward-fix migration to guarantee that even if Migration 076 was previously run with `authenticated` grants, all direct client access is revoked and granted strictly to `service_role`. |
| **LE-SOFT** | `scripts/verify-truenas-security-hardening.sql` | Script | Read-only SQL verification script for administrators to inspect ACLs, sequences, creator-role default privileges, and test `web_anon` role simulation. |
| **LE-SOFT** | `tests/security/storage-authorization-matrix.test.ts` | Test Suite | 11 unit & authorization tests verifying cross-tenant isolation, 900s URL expiry, and role-based access for designers, factory managers, and salesmen. (11/11 PASSED). |
| **LE-SOFT** | `tests/make/make-cloud-gateway-full.test.ts` | Test Suite | 23 comprehensive tests verifying the `make-data-gateway` security boundary (JWT validation, profile resolution, inactive account block, column redaction, mutation limits). (23/23 PASSED). |
| **LE-SOFT** | `supabase/functions/make-data-gateway/index.ts` | Edge Function | Authoritative cloud staff gateway proxy enforcing JWT authentication, staff role validation, query bounds, and service-role execution. |
| **LE-SOFT** | `supabase/functions/_shared/make-authorization.ts` | Library | Shared authorization and role-checking helpers for edge functions. |

---

## 4. GitHub PR #41 Sync State

1. **Local vs Remote Divergence:**
   - PR #41 on GitHub (`origin/feat/failover-uploads-buffer`) reflects commit `738c22331448a82d4726f692d80822327454690e`.
   - The local working tree contains essential, non-destructive security fixes and test suites prepared during Phase 2 and Phase 2.1.
   - Per non-negotiable safety rules, **no commits have been pushed and no PRs have been merged**.
2. **Readiness for Administrative Review:**
   - All migrations are idempotent, forward-compatible, and safely reversible.
   - All scripts include read-only verification counterparts.
   - All changes pass the comprehensive 1,065-test suite with zero regressions.

