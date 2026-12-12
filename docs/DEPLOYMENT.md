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

Authoritative script: `LE-SOFT/scripts/wp-portal-ops.ps1`

Checklist:
1. Confirm Cloudflare Access Service Auth responds HTTP `200` with valid service token and HTTP `403` for invalid/unauthenticated requests on `https://db.lenas.me/` and `https://storage.lenas.me/health`.
2. Capture and verify a fresh live WordPress backup (`BackupLive`) before deploying plugin changes.
3. Deploy the prepared plugin bundle via fail-closed `DeployLive` with PHP syntax checks and automatic rollback protection.
4. Configure encrypted Cloudflare credentials (`enc:v1:`) through secure hidden input after compatible plugin code is active.
5. Verify portal login, role isolation (`make_designer`, `make_salesperson`, `Factory Manager`, `Administrator`), quotations, MAKE orders, payments, and watermarked PDF/CAD previews.

Runbooks:
- [`LE-SOFT/docs/release/WORDPRESS_HARDENING_DEPLOYMENT_GUIDE.md`](../LE-SOFT/docs/release/WORDPRESS_HARDENING_DEPLOYMENT_GUIDE.md)
- [`LE-SOFT/docs/release/CLOUD_SERVICE_PREREQUISITES.md`](../LE-SOFT/docs/release/CLOUD_SERVICE_PREREQUISITES.md)

---

## 3. Windows Desktop Application Packaging & Signing

Build & staging workflow:
1. Verify checks pass cleanly: `npm run lint`, `npm test`, `npm run test:pg`, `npm run build:check`, `npx tsc --noEmit -p tsconfig.electron.json`, `npm run electron:build:main`.
2. Build installer (`npm run dist` inside `LE-SOFT/`) — **do not overwrite** the frozen `release/LESOFT-Setup-1.9.2.exe` baseline.
3. Sign with the organizational Authenticode certificate via `LE-SOFT/scripts/sign-and-stage-pilot.ps1` (`docs/release/CODE_SIGNING_OPERATOR_GUIDE.md`).
4. Complete clean VM lifecycle verification (`docs/release/WINDOWS_VM_QA_EXECUTION_GUIDE.md`).
5. Provision `LE_FIELD_ENCRYPTION_KEY` per workstation (`docs/release/WORKSTATION_ENCRYPTION_PROVISIONING_GUIDE.md`) and mint per-workstation NAS JWTs if required (`scripts/mint-workstation-nas-jwt.cjs`).
