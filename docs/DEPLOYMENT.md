# Deployment & Production Operations Guide

Deployment of LE-SOFT spans three production surfaces: TrueNAS backend services (`le-nas-server`), Hostinger WordPress Portal (`le-make-sales-portal`), and signed Windows desktop installers (`LE-SOFT`). Detailed pre-cutover verification checklists, operator runbooks, and readiness manifests live inside [`LE-SOFT/docs/release/`](../LE-SOFT/docs/release/) and [`LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/`](../LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/).

> **Safety Gate:** When `le-nas-server` (`100.88.85.6`) is offline or unreachable, defer all TrueNAS/Hostinger production operations and continue offline development/testing locally (`docs/DEVELOPMENT_SETUP.md`). Never bypass backups, Cloudflare Access checks, or code signing requirements.

---

## 1. TrueNAS Backend (`le-nas-server`)

Authoritative script: `LE-SOFT/scripts/run-truenas-maintenance-session.ps1`

Standard verified phase sequence:
1. `KeyCheckOnly` (`run-truenas-jwt-key-check.ps1` + `verify-truenas-jwt-key-compatibility.py`)
2. `Backup` (PostgreSQL globals/roles + custom dump + encrypted storage archive + off-NAS restore verification `OFF_NAS_RESTORE_VERIFIED=1`)
3. `Migrate` (migrations `007` -> `008` -> `009`, Option A bcrypt reconciliation via `reconcile-supabase-export.py`)
4. `Authenticator` (least-privilege PostgREST `authenticator` role & stack switch on `lesoft-db-api`)
5. `Workers -PostgrestAuthVerified` (`nas-storage-server.js`, encrypted `.enc` asset reconciliation, legacy Supabase worker retirement only after replacement verification)

Runbooks:
- [`LE-SOFT/docs/release/PRODUCTION_CUTOVER_RUNBOOK.md`](../LE-SOFT/docs/release/PRODUCTION_CUTOVER_RUNBOOK.md)
- [`LE-SOFT/docs/release/WORKSTATION_ENCRYPTION_PROVISIONING_GUIDE.md`](../LE-SOFT/docs/release/WORKSTATION_ENCRYPTION_PROVISIONING_GUIDE.md)

---

## 2. Hostinger WordPress Portal (`le-make-sales-portal`)

Authoritative site: **`https://portal.leadingedge.com.bd`** (Hostinger account `u844765482`, addon site ID `31018051`, document root `/home/u844765482/domains/portal.leadingedge.com.bd/public_html`). Never modify `leadingedge.com.bd` (`14296144`) or `dev.leadingedge.com.bd` (`30582860`) during portal operations.

> [!CAUTION]
> **Live Version Divergence (Verified `2026-12-13`):** Live `portal.leadingedge.com.bd` runs **`le-make-sales-portal` v1.8.21** + **`le-portal-core` v1.2.15** + `le-quotation-builder` v1.9.5, while repository `wordpress-plugin/le-make-sales-portal/` is based on **v1.8.15**. Never overwrite live v1.8.21 with repo v1.8.15. Forward-port the audited TrueNAS-primary writes, fail-closed `portal_authenticate_staff` (zero Supabase fallback), `erp_validate_operator_session`, optimistic concurrency (`409`), idempotent `outbox_operation_id`, `cancel_order`, and `make_auditor` role mapping onto the live v1.8.21 / `le-portal-core` v1.2.15 baseline.

Authoritative script / workflow: Hostinger MCP integration (or `LE-SOFT/scripts/wp-portal-ops.ps1`) following the Stage A → Stage B → Stage C cutover sequence in [`docs/MAKE_PORTAL_SYNC_CONTRACT.md`](MAKE_PORTAL_SYNC_CONTRACT.md):

Checklist:
1. Complete TrueNAS migrations (`007 -> 008 -> 009`, `094`, `portal_authenticate_staff`), off-NAS backup restore verification (`OFF_NAS_RESTORE_VERIFIED=1`), and `authenticator` role switch **before** enabling portal cutover.
2. Confirm Cloudflare Access Service Auth responds HTTP `200` with valid service token and HTTP `403` for invalid/unauthenticated requests on `https://db.lenas.me/` and `https://storage.lenas.me/health` (`BLK-03`).
3. Capture and verify a fresh live WordPress file + DB backup for `portal.leadingedge.com.bd` before modifying plugin files.
4. Deploy the reviewed forward-port bundle with PHP syntax validation (`php -l`) and documented rollback copy.
5. Re-save encrypted Cloudflare & NAS secrets (`enc:v1:`) through WP Admin (`Settings -> LE MAKE Portal`), then purge LiteSpeed Cache on `portal.leadingedge.com.bd` only.
6. Verify read-only live checks: portal login via `portal_authenticate_staff`, invalid/inactive `401`, role isolation (`administrator`, `make_designer`, `make_salesperson`, `factory_manager`, `make_auditor`), catalog visibility (`72` products, Product `2331` `NULL` cost), `GET /system/status`, and zero Supabase `exceed_egress_quota` errors in Hostinger logs. Do not create fake production orders or alter live stock.

Runbooks:
- [`docs/MAKE_PORTAL_SYNC_CONTRACT.md`](MAKE_PORTAL_SYNC_CONTRACT.md)
- [`LE-SOFT/docs/release/WORDPRESS_HARDENING_DEPLOYMENT_GUIDE.md`](../LE-SOFT/docs/release/WORDPRESS_HARDENING_DEPLOYMENT_GUIDE.md)
- [`LE-SOFT/docs/release/CLOUD_SERVICE_PREREQUISITES.md`](../LE-SOFT/docs/release/CLOUD_SERVICE_PREREQUISITES.md)

---

## 3. Desktop Application Packaging & Signing (Windows & macOS)

Build & staging workflow:
1. Verify all offline checks pass cleanly: `npm run lint`, `npm run build:check`, `npx tsc --noEmit -p tsconfig.electron.json`, `npm run electron:build:main`, `npm test`, `npm run test:pg`, and `npm run test:electron:jwt`.
2. **Windows NSIS installer (must run on Windows x64):** Run `npm run dist` inside `LE-SOFT/` — **do not overwrite** the frozen `release/LESOFT-Setup-1.9.2.exe` baseline. Do not claim Windows installer validation from a macOS build.
3. **macOS desktop packaging (runs on macOS):** Run `npm run dist:mac` (or `electron-builder --mac --dir --publish never` to an external staging directory to verify native `arm64`/`x64` `better-sqlite3` and `sharp` bundling without touching `LE-SOFT/release/`). Apple distribution requires a valid Developer ID signing/notarization identity.
4. Sign the Windows installer with the organizational Authenticode certificate + RFC 3161 timestamp via `LE-SOFT/scripts/sign-and-stage-pilot.ps1` (`docs/release/CODE_SIGNING_OPERATOR_GUIDE.md`).
5. Complete the 7-step clean disposable Windows VM lifecycle verification (`docs/release/WINDOWS_VM_QA_EXECUTION_GUIDE.md`, tracked as `BLK-09`).
6. Provision `LE_FIELD_ENCRYPTION_KEY` per workstation (`docs/release/WORKSTATION_ENCRYPTION_PROVISIONING_GUIDE.md`) and mint per-workstation NAS JWTs after TrueNAS `BLK-01` cutover (`scripts/mint-workstation-nas-jwt.cjs`).

See [`docs/RELEASE_READINESS.md`](RELEASE_READINESS.md) and [`LE-SOFT/release/REMAINING_BLOCKERS.md`](../LE-SOFT/release/REMAINING_BLOCKERS.md) for current gate status and remaining live external blockers.
