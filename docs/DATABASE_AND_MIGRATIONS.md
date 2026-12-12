# Database Architecture & Migrations

LE-SOFT spans three distinct database targets plus a local disposable PostgreSQL container for automated integration tests.

## 1. Database Targets Summary

| Target | Location | Engine | Purpose |
| --- | --- | --- | --- |
| **TrueNAS Schema Chain** | `LE-SOFT/database/truenas/migrations/` (`069`–`094`) | PostgreSQL 14+ (`lesoft`) | Authoritative ERP & MAKE workflow tables, idempotency keys (`093`, `094`), bounded `varchar` columns, FK indexes |
| **TrueNAS Security & Cutover Chain** | `LE-SOFT/database/postgresql/migrations/` (`007`–`009`) | PostgreSQL (`lesoft`) | PostgREST role security (`007`), scoped admin RPCs (`008`), complete Supabase runtime replacement (`009`) |
| **WordPress / Store MySQL** | `LE-SOFT/database/mysql/migrations/` | MySQL 8.0+ / MariaDB 10.5+ | `le_stock_sync_idempotency` table (`mysql_001_stock_sync_idempotency.sql`) preventing duplicate stock decrements |
| **Website API MySQL** | `Leading-Edge-Website/server/schema.sql` | MySQL (`leading_edge_web`) | Public website catalog, cart, and order backend schema |
| **Legacy Supabase Migrations** | `LE-SOFT/supabase/migrations/` | PostgreSQL (Supabase Cloud / CLI) | Historical ERP schema evolution (`001`–`20261106...`); kept for local dev snapshot & historical reference |
| **Isolated Local Test DB** | `LE-SOFT/docker-compose.test.yml` | `postgres:17-alpine` (`lesoft_test`) | Ephemeral local PostgreSQL container on `127.0.0.1:55432` for `npm run test:pg` |

See [`LE-SOFT/database/README.md`](../LE-SOFT/database/README.md) for detailed table-level notes.

---

## 2. TrueNAS Authoritative Migration Rules

### Schema Chain (`069`–`094`)
Apply sequentially through `094_make_orders_outbox_idempotency.sql` via `psql` or the approved maintenance workflow.
- **Safety Warning:** Scripts under `LE-SOFT/database/truenas/rollback/` (such as `069_nas_schema_synchronization_rollback.sql`) drop financial tables/columns and are **prohibited in production** — restore from verified `pg_dump` backups instead.

### Cutover Security Chain (`007` -> `008` -> `009`)
Must be applied strictly in ascending order:
1. `007_transitional_postgrest_security.sql`
2. `008_scoped_admin_rpcs.sql`
3. `009_complete_supabase_replacement.sql`

> Never apply `007` after `009` without re-applying `008` and `009`. Never delete the TrueNAS `ix-postgres` dataset or run migrations without verified backups (`OFF_NAS_RESTORE_VERIFIED=1`).

---

## 3. Running Local PostgreSQL Tests (Offline)

With Docker Desktop running:

```powershell
cd LE-SOFT
npm run test:pg
```

`LE-SOFT/scripts/run-pg-tests.cjs` automatically:
1. Starts `postgres:17-alpine` (`LE-SOFT/docker-compose.test.yml`) on `127.0.0.1:55432`
2. Validates `TEST_POSTGRES_URL` points exclusively to loopback PostgreSQL database `lesoft_test`
3. Runs PostgreSQL integration specs (`tombstone-authorization`, `supabase-quota-rpc`, `inventory-decrement-idempotency`, etc.)
4. Tears down the ephemeral container and volume cleanly on exit

To run against an external local Postgres instance instead of letting the runner manage Docker:
```powershell
$env:LE_SOFT_TEST_PG_EXTERNAL = 'true'
$env:TEST_POSTGRES_URL = 'postgresql://lesoft_test:test-only-password@127.0.0.1:5432/lesoft_test'
npm run test:pg
```

---

## 4. Supabase Migrations Caution

`LE-SOFT/supabase/migrations/` contains historical migrations with duplicate version numbers (e.g., multiple `017_*`, `020_*`, `042_*` files). Do **not** run `supabase db reset` or unreviewed `supabase db push` against shared environments. For local Electron development, `npm run electron:dev` applies a controlled local schema snapshot under `%APPDATA%\LE-SOFT\development-supabase`.
