# LE-SOFT Ecosystem Remediation Verification Results

**Verification Timestamp:** `2026-11-26` (`Asia/Dhaka` / UTC+06:00)  
**Scope:** Re-executed **after all final code, test, and WordPress plugin edits** in isolated environments (zero production mutations).  
**Companion Report:** [ECOSYSTEM_REMEDIATION_REPORT.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/ECOSYSTEM_REMEDIATION_REPORT.md)

---

## 1. Automated Verification Summary

| Check / Suite | Command / Runner | Result Observed After Final Edits | Notes / Exact Scope |
|---|---|---|---|
| **LE-SOFT Main Bundle Build** | `npm run electron:build:main` | **PASS** (`core\app-main.cjs` `7.5mb` / `7,843,797` B; `core\preload.cjs` `40.8kb` / `41,786` B) | Rebuilt cleanly via esbuild after final `DurableOutboxService.ts` & `field-encryption.ts` edits. |
| **Vitest Full Suite** | `npm test` (`scripts/run-tests.cjs`) | **PASS with Env Skips:** **`94` test files passed, `5` skipped (`99` total); `1,264` tests passed, `51` skipped (`1,315` total)** in `34.04s` | All unit & local integration suites ran under isolated temp `APPDATA`, including `ecosystem-integration-remediation.test.ts`, `customer-ledger-quotations-ipc.test.ts`, `outbox-integrity.test.ts`, `smart-failover-uploads-buffer.test.ts` (`49/49`), `pdf-download-security.test.ts` (`36/36`), and `cryptography.test.ts`. Exact skipped files/reasons listed below. |
| **PostgreSQL Integration Suite** | `npm run test:pg` (`scripts/run-pg-tests.cjs`) | **PASS (`0` skips):** **`3` test files passed (`3`); `28` tests passed (`28`)** in `565ms` | Ran inside ephemeral Docker PostgreSQL container (`inventory-decrement-idempotency.pg-integration.test.ts` `7/7`, `tombstone-authorization.pg-integration.test.ts` `8/8`, `supabase-quota-rpc.pg-integration.test.ts` `13/13`). Container & network torn down cleanly afterward. |
| **Electron Real DPAPI JWT Check** | `npm run test:electron:jwt` (`scripts/verify-electron-jwt-safestorage-real.cjs`) | **PASS:** `REAL_ELECTRON_DPAPI_INTEGRATION_PASS` | Verified real `safeStorage` `v10` DPAPI encryption, `validRole: "nas_authenticated"`, `authHeadersOnValid: 2`, fail-closed on corrupt/expired JWT (`nov12CorruptRequestsSent: 0`, `expiredRequestsSent: 0`), and `coldRestartPersisted: true`. |
| **TypeScript Typecheck** | `npx tsc --noEmit` | **PASS** (`exit 0`) | Zero TypeScript compiler errors across project. |
| **ESLint Static Check** | `npm run lint` (`eslint . --ext ts,tsx --report-unused-disable-directives --max-warnings 0`) | **PASS** (`exit 0`) | Zero errors and zero warnings across TypeScript/TSX sources. |
| **WP PHP Lint & PHPUnit (`wp_fix_head`, `3b04f32e`)** | `find plugins tests -name '*.php' -exec php -l {} +` & `php vendor/phpunit/phpunit/phpunit --configuration phpunit.xml.dist` (`le-portal-php-test:8.3-gd`) | **PASS (`0` skips):** `LINT_HEAD_OK`; **`OK (198 tests, 994 assertions)`** in `00:14.524` | Tested isolated `wp_fix_head` copy with read-only `:ro` vendor mount (`F:\Repository\Dev-Leading-Edge` untouched). |
| **WP PHP Lint & PHPUnit (`wp_fix_dev`, `Dev-Leading-Edge`)** | `find plugins tests -name '*.php' -exec php -l {} +` & `php vendor/phpunit/phpunit/phpunit --configuration phpunit.xml.dist` (`le-portal-php-test:8.3-gd`) | **PASS (`0` skips):** `LINT_DEV_OK`; **`OK (211 tests, 1063 assertions)`** in `00:13.579` | Tested isolated `wp_fix_dev` copy with read-only `:ro` vendor mount (`F:\Repository\Dev-Leading-Edge` untouched). |
| **Isolated Cross-Ecosystem E2E** | `ELECTRON_RUN_AS_NODE=1` `electron.exe scratch/run_isolated_ecosystem.cjs` | **PASS (`6/6` workflow groups, `exit 0`)**, `runId: "ea312a4c"`, prefix `INTEG-20261126` | Ran against disposable `postgres:16-alpine` (Nov 25 production dump + `007`/`008`), `postgrest/postgrest:v12.2.0`, real `nas-storage-server.js` (`LEF1`), PHP `8.3` cURL workers (`wp_fix_head` & `wp_fix_dev`), loopback Mock Cloud (`401`/`402`/`201`), and built Desktop services + SQLite WAL (`better-sqlite3`). Zero `lesoft-integ-*` containers left (`docker ps -a` verified). |
| **Clean Patch Application Checks** | `git apply` (`core.longpaths=true`) on clean baseline copies in `scratch/` | **PASS** across all `3` patches | `PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch` (`3b04f32e`), `PROPOSED_WP_PORTAL_HARDENING.patch` (`--ignore-whitespace` on `Dev-Leading-Edge`), and `PROPOSED_LE_SOFT_RELEASE_CANDIDATE_COMPLETE.patch` (`72` files vs `05af3c7355a2e24fe0365430035befecc004ffc3`). |

