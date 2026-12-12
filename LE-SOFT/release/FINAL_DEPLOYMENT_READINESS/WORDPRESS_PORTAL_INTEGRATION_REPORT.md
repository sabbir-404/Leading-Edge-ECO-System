# WordPress Sales Portal Integration Report (`portal.leadingedge.com.bd`)

**Reconciled Date:** `2026-11-25` (`Asia/Dhaka` / UTC+06:00)  
**Target Live Portal:** `https://portal.leadingedge.com.bd` *(Never use typo `portal.leadinged.ge.com.bd`, which returns DNS `NXDOMAIN`)*  
**Preserved Local Source:** `F:\Repository\Dev-Leading-Edge` *(100% untouched)*  
**Live Deployment Status:** **`PRODUCTION_CUTOVER_PENDING`** *(Verified only in isolated Docker `le-portal-php-test:8.3-gd`; live Hostinger deployment & Cloudflare `storage.lenas.me` fix pending Sessions 5–6)*

---

## 1. Dual Patch Verification in Docker PHP `8.3.36` (`le-portal-php-test:8.3-gd`)

Live WordPress plugins (`le-make-sales-portal` `1.8.21`, `le-portal-core` `1.2.14`, `le-quotation-builder` `1.9.4`) match clean Git commit `3b04f32e`, whereas local `F:\Repository\Dev-Leading-Edge` also contains `16` uncommitted modifications relative to `3b04f32e` (with Windows CRLF line endings in `tests/bootstrap.php`). Both patches were verified cleanly inside isolated disposable copies:

| Patch Artifact | Size (B) | Verified `SHA-256` | Target Baseline | Isolated Docker `le-portal-php-test:8.3-gd` Outcome (`2026-11-25`) |
|---|---|---|---|---|
| [`PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch) | `73,042` | `4E87D5DF2FB3B21EBFA86B55DB6D6FCD99E2FCEB7AE1FD119265606483E2B0E5` | **Clean `git archive` of `3b04f32e`** *(live baseline)* | `HEAD_3B_CHECK=0`; `PHP83_GD_LINT_OK=1`; PHPUnit **`OK (192 tests, 959 assertions)`** (`exit 0`, `0` skipped) |
| [`PROPOSED_WP_PORTAL_HARDENING.patch`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/PROPOSED_WP_PORTAL_HARDENING.patch) | `20,438` | `446939373E26469F7027F685909C1C8C88705256279EB02D88E607DBB6683EB3` | **`Dev-Leading-Edge` working tree** *(apply with `core.autocrlf true` or `--ignore-whitespace` due to LF patch vs CRLF `tests/bootstrap.php`)* | `WP_HARD_CHECK=0`; `PHP83_HARD_GD_LINT_OK=1`; PHPUnit **`OK (204 tests, 1037 assertions)`** (`exit 0`, `0` skipped; unpatched `php:8.3-cli` without `gd` failed `2` tests in `SoftwareIdentityTest` and skipped `7` Dompdf tests) |

---

## 2. Hardening Scope & Remaining External/Deployment Gates (`BLK-03`, `BLK-04`, `BLK-06`)

1. **`enc:v1:` `wp_options` Secret Encryption:** Encrypts `le_make_cf_client_secret` & service options at rest via `AUTH_SALT` / `SECURE_AUTH_SALT` (live Hostinger option currently remains plaintext `len=54` until Session 6 deploy + WP Admin **Save Changes**).
2. **Signed Media Proxy & `X-Subfolder`:** Enforces `X-Subfolder: make-order-files` on NAS storage uploads, HMAC `sig` check (`403` on forgery), SVG attachment disposition, and sandbox CSP.
3. **Salesperson Pricing, Capability & Quotation Isolation:** Preserves `0.0` vs `null` pricing (`preserve_nullable_price`), restricts `edit_published_posts` strictly to author's own quotations, and blocks unauthorized edits (`403`/`404`).
4. **Live Dependencies:** Requires Session 2 PostgreSQL `007`/`008` + `authenticator` (`portal_authenticate_staff` compat verified in disposable Nov 25 clone) and Session 5 Cloudflare Access **Service Auth** on `storage.lenas.me` (`AUD: f7396a5756561321141f2a4ed04bff96581921e4034f9955eacce52ac0aa3e77`, currently `403`).
