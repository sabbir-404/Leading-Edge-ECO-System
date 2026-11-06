# LE-SOFT ECOSYSTEM — PHASE 2.2 GIT SYNCHRONIZATION MANIFEST

**Date:** November 4, 2026  
**Status:** COMPLETE & CONSOLIDATED  
**Release Gate Verdict:** **STRICT NO-GO FOR PRODUCTION RELEASE**  

---

## 1. Repository Inventory & Revisions

| Component | Working Directory Path | Active Branch | Remote Tracking Branch | Current HEAD SHA | Working Tree Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **LE-SOFT Desktop Application** | `F:\Code\Leading Edge\LE-SOFT` | `feat/failover-uploads-buffer` | `origin/feat/failover-uploads-buffer` | `738c22331448a82d4726f692d80822327454690e` | **DIRTY (Preserved)** |
| **WordPress Sales Portal / Store** | `F:\Repository\Dev-Leading-Edge` | `codex/portal-formal-design` | `origin/codex/portal-formal-design` | `3b04f32ea01748ea32eb3381d5f84c4d99eae911` | **DIRTY (Preserved)** |
| **Ecosystem Audit Workspace** | `F:\Code\Leading Edge\ECOSYSTEM_AUDIT` | Untracked under parent repository | N/A | N/A | **ACTIVE** |

---

## 2. Desktop Application Working Tree Detail (`LE-SOFT`)

### 2.1 Critical Modified Files (Tracked)
- `electron/services/DatabaseFailoverEngine.ts`: Dual-database circuit breaker, PostgREST error classification, authorization error routing, 3000ms bounded write timeouts.
- `electron/services/make/MakeOrderService.ts`: Order lifecycle, normalized attachment reference decoding, unique order number collision protection.
- `electron/services/make/MakeProductionService.ts`: 8-stage manufacturing state machine, photo requirement enforcement, durable outbox parent-child ordering.
- `electron/services/make/MakeCadService.ts`: Signed URL TTL tightening to 900s.
- `electron/services/media/DurableUploadService.ts`: Media upload quota management, reservation tracking, signed URL TTL reduction.
- `electron/services/outbox/DurableOutboxService.ts`: SQLite WAL transactional queue, dependency resolution, conservative database byte estimations.
- `electron/supabase.ts`: Fluent PostgREST failover proxy, safe JWT issuer inspection without secret leakage.
- `scripts/truenas-security-hardening.sql`: Catalog-driven default privilege revokes, safe relation loop, least-privilege column grants on `users`, role boundary trigger on `make_orders`.
- `supabase/migrations/076_reconcile_make_orders_schema.sql`: Idempotent schema reconciliation for missing order tracking columns.

### 2.2 Critical New Files (Untracked)
- `electron/services/FailoverQueryProxy.ts`: Query-builder interceptor delegating MAKE operations to `DatabaseFailoverEngine.executeWrite()`.
- `electron/services/make/MakeCloudGatewayClient.ts`: Minimal PostgREST adapter for server-authorized cloud fallback via Edge Functions.
- `scripts/test-real-storage-rls.sql`: Live PostgreSQL test fixture proving all 7 storage RLS isolation scenarios.
- `scripts/test-real-truenas-hardening.sql`: Live PostgreSQL test fixture proving all 6 TrueNAS hardening scenarios.
- `scripts/verify-truenas-security-hardening.sql`: 11-point read-only audit script for TrueNAS database administrators.
- `scripts/verify-supabase-make-privileges.sql`: 6-point read-only audit script for Supabase database administrators.
- `supabase/migrations/077_enforce_make_orders_service_role.sql`: Migration revoking broad access on `make_orders` and granting `service_role`.
- `supabase/migrations/20261031140000_make_service_backend_only.sql`: Migration locking down all `make_%` tables to `service_role`.
- `supabase/migrations/20261104_secure_storage_policies.sql`: Private schema `app_private` storage SECURITY DEFINER function and RLS policies.
- `supabase/migrations/20261104_secure_users_table.sql`: Security migration protecting `public.users`.
- `tests/security/storage-authorization-matrix.test.ts`: Vitest unit suite validating storage role permission matrix.

