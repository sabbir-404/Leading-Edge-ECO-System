# LE-SOFT + Leading Edge Portal — Operator Execution Guide

**Document Status:** Ready for Operator Execution (`PRODUCTION_CUTOVER_PENDING`)  
**Workspace:** `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT` (`chore/phase1c4-jwt-fail-closed`)  
**Authoritative Portal URL:** `https://portal.leadingedge.com.bd` *(Do **NOT** use `portal.leadinged.ge.com.bd`, which resolves `NXDOMAIN`)*  

---

## Session 1: Narrowly Scoped Operator First Step (`KeyCheck` + `Backup` + `Off-NAS Restore`, `BLK-01` / `BLK-08`)

> [!IMPORTANT]
> - Stop immediately after verifying **Step S1.3**. Do **NOT** execute `IxPostgres`, `Migrate`, `Authenticator`, `Workers`, or `MintPilotJwt`, and do **NOT** modify live PostgREST containers until the fresh backup + genuine PostgreSQL off-NAS restore receipt passes and the maintenance window is opened.
> - **Freshness Requirement:** Baseline `20261125_104018` (`OFF_NAS_RESTORE_VERIFIED=1`) reflects `2026-11-25 10:40`. If any production writes occurred since `2026-11-25 10:40`, re-run `-Phase Backup` cleanly at maintenance start before Session 2.

### Step S1.1 — Confirm Fixed JWT Key Checker & Check Compatibility
Verify [run-truenas-jwt-key-check.ps1](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/run-truenas-jwt-key-check.ps1) SHA-256 (`cde06a340c96973b22d7651655d495a77bcc16de49d19d33d51248fedc96ce15`) and run interactively (type your own `sudo` password at the terminal prompt; never store passwords or pass `--secret`/`sudo -S`):
```powershell
Set-Location 'F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT'
.\scripts\run-truenas-jwt-key-check.ps1
```
**Required output:** Exact line **`JWT_SIGNING_KEYS_MATCH`**. If `JWT_SIGNING_KEYS_MISMATCH` or `JWT_SIGNING_KEY_UNAVAILABLE` appears, stop (`NO-GO`).

### Step S1.2 — Capture Fresh TrueNAS PostgreSQL Backup & Verify Genuine Off-NAS Restoration
Start Docker Desktop in the interactive Windows desktop session (`BLK-08`) and verify `docker info`, then run:
```powershell
.\scripts\run-truenas-maintenance-session.ps1 -Phase Backup -CompatibilityVerified
```
This phase:
1. Confirms `lesoft-postgres` readiness plus live database identity (`lesoft`), user (`admin`), and PostgreSQL version (`current_database()`/`version()`) interactively (`ssh -tt` + `sudo -v`).
2. Captures `lesoft_globals_<ts>.sql` (`umask 077` from creation, zero contents printed), `lesoft_production_backup_<ts>.dump`, and `lesoft_production_backup_<ts>.dump.toc` cleanly inside `/mnt/backup_pool/lesoft/pre_cutover_<ts>/` (`0700`/`0600`), verifies `test -s` and `sha256sum -c`.
3. Downloads all `4` named artifacts to `%LOCALAPPDATA%\LE-SOFT\Phase1C5OperatorBackups\<ts>` and checks non-zero sizes + all manifest SHA-256 digests.
4. Clears any prior receipt, launches an isolated (`--network none`, `--tmpfs /var/lib/postgresql/data:rw,mode=0700`, zero published ports) disposable `postgres:16-alpine` (`16.15`) container, applies filtered globals with `ON_ERROR_STOP=1` (secret-redacted errors), runs **`pg_restore --exit-on-error`**, verifies schema/table counts against `.dump.toc`, `pg_constraint`, `pg_indexes`, and `22` core business tables, tears down only that disposable container (`docker rm -fv`), and writes `OFF_NAS_RESTORE_VERIFIED.json`.

