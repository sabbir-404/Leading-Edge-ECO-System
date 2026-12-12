# WordPress Security Hardening Deployment Guide (`BLK-04`)

- **Date:** 2026-11-27
- **Blocker:** `BLK-04` (WordPress Portal Security Patch Deployment to `https://portal.leadingedge.com.bd`)
- **Workspace / Scripts:** [scripts/wp-portal-ops.ps1](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/wp-portal-ops.ps1)
- **Status:** **`OPEN`** *(Verified in Docker PHP `8.3-gd`, zero live Hostinger mutations executed)*

> [!CAUTION]
> **Live Safety Rules:**
> - **Do NOT** access or mutate live WordPress outside an authorized cutover maintenance window (`Session 4`).
> - Ensure `AUTH_SALT` and `SECURE_AUTH_SALT` in Hostinger `wp-config.php` are static before migrating secrets to `enc:v1:`.
> - Use `https://portal.leadingedge.com.bd` strictly (never typo `portal.leadinged.ge.com.bd`, verified `NXDOMAIN`).

---

## 1. Verified Live Source Baselines & Authoritative Patch Hashes

Inspect live Hostinger plugin tree (`plugins/`) during `Preflight` to determine which baseline snapshot matches live production, then apply **only** the matching verified patch:

| Target Live Baseline | Authoritative Verified Patch Artifact | Size (B) | Exact Verified SHA-256 | Local PHP 8.3 PHPUnit Status |
|---|---|---|---|---|
| **Clean Hostinger `HEAD` (`3b04f32e`)** (`16`-file patch tested on commit `b585d357`) | [PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch) | `180,840` | `817129612e9721598c2e04a36dda257119d2c81aecb16e8f57d82b8fbea556bf` | **PASS** (`OK (201 tests, 1049 assertions)`, `php -l` clean) |
| **Dev-Aligned (`Dev-Leading-Edge`) Snapshot** (`13`-file patch tested on commit `c6a978d8`) | [PROPOSED_WP_PORTAL_HARDENING.patch](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/PROPOSED_WP_PORTAL_HARDENING.patch) | `120,672` | `5e44810ed36a90af89df356d4bffedae78260583f506feb343f3eccf43366d6c` | **PASS** (`OK (214 tests, 1085 assertions)`, `php -l` clean) |

*(Note: Superseded historical notes in `PRE_DEPLOYMENT_OPERATOR_RUNBOOK.md` citing a `20,438`-byte hardening patch are obsolete; always verify against `ARTIFACT_AND_PATCH_MANIFEST.sha256`.)*

---

## 2. Pre-Deployment Verification & Backup Procedure (`Hostinger SSH`)

1. Run read-only local & SSH preflight plus the offline backup/encrypt/rollback simulation drill:
   ```powershell
   Set-Location "F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT"
   .\scripts\wp-portal-ops.ps1 -Mode Preflight
   .\scripts\wp-portal-ops.ps1 -Mode StageAndVerifyLocal
   ```
   *(Confirms `WP_OPS_LOCAL_DRILL_PASS=1`: clean `git apply --check`, `php -l`, `enc:v1:` option migration round-trip, and byte-identical rollback restore.)*
2. Enable maintenance notice on `portal.leadingedge.com.bd` cleanly.
3. Capture timestamped live backup on Hostinger outside web root (`0700` dir / `0600` files under `~/domains/portal.leadingedge.com.bd/private_backups/wp_backup_<TS>/`):
   ```powershell
   .\scripts\wp-portal-ops.ps1 -Mode BackupLive
   ```
4. Verify printed `WP_LIVE_BACKUP_OK=<TS>` and inspect the backup manifest before modifying any files:
   - `plugins_<TS>.tar.gz` + `plugins_<TS>.sha256` (`sha256sum -c` verified)
   - `wp_db_<TS>.sql.gz` (`chmod 600`)
   - `le_make_options_<TS>.json` (`chmod 600`, never printed to logs or copied back into git)

---

## 3. Patch Application Instructions

