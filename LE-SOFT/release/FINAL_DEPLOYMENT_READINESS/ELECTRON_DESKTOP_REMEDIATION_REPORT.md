# Electron Desktop Remediation Report (`1.9.2-rc.1`)

**Target Workspace:** `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT`  
**Branch / Baseline:** `chore/phase1c4-jwt-fail-closed` from `05af3c7355a2e24fe0365430035befecc004ffc3`  
**Complete Source Patch:** [PROPOSED_LE_SOFT_RELEASE_CANDIDATE_COMPLETE.patch](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/PROPOSED_LE_SOFT_RELEASE_CANDIDATE_COMPLETE.patch) (`897,098` bytes, SHA-256 `FC5A21BBC476BC41088AE621C63CDE64425DD851A0BF8B9B4B6BD3D2A782E233`, `64` files, `git apply --check` exit `0`)  
**Installer Output:** [LESOFT-Setup-1.9.2-RC1.exe](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/LESOFT-Setup-1.9.2-RC1.exe) (`182,737,122` bytes, SHA-256 `3EED9FE917FA142E214E7BC5163CD2E554FE6C9297AF22E0CE3D94D073827CD4`, `1.9.2-rc.1`, `NotSigned`, `LESOFT-Setup-1.9.2.exe` preserved untouched)

---

## 1. Security & Architecture Remediations in Electron

1. **Complete Removal of Desktop `service_role` & `supabaseAdmin` (`Sec 3`):**
   - **`electron/supabase.ts`:** Removed `serviceRoleKey` / `SERVICE_ROLE_JWT` config storage, removed `supabaseAdmin` creation (`getSupabaseAdmin()` -> `null`), retained strict `enforceFailClosedNasJwt()` and `safeStorage` (`DPAPI v10`, `enc:v1:safeStorage:`) checks with zero plaintext secret fallback, and routed `save-ai-key` / `get-ai-key` cleanly through `saveSupabaseConfig()` / `loadConfig()`.
   - **`electron/field-encryption.ts`, `electron/ipc/handlers/make.ts`, `electron/services/DatabaseFailoverEngine.ts`, `electron/services/telemetry/TelemetryEngine.ts`:** Removed all `supabaseAdmin` reads/upserts/mirroring references (`supabaseAdminConfigured: false` in failover status; `getActiveQueryClient` cleanly preserves `makeGateway` routing for `make_*` even when fallback client is `null`; desktop fallback bootstrap refuses client execution `return false`).
   - **`electron/session-manager.ts` & `electron/ipc-handlers.ts`:** Migrated login (`authenticate-user`), password verify (`verify-admin-password`), password change (`change-user-password` / `change-password`), user management (`create/update/delete-user`), group management (`create/update/delete-user-group`), device sessions (`get-device-sessions`), session kick (`kick-user-session`), session revoke (`clear-session`), billing customer delete (`delete-billing-customer`), and clear DB checks (`clear-database-section`) strictly to PostgREST `nasClient.rpc('erp_*')` under `nas_authenticated` JWT + volatile RAM `erp_operator_sessions` token.
   - **Renderer (`SetupScreen.tsx`, `Settings.tsx`):** Removed all `service_role` key input fields and save prompts from desktop UI.

