# Final Production Deployment Runbook — LE-SOFT ERP (`1.9.2-rc.1`)

**Status:** **`PRODUCTION_CUTOVER_PENDING`** (`NO-GO` for immediate live cutover)  
**Authoritative Source Root:** `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT` (`chore/phase1c4-jwt-fail-closed`)  
**Target Stack:** TrueNAS SCALE (`100.88.85.6`) + Supabase Cloud (`ildkkgjrolcjijwfokek`) + Cloudflare Zero Trust (`db.lenas.me`, `storage.lenas.me`) + Hostinger WordPress (`https://portal.leadingedge.com.bd`) + Windows Pilot Workstation (`ws-pilot-01`)

> [!CAUTION]
> - Execute Sessions 1–7 **strictly in order**; each destructive or production-mutating step requires its documented precondition and rollback plan BEFORE execution.
> - **Fresh Backup Requirement:** Baseline backup `20261125_104018` (`OFF_NAS_RESTORE_VERIFIED=1`) reflects `2026-11-25 10:40`. **If ANY production writes occurred after `2026-11-25 10:40`, you MUST capture a fresh interactive backup & verified off-NAS `pg_restore` receipt immediately at maintenance start before touching `ix-postgres` or running DDL.**
> - **Hard Boundaries:** Target ONLY Supabase **`ildkkgjrolcjijwfokek`** (never touch `qqbmenzwhbdzliuzdbqk`), target ONLY **`https://portal.leadingedge.com.bd`** (never typo `portal.leadinged.ge.com.bd`), and NEVER disable or bypass Cloudflare Access.

---

## Pre-Flight Artifact Digest Table (Verify Before Every Transfer)

| Artifact | Workspace Path | Size (B) | Expected `SHA-256` |
|---|---|---|---|
| **Migration 007** *(apply first)* | `database/postgresql/migrations/007_transitional_postgrest_security.sql` | `35,184` | `9DEA9720ED21301D4CC5506CB2DF26566C7A8887976426A8612C0406138573CB` |
| **Migration 008** *(apply second)* | `database/postgresql/migrations/008_scoped_admin_rpcs.sql` | `62,098` | `C0E685FE5842D2F24FB928777B4FC94098A384554B357FD662C4EEFE19300F56` |
| **Combined Rollback SQL** | `database/postgresql/rollback/007_and_008_rollback.sql` | `4,170` | `71742C1B494F7D357BBD24D16B62C089C4E22B5A0541969ABDE63848FFDC70D9` |
| **NAS Storage Server** | `scripts/nas-storage-server.js` | `17,456` | `6DE56F7EE4E09497534A0B8BCEDC1632454E7F313E297264B1C3D2C89545CB81` |
| **NAS Pull Replication Worker** | `scripts/nas-pull-replication-worker.cjs` | `172,071` | `D4F350CEEC902FA6EA3D5301A4FA71F0E4D355090E0EAF0A1729C064412E2F43` |
| **Cloud Sync Daemon** | `scripts/truenas-to-supabase-sync-daemon.cjs` | `21,247` | `EADC32EA4ACBDF478366126C6E75F2A1D7971574414F7ACA45880089CD5F817E` |
| **JWT Key Compatibility Checker** | `scripts/run-truenas-jwt-key-check.ps1` | `2,811` | `CDE06A340C96973B22D7651655D495A77BCC16DE49D19D33D51248FEDC96CE15` |
| **Maintenance Session Orchestrator** | `scripts/run-truenas-maintenance-session.ps1` | `47,376` | `7F197F8F0D8FDCB4A49869FB054161AD66AE5BE0539C6110E714D349615C8B32` |
| **Workstation JWT Minter** | `scripts/mint-workstation-nas-jwt.cjs` | `9,678` | `B2E493CF55592A3B66114550B8730361CC03B48392254B173C2E9C9C41DD583A` |
| **WordPress Patch (`3b04f32e` Live)** | `release/FINAL_DEPLOYMENT_READINESS/PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch` | `73,042` | `4E87D5DF2FB3B21EBFA86B55DB6D6FCD99E2FCEB7AE1FD119265606483E2B0E5` |
| **WordPress Patch (Dev Tree)** | `release/FINAL_DEPLOYMENT_READINESS/PROPOSED_WP_PORTAL_HARDENING.patch` | `20,438` | `446939373E26469F7027F685909C1C8C88705256279EB02D88E607DBB6683EB3` |
| **RC1 Desktop Installer (`NotSigned`)** | `release/LESOFT-Setup-1.9.2-RC1.exe` | `182,737,122` | `3EED9FE917FA142E214E7BC5163CD2E554FE6C9297AF22E0CE3D94D073827CD4` |
| **Frozen Baseline Installer** | `release/LESOFT-Setup-1.9.2.exe` | `182,737,016` | `FC0596C0F21899000E8D9799339B2F91DA7779B30C75BDC87111F156784788D8` |

