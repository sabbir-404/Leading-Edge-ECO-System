# Production Deployment Log — LE-SOFT ERP & Leading Edge Portal

**Log Timestamp:** `2026-11-26 +06:00` *(supersedes Nov 21 log; see [TEST_RESULTS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/TEST_RESULTS.md) & [REMAINING_BLOCKERS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/REMAINING_BLOCKERS.md))*  
**Deployment Classification:** **`STAGING_VERIFIED`** / **`PRODUCTION_CUTOVER_PENDING`**  
**Target Workspace:** `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT` (`chore/phase1c4-jwt-fail-closed` @ `05af3c7355a2e24fe0365430035befecc004ffc3`)

---

## 1. Actions Executed & Verified Across Nov 21–26 Engineering Cycle

1. **PowerShell Runner Suite & Self-Contained SQL Migration / Rollback Readiness (`BLK-12`):**
   - Verified `5/5` PowerShell 5.1 scripts (`Parser::ParseFile()` `0` errors), including `run-truenas-jwt-key-check.ps1` (`2,811` B, `cde06a34...`) and fixed `run-truenas-maintenance-session.ps1` (`7F197F8F...`) sourcing local [`007_transitional_postgrest_security.sql`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/database/postgresql/migrations/007_transitional_postgrest_security.sql) (`9DEA9720...`) and [`008_scoped_admin_rpcs.sql`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/database/postgresql/migrations/008_scoped_admin_rpcs.sql) (`C0E685FE...`) plus deterministic [`007_and_008_rollback.sql`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/database/postgresql/rollback/007_and_008_rollback.sql) (`71742C1B...`).
2. **Regenerated & Verified Complete Candidate Patch (`PROPOSED_LE_SOFT_RELEASE_CANDIDATE_COMPLETE.patch`):**
   - Size: **`897,098` B**, **`64` files**, BOM-free, SHA-256 **`FC5A21BBC476BC41088AE621C63CDE64425DD851A0BF8B9B4B6BD3D2A782E233`**.
   - Verified `git apply --check` exit `0` against clean `git archive` of baseline `05af3c73` (`COMPLETE_PATCH_APPLY_CHECK=0` & `PULL_PATCH_APPLY_CHECK=0`), alongside `PROPOSED_NAS_PULL_WORKER_PRICING_FIX.patch` (`16,956` B, `a5a45cde...`).
   - Synchronized both identical `ARTIFACT_AND_PATCH_MANIFEST.sha256` files (`0` mismatches).
3. **Executed Post-Final-Edit Automated Verification & Payload Validation:**
   - Executed `tsc=0`, `eslint=0`, `npm test` **`92 passed | 5 skipped (97)` / `1,254 passed | 51 skipped (1,305)`**, `test:pg` **`3/3` files `28/28`**, ephemeral `mysql:8.0` **`1/1` file `10/10`**, Electron ABI `143` SQLite **`2/2` files `10/10`**, `test:electron:jwt` **`REAL_ELECTRON_DPAPI_INTEGRATION_PASS`**, Nov 25 live backup `20261125_104018` E2E + rollback **`NOV25_E2E_AND_ROLLBACK_PASS=1`**, and `-Phase VerifyBackupRestore` **`OFF_NAS_RESTORE_VERIFIED=1`**.
   - Rebuilt and inspected `release/LESOFT-Setup-1.9.2-RC1.exe` (`182,737,122` B, SHA-256 `3EED9FE917FA142E214E7BC5163CD2E554FE6C9297AF22E0CE3D94D073827CD4`, `NotSigned`; `283` packages matching `1.9.2`) via `7za.exe` extraction & `--user-data-dir` cold GUI boot (`NoSpaces` & `Install With Spaces`); **7-step disposable Windows VM NSIS lifecycle test remains open gap `BLK-09`**. Baseline `LESOFT-Setup-1.9.2.exe` (`182,737,016` B, SHA-256 `fc0596c0...`) verified unchanged.