2. **Electron IPC Authorization, Input Injection, Path Traversal, Navigation & Stability Fixes (`Sec 1`, `Sec 3`, `Sec 7`, `Sec 13`):**
   - **IPC Auth Enforcement (`electron/ipc-handlers.ts`, `electron/ipc/handlers/make.ts`):** Enforced `requireSession()` (and admin/role/audit/payment/factory checks) across all previously unauthenticated business, config, health, accounting, report, media, HRM, CRM, and MAKE IPC channels (`39` additional `ipc-handlers.ts` handlers + `4` `make.ts` handlers closed on `2026-11-25`), and explicitly verified Supabase write errors in `delete-bill`, `mark-customization-paid`, `update-make-order-status`, `approve-alteration`, and `reject-alteration`.
   - **Media Protocol & Upgrade Preservation (`MediaProtocolService.ts`, `build/uninstall.nsh`):** Fixed `resolveRequestCallerWindowId(request)` preferring Electron `request.webContentsId` over `?w=`, failed closed (`403`) on missing caller window identity for window-scoped grants, removed wildcard `Access-Control-Allow-Origin: *`, and wrapped `$APPDATA\le-soft` / registry uninstall cleanup inside `${ifNot} ${isUpdated}` ... `${endIf}` (`build/uninstall.nsh`).
   - **PostgREST `.or()` Filter Injection Fix:** Added `quotePostgrestValue()` across `search-products-detailed`, `search-billing-customers`, `get-customer-ledger-detail`, `set-make-order-price`, and `make-get-product-purchase-history`.
   - **Path Traversal & Media Protocol Fixes:** Restricted `restore-db-backup` strictly to `^[a-zA-Z0-9._-]+\.json$` within resolved backup directory; fixed static-vs-instance `TypeError` in `resolve-image-src`/`grant-local-media-access`/`revoke-local-media-access` via `MediaProtocolService.getInstance()` + `grant.url`; blocked grants outside `approvedRoots` via `isUserDataRestrictedPath()`.
   - **Voucher / Exchange Integrity (`electron/ipc-handlers.ts`):** Added finite non-negative amount guards + balanced line-insertion rollback cleanup in `create-voucher`, and positive finite quantity / non-negative amount validation in `create-exchange-order`.
   - **BrowserWindow Hardening (`electron/main.ts`):** Added `setWindowOpenHandler(() => ({ action: 'deny' }))`, `will-attach-webview` denial, and strict `will-navigate` allowlist (`data:text/html`, `file:`, or local dev origin when `!app.isPackaged`).
   - **Additional Prior Hardening Preserved:** `lockout.ts` HTML injection escape + `#` token preservation, `QuotationPreview.tsx` sandboxed DOMPurify/print window, case-insensitive role helpers, `!seeAll` zero-leak isolation, duplicate IPC handler cleanup, finite positive `amount` checks on accounting helpers, and `.unref()` on background timers.

---

## 2. Empirical Desktop Verification

- `tests/security/migration-008-and-role-cutover.e2e.test.ts` (**`5/5` PASS**): Real Nov 18 PG 16 + `007` + `008` + `postgrest:v12.2.0` (`admin` -> `authenticator` cutover) + Section 4 adversarial tests across all 14 RPCs + OS DPAPI v10 pilot provisioning.
- `tests/security/ipc-authorization.test.ts` (**`42/42` PASS**): Zero `service_role` IPC leaks; fail-closed RBAC across all protected channels, explicit role checks, filter quoting, traversal blocks, media instance/root guards, voucher rollback, exchange validation, and `erp_*` RPC boundaries.
- `tests/security/w3-electron-hardening.test.ts` (**`6/6` PASS**) & `tests/security/local-media-protocol-authorization.test.ts` (**`7/7` PASS**).
- `tests/security/nas-jwt-fail-closed.test.ts` (**`15/15` PASS**) & `tests/security/auth-database-separation.test.ts` (**`11/11` PASS**).
- `tests/integration/fault-injection-outbox-failover.integration.test.ts` (**`5/5` PASS**) & `tests/integration/real-multi-instance-failover.integration.test.ts` (**`10/10` PASS**).
- `tests/integration/erp-modules-staging-workflow.e2e.test.ts` (**`1/1` PASS**): Exercises all ERP modules end-to-end on real staging schema without superuser privileges.
- `npm run test:electron:jwt` (**`REAL_ELECTRON_DPAPI_INTEGRATION_PASS`**): Real Electron Chromium runtime verified `v10` DPAPI ciphertext persistence across cold restarts, fail-closed `decrypt_failed` (`0` requests), fail-closed `expired` (`0` requests), and `2` valid authenticated requests.
- `LESOFT-Setup-1.9.2-RC1.exe` (`283` packages matching `1.9.2` baseline, packaged `app.asar` `name: "le-soft"` -> `%APPDATA%\le-soft` userData + legacy fallback `%APPDATA%\LESOFT`): Isolated `7za.exe` extraction (`NoSpaces` & `Install With Spaces`), native addons (`{"sqlite":1,"sharp":"0.35.5","bcryptHashLen":60,"mysql2Ok":true,"updaterOk":true}`), and isolated `--user-data-dir` cold GUI boot (`ELECTRON_RUN_AS_NODE` cleared) verified PASS; full 7-step disposable Windows VM NSIS lifecycle remains open release gap `BLK-09`.
- Electron ABI `143` Real SQLite (`ELECTRON_RUN_AS_NODE=1` + `TEST_REAL_SQLITE=true` via `electron.exe`): `2/2` files, `10/10` tests PASS (`25,000` WAL rows in `227.2 ms`).
