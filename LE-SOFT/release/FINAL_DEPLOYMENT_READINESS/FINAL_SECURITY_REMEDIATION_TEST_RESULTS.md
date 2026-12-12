# Final Security Remediation Test Results — LE-SOFT Ecosystem

**Verification Date:** `2026-11-26` (`Asia/Dhaka` / UTC+06:00)  
**Scope Rule:** All code, TypeScript/ESLint, esbuild, Vitest, PostgreSQL, Electron DPAPI, PHPUnit, and isolated cross-ecosystem E2E runs reported below executed **after the final source/test edit (`22:03:39`)** against **disposable or mocked/isolated environments**. **`0` write or E2E checks were executed against live production infrastructure.**

---

## 1. Consolidated Verification Matrix

| Check / Suite | Command / Runner | Raw Result Observed | Environment & Caveats |
|---|---|---|---|
| **Main Bundle Build** | `npm run electron:build:main` | **PASS** (`core/app-main.cjs`: `7,861,349` B, SHA-256 `4137DE33...`; `core/preload.cjs`: `41,786` B, SHA-256 `D39D5498...`) | Host esbuild (`2026-11-26 22:03:39`); `.exe` installer not rebuilt. |
| **TypeScript Check** | `npx tsc --noEmit` | **PASS** (`exit 0`, `0` errors) | Static type check across `.ts`/`.tsx`. |
| **ESLint Check** | `npm run lint` (`eslint . --ext ts,tsx --report-unused-disable-directives --max-warnings 0`) | **PASS** (`exit 0`, `0` errors, `0` warnings) | Static lint check across `.ts`/`.tsx`. |
| **Vitest Full Suite** | `npm test` (`node scripts/run-tests.cjs`) | **PASS with 51 skips:** **`95 passed \| 5 skipped (100 files)`**, **`1,274 passed \| 51 skipped (1,325 tests)`** (`28.00s`) | Node.js isolated temp `APPDATA`; `better-sqlite3` and `supabase` mocked in `tests/setup.ts`. Exact skip list itemized in Section 2. |
| **PostgreSQL Integration** | `npm run test:pg` (`node scripts/run-pg-tests.cjs`) | **PASS:** **`3 passed (3 files)`**, **`28 passed (28 tests)`**, **`0` skipped** (`614ms`) | Disposable Docker PG container (`lesoft-test-29688-postgres-test-1`). Runs `27` skipped PG Vitest cases plus live `1` staging-parity case (`inventory-decrement` `7`, `tombstone-authorization` `8`, `supabase-quota-rpc` `13`). |
| **Electron Real DPAPI JWT** | `npm run test:electron:jwt` | **PASS** (`REAL_ELECTRON_DPAPI_INTEGRATION_PASS`) | Real Electron runtime + Windows DPAPI (`dpapiMagic: "v10"`) + loopback HTTP server. Exact JSON output below. |
| **WordPress `wp_fix_head`** | `php -l` + PHPUnit 9.6.36 in Docker (`le-portal-php-test:8.3-gd`) | **`LINT_HEAD_OK`**, **`OK (201 tests, 1049 assertions)`** (`00:17.356`, `0` failures, `0` skipped) | Disposable PHP 8.3.36 container with stubbed WP globals (`tests/bootstrap.php`), not a live WordPress MySQL runtime. |
| **WordPress `wp_fix_dev`** | `php -l` + PHPUnit 9.6.36 in Docker (`le-portal-php-test:8.3-gd`) | **`LINT_DEV_OK`**, **`OK (214 tests, 1085 assertions)`** (`00:18.620`, `0` failures, `0` skipped) | Same disposable PHP 8.3.36 container over `wp_fix_dev` working tree. |
| **Isolated Ecosystem E2E** | `electron.exe scratch/run_isolated_ecosystem.cjs` (`runId: "db3a8275"`) | **PASS (`exit 0`, `6/6` workflow groups)** | Disposable Docker `postgres:16-alpine` + `postgrest:v12.2.0`, real `nas-storage-server.js` (`LEF1`), PHP 8.3 cURL (`head` + `dev`), loopback Mock Cloud (`402` simulator), real Electron ABI `143` SQLite WAL. |
| **Release Patch Apply Checks** | `node scratch/regen_patches.cjs` (`git apply --check`) | **PASS (`3/3` patches):** LE-SOFT (`77` entries), WP HEAD (`16` entries), WP DEV (`13` entries) | Tested on disposable `git archive` clean checkouts. |
| **Live Production Verification** | *None executed* | **`0` tests executed against live production** | Protected live TrueNAS, Hostinger WP, Supabase Cloud (`ildkkgjrolcjijwfokek`), Cloudflare Access, and workstations untouched. |

---

## 2. Exact `npm test` Skipped File Breakdown (`51` Skipped Tests Across `10` Files)

Observed verbatim from `npm test` (`task-24193.log`):