### Step S1.3 — Inspect & Confirm Restore Receipt (STOP GATE)
Confirm output printed **`OFF_NAS_RESTORE_VERIFIED=1`** and verify the generated receipt (or re-run standalone if Docker was offline during download):
```powershell
# Re-run genuine restore check if needed against a specific backup folder:
# .\scripts\run-truenas-maintenance-session.ps1 -Phase VerifyBackupRestore -BackupDir "$env:LOCALAPPDATA\LE-SOFT\Phase1C5OperatorBackups\<ts>"
Get-Content (Get-ChildItem "$env:LOCALAPPDATA\LE-SOFT\Phase1C5OperatorBackups" | Sort-Object Name -Descending | Select-Object -First 1 -ExpandProperty FullName | Join-Path -ChildPath 'OFF_NAS_RESTORE_VERIFIED.json')
```
**Pause here** and confirm results before proceeding to Session 2 cutover phases below.

---

## Session 2: Ordered TrueNAS Cutover Sequence (`BLK-01`, Maintenance Window Only)

All Session 2 phases enforce `Assert-VerifiedBackupReceipt` (rejecting checksum-only backups missing `OFF_NAS_RESTORE_VERIFIED.json`) and halt immediately on any non-zero SSH, SCP, Docker, or SQL exit code.

1. **Inspect, Stop & Safely Archive `ix-postgres` (Ordered):**
   ```powershell
   .\scripts\run-truenas-maintenance-session.ps1 -Phase IxPostgres
   ```
   Verifies `lesoft-postgres` healthy, stops `ix-postgres` via `midclt call app.stop ix-postgres`, polls until `STOPPED`, archives `/mnt/.ix-apps/app_mounts/postgres/data` to `/mnt/backup_pool/lesoft/ix_postgres_prestop_<ts>.tar.gz`, verifies `.sha256` (dataset preserved).
2. **Apply Migrations 007 -> 008 Atomically:**
   Verify local hashes (`007`: `9dea9720ed21301d4cc5506cb2df26566c7a8887976426a8612c0406138573cb`, `008`: `c0e685fe5842d2f24fb928777b4fc94098a384554b357fd662c4eefe19300f56`; deterministic rollback SQL [`database/postgresql/rollback/007_and_008_rollback.sql`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/database/postgresql/rollback/007_and_008_rollback.sql): `71742c1b494f7d357bbd24d16b62c089c4e22b5a0541969abde63848ffdc70d9`), then:
   ```powershell
   .\scripts\run-truenas-maintenance-session.ps1 -Phase Migrate
   ```
   Verifies remote checksums, stops `lesoft-nas-pull-worker` cleanly, applies self-contained `007` then `008` (`psql -v ON_ERROR_STOP=1`), and confirms roles `authenticator`, `web_anon`, `nas_authenticated`.
3. **PostgREST `authenticator` Transition Preparation (No Auto-Restart):**
   ```powershell
   .\scripts\run-truenas-maintenance-session.ps1 -Phase Authenticator
   ```
   Verifies `007`/`008` roles on `lesoft-postgres`, captures a `umask 077` pre-cutover snapshot + rollback guide (`rollback_postgrest_<ts>.txt`), sets `authenticator` password via PostgreSQL `\getenv auth_pw AUTH_PW` + `\gexec`, and writes private `0600` `PGRST_DB_URI` instructions without touching live PostgREST containers automatically. Apply in TrueNAS UI/compose during cutover, `docker kill -s USR1 lesoft-db-api-lesoft-db-api-1`, verify `pg_stat_activity` + anon `401` / authorized `200` checks, and shred temporary `~/.lesoft_private_snapshots/` files.
4. **Deploy Hardened Storage Server & Pull Replication Worker:**
   ```powershell
   .\scripts\run-truenas-maintenance-session.ps1 -Phase Workers -PostgrestAuthVerified
   ```
   Verifies PostgREST actively connects as `authenticator` in `pg_stat_activity`, backs up existing files, deploys `nas-storage-server.js` (`6de56f7ee4e09497534a0b8bcedc1632454e7f313e297264b1c3d2c89545cb81`) and `nas-pull-replication-worker.cjs` (`d4f350ceec902fa6ea3d5301a4fa71f0e4d355090e0eaf0a1729c064412e2f43`), restarts `lesoft-nas-pull-worker` and `lesoft-storage-lesoft-storage-1`, confirms in-container SHA-256 and `/health`.