---

## Session 1 — Operator Prerequisites, Key Parity & Fresh Backup Verification (`BLK-01`, `BLK-08`)

- **Precondition:** Start Docker Desktop manually in interactive desktop session if stopped (`BLK-08`); verify `docker info`.
1. Re-verify live JWT signing-key compatibility interactively (`ssh -tt`, never `sudo -S`):
   ```powershell
   Set-Location 'F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT'
   .\scripts\run-truenas-jwt-key-check.ps1
   ```
   **Stop Gate:** Exact single output `JWT_SIGNING_KEYS_MATCH`. Abort (`NO-GO`) otherwise.
2. **Capture Fresh Backup (Mandatory if any production writes occurred after `2026-11-25 10:40`):**
   ```powershell
   .\scripts\run-truenas-maintenance-session.ps1 -Phase Backup -CompatibilityVerified
   ```
   Confirms `lesoft|admin|PostgreSQL ...`, captures `globals`/`dump`/`toc`/`MANIFEST`, copies offsite to `%LOCALAPPDATA%\LE-SOFT\Phase1C5OperatorBackups\<ts>`, and executes real off-NAS `pg_restore` into `postgres:16-alpine` producing `OFF_NAS_RESTORE_VERIFIED.json`. *(If zero writes occurred since `2026-11-25 10:40`, receipt `20261125_104018\OFF_NAS_RESTORE_VERIFIED.json` may be re-validated cleanly with `-Phase VerifyBackupRestore`, though a fresh cutover-start backup is strongly recommended.)*

---

## Session 2 — `ix-postgres` Remediation, Migrations `007`->`008` & PostgREST `authenticator` (`BLK-01`, `BLK-07`)

- **Preconditions:** Session 1 `JWT_SIGNING_KEYS_MATCH` + current `OFF_NAS_RESTORE_VERIFIED.json` receipt + approved maintenance downtime window + rollback runbook ([PRODUCTION_ROLLBACK_RUNBOOK.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/PRODUCTION_ROLLBACK_RUNBOOK.md)) staged.
1. Announce ERP & Portal maintenance quiescence; confirm no active staff writes.
2. **Stop `ix-postgres` FIRST, Verify Stopped, THEN Archive (`BLK-01` / `BLK-07`):**
   ```powershell
   .\scripts\run-truenas-maintenance-session.ps1 -Phase IxPostgres
   ```
   Inspects `ix-postgres`, confirms `lesoft-postgres` healthy on `:5432`, calls `sudo midclt call app.stop ix-postgres`, polls until `STOPPED`, archives `/mnt/.ix-apps/app_mounts/postgres/data` to `/mnt/backup_pool/lesoft/ix_postgres_prestop_<ts>.tar.gz`, verifies `.sha256`. **Never delete the dataset.**
   - *Rollback:* Original dataset remains intact; archive inspects offline or restarts only if relocated off `:5432`.
3. **Apply `007` Then `008` Atomically (`psql -v ON_ERROR_STOP=1`):**
   ```powershell
   .\scripts\run-truenas-maintenance-session.ps1 -Phase Migrate
   ```
   Verifies `007` (`9DEA9720...`) then `008` (`C0E685FE...`) SHA-256 digests, stops `lesoft-nas-pull-worker`, applies `007` first and `008` second inside their explicit transactions, and confirms roles `authenticator`, `web_anon`, `nas_authenticated`.
   - *Rollback:* Atomic rollback on SQL error; post-commit reversal via `007_and_008_rollback.sql` (`71742C1B...`) or Session 1 `pg_restore`.
