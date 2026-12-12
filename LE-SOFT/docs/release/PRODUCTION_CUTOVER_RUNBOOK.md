# LE-SOFT 1.9.2-rc.1 Production Cutover Runbook

> [!CAUTION]
> **DO NOT EXECUTE WITHOUT AUTHORIZED MAINTENANCE APPROVAL.**
> Current release decision: **`PRODUCTION_CUTOVER_PENDING / NO-GO`**.
> This runbook governs the planned staged cutover once Authenticode signing (`BLK-05`), disposable Windows VM lifecycle (`BLK-09`), infrastructure hardening (`BLK-07`/`BLK-08`), cloud prerequisites (`BLK-02`/`BLK-03`), and operator maintenance authorization are satisfied. Zero production commands have been executed.

- **Date:** 2026-11-27 *(updated with Phase 2 TrueNAS & Infrastructure audits)*
- **Workspace:** `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT` (`chore/phase1c4-jwt-fail-closed`)
- **Authoritative Scripts & Migrations Referenced:**
  - [scripts/run-truenas-maintenance-session.ps1](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/run-truenas-maintenance-session.ps1) (`KeyCheckOnly`, `Backup`, `VerifyBackupRestore`, `IxPostgres`, `Migrate`, `Authenticator`, `Workers`, `MintPilotJwt`)
  - [scripts/run-truenas-jwt-key-check.ps1](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/run-truenas-jwt-key-check.ps1)
  - [scripts/wp-portal-ops.ps1](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/wp-portal-ops.ps1) (`Preflight`, `StageAndVerifyLocal`, `BackupLive`, `DeployLive`, `RollbackLive`)
  - [scripts/sign-and-stage-pilot.ps1](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/sign-and-stage-pilot.ps1) (`Audit`, `Sign`, `PilotPreflight`)
  - [scripts/tally-offsite-backup.ps1](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/tally-offsite-backup.ps1)
  - `scripts/mint-workstation-nas-jwt.cjs`, `scripts/nas-storage-server.js`, `scripts/nas-pull-replication-worker.cjs`, `scripts/truenas-to-supabase-sync-daemon.cjs`
  - `database/postgresql/migrations/007_transitional_postgrest_security.sql`, `database/postgresql/migrations/008_scoped_admin_rpcs.sql`, `database/postgresql/rollback/007_and_008_rollback.sql`
- **Phase 2 Handoff Guides & Companion Runbooks:**
  - [CODE_SIGNING_OPERATOR_GUIDE.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/docs/release/CODE_SIGNING_OPERATOR_GUIDE.md) (`BLK-05`)
  - [WINDOWS_VM_QA_EXECUTION_GUIDE.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/docs/release/WINDOWS_VM_QA_EXECUTION_GUIDE.md) (`BLK-09`)
  - [WORKSTATION_ENCRYPTION_PROVISIONING_GUIDE.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/docs/release/WORKSTATION_ENCRYPTION_PROVISIONING_GUIDE.md) (`BLK-11`)
  - [WORDPRESS_HARDENING_DEPLOYMENT_GUIDE.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/docs/release/WORDPRESS_HARDENING_DEPLOYMENT_GUIDE.md) (`BLK-04`)
  - [CLOUD_SERVICE_PREREQUISITES.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/docs/release/CLOUD_SERVICE_PREREQUISITES.md) (`BLK-02`, `BLK-03`)
  - [PRE_DEPLOYMENT_OPERATOR_RUNBOOK.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/PRE_DEPLOYMENT_OPERATOR_RUNBOOK.md)
  - [TRUENAS_INFRASTRUCTURE_HARDENING_RUNBOOK.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/TRUENAS_INFRASTRUCTURE_HARDENING_RUNBOOK.md)
  - [ROLLBACK_AND_DISASTER_RECOVERY_PLAN.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/ROLLBACK_AND_DISASTER_RECOVERY_PLAN.md)
  - [POST_DEPLOYMENT_VERIFICATION_CHECKLIST.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/POST_DEPLOYMENT_VERIFICATION_CHECKLIST.md)

---

## Audit of Existing TrueNAS Maintenance Scripts & Legacy Runbooks (`BLK-01` & `BLK-10`)

Inspection of [scripts/run-truenas-maintenance-session.ps1](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/run-truenas-maintenance-session.ps1) (lines 1–893), `PRE_DEPLOYMENT_OPERATOR_RUNBOOK.md`, and `TRUENAS_INFRASTRUCTURE_HARDENING_RUNBOOK.md` identified the following concrete gaps and operator guardrails that **must** be respected during cutover:

