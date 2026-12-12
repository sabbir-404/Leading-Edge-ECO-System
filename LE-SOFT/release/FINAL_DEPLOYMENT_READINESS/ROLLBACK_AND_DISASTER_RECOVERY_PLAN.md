# Rollback & Disaster Recovery Plan — LE-SOFT ERP

**Updated:** `2026-11-25` (`Asia/Dhaka` / UTC+06:00)  
**Objective:** Restore production deterministically and safely if any defect or unexpected failure occurs during TrueNAS `ix-postgres` maintenance, Migrations `007`/`008`, PostgREST `admin -> authenticator` cutover, NAS worker/storage deployment, Cloud Auth sync deployment, WordPress rollout, or the Windows `1.9.2-rc.1` supervised pilot.

---

## 1. Mandatory Recovery Snapshots (Created Before Maintenance Mutations)

1. **PostgreSQL Authoritative Dump:** Baseline verified live backup `20261125_104018` (`C:\Users\sabbi\AppData\Local\LE-SOFT\Phase1C5OperatorBackups\20261125_104018` + `/mnt/backup_pool/lesoft/`), plus fresh pre-cutover interactive `pg_dump -Fc`, `pg_dumpall --globals-only`, `MANIFEST_<ts>.sha256`, and `OFF_NAS_RESTORE_VERIFIED.json` if production writes occurred after `10:40`.
2. **Deterministic SQL Reversal (`007` + `008`):** Verified [`database/postgresql/rollback/007_and_008_rollback.sql`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/database/postgresql/rollback/007_and_008_rollback.sql) (`4,170` B, SHA-256 `71742C1B494F7D357BBD24D16B62C089C4E22B5A0541969ABDE63848FFDC70D9`), tested end-to-end against Nov 25 backup clone `20261125_104018` (`NOV25_E2E_AND_ROLLBACK_PASS=1`) — cleanly reverses `008` RPCs/private tables and `007` RLS while preserving pre-existing `le_portal_private.portal_authenticate_staff`.
3. **TrueNAS `ix-postgres` Static Archive:** `/mnt/backup_pool/lesoft/ix_postgres_prestop_<ts>.tar.gz` + `.sha256` created **after** stopping `ix-postgres` (dataset preserved untouched, never deleted).
4. **PostgREST Container Spec Snapshot:** Pre-cutover `rollback_postgrest_<ts>.txt` (`0600`) capturing `admin` `PGRST_DB_URI`.
5. **NAS Storage & Worker Backups:** `/mnt/backup_pool/lesoft/nas-storage-server.js.bak_<ts>` & `nas-pull-replication-worker.cjs.bak_<ts>` + SHA-256.
6. **WordPress Snapshot:** Pre-deploy tarball of `wp-content/plugins/` on Hostinger + `wp_db_<ts>.sql.gz` + `le_make_options_<ts>.json` (`0700`/`0600` outside web root).
7. **Desktop Pilot Snapshot:** Preserved baseline `release/LESOFT-Setup-1.9.2.exe` (`FC0596C0F21899000E8D9799339B2F91DA7779B30C75BDC87111F156784788D8`) + workstation `%APPDATA%\LESOFT` & `%APPDATA%\le-soft` profile backup.

---

## 2. Subsystem Rollback Procedures

### A. PostgREST Role Cutover Rollback (`authenticator -> admin`, < 30s)
> **Critical Technical Note:** `docker kill -s USR1 lesoft-db-api-lesoft-db-api-1` reloads PostgREST **schema and database config cache ONLY** — it does **NOT** change `PGRST_DB_URI`! Rolling back `PGRST_DB_URI` requires updating the authoritative compose/TrueNAS app configuration and **recreating the container**:
1. Restore saved pre-cutover `PGRST_DB_URI` in the authoritative `lesoft-db-api` compose/TrueNAS App config.
2. Recreate container via inspected TrueNAS App / Compose path, then run `docker kill -s USR1 lesoft-db-api-lesoft-db-api-1`.
3. Verify `SELECT usename, application_name FROM pg_stat_activity WHERE application_name LIKE 'PostgREST%';` and confirm legacy requests succeed.

### B. Database Migration Rollback (`007` / `008`)
- Both `007_transitional_postgrest_security.sql` and `008_scoped_admin_rpcs.sql` execute inside explicit SQL transactions (`BEGIN; ... COMMIT;`), so any failure under `psql -v ON_ERROR_STOP=1` rolls back atomically.
- If reversal is needed post-commit:
  - **Preferred Forward Fix:** Grant targeted permission or patch the specific `SECURITY DEFINER` RPC and send `docker kill -s USR1 lesoft-db-api-lesoft-db-api-1`.
  - **Surgical SQL Reversal:** Execute [`database/postgresql/rollback/007_and_008_rollback.sql`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/database/postgresql/rollback/007_and_008_rollback.sql) via `psql -v ON_ERROR_STOP=1` after ensuring PostgREST role compatibility (`portal_authenticate_staff` stays intact).
  - **Full Recovery Point Restore:** Stop `lesoft-db-api-lesoft-db-api-1`, `lesoft-nas-pull-worker`, and `lesoft-truenas-cloud-sync`; verify `sha256sum -c MANIFEST_<ts>.sha256`; capture a diagnostic snapshot first; restore verified globals + `.dump` via `pg_restore` into `lesoft`; start services cleanly.

### C. NAS Storage Server, Pull Worker & Cloud Sync Rollback
- Restore `nas-storage-server.js.bak_<ts>` / `nas-pull-replication-worker.cjs.bak_<ts>`, restart `lesoft-storage-lesoft-storage-1` / `lesoft-nas-pull-worker`, and verify in-container `sha256sum`.
- Stop `truenas-cloud-sync-daemon` and revert `cloud-staff-admin-sync` version in Supabase Dashboard (`ildkkgjrolcjijwfokek` only).

### D. Infrastructure (`ix-postgres`), WordPress & Workstation Rollback
- **`ix-postgres` Recovery:** Mount/dataset remains untouched; extract `ix_postgres_prestop_<ts>.tar.gz` to `/tmp/` for inspection, or only call `sudo midclt call app.start ix-postgres` after changing its host port off `:5432`.
- **WordPress Portal Rollback:** Run `.\scripts\wp-portal-ops.ps1 -Mode RollbackLive -BackupTimestamp <ts> -ConfirmDeploy` and purge LiteSpeed/WP caches.
- **Desktop Pilot Rollback:** Note that [`build/uninstall.nsh`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/build/uninstall.nsh) (`FC8B0697...`) now wraps `$APPDATA\le-soft` & registry deletion inside `${ifNot} ${isUpdated}` ... `${endIf}`, preserving workstation profiles during NSIS in-place upgrades while full manual uninstall removes `$APPDATA\le-soft`. Always back up `%APPDATA%\LESOFT` & `%APPDATA%\le-soft` before uninstalling `1.9.2-rc.1`, then install `LESOFT-Setup-1.9.2.exe` (`FC0596C0...`) and restore the profile backup.
