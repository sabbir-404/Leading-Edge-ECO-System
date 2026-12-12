# Final Blockers & Mandatory Operator Actions (`PRODUCTION_CUTOVER_PENDING`)

**Reconciled Date:** `2026-11-25` (`Asia/Dhaka` / UTC+06:00)  
**Target Environment:** TrueNAS SCALE (`100.88.85.6`) + Supabase Cloud (`ildkkgjrolcjijwfokek`) + Cloudflare Zero Trust + Hostinger WordPress (`portal.leadingedge.com.bd`) + Pilot Workstation (`ws-pilot-01`)  
**Decision Status:** **`PRODUCTION_CUTOVER_PENDING`** (`NO-GO` for immediate live cutover)

> [!IMPORTANT]
> Synchronized 1:1 with the canonical master blocker register in [REMAINING_BLOCKERS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/REMAINING_BLOCKERS.md) (`BLK-01..BLK-12`, preserving all legacy concerns including `BLK-06` Portal Hostname, `BLK-07` TrueNAS Host Capacity/Pool/UPS, and `BLK-08` Docker Desktop Startup Reliability).

---

## 1. Canonical Reconciled Register (`BLK-01` .. `BLK-12`)

| ID | Legacy Refs | Category | State (`2026-11-25`) | Required Action & Controlling Gate |
|---|---|---|---|---|
| **BLK-01** (`P0`) | `P0-1`, `P0-4`, `SEC-01`, `SEC-04`, `SEC-05`, `SEC-11` | Pending Deployment + Operator Auth | **ENGINEERING READY / LIVE PENDING** | Re-run `.\scripts\run-truenas-jwt-key-check.ps1` (`JWT_SIGNING_KEYS_MATCH`), capture fresh backup if writes occurred after `2026-11-25 10:40`, then run `-Phase IxPostgres` (stop BEFORE archive, dataset kept), `-Phase Migrate` (`007`->`008`), and `-Phase Authenticator` + recreate `lesoft-db-api-lesoft-db-api-1`. *(Disposable Nov 25 clone E2E + `007_and_008_rollback.sql` passed offline.)* |
| **BLK-02** (`P0`) | `P0-2`, `SEC-03` | External Billing / Service + Pending Deployment | **BLOCKED (BILLING / AUTH / DEPLOY)** | Clear **`402 exceed_egress_quota`** on `ildkkgjrolcjijwfokek` ONLY (**never `qqbmenzwhbdzliuzdbqk`**), set `SUPABASE_ACCESS_TOKEN` & `CLOUD_SYNC_INTERNAL_SECRET`, deploy `cloud-staff-admin-sync` (`0EFE30B0...`), start `truenas-to-supabase-sync-daemon.cjs` (`EADC32EA...`). |
| **BLK-03** (`P0`) | `SEC-08` / Cloudflare | External Service Blocker | **BLOCKED (CLOUDFLARE ACCESS)** | Add Cloudflare Access **Service Auth** policy for `storage.lenas.me` (`AUD: f7396a5756561321141f2a4ed04bff96581921e4034f9955eacce52ac0aa3e77`) matching `le_make_cf_client_id`. Never disable Access publicly. |
| **BLK-04** (`P1`) | `SEC-08`, `W5` | Pending Deployment + Operator Auth | **PATCH VERIFIED IN DOCKER / DEPLOY PENDING** | Live `WP 7.1.5` (`3b04f32e`) still holds plaintext `le_make_cf_client_secret` (`len=54`). Run `BackupLive`, deploy clean patched plugin (`PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch` `2888E020...`, **`198/994`** in `le-portal-php-test:8.3-gd`; dev-tree `HARDENING` patch `3C0014F5...` **`211/1063`**), save WP Admin Settings (`enc:v1:`), purge caches (`Session 6`). |
| **BLK-05** (`P1`) | `P0-3`, `SEC-10` | External Signing + Pilot Pending + RC1 Rebuild | **BLOCKED (NO CERT) + RC1 REBUILD REQUIRED** | `CODE_SIGNING_CERT_COUNT=0`; `LESOFT-Setup-1.9.2-RC1.exe` (`3EED9FE9...`) is **`NotSigned`** and predates the Nov 26 evening ecosystem integration fixes compiled in `core/app-main.cjs` (`2C2EA656...`). Rebuild RC1 via non-junction staging and install org cert (`-Mode Sign`) prior to fleet rollout (or record IT exception strictly for `ws-pilot-01` after `PilotPreflight` + post-`BLK-01` `-Phase MintPilotJwt` + 24–48h observation). |
| **BLK-06** (`Info`) | Portal Hostname | Config Hygiene | **CONCERN PRESERVED** | Authoritative portal URL is **`https://portal.leadingedge.com.bd`** (`portal.leadinged.ge.com.bd` resolves `NXDOMAIN` — never use). |
| **BLK-07** (`P2`) | `SEC-11` | Infrastructure Reliability Risk | **MITIGATION PLANNED / LIVE OPEN** | TrueNAS host has **`7.6 GiB` RAM / `543–616 MiB` free / `0 B` swap**, crash-looping **`ix-postgres`** (`RestartCount=20654`, `:5432`), **unmirrored striped `data_pool`** + single-chassis `backup_pool`, and **inactive `NUT` UPS**. Keep `ix-postgres` stopped, run offsite backups, enable NUT UPS, plan RAM/mirror upgrade. |
| **BLK-08** (`Env`) | Docker Desktop | Infrastructure Reliability Risk | **OPERATOR ENV CONSTRAINT** | Windows per-user `Docker Desktop.exe` does not stay resident across non-daemon post-reboot shells (`ECONNREFUSED 127.0.0.1:54333`); start Docker Desktop interactively before `-Phase Backup`, `-Phase VerifyBackupRestore`, `npm test`, or `test:pg`. |
| **BLK-09** | `QA2`, Sec 3 | Release Acceptance Gap | **OUTSTANDING ACCEPTANCE GAP** | Genuine 7-step disposable Windows VM NSIS lifecycle test (clean install -> login/persistence -> `1.9.2 -> 1.9.2-rc.1` upgrade -> uninstall -> reinstall) **NOT executed** (unsafe on live `sabbi` profile; no Hyper-V/Sandbox available). Also note packaged `app.asar` uses `name: "le-soft"` (`%APPDATA%\le-soft`) while legacy read fallback supports `%APPDATA%\LESOFT`. |
| **BLK-10** | `SEC-09` | Pending Deployment *(Eng Complete)* | **CODE HARDENED / DEPLOY PENDING** | Deploy `nas-storage-server.js` (`6DE56F7E...`) + `nas-pull-replication-worker.cjs` (`D4F350CE...`) in Session 3 (`-Phase Workers -PostgrestAuthVerified`). |
| **BLK-11** | `SEC-02`, `03`, `06`, `07` | Completed Engineering | **RESOLVED IN WORKSPACE & `app-main.cjs` *(RC1 Rebuild Pending)*** | `service_role` removed, `39+4` IPC auth/roles + Supabase error checks (`42/42`), `MediaProtocolService` `webContentsId`/no-CORS (`7/7`), DPAPI `v10`, `build/uninstall.nsh` `${ifNot} ${isUpdated}`, plus Nov 26 ecosystem fixes (`MakeOrderService` atomic rollback/schema fix, TrueNAS-first outbox/upload + pre-094 `outbox_operation_id` fallback, `downloadPdfFromNas` auth, multi-workstation `e3:` keyring & `SKIP_KEYS`) compiled in `core/app-main.cjs` (`2C2EA656...`); rebuild RC1 installer before rollout. |
| **BLK-12** | `P0-1`, Parity | Completed Engineering | **RESOLVED IN WORKSPACE** | Self-contained `007`, `008`, `007_and_008_rollback.sql`, PS 5.1 AST `5/5`, complete `72`-file patch (`B38480DB...`, `1,023,470` B, `git apply --check` `0`), synchronized manifests & [ECOSYSTEM_REMEDIATION_REPORT.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/ECOSYSTEM_REMEDIATION_REPORT.md). |

---

## 2. Hard Safety & Sequence Rules

- **Never** proceed to Session 2 DDL without re-confirming `JWT_SIGNING_KEYS_MATCH` and capturing a fresh verified backup if writes occurred after `2026-11-25 10:40`.
- **Never** rely on `docker kill -s USR1` for PostgREST env var changes — update TrueNAS App/Compose config and **recreate** `lesoft-db-api-lesoft-db-api-1`.
- **Never** archive `/mnt/.ix-apps/app_mounts/postgres/data` before `app.stop ix-postgres` reaches `STOPPED`, and never delete the dataset.
- **Never** touch Supabase `qqbmenzwhbdzliuzdbqk`, typo domain `portal.leadinged.ge.com.bd`, real `%APPDATA%\LESOFT`/`%APPDATA%\le-soft` profiles for testing, or protected repos.