---

## 3. WordPress Portal Working Tree Detail (`Dev-Leading-Edge`)

### 3.1 Critical Modified Files (Tracked)
- `plugins/le-portal-core/includes/class-software-identity.php`:
  - 900s local password hash caching TTL (`LOCAL_PASSWORD_TTL = 900`).
  - 300s profile sync TTL (`LOCAL_PROFILE_TTL = 300`).
  - Scrambles password hash to 64 random characters on `wp_logout`.
  - Authenticated AES-256-GCM encryption for stored Supabase session tokens.
- `plugins/le-make-sales-portal/includes/class-nas-db-client.php`:
  - Primary write authority to TrueNAS via Cloudflare Tunnel (`https://db.lenas.me`).
  - Asynchronous text mirroring to Supabase Cloud.
  - Supabase failover fallback for offline resilience.
- `plugins/le-make-sales-portal/includes/class-api-controller.php`:
  - REST API routes for orders, costing requests, and catalog.
  - Server-side catalog pricing recomputation (ignoring client snapshots).
- `plugins/le-make-sales-portal/le-make-sales-portal.php` & `templates/`:
  - Portal UI presentation and formal design enhancements.

---

## 4. Controlled Administrator Synchronization Procedures

### 4.1 Safety Constraints
- **NEVER** run `git reset --hard`, `git clean -fd`, or discard any changes in either repository.
- **NEVER** execute SQL migrations directly against production TrueNAS (`100.88.85.6`) or Supabase Cloud (`ildkkgjrolcjijwfokek`) without DBA peer review.
- All modified and untracked code must remain staged locally until approved by the release engineering team.

### 4.2 Recommended Commit Sequence (Once Authorized)

#### Step 1: Staging Commit in `Dev-Leading-Edge`
```bash
cd "F:\Repository\Dev-Leading-Edge"
git add plugins/le-portal-core/includes/class-software-identity.php \
        plugins/le-make-sales-portal/includes/class-nas-db-client.php \
        plugins/le-make-sales-portal/includes/class-api-controller.php \
        plugins/le-make-sales-portal/le-make-sales-portal.php \
        plugins/le-make-sales-portal/templates/sales-portal-template.php \
        plugins/le-portal-core/templates/portal-module-nav.php
git commit -m "fix(security): harden portal credential cache, session encryption, and nas primary routing"
```

#### Step 2: Staging Commit in `LE-SOFT`
```bash
cd "F:\Code\Leading Edge\LE-SOFT"
git add electron/services/DatabaseFailoverEngine.ts \
        electron/services/FailoverQueryProxy.ts \
        electron/services/make/MakeCloudGatewayClient.ts \
        electron/services/make/MakeOrderService.ts \
        electron/services/make/MakeProductionService.ts \
        electron/services/make/MakeCadService.ts \
        electron/services/media/DurableUploadService.ts \
        electron/services/outbox/DurableOutboxService.ts \
        electron/supabase.ts \
        scripts/truenas-security-hardening.sql \
        scripts/test-real-storage-rls.sql \
        scripts/test-real-truenas-hardening.sql \
        scripts/verify-truenas-security-hardening.sql \
        scripts/verify-supabase-make-privileges.sql \
        supabase/migrations/076_reconcile_make_orders_schema.sql \
        supabase/migrations/077_enforce_make_orders_service_role.sql \
        supabase/migrations/20261031140000_make_service_backend_only.sql \
        supabase/migrations/20261104_secure_storage_policies.sql \
        supabase/migrations/20261104_secure_users_table.sql \
        tests/security/storage-authorization-matrix.test.ts
git commit -m "fix(security): eliminate storage rpc parameter spoofing, harden truenas roles, and verify failover proxy"
```

---

## 5. Release Gate Verdict

### **VERDICT: STRICT NO-GO FOR PRODUCTION RELEASE**
The release gate remains strictly closed. No remote pushes, tags, or production deployments may occur without formal change advisory board (CAB) sign-off.

