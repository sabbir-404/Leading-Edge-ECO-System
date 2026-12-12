# LE-SOFT `1.9.2-rc.1` Release Handoff Checklist

- **Date:** 2026-11-27
- **Workspace:** `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT` (`chore/phase1c4-jwt-fail-closed` @ `05af3c7355a2e24fe0365430035befecc004ffc3`)
- **Current Decision:** **`PRODUCTION_CUTOVER_PENDING / NO-GO`**
- **Rule:** Check off external/operator gates **only** when actual command/UI evidence exists and is stored sanitized (zero secrets, zero JWTs, zero keys).

---

## Gate A — Local Verification & Packaging Integrity (`COMPLETE`)

- [x] Verified branch `chore/phase1c4-jwt-fail-closed` (`05af3c73...`) and preserved uncommitted remediation state.
- [x] Verified `LESOFT-Setup-1.9.2-RC1.exe` (`182,739,236` B, SHA-256 `83b41983ff6d0d0ae7962be2b1163c268a0fe4434fcd7e4ad07f7ed71d6e943b`).
- [x] Verified `resources\app.asar` (`9a10b57e...`) matches disk `core/app-main.cjs` (`4137de33...`) and `core/preload.cjs` (`d39d5498...`), `package.json` `1.9.2-rc.1`.
- [x] Verified frozen baseline `release/LESOFT-Setup-1.9.2.exe` untouched (`182,737,016` B, SHA-256 `fc0596c0f21899000e8d9799339b2f91da7779b30c75bdc87111f156784788d8`).
- [x] Verified release SHA-256 manifests (`ARTIFACT_AND_PATCH_MANIFEST.sha256`, `79/79` entries, both copies byte-identical, `0` mismatches, `0` missing).
- [x] Verified post-RC1 unit, real PG (`28/28` + recon `4/4`), Electron DPAPI JWT, PS 5.1 AST (`5/5`), WP PHP 8.3 (`201/1049` & `214/1085`), and 6-group isolated E2E (`runId: "6a731167"`).
- [x] Created all operator handoff & cutover runbooks under `docs/release/`.

---

## Gate B — External Accounts, Service Auth & Code Signing (`OPERATOR REQUIRED`)

- [ ] **`BLK-05` Code Signing:** On authorized signing host (`CODE_SIGNING_CERT_COUNT >= 1`), follow [CODE_SIGNING_OPERATOR_GUIDE.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/docs/release/CODE_SIGNING_OPERATOR_GUIDE.md) -> sign RC1 -> verify `Valid` + RFC 3161 timestamp -> update manifest SHA-256s -> pass `.\scripts\sign-and-stage-pilot.ps1 -Mode PilotPreflight`.
- [ ] **`BLK-02` Supabase Pre-Work:** Resolve `HTTP 402 exceed_egress_quota` strictly on **`ildkkgjrolcjijwfokek`** *(never touch `qqbmenzwhbdzliuzdbqk`)* and verify `SUPABASE_ACCESS_TOKEN` / `CLOUD_SYNC_INTERNAL_SECRET` per [CLOUD_SERVICE_PREREQUISITES.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/docs/release/CLOUD_SERVICE_PREREQUISITES.md).
- [ ] **`BLK-03` Cloudflare Service Auth:** Configure Zero Trust **Service Auth** policy for `https://storage.lenas.me` (`AUD: f7396a5756561321141f2a4ed04bff96581921e4034f9955eacce52ac0aa3e77`) accepting `le_make_cf_client_id`, confirming unauthenticated access remains blocked (`403`).

---

## Gate C — Clean Disposable Windows VM QA (`BLK-09` — OPERATOR / QA REQUIRED)

- [ ] Provision clean isolated Windows 10/11 VM (`pre-rc1-qa-clean` snapshot, Tailscale disconnected, `LE_SOFT_ENVIRONMENT=staging`, zero `sabbi` profile data).
- [ ] Execute Steps 1–9 of [WINDOWS_VM_QA_EXECUTION_GUIDE.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/docs/release/WINDOWS_VM_QA_EXECUTION_GUIDE.md) against signed `LESOFT-Setup-1.9.2-RC1.exe` and baseline `LESOFT-Setup-1.9.2.exe`.
- [ ] Capture completed `vm-qa-results.json` (`overallVmLifecycleVerdict: "PASS"`), screenshots `VM-01..VM-07`, and sanitized `app.log`, then revert VM snapshot.

---

## Gate D — TrueNAS & Infrastructure Maintenance Window (`BLK-08`, `BLK-07`, `BLK-01`, `BLK-10`)

