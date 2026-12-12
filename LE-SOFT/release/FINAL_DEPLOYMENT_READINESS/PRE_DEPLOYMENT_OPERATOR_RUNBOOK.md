# Pre-Deployment Operator Runbook — LE-SOFT Production Cutover

**Target Production Stack:** TrueNAS SCALE (`100.88.85.6`) + Hostinger WordPress (`portal.leadingedge.com.bd`) + Supabase Cloud (`cloud-staff-admin-sync`) + Windows Pilot Workstation (`LESOFT-Setup-1.9.2-RC1.exe`)  
**Release Verdict:** **`NO-GO`** / **`PRODUCTION_CUTOVER_PENDING`**  
**Constraint:** Do **not** execute any production mutation, service restart, migration, WordPress rollout, JWT minting, or installer distribution from this document outside an explicitly authorized maintenance window.

---

## 1. Authoritative Baseline & Artifact Digests (Windows Source -> Transfer Checksums)

> **Never assume Windows repository relative paths exist on TrueNAS (`100.88.85.6`).** Always transfer verified artifacts cleanly via `scp` to `/tmp/lesoft_cutover_<ts>/` and verify `sha256sum -c` on TrueNAS before execution.

| Artifact | Authoritative Source Path (Windows) | Size (B) | Exact Source `SHA-256` |
|---|---|---|---|
| Migration `001` *(preserve untouched)* | `Leading-Edge-integration/LE-SOFT/database/postgresql/migrations/001_roles_and_extensions.sql` | `1,572` | `5126B44B5220CEFCAB3140F51E73404FB391DFBFB31FA996ECB57CAEFD9162AB` |
| Migration `002` *(preserve untouched)* | `Leading-Edge-integration/LE-SOFT/database/postgresql/migrations/002_missing_application_tables.sql` | `20,608` | `FB3F2CAB2EAF1816F9C3E0BC1D3EAE9356D7D9F47F25834245D63D66EFE191E4` |
| Migration `003` *(preserve untouched)* | `Leading-Edge-integration/LE-SOFT/database/postgresql/migrations/003_erp_api_sync_and_idempotency_tables.sql` | `8,957` | `CB8F372B8C453A8EF5EAF704A5BDEB92BCCED0D6C84CAC62137CE6BDCBBEACA6` |
| Migration `004` *(preserve untouched)* | `Leading-Edge-integration/LE-SOFT/database/postgresql/migrations/004_additive_column_hardening_and_indexes.sql` | `9,327` | `8102C175D050BFDA9B36D251720C326588B76892439DFBF7A32A6E6AA4CC03F4` |
| Migration `005` *(preserve untouched)* | `Leading-Edge-integration/LE-SOFT/database/postgresql/migrations/005_pg_functions_triggers_and_guards.sql` | `11,922` | `DAE1EC67366F7C1C27B78C25994B4EE74FB4AFF3AD909429DFDCD997E2133A57` |
| Migration `006` *(preserve untouched)* | `Leading-Edge-integration/LE-SOFT/database/postgresql/migrations/006_least_privilege_grants_and_postgrest_lockdown.sql` | `3,678` | `AEF9FFEE2D2D70F47E541A0E786DD95E892F43D843E315274BF8CFD582A70748` |
| **Migration `007`** *(apply first)* | `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT\database\postgresql\migrations\007_transitional_postgrest_security.sql` | `35,184` | `9DEA9720ED21301D4CC5506CB2DF26566C7A8887976426A8612C0406138573CB` |
| **Migration `008`** *(apply second)* | `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT\database\postgresql\migrations\008_scoped_admin_rpcs.sql` | `62,098` | `C0E685FE5842D2F24FB928777B4FC94098A384554B357FD662C4EEFE19300F56` |
| **Combined Rollback SQL** *(pre-tested)* | `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT\database\postgresql\rollback\007_and_008_rollback.sql` | `4,170` | `71742C1B494F7D357BBD24D16B62C089C4E22B5A0541969ABDE63848FFDC70D9` |
| Pull Worker Script (`Sec 6`) | `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT\scripts\nas-pull-replication-worker.cjs` | `172,071` | `D4F350CEEC902FA6EA3D5301A4FA71F0E4D355090E0EAF0A1729C064412E2F43` |
| Pull Worker Patch (`Sec 6`) | `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT\release\FINAL_DEPLOYMENT_READINESS\PROPOSED_NAS_PULL_WORKER_PRICING_FIX.patch` | `16,956` | `A5A45CDE3E4977361C117E0E5F73F5189B3A98FEBCFD0EE2527A764FE63B1C77` |
| TrueNAS->Cloud Push Daemon (`Sec 4`) | `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT\scripts\truenas-to-supabase-sync-daemon.cjs` | `21,247` | `EADC32EA4ACBDF478366126C6E75F2A1D7971574414F7ACA45880089CD5F817E` |
| Workstation JWT Minter (`Sec 5`) | `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT\scripts\mint-workstation-nas-jwt.cjs` | `9,678` | `B2E493CF55592A3B66114550B8730361CC03B48392254B173C2E9C9C41DD583A` |
| NAS Storage Server (`Sec 9`) | `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT\scripts\nas-storage-server.js` | `17,456` | `6DE56F7EE4E09497534A0B8BCEDC1632454E7F313E297264B1C3D2C89545CB81` |
| WordPress Hardening Patch (`Sec 7`) | `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT\release\FINAL_DEPLOYMENT_READINESS\PROPOSED_WP_PORTAL_HARDENING.patch` | `20,438` | `446939373E26469F7027F685909C1C8C88705256279EB02D88E607DBB6683EB3` |
| RC1 Desktop Installer (`Sec 9`, `NotSigned`) | `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT\release\LESOFT-Setup-1.9.2-RC1.exe` | `182,737,122` | `3EED9FE917FA142E214E7BC5163CD2E554FE6C9297AF22E0CE3D94D073827CD4` |
| Preserved Baseline Installer | `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT\release\LESOFT-Setup-1.9.2.exe` | `182,737,016` | `FC0596C0F21899000E8D9799339B2F91DA7779B30C75BDC87111F156784788D8` |