4. **Live Infrastructure & Portal Observations (`Zero Unapproved Cutover Mutations`):**
   - **TrueNAS (`100.88.85.6`):** Live signing-key parity verified **`JWT_SIGNING_KEYS_MATCH`** (Nov 23/24) and Nov 25 backup `20261125_104018` captured + off-NAS restored (`VerifyBackupRestore` -> `tables=77`). Previously observed host metrics: `543–616 MiB` available / `7.6 GiB` RAM, `0 B` swap, `data_pool` unmirrored stripe, `ix-postgres` crash-looping (`RestartCount=20654`, `:5432`), inactive `NUT` UPS (`BLK-07`), and interactive `sudo` gate for Session 2 (`BLK-01`) & Session 3 (`BLK-10`).
   - **Hostinger WordPress (`portal.leadingedge.com.bd`):** Verified `WP 7.1.5`, `PHP 8.3.37`, Cloudflare TLS HTTP `200`, `db.lenas.me` HTTP `200`, live plugins matching `3b04f32e`, `storage.lenas.me/health` Cloudflare Access `403`, Supabase `402 exceed_egress_quota`, plaintext `le_make_cf_client_secret` (`len=54`), pending sync queues (`1` order, `2` files), `edit_published_posts=false`, and `portal.leadinged.ge.com.bd` DNS `NXDOMAIN` (`BLK-06`).
   - **WordPress Isolated PHPUnit (`le-portal-php-test:8.3-gd`, `PHP 8.3.36`):** Clean `3b04f32e` + `PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch` (`4E87D5DF...`) passed **`OK (192 tests, 959 assertions)`**; isolated `Dev-Leading-Edge` tree (`core.autocrlf true`) + `PROPOSED_WP_PORTAL_HARDENING.patch` (`44693937...`) passed **`OK (204 tests, 1037 assertions)`** (`F:\Repository\Dev-Leading-Edge` untouched).

---

## 2. Live Deployments Intentionally Deferred (`PRODUCTION_CUTOVER_PENDING`)

| Target | Planned Change | Reason Deferred / Current State |
|---|---|---|
| **TrueNAS PostgreSQL / PostgREST (`BLK-01`)** | Re-confirm `JWT_SIGNING_KEYS_MATCH`, capture fresh backup if writes occurred after `2026-11-25 10:40`, stop `ix-postgres` BEFORE archiving dataset, apply `007` + `008`, recreate `lesoft-db-api` as `authenticator` | Requires approved downtime window & interactive `sudo` Session 2 |
| **TrueNAS Workers / Storage (`BLK-10`)** | Deploy `nas-storage-server.js` (`6DE56F7E...`), `nas-pull-replication-worker.cjs` (`D4F350CE...`), `truenas-cloud-sync-daemon` (`EADC32EA...`) | Awaits Session 2 `authenticator` & interactive `sudo` Session 3 (+ Supabase Cloud quota/token for daemon) |
| **Supabase Cloud (`ildkkgjrolcjijwfokek`, `BLK-02`)** | Clear `402 exceed_egress_quota`, deploy `cloud-staff-admin-sync` (`0EFE30B0...`) + `CLOUD_SYNC_INTERNAL_SECRET` | Missing CLI `SUPABASE_ACCESS_TOKEN` + live project HTTP `402 exceed_egress_quota` |
| **Hostinger WordPress (`portal.leadingedge.com.bd`, `BLK-04`)** | Deploy patched portal bundle + encrypt `wp_options` (`enc:v1:`) + purge caches | Deferred cleanly to Session 6 after `storage.lenas.me` Cloudflare Access (`BLK-03`) & baseline choice (`3b04f32e` vs `Dev-Leading-Edge` working tree) |
| **Desktop Pilot / Fleet (`BLK-09`, `BLK-05`)** | Clear 7-step disposable Windows VM installer gate (`BLK-09`), Authenticode sign installer (`BLK-05`) / pilot exception, mint `ws-pilot-01` JWT, install `1.9.2-rc.1` | Blocked on VM lifecycle gate (`BLK-09`), code-signing cert (`BLK-05`), and Session 2 (`BLK-01`) |