5. **Mint Scoped Workstation Pilot JWT (`ws-pilot-01`):**
   ```powershell
   .\scripts\sign-and-stage-pilot.ps1 -Mode PilotPreflight -PilotUserDataDir "$env:APPDATA\LESOFT"
   .\scripts\run-truenas-maintenance-session.ps1 -Phase MintPilotJwt -WorkstationId ws-pilot-01 -TtlDays 30 -MigrationsApplied -PostgrestAuthVerified -PilotPreflightVerified
   ```
   Blocks unless backup receipt + key parity + migrations + PostgREST auth + pilot preflight are all confirmed.

---

## Cloudflare Access `storage.lenas.me` Remediation (`BLK-03`)

- **Observed Block:** `https://storage.lenas.me/health` with WordPress configured `CF-Access-Client-Id` + `CF-Access-Client-Secret` returns **HTTP `403 Cloudflare Access Forbidden`** (`App AUD: f7396a5756561321141f2a4ed04bff96581921e4034f9955eacce52ac0aa3e77`).
- **Required Action:** In Cloudflare Zero Trust -> **Access** -> **Applications** -> `storage.lenas.me`, add a **Service Auth** policy matching the Hostinger WordPress Service Token ID (`le_make_cf_client_id`, matching `db.lenas.me`). Do **not** bypass or disable Access or expose `storage.lenas.me` publicly.
- **Verification from Hostinger SSH:**
  ```bash
  ssh -i ~/.ssh/github_portal_deploy -p 65002 u844765482@82.112.228.8 "wp eval '\$c = LEMakeNasDbClient::get_instance(); \$r = wp_remote_get(\"https://storage.lenas.me/health\", [\"headers\"=>[\"CF-Access-Client-Id\"=>get_option(\"le_make_cf_client_id\"),\"CF-Access-Client-Secret\"=>\$c->get_cf_secret()]]); echo \"CODE=\".wp_remote_retrieve_response_code(\$r).\"\\n\";' --path=\$HOME/domains/portal.leadingedge.com.bd/public_html"
  ```

---

## Supabase Project `ildkkgjrolcjijwfokek` Recovery & Cloud Sync (`BLK-02`)

> [!CAUTION]
> Operate strictly against `--project-ref ildkkgjrolcjijwfokek` (`https://ildkkgjrolcjijwfokek.supabase.co`). **NEVER** modify, deploy to, or run SQL against unrelated workspace MCP project `qqbmenzwhbdzliuzdbqk`. Preserve all pending order/file queues.

1. Resolve the `402 exceed_egress_quota` billing/usage restriction on `ildkkgjrolcjijwfokek` in Supabase Dashboard and verify read availability:
   ```bash
   curl -sS -o /dev/null -w "HTTP=%{http_code}\n" "https://ildkkgjrolcjijwfokek.supabase.co/rest/v1/make_product_colors?select=id&limit=0" -H "apikey: <ANON_KEY>" -H "Authorization: Bearer <ANON_KEY>"
   ```
2. Authenticate CLI and deploy `cloud-staff-admin-sync` with server-side secret (`x-sync-service-token`, never exposed to Electron or WordPress):
   ```powershell
   $env:SUPABASE_ACCESS_TOKEN = '<operator_personal_access_token>'
   npx supabase link --project-ref ildkkgjrolcjijwfokek
   npx supabase secrets set --project-ref ildkkgjrolcjijwfokek "CLOUD_SYNC_INTERNAL_SECRET=<64-hex-secret>"
   npx supabase functions deploy cloud-staff-admin-sync --project-ref ildkkgjrolcjijwfokek
   ```
3. Configure `scripts/truenas-to-supabase-sync-daemon.cjs` on TrueNAS with `chmod 0600` server-side env (`TRUENAS_PG_*`, `CLOUD_AUTH_SYNC_FUNCTION_URL`, `CLOUD_SYNC_INTERNAL_SECRET`, `SUPABASE_ANON_KEY`) and test one cycle (`node scripts/truenas-to-supabase-sync-daemon.cjs --once`) before starting `--daemon`.

---

## WordPress Portal Backup, Deploy, Verification & Rollback (`portal.leadingedge.com.bd`, `BLK-04`)