---

## 2. Detailed Subsystem Operational Procedures

### A. TrueNAS `ix-postgres` Remediation Order (`Step 4`)
> **MANDATORY ORDER:** Never archive `/mnt/.ix-apps/app_mounts/postgres/data` while `ix-postgres` is crash-looping. **Inspect -> Confirm `lesoft-postgres` healthy -> Stop `ix-postgres` via TrueNAS App management -> Confirm stopped -> Archive now-static directory -> SHA-256 verify.** Keep inside an authorized maintenance window and **never delete the dataset or data.**

1. Inspect app & confirm non-use:
   ```bash
   sudo midclt call app.get_instance ix-postgres
   docker ps -a --filter name=ix-postgres --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'
   sudo du -sh /mnt/.ix-apps/app_mounts/postgres/data /mnt/.ix-apps/docker/volumes/lesoft_postgres_data/_data
   docker logs --tail 20 ix-postgres-postgres-1
   ```
2. Confirm authoritative `lesoft-postgres` is healthy on `:5432`:
   ```bash
   docker exec lesoft-postgres pg_isready -U admin -d lesoft
   sudo ss -ltnp | grep 5432
   ```
3. Stop `ix-postgres` using supported TrueNAS SCALE mechanism (`midclt` or TrueNAS SCALE Apps UI):
   ```bash
   sudo midclt call app.stop ix-postgres
   ```
4. Verify it remains stopped & quiet before touching filesystem:
   ```bash
   sudo midclt call app.query '[["id","=","ix-postgres"]]'
   sleep 5
   docker ps -a --filter name=ix-postgres --format 'table {{.Names}}\t{{.Status}}'
   ```
5. Archive now-static `/mnt/.ix-apps/app_mounts/postgres/data` & verify SHA-256 + listing:
   ```bash
   df -h /mnt/backup_pool
   TS=$(date +%Y%m%d_%H%M%S)
   ARCH="/mnt/backup_pool/lesoft/ix_postgres_prestop_${TS}.tar.gz"
   sudo tar -czf "${ARCH}" -C /mnt/.ix-apps/app_mounts/postgres data
   sha256sum "${ARCH}" | sudo tee "${ARCH}.sha256"
   sha256sum -c "${ARCH}.sha256"
   sudo tar -tzf "${ARCH}" | head -n 20
   ```
6. **Recovery / Restore (dataset retained):** To inspect offline contents, extract `${ARCH}` into `/tmp/ix_pg_inspect/`. Only run `sudo midclt call app.start ix-postgres` after changing its host port away from `:5432` so it never collides with `lesoft-postgres`.