| Test File | Passed | Skipped | Total | Reason Observed in Harness / Runner |
|---|---|---|---|---|
| `tests/security/real-world-installed.test.ts` | `5` | `1` | `6` | Requires installed application / live external binary path |
| `tests/integration/nas-supabase-data-flow.integration.test.ts` | `9` | `1` | `10` | Optional live NAS/Cloud flow gated in offline runner |
| `tests/integration/mysql-stock-idempotency.integration.test.ts` | `8` | `2` | `10` | `TEST_MYSQL_URL` / `ALLOW_DISPOSABLE_MYSQL_TESTS` not set in Node runner |
| `tests/integration/supabase-quota-rpc.pg-integration.test.ts` | `1` | `12` | `13` | `ALLOW_DISPOSABLE_STAGING_TESTS` not set in Vitest; **executed in full (`13/13`) under `npm run test:pg`** |
| `tests/integration/inventory-decrement-idempotency.pg-integration.test.ts` | `0` | `7` | `7` | Requires real PG; **executed in full (`7/7`) under `npm run test:pg`** |
| `tests/integration/real-sqlite-outbox.integration.test.ts` | `0` | `9` | `9` | Electron `better-sqlite3` native module ABI vs Node test runner |
| `tests/integration/durable-upload-real-sqlite.integration.test.ts` | `0` | `1` | `1` | Electron `better-sqlite3` native module ABI vs Node test runner |
| `tests/integration/real-e2e-recovery-workflow.integration.test.ts` | `1` | `6` | `7` | Real DB/SQLite recovery workflow gated in mocked Node runner |
| `tests/integration/tombstone-authorization.pg-integration.test.ts` | `0` | `8` | `8` | Requires real PG; **executed in full (`8/8`) under `npm run test:pg`** |
| `tests/security/database-reconciliation.test.ts` | `0` | `4` | `4` | Live staging/database reconciliation gated in offline runner |
| **Total Skipped** | — | **`51`** | — | **Sum verified: `1+1+2+12+7+9+1+6+8+4 = 51`** |

---

## 3. Verbatim Key Output Snapshots

### A. Real Electron DPAPI JWT Integration (`npm run test:electron:jwt`)
```json
REAL_ELECTRON_DPAPI_INTEGRATION_PASS {"status":"PASS","dpapiMagic":"v10","validStatus":"valid","validRole":"nas_authenticated","authHeadersOnValid":2,"corruptStatus":"decrypt_failed","nov12CorruptRequestsSent":0,"expiredStatus":"expired","expiredRequestsSent":0,"coldRestartPersisted":true}
```

### B. Isolated Cross-Ecosystem E2E (`electron.exe scratch/run_isolated_ecosystem.cjs`, `runId: "db3a8275"`)
```json
ALL_ISOLATED_E2E_WORKFLOWS_COMPLETE [
  {"name":"Baseline Nov 25 counts & pre-007 rpc 404 parity","status":"PASS","ms":1},
  {"name":"Workflow 1: Customer billing_customers bidirectional match (head+dev), companies guard, multi-workstation e3: sharing","status":"PASS","ms":1478},
  {"name":"Workflows 2-5: General Quotation NAS mirror + ledger query, MAKE Costing -> Order v1 -> Atomic Alter v2 & 0-price parity","status":"PASS","ms":4938},
  {"name":"Workflows 6 & 7: Unpaid hold block, update_stage fix (head+dev), roles, quote IDOR & MAKE ownership","status":"PASS","ms":5879},
  {"name":"Workflow 8: Portal upload -> LEF1 -> Desktop downloadPdfFromNas 200 & TrueNAS-first upload during Cloud 402","status":"PASS","ms":2433},
  {"name":"Workflows 9 & 10: Dual-failure durable queue drain (head+dev), TrueNAS-first outbox on Cloud 402 & atomic rollback","status":"PASS","ms":3654}
]
```

### C. New Security Regression Coverage Added
1. **[tests/security/make-ipc-approval-bypass.test.ts](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/tests/security/make-ipc-approval-bypass.test.ts)** (`4` tests): Verifies `update-make-order-status`, `mark-customization-paid`, `set-make-order-price`, and `update-shipment-status` fail closed on `production_hold`, unpaid balance, unapproved state, stage skips, below-cost pricing, and unreviewed Product `2331` orders while succeeding only through canonical service paths.
2. **[tests/security/cryptography.test.ts](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/tests/security/cryptography.test.ts) (Section 5)** (`3` tests): Verifies fail-closed missing-key rejection even when public `anonKey`/`nasAnonKey` exist, DPAPI `enc:v1:safeStorage:` config wrapping & cross-workstation isolation sharing the same `anonKey`, and non-destructive detection (`inspectRecordDecryptionHealth`) plus fail-closed `reencryptMigratedRecord` refusal and recovery via `LE_LEGACY_FIELD_ENCRYPTION_KEY`.
3. **[tests/make/pdf-download-security.test.ts](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/tests/make/pdf-download-security.test.ts)** & **[tests/make/failover-engine.test.ts](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/tests/make/failover-engine.test.ts)**: Verifies `isApprovedCloudflareTunnelUrl`, `isApprovedCloudflareDbTunnelUrl`, `isApprovedCloudflareHostUrl`, and `filterCfAccessHeadersForUrl` reject HTTP, non-443 ports, `@` userinfo confusion, lookalikes, whitespace, IPs, and cross-service hostnames.
4. **`QuotationRegressionTest.php` & `PortalEcosystemRemediationTest.php` (`wp_fix_head` & `wp_fix_dev`)**: Verifies `showroom_salesperson` role drops `edit_others_posts`, unlinked cross-author `?edit_quote=` & `ajax_save_quote_frontend` calls are denied, `website_cart` quotes are stamped `wp_only_customer_self_service` / `not_applicable`, and PHP Cloudflare Access helpers reject userinfo confusion and lookalike URLs.
5. **[tests/make/outbox-integrity.test.ts](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/tests/make/outbox-integrity.test.ts)**: Verifies pre-094 `make_orders` retry deduplication succeeds via client-side `decryptField()` comparison across randomized IVs while inserting distinct orders on the same `bill_id`, and `color_name` remains plaintext (`<= 100` chars).
