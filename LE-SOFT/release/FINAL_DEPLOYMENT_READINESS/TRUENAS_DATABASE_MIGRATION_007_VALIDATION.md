# TrueNAS Database, Migration 007 & 008 Validation, and PostgREST Role Cutover Rehearsal

**Target Database:** TrueNAS PostgreSQL `16.15` (`lesoft`) behind PostgREST `v12.2.0` (`lesoft-db-api-lesoft-db-api-1`)  
**Production Snapshot Tested:** `20261118_170145` (`%LOCALAPPDATA%\LE-SOFT\Phase1C3Backups\20261118_170145\`)  
**Live Migration Status:** **NOT APPLIED TO PRODUCTION** (`STAGING_VERIFIED`; `PRODUCTION_CUTOVER_PENDING`)  
**Automated E2E Suites:** `w4_db_007_validation.py` + `tests/security/migration-008-and-role-cutover.e2e.test.ts` (`5/5 PASS`) + `tests/integration/erp-modules-staging-workflow.e2e.test.ts` (`1/1 PASS`) + `tests/security/database-reconciliation.test.ts` (`4/4 PASS` loopback) + `tests/make/import-readiness-and-validation.test.ts` (`5/5 PASS`)

---

## 1. Verified Source Backup Integrity (`20261118_170145`)

| Artifact | Size (Bytes) | Verified SHA-256 |
|---|---|---|
| `lesoft_production_backup_20261118_170145.dump` | `400,830` | `c4064981a0ab09c5ed2cda0f0fc071437c20e19195efa3dfc020f0c0545b8f5e` |
| `lesoft_production_backup_20261118_170145.dump.toc` | `66,296` | `b7e08674d4a3c5034d771c5c0ea94c18e3e9a80c2337812142cb774106d00a0a` |
| `lesoft_globals_20261118_170145.sql` | `2,068` | `5a800ee4532f276a290c620714649614a545b3dcc4997154032b245d060065f1` |
| `phase1c5_live_audit_20261118_170145.txt` | `106,989` | `7e3c52735c5189a3ef5fd4a418a828c8ffdc4c5083fc82c20427c1e742c28144` |

---

## 2. Migration `007_transitional_postgrest_security.sql` Verification

- Sequential `001`–`007` replay on Nov 18 dump: **`7/7` PASS** (`110` tables total; `79` production tables / `675` rows preserved non-destructively).
- Anonymous surface closed: **`0` tables** accessible to `anon`, `web_anon`, `authenticated`, or `PUBLIC`; `0` public executable functions; `0` permissive public RLS policies.
- Under real `postgrest/postgrest:v12.2.0` (`PGRST_DB_ANON_ROLE=web_anon`, non-superuser `authenticator`):
  - Unauthenticated requests & bad/expired JWTs -> `401`; `role=anon` / `web_anon` JWT -> `403`.
  - `nas_authenticated`: direct `GET /users?select=id,password_hash`, `GET /users?select=auth_id`, `GET /app_license`, `GET /nas_client_registry`, `POST /user_groups`, `DELETE /billing_customers` -> **`403`**; safe CRUD & `portal_authenticate_staff` -> `200`/`201`/`204`.

---

## 3. Migration `008_scoped_admin_rpcs.sql` Validation (`Sec 3`)

[`database/postgresql/migrations/008_scoped_admin_rpcs.sql`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/database/postgresql/migrations/008_scoped_admin_rpcs.sql) (`62,098` B, SHA-256 `C0E685FE5842D2F24FB928777B4FC94098A384554B357FD662C4EEFE19300F56`) cleanly eliminates desktop `service_role` reliance under `007`:

1. **Structures Added:** `le_portal_private.erp_operator_sessions` (`token_hash` SHA-256 of 64-char volatile hex token, 8-hour TTL), `le_portal_private.auth_throttle`, private `erp_verify_password_hash` (normalizes bcrypt `$2b$`/`$2y$` -> `$2a$` for `extensions.crypt`), `erp_hash_password` (`gen_salt('bf', 10)`), `erp_require_session_actor`, and `erp_write_audit_log`.
2. **14 `SECURITY DEFINER` Scoped RPCs (`SET search_path = ''`, granted ONLY to `nas_authenticated, le_erp_runtime`, revoked from `PUBLIC`/`anon`/`web_anon`/`authenticated`):**
   - `erp_authenticate_operator` (sets HTTP `403` via `set_config('response.status', '403', true)` so brute-force lockouts in `auth_throttle` commit rather than rolling back!), `erp_revoke_operator_session`, `erp_verify_admin_password`, `erp_change_user_password`
   - `erp_create_user`, `erp_update_user` (self display-name update or superadmin full update), `erp_delete_user` (exception-safe child FK nullification)
   - `erp_create_user_group`, `erp_update_user_group`, `erp_delete_user_group`
   - `erp_delete_billing_customer` (admin/superadmin scoped unlink + cascade), `erp_kick_user_session`, `erp_get_device_sessions`, `erp_clear_database_section` (strictly enforces `IMMUTABLE_LEDGER_POLICY`)
3. **Empirical E2E Results (`migration-008-and-role-cutover.e2e.test.ts` — `5/5` PASS):**
   - Double idempotent application (`psql -v ON_ERROR_STOP=1` twice) -> **0 errors**.
   - Brute-force wrong-password lockouts commit HTTP `403` lockout after repeated failures; valid `$2b$` `bcryptjs` hashes authenticate cleanly.
   - Standard operator receives `403` on user/group creation, other-user password resets, billing customer delete, device session audit, session kick, and database clear, while self-password-change succeeds (`$2b$` verified).
   - Admin (non-superadmin) succeeds on `erp_delete_billing_customer` and `erp_get_device_sessions` and is blocked (`403`) from `superadmin`-only `erp_create_user` / group mutations / `erp_clear_database_section`.
   - Superadmin passes full lifecycle (`erp_create_user` -> `erp_update_user` -> `erp_delete_user` even with linked `notifications` row -> user group CRUD -> `erp_clear_database_section` returns `IMMUTABLE_LEDGER_POLICY` `403` -> `erp_revoke_operator_session` invalidates subsequent calls).
   - WordPress `portal_authenticate_staff` RPC remains `200` PASS cleanly post-`008`.

---

## 4. Sec 4 PostgREST Role Cutover Rehearsal (`admin` -> `authenticator`)

Executed end-to-end against restored Nov 18 backup + `007` + `008` + live `postgrest/postgrest:v12.2.0`:
1. Verified pre-cutover baseline (`PGRST_DB_URI` as superuser `admin`, `current_user = nas_authenticated` under JWT / `web_anon` unauth).
2. Configured `authenticator` (`NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`) with `GRANT web_anon, nas_authenticated TO authenticator`, switched PostgREST `PGRST_DB_URI` from `postgres://admin:...@pg:5432/lesoft` to `postgres://authenticator:...@pg:5432/lesoft`, and verified:
   - `session_user = authenticator` (non-superuser, `rolsuper = false`), switched to `current_user = web_anon` (unauthenticated -> `401`) or `current_user = nas_authenticated` (`200`).
   - Full `008` RPC suite + catalog + MAKE + WordPress RPCs pass identically after cutover.
3. Rehearsed clean rollback back to `admin` URI (`PGRST_DB_URI`) and verified immediate recovery.

---

## 5. Additional Database Suites Now 100% Green

- **`tests/make/import-readiness-and-validation.test.ts` (`5/5 PASS`):** Resolved the previous `seedBaseline()` missing `setval()` defect across `make_product_category_links`, `make_product_size_links`, `make_product_specifications`, and `make_product_specification_links`; all 5 tests (`Item 3`, `Item 4`, `Item 2 & 5`, `Option C Dry-Run`, `Directive 3` `302 -> 334` rows) pass cleanly against `truenas_db_staging` (`:54333`).
- **`tests/security/database-reconciliation.test.ts` (`4/4 PASS`):** Validated via isolated loopback Nov 18 PG 16 + `007` + `008` + `postgrest:v12.2.0` + `/rest/v1/` proxy (`272ms` post-final-edit).