- [ ] **`BLK-08`:** Confirm Docker Desktop Linux engine healthy (`docker info`) locally for off-NAS restore test.
- [ ] **Session 0 (`BLK-01`):** Run `.\scripts\run-truenas-jwt-key-check.ps1` / `-Phase KeyCheckOnly` -> `JWT_SIGNING_KEYS_MATCH`.
- [ ] **Session 1 (`BLK-01` / `BLK-07`):** Check `df -h /mnt/backup_pool`, run `-Phase Backup -CompatibilityVerified` -> confirm `OFF_NAS_RESTORE_VERIFIED=1`.
- [ ] **Session 1 (`BLK-07`):** Run `-Phase IxPostgres -CompatibilityVerified` -> `STOPPED` + `IX_POSTGRES_ARCHIVED_OK` (dataset retained).
- [ ] **Session 1 (`BLK-01`):** Run `-Phase Migrate -CompatibilityVerified` -> `MIGRATIONS_007_008_APPLIED_OK`.
- [ ] **Session 1 (`BLK-01`):** Run `-Phase Authenticator -CompatibilityVerified` -> update TrueNAS App/Compose `PGRST_DB_URI`, recreate `lesoft-db-api`, reload `SIGUSR1`, shred `~/.lesoft_private_snapshots/pgrst_uri_instructions.txt`, verify `pg_stat_activity` (`usename = authenticator`) & `401`/`403`/`200` checks.
- [ ] **Session 2/3 (`BLK-02` / `BLK-10`):** Deploy `cloud-staff-admin-sync` (`ildkkgjrolcjijwfokek`), run `-Phase Workers -PostgrestAuthVerified`, verify in-container hashes + storage `/health` (`200`) + `storage.lenas.me` auth & deny probes, start `truenas-cloud-sync-daemon`.
- [ ] **Post-Window (`BLK-07`):** Execute prioritized TrueNAS RAM/swap expansion, `NUT` UPS enablement + battery shutdown drill, automated offsite backup scheduling ([tally-offsite-backup.ps1](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/tally-offsite-backup.ps1)), and striped `data_pool` -> mirror migration plan.

---

## Gate E — Hostinger WordPress Deployment (`BLK-04` — OPERATOR REQUIRED)

- [ ] Follow [WORDPRESS_HARDENING_DEPLOYMENT_GUIDE.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/docs/release/WORDPRESS_HARDENING_DEPLOYMENT_GUIDE.md): `Preflight` -> `StageAndVerifyLocal` -> `BackupLive` (`WP_LIVE_BACKUP_OK`).
- [ ] Verify `AUTH_SALT` / `SECURE_AUTH_SALT` static -> deploy verified baseline patch (`81712961...` or `5e44810e...`) without `tests/`.
- [ ] Encrypt plaintext `wp_options` via WP Admin secret re-entry or non-printing WP-CLI `sanitize_*` check (`ENCRYPTED_V1`), verify `HAS_EDIT_OTHERS_POSTS=FALSE_PASS`, run `wp cache flush && wp litespeed-purge all`, and pass live smoke tests.

---

## Gate F — Workstation Encryption & Supervised Pilot (`BLK-11` -> Fleet Rollout)

- [ ] **Hard Prerequisite:** Gates A–E complete (`BLK-05` `Valid`, `BLK-09` `PASS`, Sessions 1–4 green).
- [ ] Back up `ws-pilot-01` `%APPDATA%\LESOFT` & `%APPDATA%\le-soft`.
- [ ] Provision `fieldEncryptionKey` (`LE_FIELD_ENCRYPTION_KEY`) locally into Windows DPAPI (`enc:v1:safeStorage:`) per [WORKSTATION_ENCRYPTION_PROVISIONING_GUIDE.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/docs/release/WORKSTATION_ENCRYPTION_PROVISIONING_GUIDE.md) and confirm historical record health (`inspectRecordDecryptionHealth()` -> `undecryptableFieldCount === 0`, authorized legacy migration if needed).
- [ ] Mint 30-day pilot JWT via `-Phase MintPilotJwt` and install signed RC1 on `ws-pilot-01`; verify checklist and monitor 24–48h burn-in before workstation fleet distribution.

---

## Operator Gate Sign-Off

| Gate | Responsible Owner | Signature / Evidence Reference | Date (UTC+06:00) |
|---|---|---|---|
| **Gate A (Local Engineering)** | Release Engineering | `79/79` Manifest Parity + Post-RC1 Suites | `2026-11-27` *(Complete)* |
| **Gate B (`BLK-05`, `BLK-02`, `BLK-03`)** | IT / Security / Org Signer | *Pending* | |
| **Gate C (`BLK-09` VM QA)** | QA / IT Operator | *Pending* | |
| **Gate D (`BLK-01`, `BLK-07`, `BLK-08`, `BLK-10`)** | TrueNAS / DBA Operator | *Pending* | |
| **Gate E (`BLK-04` WordPress)** | WordPress / Portal Operator | *Pending* | |
| **Gate F (`BLK-11` & Pilot Approval)** | Release Manager | *Pending* | |