> **Important Script Note:** [scripts/wp-portal-ops.ps1](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/wp-portal-ops.ps1#L238-L243) `-Mode DeployLive` intentionally enforces `-ConfirmDeploy` and aborts by default unless run inside an authorized maintenance deployment workflow to prevent accidental live execution.

During the approved `Session 4` maintenance window:
1. Build the patched staging directory locally from an isolated clean copy of the matched baseline (`HEAD 3b04f32e` + `PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch`, `git apply` exit `0`), verify `sha256sum` of every patched PHP file against [SECURITY_REMEDIATION_VERIFICATION.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/docs/release/SECURITY_REMEDIATION_VERIFICATION.md#L64-L69), and run PHP syntax linting (`php -l`) across all modified `.php` files.
2. Upload the verified plugin directories (`le-make-sales-portal`, `le-portal-core` if using `HEAD 3b04f32e` patch, `le-quotation-builder`) atomically into a staging directory next to `wp-content/plugins/`, verify checksums on Hostinger, and swap cleanly inside the maintenance window.
3. Exclude `tests/` and `.phpunit.cache` from production `wp-content/plugins/`.

---

## 4. Encrypting Secrets into `enc:v1:` (`WP Admin Re-Save vs WP-CLI Migration`)

> [!IMPORTANT]
> **Observed Behavior in [class-admin-settings.php](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch) (`encrypt_option_secret()`, lines 49–99 & 255–320):**
> - The admin settings page renders blank `<input type="password" value="">` controls for `le_make_nas_jwt_token`, `le_make_cf_client_secret`, and `le_make_supabase_service_key`.
> - If those password fields are submitted **blank**, `encrypt_option_secret()` returns `get_option($option_name, '')` unchanged — **plain clicking "Save Settings" without re-entering secrets keeps existing plaintext options in `wp_options`!**

Execute **one** of these verified procedures immediately after plugin swap (after confirming static `AUTH_SALT` / `SECURE_AUTH_SALT` in `wp-config.php`):

- **Option A — WP Admin UI Re-Entry:**
  1. Log in as Administrator -> **Settings -> LE MAKE Portal**.
  2. Re-paste `le_make_nas_jwt_token`, `le_make_cf_client_secret`, and (if used) `le_make_supabase_service_key`.
  3. Confirm URLs are exact: `https://db.lenas.me`, `https://ildkkgjrolcjijwfokek.supabase.co`, and correct `le_make_cf_client_id`.
  4. Click **Save Settings**.

- **Option B — Non-Printing WP-CLI In-Place Option Encryption (`Zero Secret Output`):**
  Run on Hostinger via SSH in `~/domains/portal.leadingedge.com.bd/public_html`:
  ```bash
  wp eval '
  $s = LEMakeAdminSettings::get_instance();
  update_option("le_make_cf_client_secret", $s->sanitize_cf_secret(get_option("le_make_cf_client_secret", "")));
  update_option("le_make_nas_jwt_token", $s->sanitize_nas_jwt_token(get_option("le_make_nas_jwt_token", "")));
  $sb = get_option("le_make_supabase_service_key", "");
  if ($sb !== "") {
    update_option("le_make_supabase_service_key", $s->sanitize_service_key($sb));
  }
  $c = LEMakeNasDbClient::get_instance();
  foreach (["le_make_cf_client_secret","le_make_nas_jwt_token"] as $opt) {
    $v = (string) get_option($opt, "");
    echo $opt . "=" . ($v === "" ? "EMPTY" : (strpos($v, "enc:v1:") === 0 ? "ENCRYPTED_V1" : "PLAINTEXT_ERROR")) . "\n";
  }
  echo "DECRYPT_CF_NONEMPTY=" . ($c->get_cf_secret() !== "" ? "YES" : "NO") . "\n";
  '
  ```
  Expected output: `le_make_cf_client_secret=ENCRYPTED_V1`, `le_make_nas_jwt_token=ENCRYPTED_V1`, `DECRYPT_CF_NONEMPTY=YES`. *(Never print decrypted values or ciphertexts.)*

---

## 5. `showroom_salesperson` Capability & Quotation Access Verification

1. **Verify `edit_others_posts` Removed on Live Role Definition (`wp eval`):**
   ```bash
   wp eval '
   le_qb_register_roles();
   $r = get_role("showroom_salesperson");
   echo "HAS_EDIT_OTHERS_POSTS=" . ($r && $r->has_cap("edit_others_posts") ? "TRUE_FAIL" : "FALSE_PASS") . "\n";
   '
   ```
   Expected: `HAS_EDIT_OTHERS_POSTS=FALSE_PASS`.
2. **Verify Cross-Author Ownership / IDOR Blocking:**
   - Unauthenticated / non-owner `showroom_salesperson` testing `?edit_quote=<other_author_quote_id>`, `ajax_save_quote_frontend`, `ajax_send_quotation_email`, and `le_download_quote` must receive authorization denial (`403` / permission denied), while owners and `manage_options` admins retain access.
   - Verify WooCommerce `website_cart` quotes are tagged `_le_sync_scope = 'wp_only_customer_self_service'`, `_le_nas_synced = 'not_applicable'`, and excluded from NAS mirroring (`maybe_mirror_quotation_to_nas()`).

---

## 6. Cache Purge Instructions

Immediately after plugin swap and option migration:
```bash
cd ~/domains/portal.leadingedge.com.bd/public_html
wp cache flush
wp litespeed-purge all
```
Confirm portal assets and nonce-protected dynamic shortcodes (`[make_sales_portal]` excluded via `DONOTCACHEPAGE` / LiteSpeed exclusions) serve fresh JS/CSS without stale minified cache.

---

## 7. Post-Deployment Live Smoke Tests (`Session 4 Sign-Off`)

1. Public storefront / homepage returns HTTP `200` without PHP warnings or `500` errors.
2. **Test Connection & Sync to NAS** in **Settings -> LE MAKE Portal** succeeds over `https://db.lenas.me` (`TrueNAS PostgreSQL: ONLINE`).
3. Signed `attachment_proxy` (`/nas-file/...`) returns `200` with CSP sandbox header on SVGs and `403` on forged/expired `sig`.
4. Unauthorized/non-allowed role stage update via `/wp-json/le-make/v1/` returns `403`; authorized stage update persists cleanly to TrueNAS PostgreSQL; custom quotation `0` price is preserved (never overwritten or nulled unexpectedly).
5. Pending offline sync queue drains cleanly without duplicate records (`wp_ops` queue count `0` after recovery).

---

## 8. Rollback Procedure (`< 60s`)

If any fatal error, 500 response, auth outage, or data discrepancy occurs:

```powershell
Set-Location "F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT"
.\scripts\wp-portal-ops.ps1 -Mode RollbackLive -BackupTimestamp <yyyyMMdd_HHmmss> -ConfirmDeploy
```
*(If `wp_options` values were modified incompatibly, restore the backed-up `le_make_*` values from `~/domains/portal.leadingedge.com.bd/private_backups/wp_backup_<TS>/le_make_options_<TS>.json` outside logs via `wp option update` and re-flush caches via `wp cache flush && wp litespeed-purge all`.)*
