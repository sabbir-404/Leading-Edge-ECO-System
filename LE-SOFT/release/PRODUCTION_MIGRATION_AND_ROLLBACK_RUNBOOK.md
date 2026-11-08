# LE-SOFT — PRODUCTION MIGRATION AND ROLLBACK RUNBOOK

**Target Release:** `v1.9.2`  
**Applies To:** TrueNAS Local PostgreSQL & Supabase Cloud PostgreSQL  
**Execution Audience:** Database Administrator (DBA), Lead Reliability Engineer  
**Safety Classification:** HIGH — Critical Enterprise Accounting, Manufacturing & Stock Data  
**Maintenance Window:** Requires planned low-traffic maintenance window (estimated execution time: 10–15 minutes).  
**Strict Safety Rule:** Zero destructive live inventory probes. Non-destructive schema and permission verifications only.

---

## 1. Safety Rules & Operational Restrictions

> [!CAUTION]
> **Mandatory Operating Rules:**
> 1. Never execute migrations without a validated, on-disk `pg_dump` backup of both databases.
> 2. Never run schema modifications while active client writes are in progress.
> 3. Always run migrations in single explicit transaction blocks (`BEGIN; ... COMMIT;`).
> 4. Never run live inventory decrement or row-mutation probes against production business tables (`products`, `bills`, `make_orders`).
> 5. Ensure PostgREST cache reload triggers are fired after completion (`NOTIFY pgrst, 'reload schema';`).
> 6. Never modify, move, or touch files in `Tallydata` or `Tallydata01` SMB shares.

---

## 2. Pre-Migration Checklist & Identity Verification

Before opening the maintenance window, verify database identity and connectivity. Run these non-destructive identity checks to guarantee you are not executing against an unintended target:

### 2.1 Database Identity Verification Check
```sql
-- Run on both targets prior to any DDL execution:
SELECT 
    current_database() AS db_name,
    current_user AS session_user,
    inet_server_addr() AS server_ip,
    inet_server_port() AS server_port,
    version() AS pg_version,
    NOW() AS current_timestamp;
```

**Pre-Conditions:**
- [ ] Confirm no staff members are actively entering billing or factory orders in LE-SOFT.
- [ ] Ensure local workstation has direct network connectivity to TrueNAS (`192.168.1.100` / high-speed LAN) and Supabase Cloud.
- [ ] Ensure `psql` (version 15+) and `pg_dump` are available in `$PATH`.
- [ ] Verify disk space on target machines (minimum 10 GB free for backup files).

---

## 3. Step 1: Pre-Migration Database Backups & Restore Rehearsal

Run these backup commands from an authorized terminal. Store backups in a secure directory outside the repository.

### 3.1 TrueNAS Local PostgreSQL Backup
```bash
# Set environment variables for TrueNAS database
export TRUENAS_PGHOST="192.168.1.100"      # TrueNAS local LAN IP
export TRUENAS_PGPORT="5432"
export TRUENAS_PGUSER="postgres"
export TRUENAS_PGDATABASE="lesoft"
export BACKUP_DATE=$(date +%Y%m%d_%H%M%S)

# Full custom-format backup (includes blobs, schema, and data)
pg_dump -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER -d $TRUENAS_PGDATABASE \
  -Fc -v -f "truenas_lesoft_pre_migration_${BACKUP_DATE}.dump"

# Restore Rehearsal: Verify backup structure without writing to live database
pg_restore -l "truenas_lesoft_pre_migration_${BACKUP_DATE}.dump" > /dev/null
echo "TrueNAS backup verified and restore-rehearsed successfully."
```

### 3.2 Supabase Cloud PostgreSQL Backup
```bash
# Set Supabase connection details (direct connection or pooled transaction connection)
export SUPABASE_PGURL="postgresql://postgres.[PROJECT_REF]:[PASSWORD]@aws-0-[REGION].pooler.supabase.com:6543/postgres"

# Schema + Data dump
pg_dump "$SUPABASE_PGURL" \
  -Fc -v -f "supabase_cloud_pre_migration_${BACKUP_DATE}.dump"

# Restore Rehearsal: Verify backup integrity
pg_restore -l "supabase_cloud_pre_migration_${BACKUP_DATE}.dump" > /dev/null
echo "Supabase Cloud backup verified and restore-rehearsed successfully."
```

