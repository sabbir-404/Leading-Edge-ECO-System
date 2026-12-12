# External Operator Actions — Separated Into Authorized Sessions (`1.9.2-rc.1`)

**Reconciled Date:** `2026-11-25` (`Asia/Dhaka` / UTC+06:00)  
**Verdict:** **`PRODUCTION_CUTOVER_PENDING`**  
**Rule:** Each session requires its own explicit authorization gate, satisfied preconditions, and verified rollback readiness BEFORE execution. Stop after each stop gate.

---

## Session 1 — Operator Prerequisites, Key Parity & Verified Backup (`BLK-01`, `BLK-08`)

- **Captured Baseline:** `JWT_SIGNING_KEYS_MATCH` previously observed; baseline backup `20261125_104018` (`OFF_NAS_RESTORE_VERIFIED=1`) preserved untouched at `C:\Users\sabbi\AppData\Local\LE-SOFT\Phase1C5OperatorBackups\20261125_104018`.
- **Mandatory Freshness Gate Before Session 2:** Launch Docker Desktop in the interactive Windows session (`BLK-08`), re-run `.\scripts\run-truenas-jwt-key-check.ps1`, and if **any** production transactions occurred since `2026-11-25 10:40`, run `.\scripts\run-truenas-maintenance-session.ps1 -Phase Backup -CompatibilityVerified` so cutover operates on a fresh off-NAS verified backup.

---

## Session 2 — TrueNAS Database & PostgREST Cutover (`BLK-01`, `BLK-07`, Downtime Window)

- **Preconditions:** Session 1 `JWT_SIGNING_KEYS_MATCH` + fresh `OFF_NAS_RESTORE_VERIFIED.json` receipt + approved downtime window + [PRODUCTION_ROLLBACK_RUNBOOK.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/PRODUCTION_ROLLBACK_RUNBOOK.md).
1. Quiesce ERP & Portal writes.
2. `.\scripts\run-truenas-maintenance-session.ps1 -Phase IxPostgres` (inspect -> verify `lesoft-postgres` healthy -> stop `ix-postgres` FIRST -> poll `STOPPED` -> archive `/mnt/.ix-apps/app_mounts/postgres/data`; **never delete dataset**).
3. `.\scripts\run-truenas-maintenance-session.ps1 -Phase Migrate` (stops pull worker -> verifies `007` `9DEA9720...` & `008` `C0E685FE...` hashes -> applies `007` then `008` via `ON_ERROR_STOP=1`).
4. `.\scripts\run-truenas-maintenance-session.ps1 -Phase Authenticator` (captures `0600` pre-cutover snapshot -> sets non-superuser `authenticator` password securely -> prints private URI).
5. Update `lesoft-db-api-lesoft-db-api-1` config (`PGRST_DB_URI`, `PGRST_DB_ANON_ROLE=web_anon`, `PGRST_DB_SCHEMA=public`) and **recreate container** (do **not** rely on `SIGUSR1` for env var reload), then send `docker kill -s USR1 lesoft-db-api-lesoft-db-api-1` for schema cache reload.
6. Confirm `pg_stat_activity` uses `authenticator`, unauth `/users` -> `401`/`403`, `/users?select=password_hash` with `nas_authenticated` -> `403`, `/rpc/erp_authenticate_operator` -> `200`/`403`, and shred `~/.lesoft_private_snapshots/`.

---

## Session 3 — TrueNAS Storage Server & Pull Worker Deploy (`BLK-10`)

- **Precondition:** Session 2 PostgREST running actively as `authenticator` (`-PostgrestAuthVerified`).
1. Run `.\scripts\run-truenas-maintenance-session.ps1 -Phase Workers -PostgrestAuthVerified`.
2. Confirm container hashes match `6DE56F7E...` (`nas-storage-server.js`) and `D4F350CE...` (`nas-pull-replication-worker.cjs`) and `GET /health` returns HTTP `200`.

---

## Session 4 — Supabase Cloud (`ildkkgjrolcjijwfokek`) Billing, Edge Function & Daemon (`BLK-02`)

- **Precondition:** Session 2 complete + project owner resolution of **`402 exceed_egress_quota`** strictly on **`ildkkgjrolcjijwfokek`** (**never `qqbmenzwhbdzliuzdbqk`**).
1. Confirm REST health probe returns HTTP `200`.
2. Link CLI with operator `SUPABASE_ACCESS_TOKEN`, set `CLOUD_SYNC_INTERNAL_SECRET`, deploy `cloud-staff-admin-sync` (`0EFE30B0...`).
3. Deploy `truenas-to-supabase-sync-daemon.cjs` (`EADC32EA...`) with `0600` server secrets, test `--once`, start `--daemon`.

---

## Session 5 — Cloudflare Zero Trust Access (`storage.lenas.me`, `BLK-03`)

- **Precondition:** Session 3 Storage server healthy.
1. Add Cloudflare Access **Service Auth** policy for `storage.lenas.me` (`AUD: f7396a5756561321141f2a4ed04bff96581921e4034f9955eacce52ac0aa3e77`) matching WordPress `le_make_cf_client_id` (mirroring `db.lenas.me`). **Never disable Access or open storage publicly.**
2. Confirm Hostinger SSH probe to `https://storage.lenas.me/health` shifts from `403` to HTTP `200`.

---

## Session 6 — Hostinger WordPress Backup, Hardening Deploy & Cache Purge (`portal.leadingedge.com.bd`, `BLK-04`, `BLK-06`)

- **Precondition:** Sessions 2, 3, & 5 PASS + live backup.
1. Run `.\scripts\wp-portal-ops.ps1 -Mode Preflight` and `-Mode BackupLive`; confirm static `AUTH_SALT`/`SECURE_AUTH_SALT` in `wp-config.php`.
2. Deploy clean plugin tarball from `3b04f32e` + `PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch` (`4E87D5DF...`, keeping `Dev-Leading-Edge` untouched), click **Save Changes** in WP Admin **LE Make Portal Settings** (`enc:v1:` secret encryption), flush WordPress + LiteSpeed caches, and verify salesperson permissions/quotations/SVG proxy/`X-Subfolder` upload on **`https://portal.leadingedge.com.bd`**.

---

## Session 7 — VM Installer Gate (`BLK-09`), Signing (`BLK-05`), Pilot Minting & 24–48h Pilot

- **Preconditions:** Clear disposable Windows VM 7-step installer lifecycle test (`BLK-09`), obtain Authenticode certificate (`sign-and-stage-pilot.ps1 -Mode Sign`, or formal single-pilot `ws-pilot-01` exception for `NotSigned` testing only), AND verify Sessions 1–6 PASS.
1. Back up pilot `%APPDATA%\LESOFT` & `%APPDATA%\le-soft`, install `LESOFT-Setup-1.9.2-RC1.exe` (`3EED9FE9...`), run `-Mode PilotPreflight` and `-Phase MintPilotJwt -WorkstationId ws-pilot-01 -TtlDays 30 -MigrationsApplied -PostgrestAuthVerified -PilotPreflightVerified`.
2. Import JWT into LE-SOFT Settings (`DPAPI v10`), shred temp sealed JSON, and complete 24–48h supervised pilot monitoring per [RELEASE_ACCEPTANCE_CHECKLIST.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/RELEASE_ACCEPTANCE_CHECKLIST.md) before fleet rollout.