---

### B. Reproducible Transfer & Application of Migrations `007` -> `008` (`Steps 7–8`)
1. Stage files cleanly on Windows and upload via `scp` to `truenas_admin@100.88.85.6:/tmp/lesoft_cutover_<ts>/`:
   ```powershell
   $ts = Get-Date -Format "yyyyMMdd_HHmmss"
   $stage = Join-Path $env:TEMP "lesoft_stage_$ts"
   New-Item -ItemType Directory -Force -Path $stage | Out-Null
   Copy-Item "F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT\database\postgresql\migrations\007_transitional_postgrest_security.sql" $stage
   Copy-Item "F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT\database\postgresql\migrations\008_scoped_admin_rpcs.sql" $stage
   @"
9dea9720ed21301d4cc5506cb2df26566c7a8887976426a8612c0406138573cb  007_transitional_postgrest_security.sql
c0e685fe5842d2f24fb928777b4fc94098a384554b357fd662c4eefe19300f56  008_scoped_admin_rpcs.sql
"@ | Set-Content -NoNewline -Encoding ascii (Join-Path $stage "MIGRATIONS.sha256")
   ssh -i "$env:USERPROFILE\.ssh\id_ed25519_truenas" truenas_admin@100.88.85.6 "mkdir -m 0700 -p /tmp/lesoft_cutover_$ts"
   scp -i "$env:USERPROFILE\.ssh\id_ed25519_truenas" "$stage\*" "truenas_admin@100.88.85.6:/tmp/lesoft_cutover_$ts/"
   ```
2. On TrueNAS, verify hashes + DB identity + PostgreSQL `16.15` + role + migration status BEFORE applying:
   ```bash
   cd /tmp/lesoft_cutover_<ts>
   sha256sum -c MIGRATIONS.sha256
   docker exec lesoft-postgres psql -U admin -d lesoft -v ON_ERROR_STOP=1 -At -c "
     SELECT current_database() || '|' || current_user || '|' || substring(version() from 'PostgreSQL [0-9]+\.[0-9]+');
     SELECT to_regclass('public.erp_schema_migrations'), to_regprocedure('public.erp_authenticate_operator(text,text,text,text,text)');
   "
   ```
3. Apply `007` first, then `008`, strictly with `ON_ERROR_STOP=1` inside their built-in `BEGIN; ... COMMIT;` transactions:
   ```bash
   docker exec -i lesoft-postgres psql -v ON_ERROR_STOP=1 -U admin -d lesoft < /tmp/lesoft_cutover_<ts>/007_transitional_postgrest_security.sql
   docker exec -i lesoft-postgres psql -v ON_ERROR_STOP=1 -U admin -d lesoft < /tmp/lesoft_cutover_<ts>/008_scoped_admin_rpcs.sql
   ```
   *(Staging proof on restored Nov 18 PG 16.15 dump confirmed forced `ROLLBACK` of `008` leaves zero partial functions and re-applying `008` twice succeeds idempotently.)*

---

### C. Hardened PostgREST `authenticator` Transition (`Step 9`)
> **Configuration Reload vs Schema Cache Reload:** Sending `docker kill -s USR1 lesoft-db-api-lesoft-db-api-1` refreshes PostgREST's **schema & in-database config cache ONLY**. It does **NOT** update environment variables such as `PGRST_DB_URI`. You **must** update the authoritative stack/App definition and **recreate the container**.

1. **Inspect actual container ownership & management metadata first** (do **not** assume `./docker-compose-truenas.yml` owns `lesoft-db-api-lesoft-db-api-1` without checking!):
   ```bash
   docker inspect lesoft-db-api-lesoft-db-api-1 --format '{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.project.config_files"}}|{{index .Config.Labels "com.docker.compose.project.working_dir"}}'
   docker inspect lesoft-db-api-lesoft-db-api-1 --format '{{range .Config.Env}}{{println .}}{{end}}' | cut -d= -f1
   ```
   *(Save the private full `docker inspect` JSON outside git under `chmod 0600` for `< 30s` emergency rollback.)*