| Area | Audited Finding (Verified Against Source) | Mandatory Operator Mitigation |
|---|---|---|
| **1. Stale Hashes in Older Runbooks** | `PRE_DEPLOYMENT_OPERATOR_RUNBOOK.md` still references old `LESOFT-Setup-1.9.2-RC1.exe` (`3EED9FE9...`, `182,737,122` B) and an older `20,438`-B WP patch (`44693937...`), while `TRUENAS_INFRASTRUCTURE_HARDENING_RUNBOOK.md` cites an older hash (`32C65947...`) for `run-truenas-jwt-key-check.ps1`. | Always verify hashes against the active 79-entry [ARTIFACT_AND_PATCH_MANIFEST.sha256](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/ARTIFACT_AND_PATCH_MANIFEST.sha256) (`83b41983...` RC1, `cde06a34...` key check, `81712961...` WP HEAD patch, `5e44810e...` WP DEV patch). |
| **2. Quiescence Gap During `Migrate`** | `-Phase Migrate` (`line 664-666`) stops `lesoft-nas-pull-worker` if active, but does **not** pause `lesoft-db-api-lesoft-db-api-1` (PostgREST) or `truenas-cloud-sync-daemon`, and leaves `lesoft-nas-pull-worker` stopped until Session 3 `-Phase Workers`. | Announce portal & desktop maintenance quiescence (Session 0/1) before `-Phase Migrate`, keep `lesoft-nas-pull-worker` stopped until `-Phase Workers`, and confirm PostgREST cutover before restarting workers. |
| **3. Manual PostgREST Cutover Gap & On-Disk URI File (`Authenticator`)** | `-Phase Authenticator` (`lines 715-743`) changes live `authenticator` DB password (`ALTER ROLE authenticator ...`) immediately inside `lesoft-postgres` and writes the URL-encoded password URI to `$HOME/.lesoft_private_snapshots/pgrst_uri_instructions.txt`, relying on the operator to edit TrueNAS App/Compose manually and run `SIGUSR1`. No automated post-edit verification phase exists in the script. | Have TrueNAS App/Compose UI open **before** running `-Phase Authenticator`; update `PGRST_DB_URI`, force-recreate container, run `SIGUSR1`, empirically run live `pg_stat_activity` + `401`/`403`/`200` checks before setting `-PostgrestAuthVerified`, and immediately remove (`shred -u` / `rm -f`) `~/.lesoft_private_snapshots/pgrst_uri_instructions.txt` & snapshot JSON once verified. |
| **4. Missing `truenas-to-supabase-sync-daemon.cjs` in `Workers`** | `-Phase Workers` (`lines 747-827`) uploads and verifies ONLY `nas-storage-server.js` (`6de56f7e...`) and `nas-pull-replication-worker.cjs` (`d4f350ce...`); it does **not** deploy `scripts/truenas-to-supabase-sync-daemon.cjs` (`eadc32ea...`), and requires `/mnt/data_pool/lesoft/lesoft-storage/nas-storage-server.js` + `/mnt/data_pool/lesoft/nas-pull-replication-worker.cjs` to already exist on host. | Deploy `truenas-to-supabase-sync-daemon.cjs` separately per [CLOUD_SERVICE_PREREQUISITES.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/docs/release/CLOUD_SERVICE_PREREQUISITES.md) after `BLK-02` quota clearance & Session 1 completion. |
| **5. `backup_pool` Capacity & Docker Engine Check Timing** | `-Phase Backup` writes dumps to `/mnt/backup_pool/lesoft/pre_cutover_$ts` (`49.9 GiB` free Nov 25, same physical chassis) and `-Phase IxPostgres` archives to `/mnt/backup_pool/lesoft/ix_postgres_prestop_$ts.tar.gz` **without** pre-checking `df` free threshold in remote bash; Docker Desktop offline (`BLK-08`) aborts step `[4/4]` `pg_restore` drill **after** remote backup finishes. | Verify `docker info` locally (`BLK-08`) AND confirm `df -h /mnt/backup_pool` free headroom (`>= 5 GiB`) **before** starting `-Phase Backup`. |
| **6. No Automated `-Phase Rollback`** | `run-truenas-maintenance-session.ps1` only implements forward phases (`KeyCheckOnly` .. `MintPilotJwt`); it has no automated `-Phase Rollback`. | Follow the exact manual rollback commands recorded in **Session 1/3/4/5 Rollback Procedures** and `ROLLBACK_AND_DISASTER_RECOVERY_PLAN.md`. |
| **7. `VerifyBackupRestore` vs `CompatibilityVerified` Gate Clarity** | `-Phase Backup` (`line 515`) invokes `Invoke-KeyParityGate` unless `-CompatibilityVerified` is passed; operator must run `-Phase KeyCheckOnly` (or `run-truenas-jwt-key-check.ps1`) **first** to earn `-CompatibilityVerified`. | Always run standalone `KeyCheckOnly` first, observe `JWT_SIGNING_KEYS_MATCH`, and confirm `OFF_NAS_RESTORE_VERIFIED.json` exists prior to `IxPostgres` / `Migrate` / `Authenticator`. |

