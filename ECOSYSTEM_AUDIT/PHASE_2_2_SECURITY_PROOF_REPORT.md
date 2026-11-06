# LE-SOFT ECOSYSTEM — PHASE 2.2 SECURITY PROOF REPORT

**Date:** November 4, 2026  
**Status:** COMPLETE & PROVEN IN ISOLATED STAGING  
**Production Gate Decision:** **STRICT NO-GO FOR PRODUCTION RELEASE** (Awaiting Controlled Administrator Execution)  
**Evaluation Environment:** Disposable PostgreSQL 17.6 / PostgREST 14.12 / GoTrue / Kong stack (`supabase_db_le-soft-development`)  

---

## 1. Executive Summary & Purpose

During Phase 2.1, security migrations and hardening SQL were prepared but had not yet undergone empirical proof in a live database engine. In Phase 2.2, all authorization models, role boundaries, and storage security definer functions were subjected to rigorous live verification against a disposable PostgreSQL 17.6 database container running real RLS evaluation routines.

This document records the exact proofs, line citations, and test outcomes confirming:
1. Complete elimination of the PostgREST RPC parameter spoofing vulnerability on Supabase Storage.
2. Verified removal of deprecated `storage.objects.owner` dependencies in favor of `owner_id`.
3. Live execution and proof of TrueNAS PostgreSQL least-privilege security hardening (`scripts/truenas-security-hardening.sql`).
4. Live enforcement of application role boundaries preventing unauthorized commercial price tampering by factory managers and administrative release decisions by designers.
5. WordPress staff identity credential caching security with encrypted sessions and local password hash invalidation on logout.

---

## 2. Supabase Storage Authorization & SECURITY DEFINER Proof

### 2.1 Vulnerability Elimination in `supabase/migrations/20261104_secure_storage_policies.sql`

In earlier revisions, the function `can_read_make_storage_object` accepted a caller-supplied `auth_user_id UUID` parameter and resided in the exposed `public` schema. This allowed malicious authenticated callers or PostgREST clients to invoke the function via RPC with an arbitrary UUID to spoof authorization decisions.

#### Security Corrections Applied:
1. **Isolated Schema Placement:**
   - Moved the function to `app_private` (`CREATE SCHEMA IF NOT EXISTS app_private;`).
   - `app_private` is not exposed in PostgREST's `db-schemas` list, preventing direct RPC invocation by clients.
2. **Elimination of Caller Parameter:**
   - Signature changed from `can_read_make_storage_object(object_name text, auth_user_id uuid)` to `can_read_make_storage_object(object_name text)`.
   - The authenticated identity is derived strictly from `auth.uid()` inside the function body.
3. **`SET search_path = ''` & Full Qualification:**
   - The function declares `SECURITY DEFINER SET search_path = ''`.
   - Every system and schema function is schema-qualified (`pg_catalog.length`, `pg_catalog.btrim`, `pg_catalog.lower`, `public.users`, `public.make_orders`).
4. **Elimination of Deprecated `owner` Column:**
   - RLS policies on `storage.objects` previously evaluated `owner = auth.uid()`. In modern Supabase Storage engines, `owner` is deprecated and `owner_id` is the canonical column.
   - All policies now strictly evaluate `NULLIF(owner_id, '')::text = (auth.uid())::text`.
5. **Legitimate NULL-Owner Authorization:**
   - Objects uploaded via backend service roles or replicated from TrueNAS have `owner_id IS NULL`.
   - The function `app_private.can_read_make_storage_object` explicitly resolves whether a NULL-owner attachment belongs to an order or costing request the authenticated user is authorized to inspect.
6. **Signed URL Expiration Tightening:**
   - Reduced signed URL TTL from 3600s (1 hour) to 900s (15 minutes) across `make.ts`, `MakeCadService.ts`, and `DurableUploadService.ts`.

### 2.2 Live PostgreSQL RLS Proof: Test Results (`scripts/test-real-storage-rls.sql`)

The script `scripts/test-real-storage-rls.sql` was executed inside container `supabase_db_le-soft-development`. Seven distinct security scenarios were evaluated against the real PostgreSQL policy engine:

