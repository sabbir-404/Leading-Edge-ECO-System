# LE-SOFT — PRODUCTION MIGRATION AND ROLLBACK RUNBOOK

**Target Release:** `v1.9.2-rc1`  
**Applies To:** TrueNAS Local PostgreSQL & Supabase Cloud PostgreSQL  
**Execution Audience:** Database Administrator (DBA), Lead Reliability Engineer  
**Safety Classification:** HIGH — Critical Enterprise Accounting, Manufacturing & Stock Data  
**Maintenance Window:** Requires planned low-traffic maintenance window (estimated execution time: 10–15 minutes).

---

## 1. Safety Rules & Operational Restrictions

> [!CAUTION]
> **Strict Rules for Migration Execution:**
> 1. Never execute migrations without a validated, on-disk `pg_dump` backup of both databases.
> 2. Never run schema modifications while active client writes are in progress.
> 3. Always run migrations in a single explicit transaction block (`BEGIN; ... COMMIT;`).
> 4. Ensure PostgREST cache reload triggers are fired after completion (`NOTIFY pgrst, 'reload schema';`).
> 5. Never modify, move, or touch files in `Tallydata` or `Tallydata01` SMB shares.

---

## 2. Pre-Migration Checklist

Before opening the maintenance window:
- [ ] Confirm no staff members are actively entering billing or factory orders in LE-SOFT.
- [ ] Ensure local workstation has network connectivity to both TrueNAS (`192.168.1.x` or Tailscale IP) and Supabase Cloud.
- [ ] Ensure `psql` (version 15+) and `pg_dump` are installed and accessible in `$PATH`.
- [ ] Verify disk space on target machines (minimum 10 GB free for backup files).

---

## 3. Step 1: Pre-Migration Database Backups

Run these backup commands from an authorized terminal. Store backups in a secure directory outside the repository.

### 3.1 TrueNAS Local PostgreSQL Backup
```bash
# Set environment variables for TrueNAS database
export TRUENAS_PGHOST="192.168.1.100"      # Or TrueNAS tailscale IP
export TRUENAS_PGPORT="5432"
export TRUENAS_PGUSER="postgres"
export TRUENAS_PGDATABASE="lesoft"
export BACKUP_DATE=$(date +%Y%m%d_%H%M%S)

# Full custom-format backup (includes blobs, schema, and data)
pg_dump -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER -d $TRUENAS_PGDATABASE \
  -Fc -v -f "truenas_lesoft_pre_migration_${BACKUP_DATE}.dump"

# Verify backup size and integrity
pg_restore -l "truenas_lesoft_pre_migration_${BACKUP_DATE}.dump" > /dev/null
echo "TrueNAS backup verified successfully."
```

### 3.2 Supabase Cloud PostgreSQL Backup
```bash
# Set Supabase connection details (use pooled transaction connection or direct)
export SUPABASE_PGURL="postgresql://postgres.[PROJECT_REF]:[PASSWORD]@aws-0-[REGION].pooler.supabase.com:6543/postgres"

# Schema + Data dump
pg_dump "$SUPABASE_PGURL" \
  -Fc -v -f "supabase_cloud_pre_migration_${BACKUP_DATE}.dump"

# Verify backup integrity
pg_restore -l "supabase_cloud_pre_migration_${BACKUP_DATE}.dump" > /dev/null
echo "Supabase Cloud backup verified successfully."
```

---

## 4. Step 2: Apply Migrations to TrueNAS PostgreSQL

Execute the migrations in the exact numerical sequence shown below.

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

Execute the Supabase Cloud migrations using Supabase CLI or `psql`.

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

## 6. Step 4: Post-Migration Verification Queries

Run the following SQL verification script against **BOTH** TrueNAS and Supabase Cloud databases to confirm structural correctness.

```sql
-- 1. Verify inventory_decrement_operations table exists and has RLS enabled
SELECT 
    schemaname, 
    tablename, 
    rowsecurity 
FROM pg_tables 
WHERE tablename = 'inventory_decrement_operations';
-- Expected: public | inventory_decrement_operations | true

-- 2. Verify unique index on outbox_operation_id in make_orders
SELECT 
    indexname, 
    indexdef 
FROM pg_indexes 
WHERE tablename = 'make_orders' AND indexname = 'idx_make_orders_outbox_operation_id';
-- Expected: 1 row with WHERE outbox_operation_id IS NOT NULL

-- 3. Verify RPC function exists with SECURITY DEFINER
SELECT 
    p.proname, 
    p.prosecdef,
    pg_get_function_arguments(p.oid) as args
FROM pg_proc p 
JOIN pg_namespace n ON p.pronamespace = n.oid 
WHERE n.nspname = 'public' AND p.proname = 'apply_inventory_decrement';
-- Expected: apply_inventory_decrement | true | p_operation_id text, p_product_id bigint, p_quantity integer

-- 4. Test apply_inventory_decrement idempotency with dummy test operation
DO $$
DECLARE
    res1 jsonb;
    res2 jsonb;
    test_op text := 'runbook_verify_' || extract(epoch from now())::text;
    test_prod_id bigint;
BEGIN
    SELECT id INTO test_prod_id FROM public.products LIMIT 1;
    IF test_prod_id IS NOT NULL THEN
        -- First call: must succeed
        res1 := public.apply_inventory_decrement(test_op, test_prod_id, 1);
        -- Second call: must report already_applied = true
        res2 := public.apply_inventory_decrement(test_op, test_prod_id, 1);
        
        IF (res2->>'already_applied')::boolean IS NOT TRUE THEN
            RAISE EXCEPTION 'Idempotency test failed: second call was not flagged as already_applied';
        END IF;
        
        -- Clean up test operation and restore stock
        DELETE FROM public.inventory_decrement_operations WHERE operation_id = test_op;
        UPDATE public.products SET quantity = quantity + 1 WHERE id = test_prod_id;
        RAISE NOTICE 'Inventory decrement idempotency verification PASSED.';
    ELSE
        RAISE NOTICE 'No product found for live probe, skipping execution test.';
    END IF;
END $$;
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

## 8. Post-Release Verification & Monitoring Checklist

After migrations are applied and client v1.9.2-rc1 is deployed:
1. **Client Smoke Test:** Launch LESOFT on a test workstation. Verify login and catalog loading.
2. **Make Order Test:** Place a test order in MAKE module. Verify `outbox_operation_id` is populated in TrueNAS `make_orders`.
3. **Inventory Decrement Test:** Issue a sample sale/decrement. Check `inventory_decrement_operations` row creation.
4. **Offline Resilience:** Disconnect workstation network for 15 seconds while uploading a product drawing. Reconnect and verify the background outbox synchronizes the attachment and record without error.