---

## Prioritized Infrastructure Hardening Plan (`BLK-07` & `BLK-08`)

Live measurements preserved unmodified from read-only TrueNAS diagnostics (`phase1c5_live_audit_20261118_170145.txt`, Nov 21/25 checks):

| Priority | Item | Observed Live Risk State | Safe Maintenance Plan (Execute Only With Approval) |
|---|---|---|---|
| **P0 (Session 1)** | **`ix-postgres` Crash Loop** (`BLK-07`) | `ix-postgres-postgres-1` (`postgres:18.4-trixie`, prior `RestartCount=20654`, competing on `:5432`) consumes CPU/I/O/memory alongside healthy `lesoft-postgres`. | Run `-Phase IxPostgres`: verify `lesoft-postgres` healthy, `sudo midclt call app.stop ix-postgres`, confirm `STOPPED`, archive `/mnt/.ix-apps/app_mounts/postgres/data` to `/mnt/backup_pool/lesoft/` with `sha256sum -c` (**never delete dataset**). |
| **P0 (Session 0/1)** | **Docker Desktop Reliability (`BLK-08`)** | Currently running (`Docker 29.6.2`, `OSType=linux`), but Windows user-session Docker Desktop does not auto-recover silently across headless reboots, blocking off-NAS `VerifyBackupRestore`. | Require explicit `docker info` + container start verification in Session 0 before every backup/restore check, and keep a tested secondary PG 16 CLI restore host available. |
| **P0 (Ongoing / Daily)** | **Offsite Backup Reliability** (`BLK-07`) | `backup_pool` (`460 GiB` single-disk vdev, `49.9 GiB` free Nov 25) resides **inside the same physical chassis** as `data_pool`. | Automate off-NAS replication of `pg_dump -Fc`, `globals.sql`, `.toc`, `MANIFEST_<ts>.sha256`, `/mnt/data_pool/lesoft/lesoft-storage/uploads`, and `Tallydata` via [scripts/tally-offsite-backup.ps1](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/tally-offsite-backup.ps1) (read-only share opening + SHA-256 `MANIFEST.json`), prune old `backup_pool` retention safely after off-NAS verification, and schedule weekly `-Phase VerifyBackupRestore`. |
| **P1 (Immediate Tuning + Hardware Window)** | **TrueNAS RAM Pressure & `0 B` Swap** (`BLK-07`) | `7.6 GiB` RAM total, `7.0 GiB` used, `418 MiB` free, **`543–616 MiB` available**, **`Swap: 0B`** (high OOM kill risk for `lesoft-postgres` / `postgrest` / Node workers). | 1) Immediate: stopping `ix-postgres` reclaims churn overhead; set explicit ZFS `zfs_arc_max` cap (`<= 2–3 GiB` while at `7.6 GiB`) and container memory limits.<br>2) Hardware window: expand TrueNAS RAM to **`>= 16–32 GiB` ECC** and evaluate safe TrueNAS SCALE swap/headroom. |
| **P1 (Electrical Window)** | **Inactive UPS / `NUT` Services** (`BLK-07`) | `nut-server`, `nut-monitor`, and `nut-driver` systemd services **`inactive`** (risks abrupt power loss corruption on striped ZFS & `lesoft-postgres`). | Connect UPS telemetry (USB/HID/SNMP), enable & configure `NUT` in TrueNAS **System -> Services -> UPS**, confirm `upsc` battery telemetry, and run a planned on-battery graceful shutdown test. |
| **P2 (Planned Storage Rebuild)** | **Unmirrored Striped `data_pool` & Single-Disk `backup_pool`** (`BLK-07`) | `data_pool` (`1.81 TiB` total, `421 GiB` used) uses **`2x` unmirrored striped vdevs** (zero fault tolerance: any disk failure destroys total pool); `backup_pool` is a single-disk vdev. | After verified full off-NAS backup (`pg_dump` + uploads + Tallydata), evacuate `data_pool`, recreate storage pool with **mirrored vdevs** (`mirror-0` + `mirror-1` or RAIDZ2), restore data, verify checksums, and replace single-disk `backup_pool` with redundant/offsite media. |

