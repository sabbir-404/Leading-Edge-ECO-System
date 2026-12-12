# Production Backup & Restore Verification — LE-SOFT Ecosystem

**Assessment Date:** `2026-11-21 09:22:18 +06:00`  
**Backup Readiness Status:** **2026-11-18 Baseline Verified (`4/4` SHA-256 `OK` On-NAS & Off-NAS); Pre-Cutover Fresh Backup Pending Maintenance `sudo`**

---

## 1. Verified Backup Inventory (TrueNAS + Off-NAS Local Copy)

Both `/mnt/backup_pool/lesoft/` on TrueNAS (`396G` free, `1%` used) and the independent Windows copy under `%LOCALAPPDATA%\LE-SOFT\Phase1C3Backups\20261118_170145\` passed SHA-256 verification on `2026-11-21`:

| Artifact | Size (Bytes) | SHA-256 | Locations Verified |
|---|---:|---|---|
| `lesoft_production_backup_20261118_170145.dump` | `400,830` | `c4064981a0ab09c5ed2cda0f0fc071437c20e19195efa3dfc020f0c0545b8f5e` | TrueNAS `/mnt/backup_pool/lesoft/` (`OK`) + `%LOCALAPPDATA%\LE-SOFT\Phase1C3Backups\20261118_170145\` |
| `lesoft_globals_20261118_170145.sql` | `2,068` | `5a800ee4532f276a290c620714649614a545b3dcc4997154032b245d060065f1` | TrueNAS + `%LOCALAPPDATA%` |
| `lesoft_production_backup_20261118_170145.dump.toc` | `66,296` | `b7e08674d4a3c5034d771c5c0ea94c18e3e9a80c2337812142cb774106d00a0a` | TrueNAS + `%LOCALAPPDATA%` |
| `phase1c5_live_audit_20261118_170145.txt` | `106,989` | `7e3c52735c5189a3ef5fd4a418a828c8ffdc4c5083fc82c20427c1e742c28144` | TrueNAS + `%LOCALAPPDATA%` |
| `MANIFEST_20261118_170145.sha256` | `435` | `1909bd1b73869d9026d6c6e6f8b3cc3efce3521329e9411f9f9906309a9cfc74` | `sha256sum -c` (`4/4 OK` on TrueNAS) |

- **Empirical Restore Proof:** Isolated `postgres:16-alpine` restore of `lesoft_globals_20261118_170145.sql` + `lesoft_production_backup_20261118_170145.dump` + sequential `007` (`35,184` B) + `008` (`62,098` B) executed cleanly in `migration-008-and-role-cutover.e2e.test.ts` (`5/5` PASS), `erp-modules-staging-workflow.e2e.test.ts` (`1/1` PASS), and loopback `run_recon_loopback.cjs` (`database-reconciliation.test.ts` `4/4` PASS).

---

## 2. Hostinger WordPress Database & Pre-Existing Backups (`portal.leadingedge.com.bd`)

- Measured live WP database footprint via WP-CLI: `wp_postmeta` (`2,179,072` B), `wp_posts` (`163,840` B), `wp_options` (`163,840` B), `wp_actionscheduler_actions` (`196,608` B); plugin directories: `le-make-sales-portal` (`6.7M`), `le-portal-core` (`672K`), `le-quotation-builder` (`428K`).
- Existing host-side config backups verified in `~/domains/portal.leadingedge.com.bd/private_backups/` (`chmod 700`). Fresh plugin tarball + `wp db export` + `le_make_*` `wp_options` JSON (`chmod 600`) must be captured right before any live WordPress deployment.

---

## 3. Mandatory Operator Pre-Cutover Backup Procedure (Due to `SUDO_NEEDS_PW`)

Before executing `007` or `008` or any infrastructure changes during the live maintenance window:
1. Run fresh interactive TrueNAS dump (`pg_dump -Fc`, `pg_dumpall --globals-only`, `.toc`, and `sha256sum > MANIFEST_<ts>.sha256`) into `/mnt/backup_pool/lesoft/`.
2. Copy the bundle to independent encrypted off-NAS storage and verify `sha256sum -c MANIFEST_<ts>.sha256` plus an isolated test `pg_restore`.
3. Only **after** stopping `ix-postgres` (`sudo midclt call app.stop ix-postgres`) and confirming it stopped, archive `/mnt/.ix-apps/app_mounts/postgres/data` to `/mnt/backup_pool/lesoft/ix_postgres_prestop_<ts>.tar.gz` + `.sha256` (never delete the dataset).
4. Note TrueNAS host storage caveat: `data_pool` (`1.4T` free) is unmirrored; regular off-NAS dump replication remains essential.