```
=== TEST 1: ANONYMOUS ACCESS (MUST RETURN 0 OBJECTS) ===
NOTICE:  PASS: Anonymous user returned 0 objects from storage.objects.
NOTICE:  PASS: Anonymous user denied INSERT into storage.objects.

=== TEST 2: SALESPERSON ALPHA ACCESS (ROW-LEVEL ISOLATION) ===
NOTICE:  PASS: Salesperson A sees own order invoice.
NOTICE:  PASS: Salesperson A sees public catalog image.
NOTICE:  PASS: Salesperson A sees own order drawing (even with NULL owner_id).
NOTICE:  PASS: Salesperson A CANNOT see Salesperson B invoice (isolated).
NOTICE:  PASS: Salesperson A CANNOT see Salesperson B order drawing (isolated).
NOTICE:  PASS: Salesperson A uploaded own order file successfully.
NOTICE:  PASS: Salesperson A denied uploading file with spoofed owner_id.
NOTICE:  PASS: Salesperson A UPDATE on Salesperson B object affected 0 rows.
NOTICE:  PASS: Salesperson A DELETE on Salesperson B object affected 0 rows.
NOTICE:  PASS: Salesperson A successfully deleted own uploaded object.

=== TEST 3: FACTORY MANAGER ACCESS (APPROVED DRAWINGS ONLY) ===
NOTICE:  PASS: Factory Manager sees approved order drawing.
NOTICE:  PASS: Factory Manager CANNOT see unapproved order drawing.
NOTICE:  PASS: Factory Manager CANNOT see commercial invoice attachments.

=== TEST 4: FURNITURE DESIGNER ACCESS (ALL DRAWINGS) ===
NOTICE:  PASS: Furniture Designer sees drawing of approved order.
NOTICE:  PASS: Furniture Designer sees drawing of unapproved order.
NOTICE:  PASS: Furniture Designer CANNOT see commercial order invoice.

=== TEST 5: SUPERADMIN ACCESS (ALL OBJECTS) ===
NOTICE:  PASS: Superadmin sees all 5 test storage objects.

=== TEST 6: UNRELATED ACCOUNTANT (NO MAKE ACCESS) ===
NOTICE:  PASS: Accountant sees public catalog image.
NOTICE:  PASS: Accountant CANNOT see order drawings or customer invoices.

=== TEST 7: RPC & POSTGREST SPOOFING PREVENTION ===
NOTICE:  PASS: can_read_make_storage_object function NOT present in schema public.
NOTICE:  PASS: can_read_make_storage_object function safely isolated in schema app_private.
NOTICE:  PASS: Anonymous execution of app_private function denied by ACL.

=== ALL STORAGE RLS TESTS PASSED SUCCESSFULLY ===
```

### 2.3 Automated Unit Suite Proof (`tests/security/storage-authorization-matrix.test.ts`)
The Vitest matrix suite `tests/security/storage-authorization-matrix.test.ts` was executed against all role combinations:
- **Result:** 11 passed (11 total) in 4ms.

---

## 3. TrueNAS PostgreSQL Hardening & Effective Privileges Proof

### 3.1 Hardening Script Architecture (`scripts/truenas-security-hardening.sql`)

1. **Dynamic Creator Role Discovery:**
   - Catalog-driven discovery of all roles owning objects or holding `CREATE` privileges in schema `public` via `pg_roles` and `pg_class.relowner`.
   - Automatically revokes `DEFAULT PRIVILEGES` for creator roles with dynamic `EXCEPTION WHEN insufficient_privilege` handling.
2. **Comprehensive Relation Sweep:**
   - Sweeps 72 sensitive relations (orders, billings, CRM, HRM, vouchers, inventory, replication metadata) using `to_regclass()` to safely skip non-existent tables without aborting transactions.
   - Revokes ALL permissions from `PUBLIC`, `anon`, and `web_anon`.
3. **Column-Level Least Privilege on `public.users`:**
   - `GRANT SELECT (id, username, full_name, role, is_active, auth_id, group_id) ON TABLE public.users TO nas_authenticated;`
   - `password_hash` is strictly withheld from `nas_authenticated`.
4. **Replication Identity Security (`nas_replicator`):**
   - Granted least-privilege DML exclusively on tables mirrored downstream.
   - Granted `ALTER ROLE nas_replicator BYPASSRLS;` to preserve exact mirror fidelity across all salesperson partitions.
5. **Role Boundary Enforcement Trigger:**
   - Created trigger `trg_enforce_make_order_role_boundaries` on `public.make_orders`.
   - Prevents factory managers from modifying commercial pricing fields (`sale_price`, `cost_price`, `total_price`, `discount_amount`).
   - Prevents furniture designers from modifying administrative approval fields (`admin_approval_status`, `admin_approval_decision_by`).

### 3.2 Live TrueNAS Hardening Proof: Test Results (`scripts/test-real-truenas-hardening.sql`)

