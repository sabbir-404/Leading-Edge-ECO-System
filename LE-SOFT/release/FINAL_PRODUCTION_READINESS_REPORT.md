# Final Production Readiness Report — LE-SOFT ERP (`1.9.2-rc.1`)

**Report Date:** `2026-11-25` (`Asia/Dhaka` / UTC+06:00)  
**Target Workspace:** `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT`  
**Branch / Baseline:** `chore/phase1c4-jwt-fail-closed` over baseline `05af3c7355a2e24fe0365430035befecc004ffc3`  
**Release Candidate:** `1.9.2-rc.1` ([LESOFT-Setup-1.9.2-RC1.exe](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/LESOFT-Setup-1.9.2-RC1.exe))  
**Engineering Status:** **`ENGINEERING_COMPLETE`** / **`STAGING_VERIFIED`** *(inside isolated/disposable environments)*  
**Live Production Verdict:** **`PRODUCTION_CUTOVER_PENDING`** *(**`NO-GO`** for immediate live cutover)*

---

## 1. Verdict & Honest Distinction of Remaining Gaps (`NO-GO` / `PRODUCTION_CUTOVER_PENDING`)

Production cutover remains **`PRODUCTION_CUTOVER_PENDING` (`NO-GO`)**. Blocking factors extend beyond maintenance scheduling and approvals — cutover is gated by **active external service/billing restrictions, undeployed server/cloud/portal runtimes, infrastructure reliability risks, missing Authenticode signing, unexecuted live production verification, and an explicit desktop installer lifecycle acceptance gap**:

1. **Zero Failures Among Executed Tests:** Every automated suite executed against source, TypeScript, ESLint, PowerShell 5.1 AST, disposable PostgreSQL `16.15`, ephemeral MySQL `8.0`, Electron DPAPI/ABI `143` SQLite, isolated Docker PHP `8.3.36` WordPress, and extracted RC1 payload passed with **zero failures** (`0`).
2. **Tests Passed Only in Disposable / Isolated Environments:** Nov 25 backup restore (`20261125_104018`), `007`/`008` migrations & `007_and_008_rollback.sql`, `postgrest/postgrest:v12.2.0` (`authenticator`), `test:pg`, ephemeral `mysql:8.0`, `cloud-staff-sync-and-replication.test.ts` (mocked Cloud/Auth HTTP), `nas-storage-hardening.integration.test.ts`, and isolated Docker WordPress PHPUnit all ran solely against local/disposable containers or copies — **NOT** against live TrueNAS, Supabase Cloud, or Hostinger.
3. **Tests Skipped by Environment Guards:** Default Node `npm test` skipped `5` files (`29` tests) + `22` conditional tests inside `5` partially skipped files = **`51` skipped tests** (`49` covered cleanly by separate dedicated disposable runners `test:pg`, ephemeral MySQL 8, Electron ABI `143` SQLite, Nov 25 E2E, and extracted RC1 payload boot; remaining skips require live TrueNAS storage `:8081` or live NSIS host installation).
4. **Actual Live Production Checks NOT Performed:** Live TrueNAS DDL (`007`/`008`), live `ix-postgres` stop/archive, live PostgREST `authenticator` traffic, live hardened Storage/Pull-Worker execution, live `cloud-staff-admin-sync` Cloud->NAS mirroring, live Cloudflare `storage.lenas.me` authenticated health check, live Hostinger WordPress `enc:v1:` option save & salesperson browser portal workflow, and `ws-pilot-01` 24–48h live pilot observation remain **unexecuted**.
5. **External Services Not Yet Available:** Supabase `ildkkgjrolcjijwfokek` returns **`402 exceed_egress_quota`** (`SUPABASE_ACCESS_TOKEN` unset on CLI), `https://storage.lenas.me/health` returns **`403 Cloudflare Access Forbidden`**, and no organizational Authenticode signing certificate is installed (`SignatureStatus: NotSigned`).
6. **Desktop Installer Lifecycle Acceptance Gap (`BLK-09`):** Clean NSIS install, interactive login + credential persistence, `1.9.2 -> 1.9.2-rc.1` in-place upgrade profile preservation, full uninstall, and reinstall were **not executed in a genuine disposable Windows VM** because no safe disposable Windows VM/Sandbox exists on this host and running NSIS on user `sabbi` mutates real `SHGetFolderPath` `%APPDATA%\le-soft` & HKCU uninstall state.

---

## 2. Canonical Blocker Summary (`BLK-01` .. `BLK-12`)