---

## 2. Exact `npm test` Environment-Gated Skips (`51` Skipped Tests)

All `51` skipped tests in `npm test` are explicit environment/flag gates (`0` suppressed assertions; `28` PG tests execute in `npm run test:pg`):
- `tests/integration/mysql-stock-idempotency.integration.test.ts`: `2` skipped (`RUN_REAL_MYSQL_TESTS !== "true"`).
- `tests/integration/supabase-quota-rpc.pg-integration.test.ts`: `12` skipped without staging DB flag (all **`13/13` passed** in `npm run test:pg`).
- `tests/integration/real-e2e-recovery-workflow.integration.test.ts`: `6` skipped (`ALLOW_DISPOSABLE_STAGING_TESTS` not set).
- `tests/integration/inventory-decrement-idempotency.pg-integration.test.ts`: `7` skipped in default `npm test` (all **`7/7` passed** in `npm run test:pg`).
- `tests/integration/tombstone-authorization.pg-integration.test.ts`: `8` skipped in default `npm test` (all **`8/8` passed** in `npm run test:pg`).
- `tests/integration/durable-upload-real-sqlite.integration.test.ts`: `1` skipped (`better-sqlite3` compiled for Electron ABI `143` vs host Node ABI `137`; real `DurableUploadService` SQLite WAL verified inside `electron.exe` in `run_isolated_ecosystem.cjs`).
- `tests/integration/real-sqlite-outbox.integration.test.ts`: `9` skipped (`better-sqlite3` Electron ABI `143`; real `DurableOutboxService` SQLite WAL verified inside `electron.exe` in `run_isolated_ecosystem.cjs`).
- `tests/security/database-reconciliation.test.ts`: `4` skipped (requires live/disposable reconciliation environment gate).
- `tests/security/real-world-installed.test.ts`: `1` skipped (environment/installed binary gate).
- `tests/integration/nas-supabase-data-flow.integration.test.ts`: `1` skipped (`ALLOW_DISPOSABLE_STAGING_TESTS` / staging environment gate).

---

## 3. Isolated End-to-End Evidence (`INTEG-20261126`, Run ID `ea312a4c`)

- **Baseline (`1ms`):** Nov 25 dump counts verified (`companies: 1`, `billing_customers: 7`, `quotations: 0`, `make_products: 80`, `make_orders: 4`, `users: 12`), pre-`007` `/rpc/erp_authenticate_operator` = `404`.
- **Workflow 1 (`1377ms`):** Bidirectional `billing_customers` ID match (`12`, `13` across `wp_fix_head`, `wp_fix_dev`, Desktop); `companies` `SELECT 200` / `DELETE 403`; multi-workstation `e3:` shared encryption decrypted across `appDataEncA -> appDataB` (`"Leading Edge Client Ltd"`) while unauthorized `appDataC` failed GCM authentication and preserved raw ciphertext.
- **Workflows 2–5 (`4462ms`):** WP General Quotation CPT (`1001`) mirrored idempotently to PG `quotations` (`mirroredPgQuotationsCount: 2`), Desktop `get-customer-ledger-detail` queried PG cleanly (`desktopLedgerQuotationsError: null`); MAKE Costing Request (`22`) -> Order v1 (`55`, `INTEG-20261126-ORD-1`) -> Desktop `alterOrder` (`qty=3`) + `saveDesignerSpecsAndPricing` (`55500`) -> Portal observed synced qty `3`, sale price `55500`, `has_cost=false` redaction, and `0`-price preservation on both `wp_fix_head` & `wp_fix_dev`.
- **Workflows 6 & 7 (`5404ms`):** Unpaid `approve_order_version` blocked (`403 payment_hold_required`), succeeded (`200`) once paid; `update_stage` succeeded (`200`) on both `wp_fix_head` and `wp_fix_dev`; post-production lock denied Designer (`false`) & allowed Admin (`true`); `edit_published_posts: true` on `wp_fix_head`; quotation IDOR blocked on both `wp_fix_head` & `wp_fix_dev`; cross-salesperson MAKE isolation `404`; salesperson custom price `403`.
- **Workflow 8 (`2266ms`):** `wp_fix_head` upload (`200`, `LEF1` encrypted on disk), Desktop `downloadPdfFromNas()` returned `true` with exact SHA-256 match, Desktop direct upload succeeded as `synced_nas` during Cloud `402`, WP HMAC `media-proxy` matched SHA-256 on both `wp_fix_head` & `wp_fix_dev`, and forged HMAC signature was rejected.
- **Workflows 9 & 10 (`3161ms`):** Dual-failure `le_make_durable_failed_orders` drained to `0` on NAS recovery (`HEAD` & `DEV`); Cloud-fallback order (`200 supabase_fallback`) synced (`0 -> 1`) and duplicate retry blocked (`500`); Electron SQLite WAL `DurableOutboxService` committed both `target: "nas"` and `target: "both"` (`2` rows in PG) under simulated Cloud `402` and pre-094 schema (`outbox_operation_id` absent), routing FK `23503` to `blocked_dependency` (`1`) and NOT NULL `23502` to `dead_letter` (`1`); invalid child FK in `MakeOrderService.createOrder` rolled back header atomically (`atomicChildFailureReturnedSuccess: false`, `0` orphan rows).