---

## Session 0 — Preflight & External Prerequisites

### Preconditions
1. Operator confirms scheduled maintenance window and active client quiescence.
2. Code-signing (`BLK-05`) complete per [CODE_SIGNING_OPERATOR_GUIDE.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/docs/release/CODE_SIGNING_OPERATOR_GUIDE.md) (`CODE_SIGNING_CERT_COUNT >= 1`, RC1 installer & binaries signed, manifest updated).
3. Clean Disposable Windows VM QA lifecycle (`BLK-09`) passed per [WINDOWS_VM_QA_EXECUTION_GUIDE.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/docs/release/WINDOWS_VM_QA_EXECUTION_GUIDE.md).
4. Cloud prerequisites reviewed per [CLOUD_SERVICE_PREREQUISITES.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/docs/release/CLOUD_SERVICE_PREREQUISITES.md) (`BLK-02` Supabase `402` cleared on `ildkkgjrolcjijwfokek`; `BLK-03` Cloudflare Service Auth configured on `storage.lenas.me`).
5. Local Docker Desktop running (`docker info` clean for `VerifyBackupRestore`, `BLK-08`) and operator SSH keys present (`$env:USERPROFILE\.ssh\id_ed25519_truenas`, `.ssh\github_portal_deploy`).

### Exact Commands / Scripts
```powershell
Set-Location "F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT"

# 1. Verify Docker Desktop alive & 79-entry manifest parity
docker info --format '{{.ServerVersion}}'

# 2. Verify Authenticode signing & pilot preflight
.\scripts\sign-and-stage-pilot.ps1 -Mode Audit
.\scripts\sign-and-stage-pilot.ps1 -Mode PilotPreflight

# 3. Verify WordPress SSH preflight & local Docker/PHP drill
.\scripts\wp-portal-ops.ps1 -Mode Preflight
.\scripts\wp-portal-ops.ps1 -Mode StageAndVerifyLocal

# 4. Read-only live TrueNAS key compatibility check
.\scripts\run-truenas-jwt-key-check.ps1
.\scripts\run-truenas-maintenance-session.ps1 -Phase KeyCheckOnly
```

### Expected Output
- Manifest parity: `79/79` matched (`0` mismatches, `0` missing), baseline `LESOFT-Setup-1.9.2.exe` (`fc0596c0...`) untouched.
- `sign-and-stage-pilot.ps1`: `SIG_STATUS=Valid`, `PILOT_INSTALLER_SHA256_OK=<signed_sha>`.
- `wp-portal-ops.ps1`: `WP_OPS_LOCAL_DRILL_PASS=1`.
- `KeyCheckOnly`: `JWT_SIGNING_KEYS_MATCH`.

### Stop Conditions & Rollback
- **ABORT IMMEDIATELY** on manifest mismatch, `JWT_SIGNING_KEYS_MISMATCH` / `UNAVAILABLE`, `NotSigned` installer (`BLK-05`), unexecuted VM QA (`BLK-09`), or offline Docker (`BLK-08`).
- **Rollback:** Zero live changes executed in Session 0; abort window and retain baseline `1.9.2`.
- **Approval:** **Release Manager** and **Lead Operator** before Session 1.

---

## Session 1 — TrueNAS Host & PostgreSQL Migration (`BLK-01` & `BLK-07`)

### Preconditions
- Session 0 green (`JWT_SIGNING_KEYS_MATCH` observed).
- Confirm `df -h /mnt/backup_pool` has sufficient free space (`>= 5 GiB`) and confirm maintenance quiescence across desktop users and Hostinger portal.
- Keep TrueNAS Compose / Apps UI open in another operator tab before running `-Phase Authenticator`.