See [REMAINING_BLOCKERS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/REMAINING_BLOCKERS.md) for the complete unified register separating all six required categories:
- **Pending Production Deployments & Operator Auth:** `BLK-01` (TrueNAS `ix-postgres`, `007`->`008`, `authenticator`, fresh backup if writes occurred after `10:40`), `BLK-04` (Hostinger WordPress deploy + `enc:v1:` save), `BLK-05` (`ws-pilot-01` pilot after signing/exception), `BLK-10` (TrueNAS Storage & Pull-Worker deploy).
- **External Billing / Service Blockers:** `BLK-02` (Supabase `ildkkgjrolcjijwfokek` `402 exceed_egress_quota` — never `qqbmenzwhbdzliuzdbqk`), `BLK-03` (Cloudflare Access `storage.lenas.me` `403`), `BLK-05` (`NotSigned` installer).
- **Infrastructure Reliability Risks & Hygiene Preserved:** `BLK-06` (`portal.leadingedge.com.bd` authoritative vs `portal.leadinged.ge.com.bd` `NXDOMAIN`), `BLK-07` (TrueNAS `7.6 GiB` RAM / `543–616 MiB` free / `0 B` swap, `ix-postgres` `:5432` crash loop, unmirrored striped `data_pool` + single-chassis `backup_pool`, inactive `NUT` UPS), `BLK-08` (Windows Docker Desktop non-resident post-reboot behavior).
- **Release Acceptance Gaps:** `BLK-09` (genuine disposable Windows VM 7-step NSIS lifecycle test + `%APPDATA%\le-soft` vs legacy `%APPDATA%\LESOFT` path note).
- **Completed Software Engineering Remediations:** `BLK-11` (Electron IPC `39+4` auth/role checks, `MediaProtocolService`, DPAPI `safeStorage`, `service_role` removal, `build/uninstall.nsh` `${ifNot} ${isUpdated}`), `BLK-12` (self-contained `007`, `008`, `007_and_008_rollback.sql`, PS 5.1 AST `5/5`, complete `64`-file candidate patch `git apply --check` `0`, `0` manifest mismatches in [ARTIFACT_AND_PATCH_MANIFEST.sha256](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/ARTIFACT_AND_PATCH_MANIFEST.sha256)).

---

## 3. Verified Snapshot & Engineering Evidence (`2026-11-25`)

- **Default Vitest (`npm test`):** `92 passed | 5 skipped (97)` files; `1,254 passed | 51 skipped (1,305)` tests (`0` failed, `27.29s`).
- **PostgreSQL (`npm run test:pg`):** `3/3` files, `28/28` tests (`0` failed).
- **Disposable Ephemeral MySQL 8 (`mysql:8.0`):** `1/1` file, `10/10` tests (`0` skipped, `0` failed).
- **Electron Real `DPAPI v10` (`npm run test:electron:jwt`):** `REAL_ELECTRON_DPAPI_INTEGRATION_PASS` (`exit 0`).
- **Native Electron ABI `143` SQLite (`ELECTRON_RUN_AS_NODE=1` + `TEST_REAL_SQLITE=true`):** `2/2` files, `10/10` tests (`0` skipped, `25,000` WAL rows in `227.2 ms`).
- **WordPress PHP `8.3.36` (`le-portal-php-test:8.3-gd`):** Clean `3b04f32e` + `HEAD` patch -> `192 tests, 959 assertions` (`exit 0`); `Dev-Leading-Edge` tree + `HARDENING` patch -> `204 tests, 1,037 assertions` (`exit 0`).
- **Nov 25 Live Backup E2E + Rollback (`20261125_104018` clone):** `NOV25_E2E_AND_ROLLBACK_PASS=1` & `OFF_NAS_RESTORE_VERIFIED=1` (`PostgreSQL 16.15`, `77` tables, `207` constraints, `243` indexes, `007_and_008_rollback.sql` preserving `portal_authenticate_staff`).
- **Static & Packaging Gates:** PS 5.1 AST `5/5` clean; `tsc --noEmit` exit `0`; `eslint` exit `0`; RC1 extracted `7za.exe` payload (`3EED9FE9...`, `283` packages, `{"sqlite":1,"sharp":"0.35.5","bcryptHashLen":60,"mysql2Ok":true,"updaterOk":true}`, cold GUI boot alive 6.5s); Complete `64`-file patch (`git apply --check` exit `0` against `05af3c73`; exact byte count & SHA-256 in [ARTIFACT_AND_PATCH_MANIFEST.sha256](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/ARTIFACT_AND_PATCH_MANIFEST.sha256)).

---

## 4. Authoritative Deliverable Package (`release/`)

- [REMAINING_BLOCKERS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/REMAINING_BLOCKERS.md) & [FINAL_BLOCKERS_AND_OPERATOR_ACTIONS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/FINAL_BLOCKERS_AND_OPERATOR_ACTIONS.md)
- [FINAL_DEPLOYMENT_RUNBOOK.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_RUNBOOK.md) & [PRE_DEPLOYMENT_OPERATOR_RUNBOOK.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/PRE_DEPLOYMENT_OPERATOR_RUNBOOK.md)
- [PRODUCTION_ROLLBACK_RUNBOOK.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/PRODUCTION_ROLLBACK_RUNBOOK.md) & [ROLLBACK_AND_DISASTER_RECOVERY_PLAN.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/ROLLBACK_AND_DISASTER_RECOVERY_PLAN.md)
- [INFRASTRUCTURE_REQUIREMENTS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/INFRASTRUCTURE_REQUIREMENTS.md) & [EXTERNAL_OPERATOR_ACTIONS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/EXTERNAL_OPERATOR_ACTIONS.md)
- [TEST_RESULTS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/TEST_RESULTS.md) & [PACKAGING_AND_INSTALLER_VERIFICATION.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/PACKAGING_AND_INSTALLER_VERIFICATION.md)
- [RELEASE_ACCEPTANCE_CHECKLIST.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/RELEASE_ACCEPTANCE_CHECKLIST.md) & [OPERATOR_EXECUTION_GUIDE.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/OPERATOR_EXECUTION_GUIDE.md)
- [ARTIFACT_AND_PATCH_MANIFEST.sha256](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/ARTIFACT_AND_PATCH_MANIFEST.sha256)
