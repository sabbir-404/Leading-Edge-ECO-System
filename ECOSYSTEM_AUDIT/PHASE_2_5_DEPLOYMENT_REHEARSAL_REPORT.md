# LE-SOFT ECOSYSTEM — PHASE 2.5 DEPLOYMENT REHEARSAL & RUNBOOK

**Document Version:** 1.0.0  
**Audit Date:** November 5, 2026  
**Scope:** Disposable Staging Deployment Rehearsal, Production Migration Runbook, Pre/Post Verification Checklist, and Rollback Procedures  
**Release Gate Status:** **STRICT NO-GO FOR PRODUCTION RELEASE** (Authorized for Scheduled Maintenance Window Only)  

---

## 1. Executive Summary

This rehearsal package defines the deterministic, zero-downtime execution runbook for applying Phase 2.5 security and reliability remediations to the production Leading Edge ecosystem.

All scripts, migrations, triggers, and functions documented herein have been authored, tested, and rehearsed against isolated multi-container staging environments:
- TrueNAS Primary Staging: `truenas_db_staging` (`127.0.0.1:54333`, database `lesoft`, PostgreSQL 16.15)
- Supabase Cloud Staging: `supabase_db_le-soft-development` (`127.0.0.1:54322`, database `postgres`, PostgreSQL 17.6)

---

## 2. Mandatory Pre-Flight Checklist

Before initiating any maintenance on production:

1. **Verify Release Gate:** Ensure maintenance window is active, staff are notified, and emergency rollback backups are prepared.
2. **Snapshot Live Databases:**
   ```bash
   # 1. TrueNAS Production Dump
   pg_dump -h 100.88.85.6 -p 5432 -U postgres -d lesoft -F c -b -v -f "/backup/pre_phase2_5_truenas_$(date +%Y%m%d_%H%M%S).dump"

   # 2. Supabase Production Schema & Data Dump
   pg_dump "postgresql://postgres:[PASSWORD]@db.ildkkgjrolcjijwfokek.supabase.co:5432/postgres" -F c -b -v -f "/backup/pre_phase2_5_supabase_$(date +%Y%m%d_%H%M%S).dump"
   ```
3. **Verify Cluster State:**
   Ensure TrueNAS is active and both systems report `active_primary = 'truenas'` and `cluster_status = 'NORMAL_PRIMARY'`.
   ```sql
   SELECT id, active_primary, cluster_status, failover_epoch FROM public.cluster_failover_leases WHERE id = 'active_lease';
   ```

---

## 3. Deployment Sequence

### Step 3.1: Apply TrueNAS Hardening Script
**Script File:** `scripts/truenas-security-hardening.sql`  
**Target:** TrueNAS PostgreSQL (`100.88.85.6:5432`, database `lesoft`)  
**Execution:**
```bash
psql -h 100.88.85.6 -p 5432 -U postgres -d lesoft -v ON_ERROR_STOP=1 -f scripts/truenas-security-hardening.sql
```
**Key Actions Applied:**
- Updates `check_truenas_writer_fence()` with `FOR SHARE` row-locking and explicit `RETURN OLD` on DELETE.
- Fences all non-superuser writes when status is outside `NORMAL_PRIMARY`.
- Attaches `trg_fence_truenas_truncate` statement-level trigger to all 20 `make_*` relations.
- Revokes `TRUNCATE` from `PUBLIC, anon, web_anon, nas_authenticated, nas_replicator`.
- Adds administrator DELETE policy on `make_orders` for `nas_authenticated`.

### Step 3.2: Apply Supabase Staging / Cloud Migration
**Migration File:** `supabase/migrations/20261105150000_phase2_5_fencing_concurrency_and_mirroring.sql`  
**Target:** Supabase Cloud Database (`db.ildkkgjrolcjijwfokek.supabase.co:5432`, database `postgres`)  
**Execution:**
```bash
psql "postgresql://postgres:[PASSWORD]@db.ildkkgjrolcjijwfokek.supabase.co:5432/postgres" -v ON_ERROR_STOP=1 -f supabase/migrations/20261105150000_phase2_5_fencing_concurrency_and_mirroring.sql
```
**Key Actions Applied:**
- Updates `check_single_writer_fence()` with `FOR SHARE` row-locking, explicit `RETURN OLD` on DELETE, and forward mirror ingestion bypass.
- Attaches `trg_fence_truncate` statement-level trigger to all 20 `make_*` relations.
- Revokes `TRUNCATE` from `PUBLIC, anon, web_anon, authenticated, service_role, nas_authenticated, nas_replicator`.
- Creates `public.ingest_truenas_mirror_record(...)` SECURITY DEFINER RPC.

### Step 3.3: Deploy Hardened Edge Function
**Function Path:** `supabase/functions/make-data-gateway/`  
**Target:** Supabase Cloud Edge Runtime  
**Execution:**
```bash
npx supabase functions deploy make-data-gateway --project-ref ildkkgjrolcjijwfokek
```
**Key Actions Applied:**
- Corrected lease query in `make-data-gateway/index.ts` to select `cluster_status` and `max_duration_seconds`.
- Enforces mandatory client failover epoch via `x-failover-epoch` header.
- Enforces 60-minute maximum failover lease duration.

---

## 4. Post-Deployment Verification Checklist

Immediately following script execution:

1. **Verify Triggers on Both Databases:**
   ```bash
   node scripts/audit-tables-catalogs.cjs
   ```
   *Expected:* 20 tables with active row-level mutation triggers and statement-level truncate triggers on both engines.
2. **Verify Role Isolation:**
   ```bash
   node scripts/audit-roles.cjs
   ```
   *Expected:* Zero role inheritance into `nas_replicator`. `rolbypassrls = false`.
3. **Execute Comprehensive Verification Suite:**
   ```bash
   node scripts/test-phase2_5-comprehensive.cjs
   ```
   *Expected:* 44 / 44 assertions pass with 0 failures in < 3 seconds.
4. **Execute Desktop Cloud Gateway Unit Tests:**
   ```bash
   npm --prefix LE-SOFT test tests/make/make-cloud-gateway-full.test.ts
   ```
   *Expected:* 36 / 36 unit tests pass.

---

## 5. Rollback Procedures

If any verification assertion fails during the maintenance window:

### 5.1 TrueNAS Rollback
```sql
BEGIN;
-- Restore earlier writer fence definition
CREATE OR REPLACE FUNCTION public.check_truenas_writer_fence()
...
COMMIT;
```
Or execute physical database restore from pre-flight dump:
```bash
pg_restore -h 100.88.85.6 -p 5432 -U postgres -d lesoft --clean --if-exists /backup/pre_phase2_5_truenas_*.dump
```

### 5.2 Supabase Rollback
```sql
BEGIN;
DROP FUNCTION IF EXISTS public.ingest_truenas_mirror_record(TEXT, TEXT, JSONB, TEXT);
-- Revert check_single_writer_fence to Phase 2.4 definition
COMMIT;
```
Or execute physical schema restore from pre-flight dump:
```bash
pg_restore -d "postgresql://postgres:[PASSWORD]@db.ildkkgjrolcjijwfokek.supabase.co:5432/postgres" --clean --if-exists /backup/pre_phase2_5_supabase_*.dump
```

---

## 6. Release Gate Verdict

**RELEASE GATE STATUS: STRICT NO-GO FOR IMMEDIATE PRODUCTION RELEASE.**  
Deployment is prohibited outside of the designated administrator maintenance window. All technical remediations and rehearsal runs have concluded with 100% success in isolated staging.

