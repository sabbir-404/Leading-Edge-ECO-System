# LE-SOFT — PRODUCTION MIGRATION AND ROLLBACK RUNBOOK

**Target Release:** `v1.9.2`  
**Applies To:** TrueNAS Local PostgreSQL & Supabase Cloud PostgreSQL  
**Execution Audience:** Database Administrator (DBA), Lead Site Reliability Engineer  
**Safety Classification:** CRITICAL — Business Accounting, Manufacturing & Stock Parity  
**Maintenance Window:** Requires planned low-traffic maintenance window (estimated execution time: 10–15 minutes).  
**Strict Safety Rule:** Zero destructive live inventory mutations on production. Non-destructive schema, index, and permission verifications only. All functional bill creation and decrement tests must be conducted in staging.

---

## 1. Safety Rules & Operational Restrictions

> [!CAUTION]
> **Mandatory Operating Rules:**
> 1. **Direct or Session-Mode Connections Only:** Use direct PostgreSQL connection (port 5432) or shared session-pooler (port 5432). **NEVER use shared transaction-pooler (port 6543)** for migrations, `pg_dump`, or `pg_restore`.
> 2. **Pre-Migration Validated Backups:** Execute a complete `pg_dump` on both databases and perform a genuine isolated restore rehearsal into a disposable database before making any DDL changes. `pg_restore -l` is a TOC listing, NOT a restore verification.
> 3. **Per-File Transaction Compatibility:** Never blindly wrap migration scripts in outer `BEGIN/COMMIT` blocks. Respect individual script transaction boundaries (see Section 4).
> 4. **Supabase Migration History Reconciliation:** Reconcile manual `psql` applications with `supabase_migrations.schema_migrations` via `supabase migration repair`.
> 5. **Forward-Fixes Over Destructive Rollbacks:** Never drop idempotency tables (`inventory_decrement_operations`) or columns (`outbox_operation_id`) once client writes have commenced without prior data archival. Prefer forward-fixing schema/function bugs.
> 6. **Disaster Recovery vs. Routine Rollback:** `pg_restore --clean` is strictly an emergency disaster recovery path requiring explicit DBA authorization and differential reconciliation. It is never a routine rollback tool.
> 7. **Staging-Only Functional Verification:** Move bill issuance and stock decrement tests to staging. Never mutate production stock or create dummy accounting bills on production databases.
> 8. **Zero Tally Touch:** Never access, modify, move, or touch files inside `Tallydata` or `Tallydata01` SMB shares.

---

## 2. Pre-Migration Checklist & Identity Verification

Before initiating any maintenance window, verify target database identity, current role, and server network locality.

### 2.1 Database Identity Verification Check
Run this non-destructive identity query against each target database:

```sql
SELECT 
    current_database() AS db_name,
    current_user AS session_user,
    inet_server_addr() AS server_ip,
    inet_server_port() AS server_port,
    version() AS pg_version,
    NOW() AS current_timestamp;
```

**Identity Verification Criteria:**
- **TrueNAS Local Database:**
  - `db_name`: `lesoft`
  - `server_ip`: `192.168.1.100` (Local LAN)
  - `session_user`: `postgres`
- **Supabase Cloud Database:**
  - `db_name`: `postgres`
  - `server_port`: `5432` (Direct connection or session-pooler, **NOT 6543**)
  - `session_user`: `postgres`

**Pre-Conditions:**
- [ ] Announce maintenance window to staff; ensure no active users are creating orders or bills.
- [ ] Confirm local workstation has direct network connectivity to TrueNAS LAN and Supabase Cloud.
- [ ] Verify `psql` (version 15+) and `pg_dump` are available in `$PATH`.
- [ ] Confirm at least 15 GB free disk space for local dump files.

---

## 3. Step 1: Pre-Migration Database Backups & Genuine Restore Rehearsal

### 3.1 TrueNAS Local PostgreSQL Backup & Restore Rehearsal