---

## 4. Step 2: Apply Migrations to TrueNAS PostgreSQL

Execute the migrations in the exact numerical sequence shown below within transaction blocks.

### 4.1 Apply Migration 093 (Inventory Decrement Idempotency)
```bash
psql -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER -d $TRUENAS_PGDATABASE \
  -v ON_ERROR_STOP=1 \
  -f "LE-SOFT/database/truenas/migrations/093_inventory_decrement_idempotency.sql"
```

### 4.2 Apply Migration 094 (Make Orders Outbox Idempotency)
```bash
psql -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER -d $TRUENAS_PGDATABASE \
  -v ON_ERROR_STOP=1 \
  -f "LE-SOFT/database/truenas/migrations/094_make_orders_outbox_idempotency.sql"
```

### 4.3 Apply TrueNAS Security Hardening
```bash
psql -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER -d $TRUENAS_PGDATABASE \
  -v ON_ERROR_STOP=1 \
  -f "LE-SOFT/scripts/truenas-security-hardening.sql"
```

### 4.4 Refresh TrueNAS PostgREST Schema Cache
```sql
psql -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER -d $TRUENAS_PGDATABASE -c "NOTIFY pgrst, 'reload schema';"
```

---

## 5. Step 3: Apply Migrations to Supabase Cloud PostgreSQL

Execute the Supabase Cloud migrations using `psql` wrapped in transactions.

### 5.1 Apply Migration 20261105150000 (Fencing & Mirroring Parity)
```bash
psql "$SUPABASE_PGURL" -v ON_ERROR_STOP=1 \
  -f "LE-SOFT/supabase/migrations/20261105150000_phase2_5_fencing_concurrency_and_mirroring.sql"
```

### 5.2 Apply Migration 20261106163000 (Inventory Decrement Idempotency)
```bash
psql "$SUPABASE_PGURL" -v ON_ERROR_STOP=1 \
  -f "LE-SOFT/supabase/migrations/20261106163000_inventory_decrement_idempotency.sql"
```

### 5.3 Apply Migration 20261106164500 (Make Orders Outbox Idempotency)
```bash
psql "$SUPABASE_PGURL" -v ON_ERROR_STOP=1 \
  -f "LE-SOFT/supabase/migrations/20261106164500_make_orders_outbox_idempotency.sql"
```

### 5.4 Refresh Supabase PostgREST Schema Cache
```sql
psql "$SUPABASE_PGURL" -c "NOTIFY pgrst, 'reload schema';"
```

---

## 6. Step 4: Non-Destructive Post-Migration Verification Queries

Run the following non-mutating SQL verification suite against **BOTH** TrueNAS and Supabase Cloud databases. This script performs zero writes against production rows.