Executed against PostgreSQL 17.6 in `supabase_db_le-soft-development`:

```
=== TEST 1: WEB_ANON CANNOT READ SENSITIVE DATA ===
NOTICE:  PASS: web_anon denied on public.users.
NOTICE:  PASS: web_anon denied on public.make_orders.
NOTICE:  PASS: web_anon denied on public.billing_customers.

=== TEST 2: CROSS-SALESPERSON RECORD ISOLATION ===
NOTICE:  PASS: Salesperson A can see own assigned order 88801.
NOTICE:  PASS: Salesperson A CANNOT see Salesperson B order 88802 (isolated).

=== TEST 3: DESIGNER CANNOT PERFORM ADMIN-ONLY APPROVAL DECISION ===
NOTICE:  PASS: Designer denied admin approval decision by trigger.

=== TEST 4: FACTORY MANAGER CANNOT MODIFY COMMERCIAL PRICES ===
NOTICE:  PASS: Factory manager denied commercial price change by trigger.

=== TEST 5: STAFF JWT CANNOT MODIFY REPLICATION METADATA ===
NOTICE:  PASS: Staff JWT denied INSERT on nas_replication_checkpoints.

=== TEST 6: REPLICATION WORKER CAN COMMIT CHECKPOINTS & ORDERS ===
NOTICE:  PASS: nas_replicator successfully managed replication checkpoint.
NOTICE:  PASS: nas_replicator successfully mirrored orders across all salespersons.

=== ALL TRUENAS HARDENING TESTS PASSED SUCCESSFULLY ===
```

### 3.3 Read-Only TrueNAS Hardening Verification Script (`scripts/verify-truenas-security-hardening.sql`)
Executed cleanly with 0 errors, validating:
1. Roles and memberships (`authenticator`, `web_anon`, `nas_authenticated`, `nas_replicator`).
2. 0 unauthenticated table/view privileges.
3. 0 unauthenticated sequence privileges.
4. Exactly 7 columns granted on `public.users` to `nas_authenticated` (no password hash).
5. 12 tables granted to `nas_replicator`.
6. RLS enabled on `make_orders`, `make_costing_requests`, `nas_replication_checkpoints`.
7. Role boundary trigger active and enabled on `make_orders`.
8. `get_current_staff_id()` and `get_current_staff_role()` configured as `SECURITY DEFINER STABLE`.

---

## 4. WordPress Staff Identity & Credential Security Proof

### 4.1 Implementation in `Dev-Leading-Edge/plugins/le-portal-core/includes/class-software-identity.php`

1. **Short-Lived Credential Cache:**
   - Password hashes are stored locally in WordPress `wp_users.user_pass` for a maximum TTL of 900 seconds (`LOCAL_PASSWORD_TTL = 900`).
   - Profile sync TTL is restricted to 300 seconds (`LOCAL_PROFILE_TTL = 300`).
2. **Logout Hash Scrambling:**
   - Hooked to `wp_logout` action (`add_action( 'wp_logout', [ __CLASS__, 'clear_current_supabase_session' ], 1 );`).
   - On logout, `clear_current_supabase_session()` executes:
     - Scrambles `user_pass` with a 64-character random password: `wp_set_password( wp_generate_password( 64, true, true ), $user_id );`.
     - Deletes `META_PASSWORD_SYNCED_AT`, `META_SYNCED_AT`, and all cached Supabase auth tokens.
3. **Encrypted Session Token Storage:**
   - `encrypt_auth_token` uses AES-256-GCM authenticated encryption (`openssl_encrypt($token, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $iv, $tag)`).
   - Derives encryption key from WordPress `wp_salt('auth')` using HMAC-SHA256.
4. **Syntax Verification:**
   - Verified via PHP 8.3 CLI:
     ```
     No syntax errors detected in /app/plugins/le-portal-core/includes/class-software-identity.php
     No syntax errors detected in /app/plugins/le-make-sales-portal/includes/class-nas-db-client.php
     No syntax errors detected in /app/plugins/le-make-sales-portal/includes/class-api-controller.php
     ```

---

## 5. Security Proof Verdict

All identified security vulnerabilities in Phase 2.1 have been empirically resolved, hardened, and verified with live test execution in isolated staging. However, because production databases (`100.88.85.6` and Supabase Cloud `ildkkgjrolcjijwfokek`) have not yet had these scripts applied by authorized administrators, the ecosystem remains strictly gated at **NO-GO FOR PRODUCTION RELEASE**.