### Exact Commands / Scripts
```powershell
# 1. Fresh backup -> off-NAS download -> SHA-256 check -> isolated Docker pg_restore drill
.\scripts\run-truenas-maintenance-session.ps1 -Phase Backup -CompatibilityVerified

# (Optional standalone re-verification if reusing an existing downloaded backup dir)
# .\scripts\run-truenas-maintenance-session.ps1 -Phase VerifyBackupRestore -BackupDir "<dir>"

# 2. Stop crash-looping ix-postgres FIRST -> confirm STOPPED -> archive static data dir
.\scripts\run-truenas-maintenance-session.ps1 -Phase IxPostgres -CompatibilityVerified

# 3. Apply Migrations 007 -> 008 transactionally with ON_ERROR_STOP=1
.\scripts\run-truenas-maintenance-session.ps1 -Phase Migrate -CompatibilityVerified

# 4. Create snapshot & set non-superuser authenticator DB URI instructions
.\scripts\run-truenas-maintenance-session.ps1 -Phase Authenticator -CompatibilityVerified
```
Followed **immediately** by manual TrueNAS App / Compose edit & PostgREST verification:
1. Apply generated `PGRST_DB_URI` (`authenticator`), `PGRST_DB_ANON_ROLE=web_anon`, `PGRST_DB_SCHEMAS=public` cleanly and force-recreate `lesoft-db-api-lesoft-db-api-1`.
2. Reload schema cache: `sudo docker kill -s USR1 lesoft-db-api-lesoft-db-api-1`.
3. Shred `$HOME/.lesoft_private_snapshots/pgrst_uri_instructions.txt` cleanly once verified.

### Expected Output
- `OFF_NAS_RESTORE_VERIFIED=1` (`publicTables >= 10`, TOC count match).
- `IX_POSTGRES_ARCHIVED_OK=...`.
- `MIGRATIONS_007_008_APPLIED_OK` (`authenticator`, `web_anon`, `nas_authenticated` roles count `= 3`).
- Live `pg_stat_activity` shows `usename = authenticator`; unauthenticated `anon` returns `401`/`403`; 64-hex operator token returns `401` on bearer routes; valid `nas_authenticated` JWT returns `200` on allowed routes and `erp_authenticate_operator` works.

### Stop Conditions & Rollback
- **ABORT IMMEDIATELY** on `Backup` / `VerifyBackupRestore` failure, `IxPostgres` non-`STOPPED`, or SQL error in `007`/`008` (wrapped in `BEGIN..COMMIT` + `ON_ERROR_STOP=1`).
- **Rollback (`< 30s` – `5m`):** Recreate `lesoft-db-api-lesoft-db-api-1` using saved `postgrest_precutover_<ts>.json` (`< 30s`), apply [007_and_008_rollback.sql](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/database/postgresql/rollback/007_and_008_rollback.sql) via `psql -v ON_ERROR_STOP=1`, or execute full `pg_restore` from verified Session 1 backup per `ROLLBACK_AND_DISASTER_RECOVERY_PLAN.md`.
- **Approval:** **PostgreSQL / TrueNAS Operator**.

---

## Session 2 — Cloud Services: Supabase & Cloudflare Zero Trust (`BLK-02` & `BLK-03`)

Execute checklist in [CLOUD_SERVICE_PREREQUISITES.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/docs/release/CLOUD_SERVICE_PREREQUISITES.md):
1. Clear `HTTP 402` on Supabase **`ildkkgjrolcjijwfokek`** ONLY (**never touch `qqbmenzwhbdzliuzdbqk`**).
2. Set `CLOUD_SYNC_INTERNAL_SECRET` and deploy `cloud-staff-admin-sync` to `ildkkgjrolcjijwfokek`.
3. Add Cloudflare Zero Trust **Service Auth** policy covering `storage.lenas.me` (`AUD: f7396a5756561321141f2a4ed04bff96581921e4034f9955eacce52ac0aa3e77`, matching `le_make_cf_client_id`); verify unauthenticated access is denied (`403` / Access block) while Service Token headers pass cleanly.
- **Stop / Rollback:** Halt Session 3/4 if Service Auth fails open or blocks legitimate client tokens; revert Cloudflare Access rule edits cleanly in Zero Trust dashboard.
- **Approval:** **Cloud / Security Operator**.

---

## Session 3 — NAS Storage & Replication Workers (`BLK-10`)

### Preconditions
- Sessions 1 and 2 verified (`authenticator` active in `pg_stat_activity`, auth checks pass, `BLK-03` Cloudflare Service Auth configured on `storage.lenas.me`).

### Exact Commands / Scripts
```powershell
.\scripts\run-truenas-maintenance-session.ps1 -Phase Workers -PostgrestAuthVerified
```
Additionally, after `BLK-02` Edge Function deployment succeeds, stage `scripts/truenas-to-supabase-sync-daemon.cjs` (`eadc32ea...`) to `/mnt/data_pool/lesoft/`, verify `sha256sum`, inject secrets via private `0600` `.env`, and start `truenas-cloud-sync-daemon` cleanly.