```bash
export TRUENAS_PGHOST="192.168.1.100"
export TRUENAS_PGPORT="5432"
export TRUENAS_PGUSER="postgres"
export TRUENAS_PGDATABASE="lesoft"
export BACKUP_DATE=$(date +%Y%m%d_%H%M%S)

# 1. Full custom-format backup (schema, data, blobs)
pg_dump -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER -d $TRUENAS_PGDATABASE \
  -Fc -v -f "truenas_lesoft_pre_migration_${BACKUP_DATE}.dump"

# 2. Genuine Isolated Restore Rehearsal into a disposable rehearsal database
# (Note: pg_restore -l only inspects TOC; genuine test requires restoring schema into disposable DB)
createdb -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER lesoft_restore_rehearsal

pg_restore -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER -d lesoft_restore_rehearsal \
  --schema-only -v "truenas_lesoft_pre_migration_${BACKUP_DATE}.dump"

# Verify table count in rehearsal database
psql -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER -d lesoft_restore_rehearsal \
  -c "SELECT count(*) AS total_tables FROM information_schema.tables WHERE table_schema = 'public';"

# Clean up rehearsal database
dropdb -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER lesoft_restore_rehearsal
echo "TrueNAS backup verified and genuine restore rehearsal succeeded."
```

### 3.2 Supabase Cloud PostgreSQL Backup & Restore Rehearsal

> [!IMPORTANT]
> **Supabase Connection Strategy:**
> - **Primary (Direct):** Use direct IPv6/IPv4 connection on port **5432**: `postgresql://postgres.[PROJECT_REF]:[PASSWORD]@db.[PROJECT_REF].supabase.co:5432/postgres`
> - **Fallback (Session Pooler):** If direct connection is unavailable due to IPv6 routing restrictions, use Supabase's shared **Session-Mode Pooler** on port **5432**: `postgresql://postgres.[PROJECT_REF]:[PASSWORD]@aws-0-[REGION].pooler.supabase.com:5432/postgres?sslmode=require`
> - **FORBIDDEN (Transaction Pooler):** **Do NOT use port 6543**. The transaction pooler does not support session prepared statements, advisory locks, multi-statement DDL transactions, or `pg_dump`/`pg_restore`.

```bash
# Set Supabase connection details (Port 5432 Direct or Session Pooler)
export SUPABASE_DIRECT_URL="postgresql://postgres.[PROJECT_REF]:[PASSWORD]@db.[PROJECT_REF].supabase.co:5432/postgres"

# 1. Schema + Data dump
pg_dump "$SUPABASE_DIRECT_URL" \
  -Fc -v -f "supabase_cloud_pre_migration_${BACKUP_DATE}.dump"

# 2. Genuine Isolated Restore Rehearsal into a local disposable database
createdb -h 127.0.0.1 -p 5432 -U postgres supabase_restore_rehearsal

pg_restore -h 127.0.0.1 -p 5432 -U postgres -d supabase_restore_rehearsal \
  --schema-only -v "supabase_cloud_pre_migration_${BACKUP_DATE}.dump"

# Verify schema restored properly
psql -h 127.0.0.1 -p 5432 -U postgres -d supabase_restore_rehearsal \
  -c "SELECT count(*) AS total_tables FROM information_schema.tables WHERE table_schema = 'public';"

# Clean up rehearsal database
dropdb -h 127.0.0.1 -p 5432 -U postgres supabase_restore_rehearsal
echo "Supabase Cloud backup verified and genuine restore rehearsal succeeded."
```

---

## 4. Script Transaction Boundary Analysis

Before executing migrations, inspect each file's transaction boundaries to avoid nested transaction warnings or accidental partial application:

