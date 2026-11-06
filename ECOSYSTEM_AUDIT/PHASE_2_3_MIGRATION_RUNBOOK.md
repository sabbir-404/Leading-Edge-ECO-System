# LE-SOFT — PHASE 2.3: DATABASE MIGRATION & OPERATIONAL RUNBOOK

**Date:** November 4, 2026  
**Audience:** Database Administrators, Site Reliability Engineers, Lead Developers  
**Target Environments:** TrueNAS PostgreSQL 16/17 (`100.88.85.6:5432`) & Supabase Cloud (`ildkkgjrolcjijwfokek`)  
**Status:** Staging Verified / Production Pre-Flight Runbook  
**Release Gate Verdict:** **STRICT NO-GO FOR PRODUCTION RELEASE** (Do NOT Execute in Production without Explicit Business Authorization)  

---

## 1. Prerequisites & Safety Constraints

> [!CAUTION]
> **NEVER apply these migrations during active production business hours without a scheduled maintenance window.**  
> Zero unreviewed DDL commands may be run directly in production Supabase SQL Editor or TrueNAS terminal.

### 1.1 Required Administrator Credentials
- TrueNAS PostgreSQL superuser (`postgres`) access via local LAN or authorized management VPN.
- Supabase Cloud Service Role key or authorized CLI OAuth session.
- Pre-migration PostgreSQL physical dump (`pg_dump -Fc`) of both TrueNAS and Supabase databases.

### 1.2 Forward-Fix Migration Policy
- No legacy migrations are edited in-place.
- All schema modifications are forward-additive.
- Every migration must be idempotent (`IF NOT EXISTS`, `OR REPLACE`).

---

## 2. Ordered Migration Sequence

### Step 1: Pre-Migration Backup Verification
Execute on TrueNAS terminal:
```bash
pg_dump -h 127.0.0.1 -p 5432 -U postgres -d lesoft -Fc -f "/mnt/backups/lesoft_pre_phase2_3_$(date +%Y%m%d_%H%M%S).dump"
```
Verify the dump file is non-empty and readable:
```bash
pg_restore -l "/mnt/backups/lesoft_pre_phase2_3_*.dump" | head -n 20
```

### Step 2: Apply Single-Writer Fencing & Failover Protocol (Supabase Cloud)
Target: Supabase Cloud PostgreSQL database.  
File: `supabase/migrations/20261104220000_phase2_3_failover_and_replication_hardening.sql`

Execution via Supabase CLI or management session:
```bash
npx supabase db push --db-url "$SUPABASE_DIRECT_DB_URL"
```
**Verification Queries:**
```sql
-- 1. Verify cluster lease exists and defaults to truenas
SELECT id, active_primary, failover_epoch, lease_holder 
FROM public.cluster_failover_leases;
-- Expected: id='active_lease', active_primary='truenas', failover_epoch=1

-- 2. Verify trigger is active on make_orders
SELECT tgname, tgenabled 
FROM pg_trigger 
WHERE tgname = 'trg_fence_make_orders';
-- Expected: tgenabled='O' (enabled)
```

### Step 3: Apply TrueNAS Security Hardening & Scoped Role Grants (TrueNAS Master)
Target: TrueNAS PostgreSQL (`100.88.85.6:5432`).  
File: `scripts/truenas-security-hardening.sql`

Execution on TrueNAS:
```bash
psql -U postgres -d lesoft -f /path/to/truenas-security-hardening.sql
```
**Verification Queries:**
```sql
-- 1. Verify nas_replicator NOBYPASSRLS
SELECT rolname, rolbypassrls FROM pg_roles WHERE rolname = 'nas_replicator';
-- Expected: rolbypassrls = false (f)

-- 2. Verify PostgREST schema cache reload
NOTIFY pgrst, 'reload schema';
```

### Step 4: Storage Security & Search Path Hardening (Supabase Cloud)
Target: Supabase Cloud.  
File: `supabase/migrations/20261104_secure_storage_policies.sql`

**Verification:**
Execute `node scripts/test-storage-http-api.cjs` against the storage endpoint. Confirm all 9 HTTP tests pass.

---

## 3. Disaster Recovery & Emergency Failover Runbook

### 3.1 Initiating Coordinated Failover to Supabase Cloud
If TrueNAS suffers catastrophic failure:
1. SRE verifies TrueNAS is completely unreachable.
2. Grant failover lease on Supabase Cloud:
   ```sql
   UPDATE public.cluster_failover_leases
   SET active_primary = 'supabase',
       failover_epoch = failover_epoch + 1,
       lease_holder = 'emergency_sre_orchestrator',
       lease_expires_at = NOW() + INTERVAL '4 hours',
       fencing_token = fencing_token + 1,
       reason = 'Authorized emergency failover due to TrueNAS hardware outage',
       updated_at = NOW()
   WHERE id = 'active_lease';
   ```
3. Supabase Cloud now accepts failover writes. All writes are recorded in `failover_recovery_records`.

### 3.2 Recovery & TrueNAS Re-Establishment
Once TrueNAS hardware is restored:
1. Re-open TrueNAS PostgreSQL.
2. SRE transitions failover lease to staging/reconciliation mode:
   ```sql
   UPDATE public.cluster_failover_leases
   SET active_primary = 'truenas',
       lease_expires_at = NOW(),
       reason = 'TrueNAS restored. Initiating pull replication recovery.'
   WHERE id = 'active_lease';
   ```
3. Run the authoritative pull replication daemon:
   ```bash
   node scripts/nas-pull-replication-worker.cjs --drain-all
   ```
4. Verify audit ledger:
   ```sql
   SELECT recovery_status, count(*) 
   FROM public.failover_recovery_records 
   GROUP BY recovery_status;
   -- Inspect any quarantined rows for manual reconciliation
   ```

---

## 4. Release Decision

This runbook has been verified in disposable Docker staging.  
It is staged for future scheduled production execution.

**FINAL VERDICT: STRICT NO-GO FOR PRODUCTION RELEASE**

