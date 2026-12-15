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
| **Local Dev PG + PostgREST Stack** | `LE-SOFT/docker-compose.dev.yml` | `postgres:17-alpine` + `postgrest/postgrest:v12.2.0` (`lesoft_dev`) | Loopback-only (`127.0.0.1:55433` / `127.0.0.1:3001`) local mirror of TrueNAS `069..094` + `007..009` + synthetic dev users (`npm run dev:db:up`) |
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

## 3. Local PostgreSQL + PostgREST Development Profile (Offline)

`LE-SOFT/docker-compose.dev.yml` and `LE-SOFT/scripts/dev-postgrest.cjs` provide a repeatable, loopback-only mirror of the production TrueNAS PostgREST contract (`authenticator` role, `PGRST_DB_ANON_ROLE=web_anon`, `nas_authenticated` JWT, and `erp_authenticate_operator` / `erp_validate_operator_session` / `erp_revoke_operator_session` / `portal_authenticate_staff` / `apply_inventory_decrement` RPCs):

```bash
cd LE-SOFT
npm run dev:db:up      # Starts PG 17 + applies 000 baseline, 069..094, 007..009, 010 portal RPC, 999 synthetic seed + starts PostgREST
npm run dev:db:status  # Verifies container health, web_anon=401, nas_authenticated=200, and all 5 RPC contracts
npm run dev:db:logs    # Prints recent PostgreSQL and PostgREST container logs
npm run dev:db:reset   # Destroys & recreates ONLY the isolated lesoft-dev Docker volume (never touches prod/staging)
npm run dev:db:down    # Stops local dev containers (preserves local dev volume)
npm run test:make:sync # Runs real Desktop (Electron ABI SQLite) <-> PostgREST <-> Docker PHP 8.3 Portal sync suite
```

Local development SQL assets:
- `LE-SOFT/database/dev/000_local_dev_roles_and_baseline.sql` — Idempotent local roles (`authenticator`, `web_anon`, `nas_authenticated`, etc.) and pre-069 baseline ERP/MAKE/HRM tables (including `make_orders`, `make_order_items`, `make_order_payments`, `make_order_versions`, `make_order_updates`, `make_order_alteration_log`, `notifications`).
- `LE-SOFT/database/dev/010_local_dev_portal_rpc.sql` — `SECURITY DEFINER` (`SET search_path = ''`) `public.portal_authenticate_staff(p_login, p_password, p_client_ip, p_gateway_ip)` RPC executing bcrypt verification inside PostgreSQL, rejecting `web_anon`/`anon`, and returning safe user columns only (never `password_hash` or `auth_id`).
- `LE-SOFT/database/dev/999_local_dev_seed.sql` — Deterministic synthetic-only fixtures (`Dev Superadmin Group`, `dev_admin`, `dev_sales`, `dev_sales2`, `dev_designer`, `dev_factory`, `dev_auditor`, `dev_inactive`, synthetic company/ledger groups, `DEV-MAKE-001` with linked & unlinked attributes, unpriced `DEV-2205` with `NULL` prices, and quarantined `2331` with `NULL` cost / `14670` sale). `dev-postgrest.cjs ensure-dev-accounts` provisions `dev_superadmin` with a random local-only password recorded in gitignored `LE-SOFT/.dev-credentials.local`. Production data and production password hashes are never copied into this profile.

See [`docs/MAKE_PORTAL_SYNC_CONTRACT.md`](MAKE_PORTAL_SYNC_CONTRACT.md) for the full MAKE/Portal synchronization contract and idempotency (`094_make_orders_outbox_idempotency.sql`) rules.

---

## 4. Running Local PostgreSQL Integration Tests (Offline)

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