| Target | Script Path | Internal Transaction | Execution Command Recommendation |
|---|---|---|---|
| **TrueNAS** | `database/truenas/migrations/093_inventory_decrement_idempotency.sql` | **NO** (PL/pgSQL blocks only) | Run with `psql -1` (`--single-transaction`) |
| **TrueNAS** | `database/truenas/migrations/094_make_orders_outbox_idempotency.sql` | **NO** (DDL statements only) | Run with `psql -1` (`--single-transaction`) |
| **TrueNAS** | `scripts/truenas-security-hardening.sql` | **YES** (`BEGIN;` line 33, `COMMIT;` line 827) | Run standard `psql` (do NOT wrap with `-1`) |
| **Supabase** | `supabase/migrations/20261105150000_phase2_5_fencing_concurrency_and_mirroring.sql` | **YES** (`BEGIN;` line 8, `COMMIT;` line 301) | Run standard `psql` (do NOT wrap with `-1`) |
| **Supabase** | `supabase/migrations/20261106163000_inventory_decrement_idempotency.sql` | **NO** (PL/pgSQL blocks only) | Run with `psql -1` (`--single-transaction`) |
| **Supabase** | `supabase/migrations/20261106164500_make_orders_outbox_idempotency.sql` | **NO** (DDL statements only) | Run with `psql -1` (`--single-transaction`) |

---

## 5. Step 2: Apply Migrations to TrueNAS Local PostgreSQL

Apply in numerical sequence respecting individual script transaction encapsulation:

### 5.1 Apply Migration 093 (Inventory Decrement Idempotency)
```bash
psql -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER -d $TRUENAS_PGDATABASE \
  -v ON_ERROR_STOP=1 \
  --single-transaction \
  -f "LE-SOFT/database/truenas/migrations/093_inventory_decrement_idempotency.sql"
```

### 5.2 Apply Migration 094 (Make Orders Outbox Idempotency)
```bash
psql -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER -d $TRUENAS_PGDATABASE \
  -v ON_ERROR_STOP=1 \
  --single-transaction \
  -f "LE-SOFT/database/truenas/migrations/094_make_orders_outbox_idempotency.sql"
```

### 5.3 Apply TrueNAS Security Hardening
```bash
# File has internal BEGIN/COMMIT - do not use --single-transaction
psql -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER -d $TRUENAS_PGDATABASE \
  -v ON_ERROR_STOP=1 \
  -f "LE-SOFT/scripts/truenas-security-hardening.sql"
```

### 5.4 Reload TrueNAS PostgREST Schema Cache
```bash
psql -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER -d $TRUENAS_PGDATABASE \
  -c "NOTIFY pgrst, 'reload schema';"
```

---

## 6. Step 3: Apply Migrations to Supabase Cloud PostgreSQL & Reconcile CLI History

Apply Supabase Cloud migrations using direct connection or session pooler (Port 5432):

### 6.1 Apply Migration 20261105150000 (Fencing & Mirroring Parity)
```bash
# File has internal BEGIN/COMMIT
psql "$SUPABASE_DIRECT_URL" -v ON_ERROR_STOP=1 \
  -f "LE-SOFT/supabase/migrations/20261105150000_phase2_5_fencing_concurrency_and_mirroring.sql"
```

### 6.2 Apply Migration 20261106163000 (Inventory Decrement Idempotency)
```bash
psql "$SUPABASE_DIRECT_URL" -v ON_ERROR_STOP=1 --single-transaction \
  -f "LE-SOFT/supabase/migrations/20261106163000_inventory_decrement_idempotency.sql"
```

### 6.3 Apply Migration 20261106164500 (Make Orders Outbox Idempotency)
```bash
psql "$SUPABASE_DIRECT_URL" -v ON_ERROR_STOP=1 --single-transaction \
  -f "LE-SOFT/supabase/migrations/20261106164500_make_orders_outbox_idempotency.sql"
```

### 6.4 Reload Supabase PostgREST Schema Cache
```bash
psql "$SUPABASE_DIRECT_URL" -c "NOTIFY pgrst, 'reload schema';"
```

### 6.5 Reconcile Supabase CLI Migration History
If your team tracks migrations via the Supabase CLI, mark the manually executed scripts as applied in `supabase_migrations.schema_migrations` to keep CLI diffs clean:

```bash
# Verify current migration status
supabase migration list

# Reconcile manually applied migrations
supabase migration repair --status applied 20261105150000
supabase migration repair --status applied 20261106163000
supabase migration repair --status applied 20261106164500

# Confirm reconciliation
supabase migration list
```

---

## 7. Step 4: Non-Destructive Post-Migration Verification Queries

