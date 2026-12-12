# Production Operational Status — LE-SOFT ERP & Leading Edge Portal

**Status:** **`STAGING_VERIFIED`** *(**`PRODUCTION_CUTOVER_PENDING`** — Live cutover **NOT** complete; not yet `PRODUCTION_OPERATIONAL`; reconciled register `BLK-01..BLK-12` in [REMAINING_BLOCKERS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/REMAINING_BLOCKERS.md))*  
**Assessment Timestamp:** `2026-11-26 +06:00` *(supersedes Nov 21 snapshot)*  
**Worktree / Branch:** `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT` (`chore/phase1c4-jwt-fail-closed`, baseline `05af3c7355a2e24fe0365430035befecc004ffc3`)  
**Release Candidate:** `1.9.2-rc.1` ([LESOFT-Setup-1.9.2-RC1.exe](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/LESOFT-Setup-1.9.2-RC1.exe))

---

## 1. Subsystem Readiness Matrix

| Subsystem | Engineering & Staging Status | Live Production State | Controlling Gate / Blocker |
|---|---|---|---|
| **LE-SOFT Electron Desktop (`1.9.2-rc.1`)** | **`STAGING_VERIFIED` (With Open VM Lifecycle Gap `BLK-09`)** (`tsc=0`, `eslint=0`, `92 passed \| 5 skipped (97)` Vitest, `10/10` ABI `143` SQLite, `REAL_ELECTRON_DPAPI_INTEGRATION_PASS`, `7za.exe` payload `283` pkgs + `--user-data-dir` cold GUI boot PASS) | **Not Deployed** (`LESOFT-Setup-1.9.2.exe` `FC0596C0...` preserved untouched; `LESOFT-Setup-1.9.2-RC1.exe` `3EED9FE9...` is `NotSigned`) | **Open Gap `BLK-09`:** 7-step genuine disposable Windows VM NSIS lifecycle test unexecuted + **`BLK-05`** Authenticode signing + **`BLK-01`** TrueNAS `007`/`008` + pilot JWT |
| **TrueNAS PostgreSQL `16.15` (`lesoft`) & PostgREST `v12.2.0`** | **`STAGING_VERIFIED`** (`test:pg` `28/28`, Nov 25 live backup `20261125_104018` `VerifyBackupRestore` `tables=77` + `verify_nov25_live_backup_e2e.mjs` `007`->`008` + `authenticator` + `007_and_008_rollback.sql` PASS) | **Pre-Cutover Live** (`http://100.88.85.6:3001/` pre-`007`; `ix-postgres` crash-looping on `:5432`; Nov 25 backup `20261125_104018` captured) | **`BLK-01` / `BLK-07` / `BLK-08`:** Interactive `sudo` Session 2 window (`ix-postgres` stop BEFORE archive, `007`->`008`, recreate `lesoft-db-api` as `authenticator`; fresh backup if writes occurred after `10:40`) |
| **TrueNAS JWT Key Parity** | **`STAGING_VERIFIED`** (`run-truenas-jwt-key-check.ps1` `CDE06A34...` parsed `0` errors; `truenas-jwt-key-compat-script.test.ts` `3/3 PASS`) | **Live Parity Verified (`JWT_SIGNING_KEYS_MATCH`)** (Nov 23/24 interactive check; re-confirm immediately before Session 2) | **`BLK-01`:** Re-confirm `JWT_SIGNING_KEYS_MATCH` before Session 2 DDL & Session 7 pilot mint |
| **TrueNAS Encrypted Media Storage & Pull Worker** | **`STAGING_VERIFIED`** (`nas-storage-server.js` `6DE56F7E...` `17,456` B `4/4 PASS`; `nas-pull-replication-worker.cjs` `D4F350CE...` `172,071` B `63/63 PASS`) | **Pre-Hardening Live** (`:8081/health` `200`, `:8085/health` `200`; live storage `12,465` B Oct 23; pull worker `158,221` B Oct 22; `storage.lenas.me/health` Cloudflare `403`) | **`BLK-10` / `BLK-03`:** TrueNAS `sudo` Session 3 deploy + Cloudflare Access Service Auth policy for `storage.lenas.me` |
| **Supabase Cloud Failover & Auth Sync (`ildkkgjrolcjijwfokek`)** | **`STAGING_VERIFIED`** (`cloud-staff-sync-and-replication.test.ts` `3/3 PASS`) | **Restricted / Undeployed Live** (HTTP **`402 exceed_egress_quota`** observed from Hostinger; `cloud-staff-admin-sync` & `truenas-cloud-sync-daemon` undeployed) | **`BLK-02`:** Clear billing/egress (`402`) on `ildkkgjrolcjijwfokek` ONLY (**never `qqbmenzwhbdzliuzdbqk`**), set CLI `SUPABASE_ACCESS_TOKEN` & `CLOUD_SYNC_INTERNAL_SECRET` |
| **WordPress Portal (`https://portal.leadingedge.com.bd`)** | **`STAGING_VERIFIED`** (Docker `PHP 8.3.36` `le-portal-php-test:8.3-gd`: clean `3b04f32e` + `PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch` `4E87D5DF...` -> **`192/959 PASS`**; isolated `Dev-Leading-Edge` tree + `PROPOSED_WP_PORTAL_HARDENING.patch` `44693937...` -> **`204/1037 PASS`**) | **Live Active on Prior Baseline** (`Dev-Leading-Edge HEAD` `3b04f32e`, `WP 7.1.5`, `PHP 8.3.37`, `db.lenas.me` HTTP `200`; `le_make_cf_client_secret` unencrypted `len=54`, `storage.lenas.me` CF Access `403`) | **`BLK-04` / `BLK-03` / `BLK-06`:** Deploy patched plugin (`Session 6`), click WP Admin **Save Changes** (`enc:v1:`), purge caches; fix Cloudflare Access (`Session 5`) |

---

## 2. Preserved Production & Repository Boundaries

- Protected workspaces verified untouched (`git status` / preserved commits): `F:\Code\Leading-Edge-integration\LE-SOFT` (`release/v1.9.2`, baseline `05af3c73`), `F:\Code\Leading Edge\LE-SOFT` (`feat/failover-uploads-buffer`), `F:\Repository\Dev-Leading-Edge` (no writes performed), `release/LESOFT-Setup-1.9.2.exe` (`FC0596C0...`), live TrueNAS data/configuration, live WordPress plugin runtime, Supabase Cloud `ildkkgjrolcjijwfokek` and unrelated MCP project `qqbmenzwhbdzliuzdbqk`.
- See [REMAINING_BLOCKERS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/REMAINING_BLOCKERS.md) for the exact external prerequisites blocking live production operationalization.