2. **Verify `authenticator` role, non-superuser flags, and memberships (`web_anon`, `nas_authenticated`):**
   ```bash
   docker exec lesoft-postgres psql -U admin -d lesoft -v ON_ERROR_STOP=1 -At -c "
     SELECT rolname, rolsuper, rolinherit, rolcanlogin FROM pg_roles WHERE rolname = 'authenticator';
     SELECT r.rolname FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid JOIN pg_roles mem ON mem.oid=m.member WHERE mem.rolname='authenticator' ORDER BY 1;
   "
   ```
   Expected: `authenticator|f|f|t` and memberships containing `nas_authenticated` & `web_anon`.
3. **Set high-entropy `authenticator` password securely & RFC 3986 percent-encode for `PGRST_DB_URI`** (never expose password in shell history/logs; use `read -s` + stdin SQL & Python `urllib.parse.quote(pw, safe='')`):
   ```bash
   read -rsp "Enter authenticator DB password: " AUTH_PW; echo
   psql_esc=$(printf '%s' "$AUTH_PW" | sed "s/'/''/g")
   docker exec -i lesoft-postgres psql -v ON_ERROR_STOP=1 -U admin -d lesoft <<EOF
   ALTER ROLE authenticator WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${psql_esc}';
   EOF
   URI_PW=$(python3 -c 'import os, urllib.parse; print(urllib.parse.quote(os.environ["AUTH_PW"], safe=""))')
   unset psql_esc AUTH_PW
   # Update authoritative TrueNAS App / compose config privately so:
   #   PGRST_DB_URI=postgres://authenticator:${URI_PW}@lesoft-postgres:5432/lesoft
   #   PGRST_DB_ANON_ROLE=web_anon
   #   PGRST_DB_SCHEMA=public
   unset URI_PW
   ```
4. **Recreate the container using the inspected management path** (`docker compose -f <config_file> up -d --force-recreate lesoft-db-api` or TrueNAS SCALE UI -> Apps -> `lesoft-db-api` -> Edit -> Save), then trigger schema cache reload:
   ```bash
   docker kill -s USR1 lesoft-db-api-lesoft-db-api-1
   ```
5. **Verify live PostgreSQL session identity & roles empirically:**
   ```bash
   docker exec lesoft-postgres psql -U admin -d lesoft -v ON_ERROR_STOP=1 -c "
     SELECT usename, application_name, state FROM pg_stat_activity WHERE application_name LIKE 'PostgREST%';
     SET ROLE authenticator; SELECT current_user, session_user; RESET ROLE;
   "
   ```
   Expected: `usename = authenticator` (zero `admin` PostgREST sessions) and `current_user = authenticator`.

---

### D. Server-Side Supabase Cloud Auth & TrueNAS->Cloud Replication (`Step 12 — P0 BLOCKER`)
- **Implemented Engineering Artifacts:** [`cloud-staff-admin-sync`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/supabase/functions/cloud-staff-admin-sync/index.ts), [`_shared/cloud-staff-admin-sync-core.ts`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/supabase/functions/_shared/cloud-staff-admin-sync-core.ts), [`truenas-to-supabase-sync-daemon.cjs`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/truenas-to-supabase-sync-daemon.cjs), and [`docker-compose-truenas.yml`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/docker-compose-truenas.yml) `truenas-cloud-sync-daemon`.
- **Verification:** `cloud-staff-sync-and-replication.test.ts` (`2/2 PASS`) on restored Nov 18 PG 16.15 verifying zero desktop `service_role`, Auth create/update/password change/recovery/ban/delete, group CRUD, `auth_id` back-linking, retry/idempotency, conflict resolution, `NULL` vs `0` preservation, and PG reconnect recovery.
- **Deployment Procedure (during authorized maintenance):**
  1. Generate server-side `CLOUD_SYNC_INTERNAL_SECRET` (`openssl rand -hex 32`) outside git.
  2. Set secret on Supabase Cloud & deploy Edge Function:
     ```powershell
     .\node_modules\.bin\supabase.cmd secrets set CLOUD_SYNC_INTERNAL_SECRET=<secret>
     .\node_modules\.bin\supabase.cmd functions deploy cloud-staff-admin-sync
     ```
  3. Transfer `scripts/truenas-to-supabase-sync-daemon.cjs` (`SHA-256: EADC32EA4ACBDF478366126C6E75F2A1D7971574414F7ACA45880089CD5F817E`) to `/mnt/data_pool/lesoft/` via SCP, verify hash, set TrueNAS compose env vars (`CLOUD_AUTH_SYNC_FUNCTION_URL`, `CLOUD_SYNC_INTERNAL_SECRET`, `SUPABASE_ANON_KEY`, `TRUENAS_PG_PASSWORD`), and start `truenas-cloud-sync-daemon`.
  4. **Rollback:** `docker compose stop truenas-cloud-sync-daemon` and revert Edge Function deployment in Supabase Dashboard.