4. **Configure `authenticator` & Recreate PostgREST Container (`BLK-01`):**
   ```powershell
   .\scripts\run-truenas-maintenance-session.ps1 -Phase Authenticator
   ```
   Verifies `007`/`008` roles exist, saves `0600` pre-cutover container JSON + rollback instructions (`~/.lesoft_private_snapshots/`), sets non-superuser `authenticator` password via `psql \getenv` + `\gexec`, and writes private `0600` URL-encoded `PGRST_DB_URI` (`postgres://authenticator:<url_encoded_pw>@lesoft-postgres:5432/lesoft`, `PGRST_DB_ANON_ROLE=web_anon`, `PGRST_DB_SCHEMA=public`).
   > [!IMPORTANT]
   > **Authoritative Configuration Update & Container Recreation Required:** Sending `docker kill -s USR1 lesoft-db-api-lesoft-db-api-1` refreshes PostgREST's **schema cache ONLY** — it does **NOT** reload `PGRST_DB_URI` or other environment variables! Update the inspected TrueNAS App / Compose config manually and **recreate** `lesoft-db-api-lesoft-db-api-1`, then send `docker kill -s USR1 lesoft-db-api-lesoft-db-api-1`.
   - **Verify:** `pg_stat_activity` shows `usename = authenticator` (zero `admin` sessions); unauth `/users` returns `401`/`403`; direct `/users?select=password_hash` with `nas_authenticated` JWT returns `403`; `/rpc/erp_authenticate_operator` succeeds. Shred `~/.lesoft_private_snapshots/` temp files once verified.
   - *Rollback (< 30s):* Restore pre-cutover `admin` `PGRST_DB_URI` from snapshot and **recreate** container (`docker compose up -d --force-recreate` / TrueNAS UI).

---

## Session 3 — Hardened NAS Storage Server & Pull Worker Deployment (`BLK-10`)

- **Preconditions:** Session 2 PostgREST actively running as `authenticator` (`-PostgrestAuthVerified`) + verified backup receipt.
1. Deploy [`scripts/nas-storage-server.js`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/nas-storage-server.js) (`6DE56F7E...`) and [`scripts/nas-pull-replication-worker.cjs`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/nas-pull-replication-worker.cjs) (`D4F350CE...`):
   ```powershell
   .\scripts\run-truenas-maintenance-session.ps1 -Phase Workers -PostgrestAuthVerified
   ```
   Verifies `authenticator` in `pg_stat_activity`, preserves `.bak_<ts>` copies on `/mnt/backup_pool/lesoft/`, installs atomically (`0644`), restarts containers, confirms in-container `sha256sum`, and validates `GET /health` -> HTTP `200`.
   - *Rollback:* Restore `.bak_<ts>` files and restart containers (`sha256sum` inside container).

---

## Session 4 — Supabase Cloud (`ildkkgjrolcjijwfokek`) Billing & Auth Sync (`BLK-02`)

- **Preconditions:** Session 2 complete + project owner resolution of `402 exceed_egress_quota` strictly on **`ildkkgjrolcjijwfokek`** *(never `qqbmenzwhbdzliuzdbqk`)*.
1. Verify REST read on `https://ildkkgjrolcjijwfokek.supabase.co/rest/v1/make_product_colors?select=id&limit=0` returns HTTP `200`.
2. Deploy Edge Function with server-side secret outside git:
   ```powershell
   $env:SUPABASE_ACCESS_TOKEN = '<operator_pat>'
   npx supabase link --project-ref ildkkgjrolcjijwfokek
   npx supabase secrets set --project-ref ildkkgjrolcjijwfokek "CLOUD_SYNC_INTERNAL_SECRET=<64-hex-secret>"
   npx supabase functions deploy cloud-staff-admin-sync --project-ref ildkkgjrolcjijwfokek
   Remove-Item Env:SUPABASE_ACCESS_TOKEN
   ```
3. SCP `scripts/truenas-to-supabase-sync-daemon.cjs` (`EADC32EA...`) to `/mnt/data_pool/lesoft/`, verify `sha256sum`, set `0600` TrueNAS env, test `--once`, and start `--daemon`.
   - *Rollback:* `docker compose stop truenas-cloud-sync-daemon` & revert Edge Function version in Supabase Dashboard (`ildkkgjrolcjijwfokek`).

---

## Session 5 — Cloudflare Zero Trust Access (`storage.lenas.me`, `BLK-03`)

