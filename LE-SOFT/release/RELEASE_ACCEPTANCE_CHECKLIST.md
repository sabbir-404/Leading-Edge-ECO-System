# Release Acceptance Checklist — LE-SOFT ERP (`1.9.2-rc.1`)

**Candidate Version:** `1.9.2-rc.1` (`chore/phase1c4-jwt-fail-closed` @ baseline `05af3c7355a2e24fe0365430035befecc004ffc3`)  
**Current Decision:** **`PRODUCTION_CUTOVER_PENDING`** *(Engineering & Disposable Verification Complete; Live Cutover & Disposable-VM Installer Lifecycle Gaps Open)*

---

## 1. Local / Disposable Engineering & Verification Gates *(Executed `2026-11-25`)*

- [x] **Static & Type Gates:** PS 5.1 AST `5/5` (`0` errors); `npx tsc --noEmit` exit `0`; `npm run lint -- --max-warnings 0` exit `0`.
- [x] **Default Vitest (`npm test`):** `92 passed | 5 skipped (97)` files; `1,254 passed | 51 skipped (1,305)` tests; `0` failed (`27.29s`). *(Note: `51` skipped tests are environment-gated — see [TEST_RESULTS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/TEST_RESULTS.md)).*
- [x] **Disposable DB & Runtime Suites:** `npm run test:pg` (`28/28` PASS on ephemeral PG 16), ephemeral Docker `mysql:8.0` (`10/10` PASS, `0` skipped), `npm run test:electron:jwt` (`REAL_ELECTRON_DPAPI_INTEGRATION_PASS`), native Electron ABI `143` SQLite (`10/10` PASS, `25,000` WAL rows in `227.2 ms`).
- [x] **Isolated Nov 25 DB Cutover & Rollback Rehearsal:** `NOV25_E2E_AND_ROLLBACK_PASS=1` & `OFF_NAS_RESTORE_VERIFIED=1` against disposable clones of `20261125_104018` + `postgrest:v12.2.0` (`authenticator`), including `007_and_008_rollback.sql` preserving `portal_authenticate_staff`.
- [x] **Isolated WordPress PHP `8.3.36` (`le-portal-php-test:8.3-gd`):** Both `HEAD_3b04f32e` on clean `3b04f32e` (`192 tests, 959 assertions` PASS) and `HARDENING` on `Dev-Leading-Edge` tree (`204 tests, 1,037 assertions` PASS) clean with zero source repo edits.
- [x] **Extracted RC1 Payload & Cold Isolated Launch:** `LESOFT-Setup-1.9.2-RC1.exe` (`3EED9FE9...`, `283` packages matching `1.9.2`, native addons intact, `0` `service_role` JWTs, isolated `--user-data-dir` cold launch alive 6.5s).
- [x] **Complete Reversible Patch & Checksum Manifest:** `PROPOSED_LE_SOFT_RELEASE_CANDIDATE_COMPLETE.patch` (`FC5A21BB...`, `897,098` B, `64` files) `git apply --check` exit `0`; manifests match disk `0` mismatches; frozen `1.9.2` (`FC0596C0...`), protected repos, and Nov 25 backup untouched.

---

## 2. Outstanding Release Acceptance Gaps (`BLK-09`, `BLK-05`)

- [ ] **Genuine Disposable Windows VM NSIS Lifecycle Test (`BLK-09`):** Execute full 7-step lifecycle on an isolated Windows 10/11 VM (clean RC1 install -> initial launch -> login & disposable credential persistence -> `1.9.2 -> 1.9.2-rc.1` in-place upgrade -> verify `%APPDATA%\le-soft` / legacy `%APPDATA%\LESOFT` preservation -> full uninstall -> reinstall & recovery) without touching real host profiles.
- [ ] **Code Signing (`BLK-05`):** Obtain organizational Authenticode certificate and sign `LESOFT-Setup-1.9.2-RC1.exe` (`NotSigned` currently; mandatory for fleet rollout; scoped exception required even for single-pilot `ws-pilot-01`).

---

## 3. Live Maintenance & Supervised Pilot Gates *(Not Yet Executed — Sessions 1–7)*

- [ ] **Session 1 Freshness Gate (`BLK-08`, `BLK-01`):** Interactive Docker Desktop confirmed running; `JWT_SIGNING_KEYS_MATCH` re-confirmed; fresh backup + `OFF_NAS_RESTORE_VERIFIED.json` captured if any production writes occurred since `2026-11-25 10:40`.
- [ ] **Session 2 TrueNAS Cutover (`BLK-01`, `BLK-07`):** `ix-postgres` stopped cleanly BEFORE static dataset archive (dataset preserved); `007` -> `008` committed; `lesoft-db-api-lesoft-db-api-1` config updated & container recreated as `authenticator` (`pg_stat_activity` verified); security denial & RPC probes PASS.
- [ ] **Session 3 TrueNAS Workers (`BLK-10`):** Updated `nas-storage-server.js` (`6DE56F7E...`) & `nas-pull-replication-worker.cjs` (`D4F350CE...`) deployed, `.bak_<ts>` preserved, container `sha256sum` verified, `/health` HTTP `200`.
- [ ] **Session 4 Supabase Cloud (`BLK-02`):** `402 exceed_egress_quota` cleared on `ildkkgjrolcjijwfokek` ONLY (`qqbmenzwhbdzliuzdbqk` untouched), `CLOUD_SYNC_INTERNAL_SECRET` set, `cloud-staff-admin-sync` deployed, push daemon active.
- [ ] **Session 5 Cloudflare Access (`BLK-03`):** `storage.lenas.me` Service Auth policy permits `le_make_cf_client_id` without disabling Access; Hostinger probe returns HTTP `200`.
- [ ] **Session 6 Hostinger WordPress (`BLK-04`, `BLK-06`):** Live backup captured, clean patched plugin deployed on `https://portal.leadingedge.com.bd`, WP Admin **Save Changes** saves `enc:v1:`, caches flushed, salesperson & media-proxy/upload E2E PASS.
- [ ] **Session 7 Pilot (`ws-pilot-01`) & 24–48h Observation:** Scoped 30d pilot JWT minted strictly after Sessions 1–6 pass & `-PilotPreflightVerified`, imported via `DPAPI v10`, functional workflows PASS, and 24–48h telemetry shows zero abort triggers prior to signed fleet rollout.
