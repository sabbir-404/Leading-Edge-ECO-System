# Production Rollback Runbook — LE-SOFT (`1.9.2-rc.1`)

**Reconciled Date:** `2026-11-25` (`Asia/Dhaka` / UTC+06:00)  
**Target Environment:** TrueNAS SCALE (`100.88.85.6`) + Supabase Cloud (`ildkkgjrolcjijwfokek`) + Hostinger WordPress (`portal.leadingedge.com.bd`) + Pilot Desktop Workstation  
**Verified Rehearsal Evidence *(Disposable Docker Clone Only — Not Live Production)*:** `NOV25_E2E_AND_ROLLBACK_PASS=1` on isolated clone of `20261125_104018` (`PostgreSQL 16.15` + `postgrest:v12.2.0`)

---

## 1. Recovery Snapshots & Reversal Coverage Matrix (Every Cutover Gate)

| Cutover Gate | Pre-Cutover Snapshot | Deterministic Rollback Mechanism | Verified State |
|---|---|---|---|
| **Pre-Cutover DB (`Session 1`)** | `C:\Users\sabbi\AppData\Local\LE-SOFT\Phase1C5OperatorBackups\<ts>` + `/mnt/backup_pool/lesoft/pre_cutover_<ts>/` *(capture fresh `<ts>` at window start if writes occurred after `20261125_104018`)* | Verify `sha256sum -c MANIFEST_<ts>.sha256`, stop API/workers, restore verified globals + `.dump` via `pg_restore` into `lesoft` | Off-NAS `pg_restore` drill **`OFF_NAS_RESTORE_VERIFIED=1`** on temp copy of `20261125_104018` |
| **`ix-postgres` (`Session 2`)** | Preserved `/mnt/.ix-apps/app_mounts/postgres/data` (never deleted) + `/mnt/backup_pool/lesoft/ix_postgres_prestop_<ts>.tar.gz` + `.sha256` | Extract archive offline to `/tmp/` for inspection; only restart `ix-postgres` after changing its host port off `:5432` | Runbook sequence verified in `run-truenas-maintenance-session.ps1` (`STOPPED` poll before `tar`) |
| **Migrations `007` + `008` (`Session 2`)** | Explicit `BEGIN; ... COMMIT;` inside both SQL files + [`database/postgresql/rollback/007_and_008_rollback.sql`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/database/postgresql/rollback/007_and_008_rollback.sql) (`71742C1B...`) | Atomic `ROLLBACK` on error (`ON_ERROR_STOP=1`); post-commit SQL reversal via `007_and_008_rollback.sql` (reverses `008` RPCs/private tables & `007` policies while keeping `portal_authenticate_staff`) OR full Session 1 `pg_restore` | Rehearsed on disposable clone of Nov 25 backup (`false\|false\|true` verified `NOV25_E2E_AND_ROLLBACK_PASS=1`) |
| **PostgREST `authenticator` (`Session 2`)** | `0600` `~/.lesoft_private_snapshots/postgrest_precutover_<ts>.json` + `rollback_postgrest_<ts>.txt` | Restore pre-cutover `admin` `PGRST_DB_URI` in authoritative TrueNAS App / Compose config, **recreate** `lesoft-db-api-lesoft-db-api-1`, then run `docker kill -s USR1` | Documented `< 30s`; role switch & reverse verified in disposable Docker tests |
| **Storage & Pull Worker (`Session 3`)** | `/mnt/backup_pool/lesoft/nas-storage-server.js.bak_<ts>` & `nas-pull-replication-worker.cjs.bak_<ts>` | `cp -p` `.bak_<ts>` back over host scripts, restart containers, verify in-container `sha256sum` | Automated `.bak_<ts>` copy verified in `run-truenas-maintenance-session.ps1` |
| **Cloud Sync (`Session 4`)** | Prior Edge Function deployment history in `ildkkgjrolcjijwfokek` | Stop `truenas-cloud-sync-daemon` & revert `cloud-staff-admin-sync` in Supabase Dashboard (`ildkkgjrolcjijwfokek` ONLY — never `qqbmenzwhbdzliuzdbqk`) | TrueNAS PG rows remain unaffected on stop |
| **Cloudflare (`Session 5`)** | Existing `storage.lenas.me` Cloudflare Access config | Remove newly added `storage.lenas.me` Service Auth rule in Cloudflare Zero Trust | Instant policy revert |
| **WordPress (`Session 6`)** | `~/domains/portal.leadingedge.com.bd/private_backups/wp_backup_<ts>` (`plugins_<ts>.tar.gz`, `wp_db_<ts>.sql.gz`, `le_make_options_<ts>.json`) | `.\scripts\wp-portal-ops.ps1 -Mode RollbackLive -BackupTimestamp <ts> -ConfirmDeploy` + cache purge | `wp-portal-ops.ps1` PS 5.1 AST verified clean (`0` errors) |
| **Desktop Pilot (`Session 7`)** | Pre-install backup of `%APPDATA%\LESOFT` & `%APPDATA%\le-soft` + frozen [`LESOFT-Setup-1.9.2.exe`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/LESOFT-Setup-1.9.2.exe) (`FC0596C0...`) | Back up profile dirs, uninstall `1.9.2-rc.1`, install frozen `1.9.2`, restore saved profile dirs; rotate `PGRST_JWT_SECRET` + `NAS_JWT_SECRET_B64` if revoking tokens | Frozen `1.9.2` installer preserved byte-for-byte |

---

## 2. Critical Execution Caveats

1. **PostgREST Env Vars vs `SIGUSR1`:** Sending `docker kill -s USR1 lesoft-db-api-lesoft-db-api-1` reloads PostgREST **schema & database config cache ONLY** — it does **NOT** update `PGRST_DB_URI`. Both cutover and rollback of `PGRST_DB_URI` require updating the TrueNAS App / Compose definition and **recreating** the container.
2. **NSIS Upgrade & Uninstall Profile Behavior (`build/uninstall.nsh`):** `build/uninstall.nsh` (`FC8B0697...`) wraps `RMDir /r "$APPDATA\le-soft"` and registry deletions inside `${ifNot} ${isUpdated}` ... `${endIf}`, preserving workstation profiles during upgrades while removing `$APPDATA\le-soft` on manual uninstall. Because legacy installs may also hold config under `%APPDATA%\LESOFT`, always back up **both** `%APPDATA%\LESOFT` and `%APPDATA%\le-soft` before any uninstall or rollback.