### Expected Output
- `WORKERS_DEPLOYED_AND_VERIFIED=1` (`lesoft-storage` running, `GET /health` HTTP `200`, in-container `nas-pull-replication-worker.cjs` hash `d4f350ce...`, zero `NULL`->`0` price coercion).
- Authenticated `storage.lenas.me` probe round-trip succeeds (`200`), unauthenticated `/files/...` probe returns `401`/`403`.

### Rollback
- Restore `/mnt/backup_pool/lesoft/nas-storage-server.js.bak_<ts>` & `nas-pull-replication-worker.cjs.bak_<ts>`, restart containers, verify in-container `sha256sum`, and stop `truenas-cloud-sync-daemon` if needed.
- **Approval:** **TrueNAS Operator**.

---

## Session 4 — Hostinger WordPress Portal (`BLK-04`)

Follow [WORDPRESS_HARDENING_DEPLOYMENT_GUIDE.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/docs/release/WORDPRESS_HARDENING_DEPLOYMENT_GUIDE.md):
1. `.\scripts\wp-portal-ops.ps1 -Mode BackupLive` -> verify `WP_LIVE_BACKUP_OK=<TS>` (`plugins_<TS>.sha256`, `wp_db_<TS>.sql.gz`, `le_make_options_<TS>.json`).
2. Deploy clean tested plugin build matching target baseline (`PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch` `81712961...` or dev-aligned `PROPOSED_WP_PORTAL_HARDENING.patch` `5e44810e...`), excluding `tests/`.
3. Encrypt plaintext secrets to `enc:v1:` (re-entering secret values in Settings UI **or** running the non-printing WP-CLI `sanitize_*` migration — remember submitting blank password fields keeps plaintext untouched!).
4. Run `wp eval` capability check (`showroom_salesperson` has `edit_others_posts === false`), flush WP/LiteSpeed caches, and run live smoke checks.
- **Rollback (`< 60s`):** `.\scripts\wp-portal-ops.ps1 -Mode RollbackLive -BackupTimestamp <TS> -ConfirmDeploy` + flush caches.
- **Approval:** **WordPress / Portal Operator**.

---

## Session 5 — Workstation Provisioning, Signed RC1 & Supervised Pilot (`BLK-11` & Pilot)

### Preconditions
- Sessions 1–4 green on live production.
- **Hard Gates:** `BLK-05` (`Valid` Authenticode signature) **AND** `BLK-09` (all VM QA steps `PASS`) verified cleanly.

### Exact Commands / Scripts
1. Back up pilot workstation `ws-pilot-01` profiles (`%APPDATA%\LESOFT` & `%APPDATA%\le-soft`).
2. Mint workstation-scoped 30-day NAS JWT cleanly without CLI secret leakage:
   ```powershell
   .\scripts\run-truenas-maintenance-session.ps1 `
     -Phase MintPilotJwt `
     -WorkstationId ws-pilot-01 `
     -TtlDays 30 `
     -CompatibilityVerified `
     -MigrationsApplied `
     -PostgrestAuthVerified `
     -PilotPreflightVerified
   ```
3. Install **signed** `LESOFT-Setup-1.9.2-RC1.exe`, provision workstation JWT + shared `LE_FIELD_ENCRYPTION_KEY` locally into Windows DPAPI (`enc:v1:safeStorage:`) per [WORKSTATION_ENCRYPTION_PROVISIONING_GUIDE.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/docs/release/WORKSTATION_ENCRYPTION_PROVISIONING_GUIDE.md), run `inspectRecordDecryptionHealth()` & authorized legacy migration if needed, and shred any temporary `.sealed.json` immediately.
4. Execute [POST_DEPLOYMENT_VERIFICATION_CHECKLIST.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/POST_DEPLOYMENT_VERIFICATION_CHECKLIST.md) and observe supervised `ws-pilot-01` burn-in (`24–48h`) prior to fleet rollout.

### Stop Conditions & Rollback
- **HALT FLEET ROLLOUT** on any DPAPI failure, legacy record decryption failure, unauthorized bypass, crash, replication mismatch, or TrueNAS OOM/error spike.
- **Rollback:** Back up profile, uninstall `1.9.2-rc.1`, reinstall frozen `LESOFT-Setup-1.9.2.exe` (`fc0596c0...`), and restore saved profile backup.
- **Approval:** **Release Manager** for pilot start and separate sign-off after burn-in before fleet distribution.