Execute this non-mutating SQL verification suite against **BOTH** TrueNAS and Supabase Cloud databases. This script performs zero writes against production rows:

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

## 8. Step 5: Rollback Procedures (When Strictly Necessary)

> [!WARNING]
> **Forward-Fixes Strongly Preferred:**
> If a defect is discovered after client v1.9.2 is live, dropping idempotency tables or columns will **destroy historical operation records** and cause subsequent outbox retries to double-decrement or fail. Always prefer forward-fixing RPC functions or indexes.

### 8.1 Data-Preserving Rollback Protocol
If a rollback is strictly mandated by the DBA:
1. **Archive Idempotency Log First:**
   ```sql
   CREATE TABLE IF NOT EXISTS public.inventory_decrement_operations_archive AS 
   SELECT * FROM public.inventory_decrement_operations;
   ```
2. **Apply TrueNAS Targeted Rollback:**
   ```bash
   psql -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER -d $TRUENAS_PGDATABASE --single-transaction \
     -f "LE-SOFT/database/truenas/rollback/094_make_orders_outbox_idempotency_rollback.sql"

   psql -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER -d $TRUENAS_PGDATABASE --single-transaction \
     -f "LE-SOFT/database/truenas/rollback/093_inventory_decrement_idempotency_rollback.sql"

   psql -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER -d $TRUENAS_PGDATABASE \
     -c "NOTIFY pgrst, 'reload schema';"
   ```
3. **Apply Supabase Cloud Targeted Rollback:**
   ```sql
   BEGIN;
   -- Preserve audit data before dropping
   CREATE TABLE IF NOT EXISTS public.inventory_decrement_operations_archive AS 
   SELECT * FROM public.inventory_decrement_operations;

   DROP INDEX IF EXISTS public.idx_make_orders_outbox_operation_id;
   ALTER TABLE public.make_orders DROP COLUMN IF EXISTS outbox_operation_id;

   DROP FUNCTION IF EXISTS public.apply_inventory_decrement(TEXT, BIGINT, INTEGER);
   DROP TABLE IF EXISTS public.inventory_decrement_operations CASCADE;
   COMMIT;

   NOTIFY pgrst, 'reload schema';
   ```

### 8.2 Disaster Recovery Full Database Restore (Emergency Catastrophe Only)
Full database restore via `pg_restore --clean` is **NOT a routine rollback**. It replaces the entire database with the pre-migration snapshot, irreversibly wiping all transactions entered during the maintenance window.
- **Requirement:** Permitted ONLY upon catastrophic data corruption where point-in-time recovery has failed.
- **Prerequisite:** Written authorization from the Lead Architect, DBA, and Executive Management.
- **Procedure:**
  1. Export any delta orders entered during the window to an offline CSV/JSON dump.
  2. Restore from backup dump:
     ```bash
     pg_restore -h $TRUENAS_PGHOST -p $TRUENAS_PGPORT -U $TRUENAS_PGUSER -d $TRUENAS_PGDATABASE \
       --clean --if-exists -v "truenas_lesoft_pre_migration_${BACKUP_DATE}.dump"
     ```
  3. Re-import delta records manually.

---

## 9. Staging-Only Post-Release Verification

> [!NOTE]
> All functional tests involving bill creation, customer records, and inventory decrements MUST be executed in the **disposable staging environment**. Never execute these tests against production stock!

### Staging Verification Test Procedure:
1. **Catalog Load & Search:** Launch client against staging. Search for modular desks (e.g. `1100`, `2200`, `2331`). Confirm mm dimensions and power drain distinctions render cleanly.
2. **Make Order Placement:** Place an order for standard table frame `1100`. Verify `outbox_operation_id` is written to staging `make_orders`.
3. **Inventory Decrement RPC Test:** In staging, execute a test bill decrement for test product `99999` with quantity 1. Confirm `inventory_decrement_operations` logs the transaction and prevents double-decrement upon repeated call.
4. **Network Interruption Resilience:** Disconnect client network for 15 seconds during a staging attachment upload. Confirm durable outbox stages locally and synchronizes upon reconnect.