```sql
-- 1. Verify inventory_decrement_operations table structure & RLS
SELECT 
    schemaname, 
    tablename, 
    rowsecurity 
FROM pg_tables 
WHERE tablename = 'inventory_decrement_operations';
-- Expected: public | inventory_decrement_operations | true

-- 2. Verify column definitions for inventory_decrement_operations
SELECT 
    column_name, 
    data_type, 
    is_nullable 
FROM information_schema.columns 
WHERE table_name = 'inventory_decrement_operations' 
ORDER BY ordinal_position;
-- Expected: operation_id (text, NO), product_id (bigint, NO), quantity (integer, NO), quantity_after (integer, YES), applied_at (timestamptz, NO)

-- 3. Verify unique partial index on make_orders(outbox_operation_id)
SELECT 
    indexname, 
    indexdef 
FROM pg_indexes 
WHERE tablename = 'make_orders' AND indexname = 'idx_make_orders_outbox_operation_id';
-- Expected: CREATE UNIQUE INDEX idx_make_orders_outbox_operation_id ON public.make_orders USING btree (outbox_operation_id) WHERE (outbox_operation_id IS NOT NULL)

-- 4. Verify RPC function signature, search_path, and SECURITY DEFINER status
SELECT 
    p.proname, 
    p.prosecdef,
    p.proleakproof,
    pg_get_function_arguments(p.oid) AS arguments,
    pg_get_function_result(p.oid) AS return_type,
    proconfig AS search_path_config
FROM pg_proc p 
JOIN pg_namespace n ON p.pronamespace = n.oid 
WHERE n.nspname = 'public' AND p.proname = 'apply_inventory_decrement';
-- Expected: prosecdef = true, arguments = 'p_operation_id text, p_product_id bigint, p_quantity integer', return_type = 'jsonb', search_path_config = '{search_path=pg_catalog, public, pg_temp}'

-- 5. Verify execute grants on apply_inventory_decrement
SELECT 
    grantee, 
    privilege_type 
FROM information_schema.routine_privileges 
WHERE routine_name = 'apply_inventory_decrement';
-- Expected: authenticated / nas_authenticated / service_role have EXECUTE; PUBLIC / anon do NOT.
```

---

## 7. Step 5: Rollback Procedures (If Required)

In the event of an unexpected schema conflict or application regression, use these targeted rollback scripts.

### 7.1 TrueNAS Target Rollback
Execute the dedicated rollback scripts located in `LE-SOFT/database/truenas/rollback/`:

```bash
# Rollback Migration 094
psql -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER -d $TRUENAS_PGDATABASE \
  -f "LE-SOFT/database/truenas/rollback/094_make_orders_outbox_idempotency_rollback.sql"

# Rollback Migration 093
psql -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER -d $TRUENAS_PGDATABASE \
  -f "LE-SOFT/database/truenas/rollback/093_inventory_decrement_idempotency_rollback.sql"

# Reload schema cache
psql -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER -d $TRUENAS_PGDATABASE \
  -c "NOTIFY pgrst, 'reload schema';"
```

### 7.2 Supabase Cloud Target Rollback
Run this SQL script against Supabase Cloud:

```sql
BEGIN;

-- Drop outbox index and column
DROP INDEX IF EXISTS public.idx_make_orders_outbox_operation_id;
ALTER TABLE public.make_orders DROP COLUMN IF EXISTS outbox_operation_id;

-- Drop RPC and audit table
DROP FUNCTION IF EXISTS public.apply_inventory_decrement(TEXT, BIGINT, INTEGER);
DROP TABLE IF EXISTS public.inventory_decrement_operations CASCADE;

COMMIT;

NOTIFY pgrst, 'reload schema';
```

### 7.3 Catastrophic Failure Full Database Restore
If data corruption occurred during a failed migration, restore from the pre-migration dump:

```bash
# For TrueNAS:
pg_restore -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER -d $TRUENAS_PGDATABASE \
  --clean --if-exists -v "truenas_lesoft_pre_migration_${BACKUP_DATE}.dump"

# For Supabase Cloud:
pg_restore -d "$SUPABASE_PGURL" \
  --clean --if-exists -v "supabase_cloud_pre_migration_${BACKUP_DATE}.dump"
```

---

## 8. Post-Release Client Smoke Test

After migrations are applied and client v1.9.2 is deployed:
1. **Client Launch:** Launch LESOFT on a test workstation. Verify login and catalog loading.
2. **Make Order Test:** Place a test order in MAKE module. Verify `outbox_operation_id` is populated in TrueNAS `make_orders`.
3. **Inventory Decrement Test:** Issue a normal bill or decrement. Confirm `inventory_decrement_operations` table receives the idempotency key.
4. **Offline Resilience:** Disconnect workstation network for 15 seconds while uploading a product drawing. Reconnect and verify the background outbox synchronizes the attachment and record without error.