- **Preconditions:** Session 3 Storage server healthy on TrueNAS.
1. In Cloudflare Zero Trust -> **Access** -> **Applications** -> `storage.lenas.me` (`AUD: f7396a5756561321141f2a4ed04bff96581921e4034f9955eacce52ac0aa3e77`), add a **Service Auth** policy permitting WordPress Service Token ID (`le_make_cf_client_id`, matching `db.lenas.me`). **Do not disable Access or expose `storage.lenas.me` publicly.**
2. Verify from Hostinger SSH (`portal.leadingedge.com.bd`) that authenticated `https://storage.lenas.me/health` returns HTTP `200` and unauthorized requests without token remain blocked (`403`).
   - *Rollback:* Remove or tighten the newly added Service Auth rule in Cloudflare Zero Trust.

---

## Session 6 — Hostinger WordPress Backup & Hardening Deploy (`portal.leadingedge.com.bd`, `BLK-04`, `BLK-06`)

- **Preconditions:** Sessions 2, 3, & 5 PASS + live Hostinger WordPress backup captured.
1. Preflight & backup live Hostinger site (`portal.leadingedge.com.bd`):
   ```powershell
   .\scripts\wp-portal-ops.ps1 -Mode Preflight
   .\scripts\wp-portal-ops.ps1 -Mode BackupLive
   ```
   Confirm `AUTH_SALT`/`SECURE_AUTH_SALT` are pinned constants in `wp-config.php`; record `<ts>`.
2. Package clean patched plugin tarball from isolated extract of `3b04f32e` + [`PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch) (`4E87D5DF...`) — keeping `F:\Repository\Dev-Leading-Edge` untouched unless owner reconciles it — deploy to Hostinger, save settings in **WP Admin -> LE Make Portal Settings** (converts plaintext `le_make_cf_client_secret` to `enc:v1:`), purge WordPress + LiteSpeed caches, and verify salesperson quotation visibility/isolation, signed SVG proxy, and `X-Subfolder: make-order-files` upload.
   - *Rollback:* `.\scripts\wp-portal-ops.ps1 -Mode RollbackLive -BackupTimestamp <ts> -ConfirmDeploy`.

---

## Session 7 — Installer Lifecycle Gate (`BLK-09`), Signing (`BLK-05`), Pilot Minting & 24–48h Pilot

- **Mandatory Preconditions Before Any Minting/Rollout:**
  1. Complete disposable Windows VM 7-step lifecycle gate (`BLK-09`) OR record formal release sign-off of remaining gap before broad rollout.
  2. Authenticode-sign `LESOFT-Setup-1.9.2-RC1.exe` (`3EED9FE9...`) via `.\scripts\sign-and-stage-pilot.ps1 -Mode Sign -CertificateThumbprint <thumbprint>` (mandatory before fleet rollout; single-workstation `ws-pilot-01` requires documented IT leadership exception).
  3. Confirm Sessions 1–6 PASS (`-MigrationsApplied`, `-PostgrestAuthVerified`, `-PilotPreflightVerified`), back up `%APPDATA%\LESOFT` & `%APPDATA%\le-soft` on `ws-pilot-01`, install `1.9.2-rc.1`, then mint a scoped 30d pilot JWT:
     ```powershell
     .\scripts\sign-and-stage-pilot.ps1 -Mode PilotPreflight -PilotUserDataDir "$env:APPDATA\LESOFT"
     .\scripts\run-truenas-maintenance-session.ps1 -Phase MintPilotJwt -WorkstationId ws-pilot-01 -TtlDays 30 -MigrationsApplied -PostgrestAuthVerified -PilotPreflightVerified
     ```
  4. Import JWT into LE-SOFT Settings (`DPAPI v10`), immediately shred temp sealed JSON, execute end-to-end pilot checks, and monitor telemetry for **24–48h** per [RELEASE_ACCEPTANCE_CHECKLIST.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/RELEASE_ACCEPTANCE_CHECKLIST.md) before authorizing fleet rollout.
   - *Rollback:* Restore backed-up profile + `LESOFT-Setup-1.9.2.exe` (`FC0596C0...`) cleanly; rotate `PGRST_JWT_SECRET` + `NAS_JWT_SECRET_B64` together if revoking pilot trust globally.