- **Verified Patches (`Dev-Leading-Edge` Working Tree vs Clean `3b04f32e`):**
  - Against current `F:\Repository\Dev-Leading-Edge` working tree (`16` uncommitted entries, `core.autocrlf true` or `--ignore-whitespace` on CRLF `tests/bootstrap.php`): [`PROPOSED_WP_PORTAL_HARDENING.patch`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/PROPOSED_WP_PORTAL_HARDENING.patch) (`20,438` B, SHA-256 `446939373e26469f7027f685909c1c8c88705256279eb02d88e607dbb6683eb3`) applies cleanly (`exit 0`) and passes Docker `PHP 8.3.36` (`gd`) PHPUnit **`OK (204 tests, 1037 assertions)`**.
  - Against clean commit `3b04f32e` (`git archive`): [`PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch) (`73,042` B, SHA-256 `4e87d5df2fb3b21ebfa86b55db6d6fcd99e2fceb7ae1fd119265606483e2b0e5`) applies cleanly (`exit 0`) and passes Docker `PHP 8.3.36` (`gd`) PHPUnit **`OK (192 tests, 959 assertions)`**.
  - Do **not** modify `F:\Repository\Dev-Leading-Edge` directly without repo owner reconciliation.
- **1. Preflight & Local Drill (Read-Only):**
  ```powershell
  .\scripts\wp-portal-ops.ps1 -Mode Preflight
  .\scripts\wp-portal-ops.ps1 -Mode StageAndVerifyLocal
  ```
- **2. Pre-Deploy Production Backup (Hostinger):**
  ```powershell
  .\scripts\wp-portal-ops.ps1 -Mode BackupLive
  ```
  Captures `plugins_<ts>.tar.gz` + `.sha256`, `wp_db_<ts>.sql.gz`, and `le_make_options_<ts>.json` inside `~/domains/portal.leadingedge.com.bd/private_backups/wp_backup_<ts>` (`0700`/`0600`). Record `<ts>`.
- **3. Staging/Maintenance Build & Deployment Package (zero edits to `Dev-Leading-Edge`):**
  Pack isolated patched `le-make-sales-portal` bundle in `%TEMP%` with `PROPOSED_WP_PORTAL_HARDENING.patch` (or `HEAD_3b04f32e` if starting from clean `3b04f32e`), verify `sha256sum` & PHPUnit, extract into `wp-content/plugins` during approved maintenance window, remove temp folder.
  After extraction, encrypt plaintext `le_make_cf_client_secret` via **WP Admin -> LE Make Portal Settings -> Save Changes** and flush caches (`wp cache flush && wp litespeed-purge all`).

---

## Windows Code Signing, NSIS VM Acceptance & Pilot Workstation (`BLK-05` / `BLK-09`)

- Rebuilt RC1 installer [`LESOFT-Setup-1.9.2-RC1.exe`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/LESOFT-Setup-1.9.2-RC1.exe): `182,737,122` B, SHA-256 `3EED9FE917FA142E214E7BC5163CD2E554FE6C9297AF22E0CE3D94D073827CD4` (`NotSigned`; preserves `$APPDATA\le-soft` across updates via `build/uninstall.nsh` `${ifNot} ${isUpdated}`).
- **Release Acceptance Gap (`BLK-09`):** Because NSIS `$APPDATA` resolves Win32 `SHGetFolderPath` (ignoring `$env:APPDATA` overrides), `build/uninstall.nsh` removes `$APPDATA\le-soft` and legacy keys on full uninstall (`${ifNot} ${isUpdated}`), and this host contains live `%APPDATA%\LESOFT` / `%APPDATA%\le-soft` without Hyper-V VMs or Windows Sandbox, complete the 7-step disposable Windows VM lifecycle check (`1.9.2` -> `1.9.2-rc.1` upgrade, data preservation, launch, clean uninstall) before broad desktop rollout.
- `.\scripts\sign-and-stage-pilot.ps1 -Mode Audit`
- `.\scripts\sign-and-stage-pilot.ps1 -Mode Sign -CertificateThumbprint <CERT_THUMBPRINT>` *(once organizational code-signing cert is installed)*
- `.\scripts\sign-and-stage-pilot.ps1 -Mode PilotPreflight -PilotUserDataDir "$env:APPDATA\LESOFT"`