- **Honest P0 Boundary:** Desktop `1.9.2-rc.1` `erp_create_user` does not transmit plaintext passwords to PostgreSQL or Edge Functions directly during offline cutover (`cloudAuthSync.pendingCutover = true`); initial TrueNAS-only staff accounts receive high-entropy random Cloud secrets + recovery/reset links until operator-managed Cloud password reset or subsequent Edge-linked client release.

---

### E. Workstation `nas_authenticated` JWT Issuance & Provisioning (`Step 14 — BLOCKER UNTIL LIVE PARITY`)
1. **Mandatory Pre-Condition:** Run `.\scripts\run-truenas-jwt-key-check.ps1` against `100.88.85.6` and observe strict `JWT_SIGNING_KEYS_MATCH`.
2. **Token Architecture & Non-Interchangeability:**
   - **PostgREST / NAS Storage Bearer JWT (`HS256`):** Minted by [`scripts/mint-workstation-nas-jwt.cjs`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/mint-workstation-nas-jwt.cjs) (`role: "nas_authenticated"`, `sub: "ws-pilot-01"`, unique `jti`, `iss: "lesoft-nas-auth"`, `aud: "lesoft-postgrest-storage"`, `30d` default / `90d` strict max TTL).
   - **Migration `008` Operator Session Token (`64-hex`):** Issued per human login by `erp_authenticate_operator`, stored SHA-256 hashed in `le_portal_private.erp_operator_sessions`, valid **only** in volatile Electron main-process memory as `p_session_token` RPC input (**never** accepted by PostgREST as `Authorization: Bearer` — returns `401`).
3. **Minting & Sealed Provisioning Procedure (zero stdout/argv/installer secrets):**
   ```powershell
   # Pipe TrueNAS signing key via stdin from secure admin session (never pass --secret on CLI argv)
   node .\scripts\mint-workstation-nas-jwt.cjs `
     --secret-stdin `
     --workstation-id ws-pilot-01 `
     --ttl-days 30 `
     --compat-verified `
     --out-sealed-file "$env:TEMP\ws-pilot-01.sealed.json"
   ```
   - Enter the JWT via LE-SOFT Workstation Settings UI (or local protected provisioning script reading `--out-sealed-file` and immediately `Remove-Item` shredding `$env:TEMP\ws-pilot-01.sealed.json`) -> Electron persists `enc:v1:safeStorage:` (`DPAPI v10`) in canonical `%APPDATA%\LESOFT\supabase-config.json`.
   - **Renewal & Revocation:** Rotate `jti` per workstation every 30 days (before `<=90d` `exp`); to revoke immediately across the stack, rotate `PGRST_JWT_SECRET` + `NAS_JWT_SECRET_B64` on TrueNAS and re-provision active workstations. **Never** embed JWTs in installers or reuse one permanent credential across all devices.

---

### F. Bind-Mounted NAS Pull-Worker Deployment (`Step 11`)
- **Live Target:** Container `lesoft-nas-pull-worker` (`node:20-alpine`, bind-mounting `/mnt/data_pool/lesoft/nas-pull-replication-worker.cjs -> /app/nas-pull-replication-worker.cjs:ro`).
- **Deploy Steps:**
  1. Upload reviewed `scripts/nas-pull-replication-worker.cjs` (`D4F350CEEC902FA6EA3D5301A4FA71F0E4D355090E0EAF0A1729C064412E2F43`) to `/tmp/nas-pull-replication-worker.cjs.new`.
  2. Verify `sha256sum /tmp/nas-pull-replication-worker.cjs.new`.
  3. Back up current host script: `sudo cp -p /mnt/data_pool/lesoft/nas-pull-replication-worker.cjs /mnt/backup_pool/lesoft/nas-pull-replication-worker.cjs.bak_$(date +%Y%m%d_%H%M%S)`.
  4. Replace atomically (`chmod 0644`), recreate/restart `lesoft-nas-pull-worker`, and verify **inside running container**:
     ```bash
     docker exec lesoft-nas-pull-worker sha256sum /app/nas-pull-replication-worker.cjs
     ```
     Must print `d4f350ceec902fa6ea3d5301a4fa71f0e4d355090e0eaf0a1729c064412e2f43`.

---

### G. WordPress Hardening Deployment Safety (`Step 13`)
1. On Hostinger SSH (`u844765482`), back up live plugin archive (`tar -czf ~/backups/le-make-sales-portal_<ts>.tar.gz ...`) and export `le_make_*` `wp_options` outside web root (`chmod 0600`).
2. Verify `AUTH_SALT` / `SECURE_AUTH_SALT` constants in `wp-config.php` are static (required so `enc:v1:` AES-256-GCM options decrypt deterministically).
3. On isolated build copy of `F:\Repository\Dev-Leading-Edge`, apply [`PROPOSED_WP_PORTAL_HARDENING.patch`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/PROPOSED_WP_PORTAL_HARDENING.patch), run `php -l` and `vendor/bin/phpunit --no-coverage` (`204 tests, 1,037 assertions` on `PHP 8.3.36`), build clean plugin zip + SHA-256.
4. Deploy exact tested artifact to Hostinger, click **Save Changes** in WP Admin -> LE Make Portal Settings so `enc:v1:` replaces plaintext options, verify `enc:v1:` decrypt round-trip cleanly via boolean check (**never** log option values or ciphertexts), then verify upload `X-Subfolder`, signed proxy (`403` forged `sig`, SVG CSP), sales role price hiding, and order idempotency.

---

### H. Code Signing & Pilot Distribution Policy (`Step 14` & `Sec 9`)
- `LESOFT-Setup-1.9.2-RC1.exe` is currently **`NotSigned`**.
- **Preferred Policy:** Sign `LESOFT-Setup-1.9.2-RC1.exe` (and embedded Electron `LESOFT.exe`) with organizational Authenticode certificate + RFC 3161 timestamp prior to deployment (`Get-AuthenticodeSignature` -> `Valid`).
- **Authorized Pilot Exception Only:** If organizational signing is pending during the initial **single-workstation** pilot, IT leadership may issue a scoped exception strictly for workstation `ws-pilot-01`, verifying installer SHA-256 (`3EED9FE9...`) from manifest and distributing exclusively over internal IT share. **Never** use an unsigned pilot exception for fleet rollout.

---

## 3. Master 17-Step Maintenance & Cutover Sequence

| Step | Target | Prerequisites | Exact Command / Procedure | Expected Result | Rollback | Approval Requirement |
|---|---|---|---|---|---|---|
| **1** | Offline Staging & Verification Baseline | Clean `chore/phase1c4-jwt-fail-closed` worktree, Nov 25 backup, PHP `8.3-gd`, Docker | Run `PS 5.1 AST (5/5)`, `tsc --noEmit`, `npm run lint`, `npm test` (`92/5`), `npm run test:pg` (`28/28`), ephemeral MySQL 8 (`10/10`), `test:electron:jwt`, Electron ABI `143` SQLite (`10/10`), Nov 25 live backup E2E + `007_and_008_rollback.sql`, isolated WP PHP `8.3-gd` (`192/959` & `204/1037`), `git apply --check` | Zero failures across all local/disposable gates; **live prod & 7-step disposable VM installer lifecycle (`BLK-09`) remain open acceptance gaps** | Discard temp staging containers/copies (no prod state touched) | Engineering Lead |
| **2** | TrueNAS (`100.88.85.6`) Read-Only Key Parity | Tailscale SSH key `id_ed25519_truenas`, Step 1 PASS | `.\scripts\run-truenas-jwt-key-check.ps1` | Single stdout keyword: **`JWT_SIGNING_KEYS_MATCH`** (`exit 0`; zero secrets printed) | Read-only check; stop (`NO-GO`) and align secrets if `MISMATCH`/`UNAVAILABLE` | Operator + Security Lead |
| **3** | `lesoft-postgres` & Off-NAS Encrypted Backup Storage | Step 2 `JWT_SIGNING_KEYS_MATCH` | Run interactive Phase 1C.5 TrueNAS backup (`/mnt/backup_pool/lesoft/`), `scp` offsite to encrypted storage, `sha256sum -c MANIFEST_<ts>.sha256`, test `pg_restore` into isolated PG 16 container | All 5 artifacts match SHA-256 AND isolated `pg_restore` succeeds cleanly | Re-run backup / resolve storage space before touching prod | Operator |
| **4** | TrueNAS `ix-postgres` App (`/mnt/.ix-apps/app_mounts/postgres/data`) | Steps 1–3 PASS, authorized maintenance window | Inspect -> verify `lesoft-postgres` healthy -> `sudo midclt call app.stop ix-postgres` -> verify stopped -> `tar -czf` `/mnt/backup_pool/lesoft/ix_postgres_prestop_<ts>.tar.gz` -> `sha256sum -c` (**never delete dataset**) | `ix-postgres` stopped permanently; `RestartCount` churn stops; verified static archive created; `:5432` healthy on `lesoft-postgres` | Extract archive for inspection or `sudo midclt call app.start ix-postgres` (only with off-`:5432` port) | Change Advisory / Infra Admin |
| **5** | ERP Users, Hostinger Portal, Cloudflare Maintenance Notice | Steps 1–4 complete, maintenance window active | Announce ERP downtime window; temporarily put portal/ERP clients in maintenance quiescence | Zero active staff writes in flight against `lesoft-postgres` | Re-enable normal user access | Ops Manager |
| **6** | `lesoft-nas-pull-worker`, `lesoft-connection-manager` | Step 5 quiescence active | `docker stop lesoft-nas-pull-worker` (and hold new writes) | Worker exited `0`; `pg_stat_activity` shows zero active replication writers | `docker start lesoft-nas-pull-worker` | Operator |
| **7** | `lesoft-postgres` DB `lesoft` (`Migration 007`) | Steps 2, 3, 6 PASS; `sha256sum -c MIGRATIONS.sha256` matches `9DEA9720...` | `docker exec -i lesoft-postgres psql -v ON_ERROR_STOP=1 -U admin -d lesoft < /tmp/lesoft_cutover_<ts>/007_transitional_postgrest_security.sql` | Transaction commits cleanly (`exit 0`); `web_anon` locked down; runtime grants applied | Atomic transaction rollback on error, or Step 3 full restore if post-commit issue | DBA / Release Manager |
| **8** | `lesoft-postgres` DB `lesoft` (`Migration 008`) | Step 7 PASS; `sha256sum -c MIGRATIONS.sha256` matches `C0E685FE...` | `docker exec -i lesoft-postgres psql -v ON_ERROR_STOP=1 -U admin -d lesoft < /tmp/lesoft_cutover_<ts>/008_scoped_admin_rpcs.sql` | 14 `erp_*` RPCs & `le_portal_private.erp_operator_sessions` created cleanly (`exit 0`) | Atomic transaction rollback on error, or Step 3 full restore | DBA / Release Manager |
| **9** | TrueNAS Container `lesoft-db-api-lesoft-db-api-1` (`PostgREST v12.2.0`) | Steps 7–8 PASS; pre-cutover `docker inspect` snapshot saved privately | Verify `authenticator` (`rolsuper=false`, `web_anon` + `nas_authenticated` member), set password cleanly, RFC 3986 percent-encode `PGRST_DB_URI`, update TrueNAS app/compose & recreate container, run `docker kill -s USR1 lesoft-db-api-lesoft-db-api-1` | `pg_stat_activity` shows `usename = authenticator` (zero `admin` PostgREST sessions); `current_user = authenticator` | Recreate container using saved `admin` `PGRST_DB_URI` snapshot (`< 30s`) | Infra + Security Lead |
| **10** | Live PostgREST `:3001` / `db.lenas.me` Security Gates | Step 9 PASS | Verify `web_anon` -> `401`/`403`, `role=anon` -> `403`, `/users?select=password_hash` -> `403`, `POST /user_groups` -> `403`, `DELETE /billing_customers` -> `403`, valid `nas_authenticated` `GET /make_product_colors?limit=0` -> `200`, `erp_authenticate_operator` -> `200`, 64-hex Bearer token -> `401` | Every security denial & RPC boundary matches `POST_DEPLOYMENT_VERIFICATION_CHECKLIST.md` | Forward SQL grant fix + `SIGUSR1` or Step 9 rollback | Security Lead |
| **11** | TrueNAS `lesoft-nas-pull-worker` (`/mnt/data_pool/lesoft/nas-pull-replication-worker.cjs`) | Steps 9–10 PASS | Back up existing `.cjs` (`cp -p ... .bak_<ts>`), SCP new `.cjs` (`D4F350CE...`), verify SHA-256, start/recreate `lesoft-nas-pull-worker`, run `docker exec lesoft-nas-pull-worker sha256sum /app/nas-pull-replication-worker.cjs` | Running container script hash equals `d4f350ce...`; logs preserve `NULL` vs `0` prices & retry cleanly | Restore `.bak_<ts>` host script & restart container (`sha256sum` inside container) | Operator |
| **12** | Supabase Cloud Edge Functions + `truenas-cloud-sync-daemon` | Steps 9–11 PASS, `CLOUD_SYNC_INTERNAL_SECRET` set | Deploy `cloud-staff-admin-sync` via Supabase CLI (`supabase secrets set` + `functions deploy`); deploy/start `truenas-cloud-sync-daemon` on TrueNAS with env secrets; test one Cloud user/group/order cycle | `users.auth_id` back-linked cleanly, Cloud group/order mirrored, zero desktop `service_role`, lag = `0` | Stop `truenas-cloud-sync-daemon` & revert Edge Function version | Release Manager |
| **13** | Hostinger WordPress (`portal.leadingedge.com.bd`) | Steps 9–10 PASS, live tarball & `wp_options` backup (`chmod 0600`), `AUTH_SALT` pinned | Build clean plugin zip from isolated `Dev-Leading-Edge` + `PROPOSED_WP_PORTAL_HARDENING.patch` (`204/204` PHPUnit PASS), deploy to Hostinger, click **Save Changes** in WP Admin, run upload/proxy/order checks | `le_make_*` options saved with `enc:v1:`; upload `X-Subfolder` + signed proxy (`200`/forged `403`/SVG sandbox) + pricing/idempotency PASS; exit maintenance mode | Restore pre-deploy plugin tarball + `wp_options` backup + flush cache | Web + Release Manager |
| **14** | Pilot Workstation (`ws-pilot-01`) | Steps 2, 9–13 PASS, Authenticode signature OR approved single-pilot exception, manifest SHA-256 verified | Back up `%APPDATA%\LESOFT` & `%APPDATA%\le-soft`; install `LESOFT-Setup-1.9.2-RC1.exe`; mint 30d scoped JWT (`mint-workstation-nas-jwt.cjs --secret-stdin --workstation-id ws-pilot-01 --ttl-days 30 --compat-verified`); provision into `safeStorage` (`DPAPI v10`); shred temp file | Zero `serviceRoleKey` fields; cold launch succeeds; `enc:v1:safeStorage:` encrypted with zero secrets in logs | Back up profile, uninstall `1.9.2-rc.1`, reinstall `LESOFT-Setup-1.9.2.exe`, restore profile | IT Admin + Operator |
| **15** | End-to-End Business & Security Acceptance on Pilot | Step 14 PASS | Run login (`erp_authenticate_operator`), password change, user/group CRUD check, billing/voucher entry, MAKE catalog/order/pricing (`NULL` vs `0`), encrypted file upload/view, and negative `007`/`008` checks | 100% authorized workflows PASS (`0` unexpected `401`/`403`/`5xx`); all unauthorized probes return `401`/`403` | Capture sanitized telemetry & revert failed component cleanly | QA + Business Owner |
| **16** | Supervised 24–48h Pilot Observation | Step 15 PASS | Monitor sanitized metrics per Section 8 matrix (distinguishing expected security denials from zero unexplained authorized `401`/`403`, zero `5xx`, zero order duplicates/upload/replication/DB/session failures) | 24–48h continuous clean telemetry with zero abort criteria triggered | Hold fleet rollout & roll back impacted subsystem if abort criterion fires | Engineering + Ops Leads |
| **17** | Remaining Desktop Fleet Workstations | Step 16 48h sign-off COMPLETE + **organizational Authenticode signing complete** | Sign final fleet installer (resolve `NotSigned` state), provision unique per-workstation scoped JWT (`sub`, `jti`), roll out station-by-station with profile backup | All workstations running hardened `1.9.2-rc.1+` with zero desktop `service_role` keys | Per-workstation rollback to preserved profile + `1.9.2` if needed | Executive Sponsor + Release Manager |
