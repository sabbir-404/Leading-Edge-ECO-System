# LE-SOFT 1.9.2 — Full Desktop Application QA, Installer Verification & Release Gate Report

**Application Version:** `1.9.2` (`fileVersion: 1.9.2`, `productVersion: 1.9.2.0`)  
**Integration Workspace:** `F:\Code\Leading-Edge-integration\LE-SOFT`  
**Branch:** `release/v1.9.2`  
**Audited Baseline Commit:** `0f572814650a0e36410d95edbaf5a70ab984d995` (`0f57281`; prior audit `0af9af8`; bug-fix baseline `bb73543`; production import baseline `36da91a`)  
**Remediation Closure Timestamp:** `2026-11-16T21:10:00+06:00`  
**Release Verdict:** **`NOT READY`** *(`BUG-006`..`BUG-010` Remediated & Verified in Code + Unpacked Packaged Binary + Ephemeral Staging E2E, Pending New Release Installer Build, Real NSIS Install/Uninstall Validation, and Authorized Production/DBA SQL Operations)*

> [!NOTE]
> **Critical Runtime & Schema Compatibility Remediation Summary (`2026-11-16`)**
> Following the November 16 closure audit (`0f57281`), all five blockers (`BUG-006` through `BUG-010`) have been remediated in `F:\Code\Leading-Edge-integration\LE-SOFT` without modifying TrueNAS production schema or data:
> - **`BUG-006` (`FIXED & VERIFIED` in Unpacked Build):** Removed the integration `node_modules` NTFS junction safely (leaving `F:\Code\Leading Edge\LE-SOFT` untouched), installed isolated dependencies via `npm ci --no-audit --no-fund`, rebuilt `better-sqlite3` (`ABI 143`), guarded missing `app-update.yml` startup update check in unpacked builds, verified `npm list --prod --depth=0` exits `0`, and confirmed cold boot of rebuilt unpacked `win-unpacked\LESOFT.exe` **without `NODE_PATH`** (`MAIN_WINDOW_HANDLE: 854790`, `IPC handlers registered`, `Window created call done`, `Offline DB ready`, `Background services registered`).
> - **`BUG-007` (`FIXED & VERIFIED`):** Replaced embedded `users!make_orders_salesman_id_fkey` PostgREST joins in `get-make-orders` (`electron/ipc-handlers.ts`) and `MakeSearchService.searchOrders` (`electron/services/make/MakeSearchService.ts`) with shared non-FK batched enrichment (`electron/services/make/orderRelations.ts` + `electron/utils/postgrestError.ts`). Verified against live read-only TrueNAS (`100.88.85.6:3001` `4` orders / `1` resolved user) and ephemeral staging PostgREST.
> - **`BUG-008` (`FIXED & VERIFIED` Across All Sub-Items 3A–3G):** Aligned `products` CRUD/SKU generation (`productSchema.ts`), `ledgers` metadata persistence in `notes` (`ledgerMetadata.ts`), `bills` installation-column capability probe & math guard (`billingSchema.ts` + `DurableOutboxService` `PGRST204`/`PGRST205` classification + retry `last_error` recording), `notifications` safe numeric user lookup (`get-notifications` without `!sender_id`), `TelemetryEngine` `404`/`PGRST205` latch on missing `client_error_reports`, `make_order_items` `item_cost_price` unit-cost snapshot (`MakeOrderService.approveOrder`), and non-null cloud profile `username` sync (`userCloudSync.ts`).
> - **`BUG-009` (`FIXED & VERIFIED`):** Converted `scripts/nas-connection-service.js` cleanly to ESM with `createRequire` for optional `pg`, added `SIGINT`/`SIGTERM`/`shutdownService` timer drain & pool cleanup, and verified live PostgreSQL startup, `/health`, `/api/heartbeat`, persistence in `nas_client_registry`, restart lease hydration, and graceful exit flush.
> - **`BUG-010` (`FIXED & VERIFIED`):** Added `preserveNullablePrice` (`src/utils/makePricingHelpers.ts`) and updated `PlaceOrder.tsx`, `electron/ipc/handlers/make.ts`, and `MakeOrderService.ts` so `null` and `0` stay distinct without `|| 0` coercion while keeping `2331` quarantine and `2200` unpriced gates intact.
> - **Release Gate Still Held (`NOT READY`):** Per remediation instructions, **no new distribution installer `.exe` was packaged yet** (`LESOFT-Setup-1.9.2-QA1.exe` predates fixes and was preserved untouched), **NSIS install/uninstall remains `NOT TESTED`**, and **production DBA/repair SQL scripts (`RQ-14-13`, optional `bills.installation_charge` & `client_error_reports`) remain unapplied**.

> [!IMPORTANT]
> **Strict Production Safety & Non-Destructive Installer Verification Confirmed**
> - **Original Workspace Untouched:** [LE-SOFT](file:///f:/Code/Leading%20Edge/LE-SOFT) (`F:\Code\Leading Edge\LE-SOFT`) remained unmodified (`git status -s` unchanged, `better_sqlite3.node` intact).
> - **Original & QA1 Installers Preserved:**
>   - [LESOFT-Setup-1.9.2.exe](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/LESOFT-Setup-1.9.2.exe) (`116,740,466` bytes, SHA-256 `8A2D8316D43BA4323F53D54174ADD2D2BE64022A2FE47DF43CA4A97725C91511`).
>   - [LESOFT-Setup-1.9.2-QA1.exe](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/LESOFT-Setup-1.9.2-QA1.exe) (`116,740,568` bytes, SHA-256 `C6912D4005ED0B2DAA7F60CE5AB19896F0DF1D863DFB94628AA1E785C9202DBB`).
>   - Installed reference `scratch\installed-app\LESOFT.exe` (`214,343,680` bytes, SHA-256 `6C1403FB0732DC45D546B67EE55C9BDEFB9753C7E3892FDB62B83FE5B3F8534F`) and existing `%APPDATA%\le-soft` were never overwritten or uninstalled.
> - **Zero TrueNAS & Staging Mutations:** Post-audit read-only TrueNAS verification (`100.88.85.6:3001`) confirmed `80` products, `9` categories, `20` sizes, `1` specification, `76` category links, `76` size links, `72` specification links (`334` rows across the 7 MAKE tables), and `4` `make_orders`. Mutating Electron IPC/UI checks ran exclusively in an ephemeral cloned DB (`lesoft_qa_ephemeral_tx`, subsequently dropped), leaving `lesoft_qa_staging` with `stagingDiffs: []`.

---

## 1. Executive Summary & Release Gate Checklist

| Release Gate Area | Verification Scope | Status | Summary of Evidence |
| :--- | :--- | :---: | :--- |
| **1. Installer-to-Commit Traceability (`0af9af8` QA1 Preserved)** | Compare `0af9af8` bundles against QA1 `app.asar` (`8,435` files) and verify QA1/Original installers remain untouched | **PASS (QA1 Preserved)** | `LESOFT-Setup-1.9.2-QA1.exe` (`116,740,568` B, SHA-256 `C6912D40...`) preserved intact; no new distribution `.exe` built pending installer release phase. |
| **2. Real NSIS Install / Uninstall Lifecycle** | Run setup & uninstaller GUI in an isolated Windows environment | **`NOT TESTED`** | `WindowsSandbox.exe` absent and no disposable VM available; blocked on host profile due to shared AppId `a60505c5-a22e-5544-bd11-63fb37464fb2` (`RMDir /r "$APPDATA\le-soft"`). |
| **3. Packaged Binary Packaging & Cold Boot (`BUG-006`)** | Clean `npm ci` + rebuilt `core/app-main.cjs` + unpacked `--win dir` cold boot WITHOUT `NODE_PATH` | **PASS (Unpacked Build Verified)** | `node_modules` junction replaced by clean `npm ci` (`npm list --prod --depth=0` exit `0`); `LESOFT.exe` cold boot with `ENV_HAS_NODE_PATH: false` opened native HWND `854790`, initialized `OfflineDB`/`DurableOutbox`/`NASConnectionManager`, and skipped `app-update.yml` check cleanly in unpacked runtime. |
| **4. `better-sqlite3` ABI, OfflineDB & Outbox & NAS Service (`BUG-009`)** | Verify `MODULES 143`, WAL CRUD, `outbox_operations`, and live `node scripts/nas-connection-service.js` | **PASS** | Electron `40.10.2` (`Node v24.15.0`, `modules: 143`) loaded `better_sqlite3.node`; ESM `scripts/nas-connection-service.js` passed Vitest (`7/7`), live PostgreSQL persistence/restart hydration (`Hydrated 1 active leases`) + client exit (`exited\|offline`), and `shutdownService`. |
| **5. Bug Tracking & Fix Presence (`BUG-001`..`BUG-010`)** | Preserved `BUG-001`..`BUG-005` + remediated `BUG-006`..`BUG-010` | **ALL `BUG-001`..`BUG-010` FIXED** | All 10 defects fixed and verified via targeted unit/integration tests + real Electron E2E + unpacked cold boot (new setup installer `.exe` rebuild not yet run). |
| **6. Legacy Discrepancy (`RQ-14-13`) & Evidence Recon** | Verify backup sizes/checksums, 9 categories, and read-only `RQ-14-13` trace + repair plan | **PASS (Audit) / Repair Pending Auth** | Backups `397,668` B (`59977DBF...`) & `397,667` B (`77A6FEEA...`); `RQ-14-13` (`id=24`, `category_id=10`, `0` junction rows) unexecuted SQL repair documented in §3.3 & §10. |
| **7. Application-Level Electron E2E Workflows (`2026-11-16` Post-Fix)** | Execute actual `registerHandlers()` + `MakeOrderService` + `DurableOutboxService` + `TelemetryEngine` inside Electron `40.10.2` against ephemeral cloned `lesoft_qa_ephemeral_tx` PostgREST (`:3012`) & labeled loopback Auth/RPC proxy | **PASS (`All Remediated Flows`)** | Passed unauthenticated fail-closed check, `get-make-orders` / `MakeSearchService` (`BUG-007`), `create-product` / `update-product` / `get-product` / `get-product-ledger-detail` / `get-product-requisition-summary` (`BUG-008 3A`), `create-ledger` / `get-ledgers` (`BUG-008 3B`), `create-bill` / `update-bill` / non-zero installation guard (`BUG-008 3C`), `get-notifications` (`BUG-008 3D`), `TelemetryEngine` 404 latch (`BUG-008 3E`), `2331` quarantine + `item_cost_price=10500` snapshot (`BUG-008 3F`), `create-user` non-null `username` (`BUG-008 3G`), `2200` unpriced / duplication / RBAC (`BUG-010`). |
| **8. Typecheck, ESLint, Full Vitest & TrueNAS Read-Only** | Run final checks in `F:\Code\Leading-Edge-integration\LE-SOFT` | **PARTIAL (`2` Pre-Existing Host/Cloud Env Failures)** | `npx tsc --noEmit`: `0` errors; `npm run lint`: `0` warnings; `npm run test`: `80` passed / `2` failed / `5` skipped files (`1,191` passed / `2` failed / `56` skipped tests — `2` failures in pre-existing live cloud/host-config tests `verify_all_telemetry.test.ts:163` & `truenas-live-connectivity.test.ts:39`); read-only TrueNAS `100.88.85.6:3001` GET confirmed `9` categories, `80` products, `4` orders (`1` resolved user). |

---

## 2. Installer-to-Commit Traceability & Corrected Bug Tracking History

### 2.1 Commit `0af9af8` Traceability, Bundle Inclusion & Clean Reproducibility Build
1. **Electron Builder Packaging Configuration:** [package.json](file:///f:/Code/Leading-Edge-integration/LE-SOFT/package.json#L48-L65) specifies `"main": "core/main.cjs"` and `"files": ["resource/**/*", "core/**/*"]`, fed by Vite (`npm run build` -> `resource/*`) and [build-electron.cjs](file:///f:/Code/Leading-Edge-integration/LE-SOFT/build-electron.cjs#L1-L98) (`npm run electron:build:main` -> `core/main.cjs`, `core/preload.cjs`, `core/app-main.cjs` with `@electron/fuses`: `RunAsNode: 49`, `EnableNodeOptionsEnvironmentVariable: 49`, `EnableNodeCliInspectArguments: 49`, `OnlyLoadAppFromAsar: 48`, `EnableEmbeddedAsarIntegrityValidation: 48`).
2. **Timestamp vs. Content Correspondence (`0af9af8` vs `LESOFT-Setup-1.9.2-QA1.exe`):** `LESOFT-Setup-1.9.2-QA1.exe` (`mtime: 2026-11-14T15:05:18.382Z`) was packaged ~47 minutes before commit `0af9af8` (`2026-11-14T15:52:18Z`), which additionally updated the QA report text. Direct file-by-file SHA-256 comparison between `0af9af8`'s committed `LE-SOFT/resource/` (`180` files) and `LE-SOFT/core/` (`3` files) against extracted `QA1` `app.asar` (`8,435` entries) showed **`0` hash differences (`180/180` and `3/3` byte-identical)**.
3. **Clean Detached Worktree Reproducibility Verification (`LESOFT-Setup-1.9.2-REPRO-0af9af8.exe`):** To prove zero hidden build drift independently of timestamps, a separate clean detached git worktree (`scratch/repro-0af9af8`) was created from `0af9af8` and rebuilt from source:
   - Reproducibility installer: `LESOFT-Setup-1.9.2-REPRO-0af9af8.exe` (`116,739,030` bytes, `mtime: 2026-11-14T16:49:20.200Z`, SHA-256 `175CD1B01ECCA846C2631597535EE254A86989F3F7BB964CF52FA52006F570BC`); unpacked `LESOFT.exe` (`214,343,680` bytes, SHA-256 `447F01D1295431256D89C1A8C11CB842E4122777B72A7E3F0921A49EE73D6640`).
   - `QA1` `app.asar` vs `REPRO` `app.asar` (`8,435` files each): **`0` SHA-256 differences** across all `8,251` `node_modules/` files, all `180` `resource/` files, `core/main.cjs`, and `core/preload.cjs`. `core/app-main.cjs` (`177,741` lines in both) differed only in relative esbuild comment/path depth pointing to the shared `node_modules` junction (`aStr === bNorm -> true`). The clean worktree also reproduced the identical `cannot find path for dependency` packaging warnings (`bindings`, `graceful-fs`, etc.), and was safely deleted after hash verification.

### 2.2 Corrected Bug Tracking History (`BUG-001`..`BUG-010`, Preserving `bb73543` Verbatim)
In commit `0af9af8`, the QA report inadvertently scrambled `BUG-002`, `BUG-003`, and `BUG-004`. Below is the **authoritative, unscrambled bug register** preserving `bb73543`'s exact original `BUG-001`..`BUG-004` definitions verbatim alongside `BUG-005` (`0af9af8`) and new closure-audit defects (`BUG-006`..`BUG-010`):

| Bug ID | Severity | Source Commit / Discovery | Affected Component(s) | Root Cause & Verification Inside QA1 Packaged Runtime / Live Schema | Status |
| :--- | :---: | :--- | :--- | :--- | :---: |
| **BUG-001** | **High** | `bb73543` *(Original ID preserved verbatim)* | [formatSize.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/src/utils/formatSize.ts), [make.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/electron/ipc/handlers/make.ts), [MakeProductCatalog.tsx](file:///f:/Code/Leading-Edge-integration/LE-SOFT/src/pages/Make/MakeProductCatalog.tsx) | Reused Pre-Existing TrueNAS Sizes (`IDs 24, 25, 27, 28, 29`) Displayed `"Executive Table"` Instead of Millimeter Dimensions, and Newly Imported Sizes (`IDs 65–76`) Duplicated Dimension Strings. **Verified fixed in QA1 `app.asar` & UI** (`1101` renders `1150 × 750 × 725 mm` in `#/make/products`, `found1101Dims: true`). | **FIXED & VERIFIED** |
| **BUG-002** | **High** | `bb73543` *(Original ID preserved verbatim)* | [MakeProductCatalog.tsx](file:///f:/Code/Leading-Edge-integration/LE-SOFT/src/pages/Make/MakeProductCatalog.tsx), [make.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/electron/ipc/handlers/make.ts) | Missing Category Filter Dropdown, Missing Category Badges on Product Cards/Detail Header, and Missing Category/Description Search in `make-get-catalog-products`. **Verified fixed in QA1 `app.asar` & UI** (`hasAllCatOption: true`, `hasExecDeskOption: true`, `hasSearchPlaceholder: true`, `execDeskFilterCount.contains1101: true`). | **FIXED & VERIFIED** |
| **BUG-003** | **High** | `bb73543` *(Original ID preserved verbatim)* | [PlaceOrder.tsx](file:///f:/Code/Leading-Edge-integration/LE-SOFT/src/pages/Make/PlaceOrder.tsx), [ProductCreateModal.tsx](file:///f:/Code/Leading-Edge-integration/LE-SOFT/src/pages/Make/components/ProductCreateModal.tsx), [make.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/electron/ipc/handlers/make.ts), [MakeProductCatalog.tsx](file:///f:/Code/Leading-Edge-integration/LE-SOFT/src/pages/Make/MakeProductCatalog.tsx) | Null Cost/Sale Prices Coerced to `0` (`৳0`) in `PlaceOrder.tsx`, `ProductCreateModal.tsx`, and `make-save-catalog-product`, Plus Missing Unpriced/Quarantine Status Badges in Catalog UI. **Verified fixed in QA1 `app.asar`, IPC & UI** (`WF-MAKE-01` preserves SQL `cost_price: null, sale_price: null`; `#/make/products` renders `Unpriced` for `2200` and `Cost Pending Admin Review` for `2331`). *(See `BUG-010` for minor residual duplication coercion in `PlaceOrder.tsx`.)* | **FIXED & VERIFIED** *(see `BUG-010`)* |
| **BUG-004** | **Medium** | `bb73543` *(Original ID preserved verbatim)* | [import-make-catalog.cjs](file:///f:/Code/Leading-Edge-integration/LE-SOFT/scripts/import-make-catalog.cjs) | Importer Junction Link Inserts Used Bare `ON CONFLICT DO NOTHING` + `.catch(() => {})` masking real SQL failures. Updated to explicit composite conflict targets `ON CONFLICT (product_id, category_id) DO NOTHING`, `(product_id, size_id)`, `(product_id, spec_id)`. Verified in `0af9af8` source & `catalog-importer.test.ts` (`10/10` passed). | **FIXED & VERIFIED** |
| **BUG-005** | **Medium** | `0af9af8` *(QA visual screenshot audit)* | [MakeCostingRequests.tsx](file:///f:/Code/Leading-Edge-integration/LE-SOFT/src/pages/Make/MakeCostingRequests.tsx), [catalog-ui-interface-verification.test.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/tests/make/catalog-ui-interface-verification.test.ts) | `request.items.map(...)` and `request.items.every(...)` invoked without `(request.items \|\| [])` array guard, crashing `#/make/requestion` when a costing header lacked nested `items`; also aligned global attribute selection/sync handling. **Verified fixed in QA1 `app.asar` & UI** (`#/make/requestion` rendered `QA Costing Client`, `hasCreatedCustomer: true`). | **FIXED & VERIFIED** |
| **BUG-006** | **CRITICAL (Blocker)** | Closure Audit (`2026-11-14`) | [package.json](file:///f:/Code/Leading-Edge-integration/LE-SOFT/package.json), [main.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/electron/main.ts#L189-L206), local `node_modules` | Integration `node_modules` NTFS junction broke `npm list` & omitted `291` production transitive deps in `app.asar`, stalling standalone `LESOFT.exe` cold boot before `app.whenReady()`. **Fixed:** replaced junction cleanly with `npm ci --no-audit --no-fund`, rebuilt `better-sqlite3` (`ABI 143`), added `app-update.yml` guard for unpacked builds, verified `npm list --prod --depth=0` exits `0`, and verified rebuilt unpacked `win-unpacked\LESOFT.exe` cold boots cleanly without `NODE_PATH` (`MAIN_WINDOW_HANDLE: 854790`, `app.log` & SQLite DBs initialized). *(Setup `.exe` not yet rebuilt.)* | **FIXED & VERIFIED (Unpacked Binary)** |
| **BUG-007** | **CRITICAL (Blocker)** | Closure Audit (`2026-11-15` / `2026-11-16`) | [ipc-handlers.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/electron/ipc-handlers.ts#L4565-L4577), [MakeSearchService.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/electron/services/make/MakeSearchService.ts#L557-L686), [orderRelations.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/electron/services/make/orderRelations.ts), [postgrestError.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/electron/utils/postgrestError.ts) | Removed `users!make_orders_salesman_id_fkey` embedded join hints from `get-make-orders` and `MakeSearchService.searchOrders`; added shared batched `enrichMakeOrders` (`users` & `bills` lookup excluding non-positive/UUID IDs, missing/deleted salesman -> `'Unassigned'`) and `toError()`. Verified via Vitest, real Electron E2E (`:3012`), and live TrueNAS read-only GET (`4` orders / `1` resolved user). | **FIXED & VERIFIED** |
| **BUG-008** | **High (Blocker)** | Closure Audit (`2026-11-15` / `2026-11-16`) | [ipc-handlers.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/electron/ipc-handlers.ts), [DurableOutboxService.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/electron/services/outbox/DurableOutboxService.ts), [TelemetryEngine.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/electron/services/telemetry/TelemetryEngine.ts), [MakeOrderService.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/electron/services/make/MakeOrderService.ts), [productSchema.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/electron/utils/productSchema.ts), [ledgerMetadata.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/electron/utils/ledgerMetadata.ts), [billingSchema.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/electron/utils/billingSchema.ts), [userCloudSync.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/electron/utils/userCloudSync.ts) | Fixed all 7 schema drifts without altering TrueNAS prod: (3A) `products` SKU serial scan & supported columns (`sku`, no `serial_number`/`origin_type`/`product_code`/`model_number`, safe optional attribute/price history queries, fixed `bills.customer_name` join); (3B) `ledgers` `storeName`/`paymentMethod` preserved cleanly in `notes` tags; (3C) `bills` omits `0`/empty installation fields, fails closed before enqueueing on non-zero `installation_charge` when unsupported, adds `PGRST204`/`PGRST205` outbox classification & `last_error` recording; (3D) `notifications` numeric `userId` guard + non-FK `sender_id` batch lookup; (3E) `TelemetryEngine` `404`/`PGRST205` latch on `client_error_reports`/`prune_old_client_error_reports`; (3F) `MakeOrderService` snapshots `item_cost_price` (unit cost) cleanly; (3G) `create-user` cloud mirror populates required `username`. Verified in Vitest + Electron E2E against `lesoft_qa_ephemeral_tx`. | **FIXED & VERIFIED (Code & Staging E2E)** |
| **BUG-009** | **Medium** | Closure Audit (`2026-11-16`) | [nas-connection-service.js](file:///f:/Code/Leading-Edge-integration/LE-SOFT/scripts/nas-connection-service.js) | Converted `scripts/nas-connection-service.js` to ESM (`node:http`, `node:crypto`, `node:url`, `createRequire` for optional `pg`, `export { ... }`) with `SIGINT`/`SIGTERM`/`shutdownService` timer & pool cleanup. Verified via `tests/make/nas-connection-service.test.ts` (`7/7`), standalone `node scripts/nas-connection-service.js` live Postgres startup, persistence, restart lease hydration (`Hydrated 1 active leases`), client exit flush (`exited\|offline`), and `shutdownService`. | **FIXED & VERIFIED** |
| **BUG-010** | **Low** | Closure Audit (`2026-11-14`) | [PlaceOrder.tsx](file:///f:/Code/Leading-Edge-integration/LE-SOFT/src/pages/Make/PlaceOrder.tsx), [makePricingHelpers.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/src/utils/makePricingHelpers.ts), [make.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/electron/ipc/handlers/make.ts#L2843), [MakeOrderService.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/electron/services/make/MakeOrderService.ts#L1566-L1578) | Added `preserveNullablePrice` (`null`/`undefined`/whitespace -> `null`, `0` -> `0`) across order duplication, item cost state, submission, `make-get-product-purchase-history`, and `saveOrderChanges`; UI shows `"Pending Designer"` when costs are unpriced and preserves `2331` quarantine & `2200` unpriced gates. Verified in Vitest (`bug006_010_remediation.test.ts` `17/17`, `catalog-ui-interface-verification.test.ts` `11/11`) and Electron E2E. | **FIXED & VERIFIED** |

---

## 3. Evidence Corrections & Reconciliation

### 3.1 Production Backup Archives — Exact File Sizes & SHA-256 Hashes
Direct filesystem inspection (`Get-Item` and `Get-FileHash -Algorithm SHA256`) of the production backup archives in `F:\Code\Leading-Edge-integration\LE-SOFT\release\` resolved the byte-size discrepancy in the earlier QA report draft:

| Backup Archive File | Exact Path | Exact Size (Bytes) | Exact Size (KB) | SHA-256 Checksum | Purpose & Discrepancy Resolution |
| :--- | :--- | ---: | ---: | :--- | :--- |
| **Pre-Audit Baseline Backup (Nov 12)** | [lesoft_production_backup_20261112_232257.dump](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/lesoft_production_backup_20261112_232257.dump) | **`397,668`** | `388.35 KB` | `59977DBF282C83CE0C45BF8C9DD5F285165DA70DA69D98B29A4F338135286F9E` | **Discrepancy Resolved:** The previous QA report prose mistakenly stated `390,992` bytes due to a manual transcription error, whereas [TRUENAS_MAKE_CATALOG_IMPORT_LOG.json](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/TRUENAS_MAKE_CATALOG_IMPORT_LOG.json#L20-L24) and the actual file on disk confirm **`397,668` bytes** with identical SHA-256 `59977dbf...`. |
| **Pre-Import Production Backup (Nov 13)** | [lesoft_production_backup_20261113_055042.dump](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/lesoft_production_backup_20261113_055042.dump) | **`397,667`** | `388.35 KB` | `77A6FEEABB3F67F4BF43945F22F6CACCFF7921174A025BC01A8DDDC63167BF10` | Created immediately prior to the authorized Option C production import on `2026-11-13`; verified intact and unmodified (`397,667` bytes). |

### 3.2 Full 9-Category Reconciliation (`make_product_categories` vs `make_products` vs Junction Links)
Live read-only queries against TrueNAS (`http://100.88.85.6:3001`) confirm how all **9** rows in `make_product_categories` relate to the **80** rows in `make_products` and **76** rows in `make_product_category_links`:

| Category ID | Category Name | Code | `make_products.category` String Matches | `make_products.category_id` Matches | `make_product_category_links` Rows | UI Category Filter Matches | Reconciliation Notes |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **`9`** | `Executive Table` | `DESK` | `1` | `1` | `1` | **`1`** | Legacy baseline product (`id=25`, `RQ-14-14`, `link_id=7`). Untouched by Option C import. |
| **`10`** | `2 Person Workstation` | `NULL` | `15` | `15` | `14` | **`15`** | `12` imported Option C frames + `3` pre-existing baseline rows (`TEST01`, `TEST02`, `RQ-14-13`; note `RQ-14-13` has `category_id=10` on `make_products` without a junction row in `make_product_category_links`). |
| **`13`** | `4 Person Workstation` | `NULL` | `12` | `12` | `12` | **`12`** | `12` imported Option C frames (`1108`–`1111`, `2208`–`2211`, `2308`–`2311`, `2328`–`2329`, `2334`–`2335`). |
| **`14`** | `3 Person Workstation` | `NULL` | `8` | `8` | `8` | **`8`** | `8` imported Option C frames (`1112`–`1113`, `2212`–`2213`, `2312`–`2313`, `2331`, `2333`), including quarantined Product **`2331`**. |
| **`15`** | `5 Person Workstation` | `NULL` | `0` | `0` | `0` | **`0`** | Pre-existing baseline category created on TrueNAS (`2026-10-16`). The `50-4772` / `50-4773` source Excel workbooks contain no 5-person frames, so `0` products are assigned. |
| **`16`** | `6 Person Workstation` | `NULL` | `4` | `4` | `4` | **`4`** | `4` imported Option C frames (`1114`, `2214`, `2314`, `2330`). |
| **`18`** | `7 Person Workstation` | `NULL` | `0` | `0` | `0` | **`0`** | Pre-existing baseline category created on TrueNAS (`2026-10-21`). The `50-4772` / `50-4773` source Excel workbooks contain no 7-person frames, so `0` products are assigned. |
| **`19`** | `8 Person Workstation` | `NULL` | `5` | `5` | `5` | **`5`** | `4` imported Option C frames (`1115`, `2215`, `2315`, `2332`) + `1` pre-existing baseline row (`id=26`, `LE-005`, `link_id=8`). |
| **`29`** | `Executive Desk` | `ED` | `32` | `32` | `32` | **`32`** | Newly created Option C category (`id=29`, `code='ED'`), holding all `32` imported Executive Desk frames (`8` from `11xx`, `8` from `22xx`, `16` from `23xx`). |
| **—** | *(Unassigned Legacy Baseline Rows)* | — | `3` (`NULL`) | `3` (`NULL`) | `0` | **`3`** *(in "All Categories (80)")* | `3` pre-existing baseline rows (`id=19 RQ1-1`, `id=27 50-1000`, `id=48 RQ-13-12`) have `category = NULL` and `category_id = NULL`. |
| **TOTAL** | **9 Categories** | — | **`77` categorized + `3` NULL = `80`** | **`77` categorized + `3` NULL = `80`** | **`76` links** (`4` baseline + `72` imported) | **`80` Total Products** | **Reconciled across `make_products`, `make_product_categories`, and `make_product_category_links` (1 missing legacy link on `id=24 RQ-14-13`; see §3.3).** |

### 3.3 Legacy Category-Link Discrepancy (`RQ-14-13`) Trace & Unexecuted Repair Proposal
1. **Verified Baseline State (`lesoft_qa_staging` & Live TrueNAS Read-Only):**
   - Pre-import `make_products` (`id < 55`, `8` rows): `4` had pre-existing `make_product_category_links` rows (`id=18 TEST01` link `2`, `id=25 RQ-14-14` link `7`, `id=26 LE-005` link `8`, `id=45 TEST02` link `3`), `3` had `NULL` category (`19, 27, 48`), and **`id=24` (`product_code='RQ-14-13'`, `product_name='Workstation'`, `category='2 Person Workstation'`, `category_id=10`)** had **`0` rows** in `make_product_category_links`.
   - Option C importer (`import-make-catalog.cjs`) inserted `72` category links exclusively for the `72` newly imported products, resulting in `4 + 72 = 76` links (`14` in `2 Person Workstation` vs `15` products with `category_id = 10`).
2. **Application Codebase Behavior Trace:**
   - **Catalog Filtering & Product Detail Display (`MakeProductCatalog.tsx`, `make-get-catalog-products`):** Falls back through `categories` junction array -> primary `category_id` lookup (`categoryMap.get(p.category_id)`) -> legacy `p.category` string. Live QA1 `#/make/products` audit confirmed `RQ-14-13` renders its `"2 Person Workstation"` category cleanly (`foundRq1413Category: true`) and filters accurately.
   - **Order Creation (`PlaceOrder.tsx`, `MakeOrderService.ts`):** References `product_id` and validates pricing/discounts; does **not** break on missing `make_product_category_links`.
   - **Secondary Junction Lookups / Multi-Category Reporting (`make_product_category_links`):** Any query/report reading solely from `make_product_category_links` omits `RQ-14-13` (`14` vs `15` for `category_id=10`).
3. **Proposed Unexecuted Data Repair (Requires Explicit Production Authorization):**
   Constraint `make_product_category_links_product_id_category_id_key` (`UNIQUE (product_id, category_id)`) is confirmed active in PostgreSQL. **No production record was modified.** When authorized:
   ```sql
   BEGIN;
   INSERT INTO public.make_product_category_links (product_id, category_id)
   SELECT p.id, p.category_id
   FROM public.make_products p
   WHERE p.product_code = 'RQ-14-13'
     AND p.category_id = 10
   ON CONFLICT (product_id, category_id) DO NOTHING;
   -- Expected outcome: INSERT 0 1 (make_product_category_links: 76 -> 77)
   COMMIT;
   ```

---

## 4. Packaging, Real NSIS Status, Native SQLite & Runtime Architecture Audit

### 4.1 Binary & Archive Hash Inventory
| Artifact / Binary | Path | Size (Bytes) | Size (MB) | Last Modified (UTC) | SHA-256 Checksum | Status |
| :--- | :--- | ---: | ---: | :--- | :--- | :--- |
| **Original Installer (Preserved)** | [LESOFT-Setup-1.9.2.exe](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/LESOFT-Setup-1.9.2.exe) | `116,740,466` | `111.33 MB` | `2026-11-12T05:48:12.168Z` | `8A2D8316D43BA4323F53D54174ADD2D2BE64022A2FE47DF43CA4A97725C91511` | **Untouched** |
| **Original Installed EXE (Preserved)** | `scratch\installed-app\LESOFT.exe` | `214,343,680` | `204.41 MB` | `2026-11-12T05:48:04.000Z` | `6C1403FB0732DC45D546B67EE55C9BDEFB9753C7E3892FDB62B83FE5B3F8534F` | **Untouched** |
| **QA1 Installer** | [LESOFT-Setup-1.9.2-QA1.exe](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/LESOFT-Setup-1.9.2-QA1.exe) | `116,740,568` | `111.33 MB` | `2026-11-14T15:05:18.382Z` | `C6912D4005ED0B2DAA7F60CE5AB19896F0DF1D863DFB94628AA1E785C9202DBB` | **Untouched; Content = `0af9af8`; Fails Standalone Cold Boot (`BUG-006`)** |
| **Reproducibility Build (`0af9af8` Worktree)** | `LESOFT-Setup-1.9.2-REPRO-0af9af8.exe` | `116,739,030` | `111.33 MB` | `2026-11-14T16:49:20.200Z` | `175CD1B01ECCA846C2631597535EE254A86989F3F7BB964CF52FA52006F570BC` | **`0` `node_modules/` / `resource/` / normalized `app-main.cjs` diffs vs QA1** |
| **Reproducibility Unpacked EXE** | `win-unpacked\LESOFT.exe` (repro worktree) | `214,343,680` | `204.41 MB` | `2026-11-14T16:49:20.200Z` | `447F01D1295431256D89C1A8C11CB842E4122777B72A7E3F0921A49EE73D6640` | **Verified & Temporary Worktree Cleaned** |

### 4.2 Real NSIS Installation / Uninstallation Status (`NOT TESTED`)
- **Status:** **`NOT TESTED`**
- **Environment Limitation:** `C:\Windows\System32\WindowsSandbox.exe` is `False` (absent), and no disposable Windows VM was available. Running `LESOFT-Setup-1.9.2-QA1.exe` on the active user profile would invoke `build/uninstall.nsh`'s `RMDir /r "$APPDATA\le-soft"` against shared AppId `a60505c5-a22e-5544-bd11-63fb37464fb2` and overwrite the existing installation and user data.
- **Unverified Criteria:** Installer GUI launch, NSIS file extraction into Program Files/LocalAppData, Start Menu & desktop shortcuts, launch from NSIS-installed location, and uninstaller cleanup must still be executed in Windows Sandbox or a clean VM before release.

### 4.3 `better-sqlite3` Native ABI (`MODULES 143`), OfflineDB, DurableOutbox, & Cold Boot Findings
1. **Electron ABI & Native Binding Compatibility:** Both `LESOFT.exe` and `electron.exe` report `electron: "40.10.2"`, `node: "24.15.0"`, `modules: "143"`. Loading QA1's unpacked `resources/app.asar.unpacked/node_modules/better-sqlite3/build/Release/better_sqlite3.node` under `ELECTRON_RUN_AS_NODE=1` succeeded with zero ABI errors.
2. **`OfflineDB` & `DurableOutboxService` Isolated Runtime CRUD:** Using `--user-data-dir` + `app.setPath('appData'/'userData', ...)` isolation in QA1's extracted runtime:
   - Unlicensed Phase A probe initialized `lesoft_offline.db` (`table_cache`, `sync_queue`) and `lesoft_durable_outbox.db` (`outbox_operations`, `outbox_id_map`) cleanly, returned unmodified `check-license -> { valid: false, machineId: "LE-C167-26D1-090A" }`, and rendered `"Software Activation"`.
   - Direct SQLite CRUD probe against `lesoft_offline.db` (`INSERT` -> `SELECT` -> `DELETE` -> `COUNT=0`) passed (`crudRoundTripOk: true`), with WAL persistence intact and temporary directories cleaned up afterward.
3. **Standalone Extracted `LESOFT.exe` Cold-Boot Blocker (`BUG-006`) vs Harness Runtime:** Direct launch of extracted QA1 `LESOFT.exe` in an isolated directory (`verify-appdata-directqa1`) hung/timed out at 4s with empty window title and no `app.log` (and exited `-1` under `--inspect=0`), caused by `291` missing transitive production packages inside `app.asar` due to `npm list` failing across the `node_modules` NTFS junction. Passing `NODE_PATH` into version-identical `electron.exe` (`40.10.2` / `MODULES 143`) executed QA1's exact extracted `core/app-main.cjs`, `core/preload.cjs`, and `resource/index.html` cleanly.
4. **NAS Connection Service (`scripts/nas-connection-service.js`):** `tests/make/nas-connection-service.test.ts` (`7/7` passed) verifies `/health`, 24-byte cryptographic `sessionSecret`, HTTP 403 lease enforcement, and `ADMIN_SECRET` redaction. However, direct Node execution (`node scripts/nas-connection-service.js` with valid `ADMIN_SECRET`) crashes on line 29 (`ReferenceError: require is not defined in ES module scope`, `BUG-009`).

---

## 5. Visual UI Walkthrough & Verified Screenshot Evidence (`01`–`16`)

Every screenshot in [qa_evidence_1.9.2](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2) (and mirrored in the artifact directory) was captured from the packaged `app.asar` bundle of `LESOFT-Setup-1.9.2-QA1.exe` and visually inspected to confirm its contents match its filename and caption:

````carousel
![01 — Main ERP Dashboard Overview (#/dashboard): Total Transactions BDT 25,000, 2 Ledger Accounts, 80 Stock Items, Product Quick Search, and Staff Chat](C:\Users\sabbi\.gemini\antigravity\brain\8e3c2d51-150f-4dac-b27b-9780ad083cc0\qa_evidence_1.9.2\01_dashboard_overview.png)
<!-- slide -->
![02 — User Management — Users List (#/users): Role badges, User Group assignments, and Active/Inactive status controls](C:\Users\sabbi\.gemini\antigravity\brain\8e3c2d51-150f-4dac-b27b-9780ad083cc0\qa_evidence_1.9.2\02_admin_users_list.png)
<!-- slide -->
![03 — Permission Levels & Approval Workflow Rules (#/users/permissions): Feature approval rules including MAKE Order Placement, MAKE Order Status Change, Bill Alteration, and Discount Override](C:\Users\sabbi\.gemini\antigravity\brain\8e3c2d51-150f-4dac-b27b-9780ad083cc0\qa_evidence_1.9.2\03_admin_permission_levels.png)
<!-- slide -->
![04 — Inventory Products Master (#/masters/products): Master ERP inventory products table with SKU, Category, Stock, Purchase Price, and Selling Price](C:\Users\sabbi\.gemini\antigravity\brain\8e3c2d51-150f-4dac-b27b-9780ad083cc0\qa_evidence_1.9.2\04_inventory_products_master.png)
<!-- slide -->
![05 — Billing / POS Module (#/billing): New Invoice (POS), Customer details, Superadmin pricing authority banner, barcode search, and Order Summary](C:\Users\sabbi\.gemini\antigravity\brain\8e3c2d51-150f-4dac-b27b-9780ad083cc0\qa_evidence_1.9.2\05_accounting_billing.png)
<!-- slide -->
![06 — MAKE Production Dashboard (#/make/dashboard): 4 Total Orders, 2 Requestions Made, 2 Costing Completed, and Orders by Status breakdown](C:\Users\sabbi\.gemini\antigravity\brain\8e3c2d51-150f-4dac-b27b-9780ad083cc0\qa_evidence_1.9.2\06_make_dashboard.png)
<!-- slide -->
![07 — MAKE Product Catalog (#/make/products): All 80 Live TrueNAS Products loaded with Products Catalog (80) and Global Attributes Library (30)](C:\Users\sabbi\.gemini\antigravity\brain\8e3c2d51-150f-4dac-b27b-9780ad083cc0\qa_evidence_1.9.2\07_make_catalog_80_products_all_categories.png)
<!-- slide -->
![08 — MAKE Catalog Filtered by Executive Desk (32): Product 1101 selected showing Size 1150 × 750 × 725 mm, Sale Price BDT 8,000.00, Cost Price BDT 5,700.00](C:\Users\sabbi\.gemini\antigravity\brain\8e3c2d51-150f-4dac-b27b-9780ad083cc0\qa_evidence_1.9.2\08_make_catalog_executive_desk_32_prod_1101.png)
<!-- slide -->
![09 — MAKE Catalog Unpriced Product 2200: 2 Person Workstation (15) showing amber Unpriced · Designer Costing Required badge and Sale/Cost Price: Not set](C:\Users\sabbi\.gemini\antigravity\brain\8e3c2d51-150f-4dac-b27b-9780ad083cc0\qa_evidence_1.9.2\09_make_catalog_unpriced_2200_badge.png)
<!-- slide -->
![10 — MAKE Catalog Quarantined Product 2331: 3 Person Workstation (8) showing rose Cost Pending Admin Review badge, Size 3550 × 750 × 725 mm, Sale Price BDT 14,670.00, Cost Price: Not set](C:\Users\sabbi\.gemini\antigravity\brain\8e3c2d51-150f-4dac-b27b-9780ad083cc0\qa_evidence_1.9.2\10_make_catalog_quarantined_2331_3_person_workstation.png)
<!-- slide -->
![11 — MAKE Catalog Product 1100 (Standard 2 side Leg): 2 Person Workstation (15), Size 1150 × 1150 × 725 mm, Sale Price BDT 8,780.00, Cost Price BDT 6,250.00](C:\Users\sabbi\.gemini\antigravity\brain\8e3c2d51-150f-4dac-b27b-9780ad083cc0\qa_evidence_1.9.2\11_make_catalog_1100_standard_2_person_workstation.png)
<!-- slide -->
![12 — MAKE Catalog Product 2300 (2 side Leg with Power Drain): 2 Person Workstation (15), Size 1150 × 1150 × 725 mm, Sale Price BDT 8,780.00, Cost Price BDT 6,250.00](C:\Users\sabbi\.gemini\antigravity\brain\8e3c2d51-150f-4dac-b27b-9780ad083cc0\qa_evidence_1.9.2\12_make_catalog_2300_power_drain_2_person_workstation.png)
<!-- slide -->
![13 — MAKE Catalog Global Attributes Library (30): Categories (9) including Executive Table (DESK) and Executive Desk (ED), Sizes (20), Colors (0), Specifications (1)](C:\Users\sabbi\.gemini\antigravity\brain\8e3c2d51-150f-4dac-b27b-9780ad083cc0\qa_evidence_1.9.2\13_make_catalog_global_attributes_categories.png)
<!-- slide -->
![14 — MAKE Place Order Screen (#/make/place-order): Auto-generated order number ORD-2026-0005, Superadmin pricing authority banner, and Customer & Delivery Logistics](C:\Users\sabbi\.gemini\antigravity\brain\8e3c2d51-150f-4dac-b27b-9780ad083cc0\qa_evidence_1.9.2\14_make_place_order_screen.png)
<!-- slide -->
![15 — MAKE Track Orders & Production Screen (#/make/track): 4 existing TrueNAS production orders rendered in read-only mode](C:\Users\sabbi\.gemini\antigravity\brain\8e3c2d51-150f-4dac-b27b-9780ad083cc0\qa_evidence_1.9.2\15_make_track_orders_screen.png)
<!-- slide -->
![16 — MAKE Requestion / Costing Requests Screen (#/make/requestion): Live TrueNAS costing request queue (RQ-6) and Designer Worksheet rendered cleanly with zero ErrorBoundary crashes](C:\Users\sabbi\.gemini\antigravity\brain\8e3c2d51-150f-4dac-b27b-9780ad083cc0\qa_evidence_1.9.2\16_make_costing_requests_screen.png)
````

### 5.1 Complete Screenshot Manifest (`release/qa_evidence_1.9.2/`)

| # | Screenshot File | Route | Size (Bytes) | Visual Verification Summary |
| :---: | :--- | :--- | ---: | :--- |
| `01` | [01_dashboard_overview.png](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2/01_dashboard_overview.png) | `#/dashboard` | `128,801` | Financial Overview dashboard showing `Total Transactions ৳ 25,000` (`4 vouchers`), `Ledger Accounts 2` (`12 groups`), `Stock Items 80`, `Product Quick Search`, `Quick Summary`, and `Staff Chat`. |
| `02` | [02_admin_users_list.png](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2/02_admin_users_list.png) | `#/users` | `161,833` | User Management table listing staff accounts (`qa_staff_2` through `qa_staff_12`), roles (`Superadmin`, `Manager`, `Operator`, `Admin`, `Designer`, `Salesman`), user groups, and `Active`/`Inactive` status badges. |
| `03` | [03_admin_permission_levels.png](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2/03_admin_permission_levels.png) | `#/users/permissions` | `165,494` | Permission Levels approval workflow screen showing `Bill Alteration`, `MAKE Order Placement`, `MAKE Order Status Change`, `Discount Override`, `Customer Refund / Exchange`, `Payroll Generation`, `PR Store Head Approval`, and `PR Accounts Estimate`. |
| `04` | [04_inventory_products_master.png](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2/04_inventory_products_master.png) | `#/masters/products` | `89,327` | Inventory Products Master screen showing `QA Conference Table 8ft` (`QA-TBL-02`, `৳ 24,000` / `৳ 36,000`) and `QA Office Chair Ergo` (`QA-CHR-01`, `৳ 6,500` / `৳ 9,800`). |
| `05` | [05_accounting_billing.png](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2/05_accounting_billing.png) | `#/billing` | `123,626` | Billing / POS module showing `New Invoice (POS)`, Customer fields, Superadmin pricing banner, product scanner input, and `Order Summary`. |
| `06` | [06_make_dashboard.png](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2/06_make_dashboard.png) | `#/make/dashboard` | `104,821` | MAKE Production Dashboard showing `4 Total Orders`, `2 Requestions Made`, `2 Costing Completed`, and `Orders by Status`. |
| `07` | [07_make_catalog_80_products_all_categories.png](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2/07_make_catalog_80_products_all_categories.png) | `#/make/products` | `177,540` | MAKE Product Catalog displaying `Products Catalog (80)`, `Global Attributes Library (30)`, `All Categories (80)`, and product `1117` (`4750 × 550 × 725 mm`). |
| `08` | [08_make_catalog_executive_desk_32_prod_1101.png](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2/08_make_catalog_executive_desk_32_prod_1101.png) | `#/make/products` | `177,925` | Filtered by `Executive Desk (32)` (`Products (32 / 80)`), inspecting Product `1101` (`Size: 1150 × 750 × 725 mm`, `2 side Leg`, `Sale Price: ৳ 8,000.00`, `Cost Price: ৳ 5,700.00`). |
| `09` | [09_make_catalog_unpriced_2200_badge.png](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2/09_make_catalog_unpriced_2200_badge.png) | `#/make/products` | `168,375` | Filtered by `2 Person Workstation (15)`, inspecting unpriced Product `2200` (`Table Frame 50-4772`) with amber **`Unpriced · Designer Costing Required`** badge and `Sale Price: Not set`, `Cost Price: Not set`. |
| `10` | [10_make_catalog_quarantined_2331_3_person_workstation.png](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2/10_make_catalog_quarantined_2331_3_person_workstation.png) | `#/make/products` | `170,810` | Filtered by `3 Person Workstation (8)`, inspecting quarantined Product `2331` with rose **`Cost Pending Admin Review`** badge, `Size: 3550 × 750 × 725 mm`, `Sale Price: ৳ 14,670.00`, `Cost Price: Not set`. |
| `11` | [11_make_catalog_1100_standard_2_person_workstation.png](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2/11_make_catalog_1100_standard_2_person_workstation.png) | `#/make/products` | `173,718` | Filtered by `2 Person Workstation (15)`, inspecting Product `1100` (`Size: 1150 × 1150 × 725 mm`, `2 side Leg`, `Sale Price: ৳ 8,780.00`, `Cost Price: ৳ 6,250.00`). |
| `12` | [12_make_catalog_2300_power_drain_2_person_workstation.png](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2/12_make_catalog_2300_power_drain_2_person_workstation.png) | `#/make/products` | `177,422` | Filtered by `2 Person Workstation (15)`, inspecting Product `2300` (`Size: 1150 × 1150 × 725 mm`, `2 side Leg with Power Drain`, `Sale Price: ৳ 8,780.00`, `Cost Price: ৳ 6,250.00`). |
| `13` | [13_make_catalog_global_attributes_categories.png](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2/13_make_catalog_global_attributes_categories.png) | `#/make/products` | `122,792` | `Global Attributes Library (30)` view showing `Categories (9)`, `Sizes (20)`, `Colors (0)`, `Specifications (1)` and all 9 category cards including `Executive Table` (`DESK`) and `Executive Desk` (`ED`). |
| `14` | [14_make_place_order_screen.png](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2/14_make_place_order_screen.png) | `#/make/place-order` | `145,350` | `Place Customized Furniture Order` screen showing `New Production Order ORD-2026-0005`, `Superadmin` pricing banner, and `Customer & Delivery Logistics`. |
| `15` | [15_make_track_orders_screen.png](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2/15_make_track_orders_screen.png) | `#/make/track` | `171,180` | `Track Orders & Production` screen showing the 4 live TrueNAS production orders (`MAKE-2026-319385`, `MAKE-2026-466781`, `MAKE-2026-985575`, `MAKE-2026-171894`). |
| `16` | [16_make_costing_requests_screen.png](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2/16_make_costing_requests_screen.png) | `#/make/requestion` | `122,044` | `MAKE Requestion` screen scrolled to `Requests for costing`, showing live TrueNAS request `RQ-6` (`Single Square Post 50-4663`, `Category: 8 Person Workstation`) and the `DESIGNER WORKSHEET` (`Product costing`, `COSTING COMPLETE`, `Cost price: 6000`, `Sale price: 7500`). |

---

## 6. Mandatory 12-Product Verification Matrix (Live TrueNAS Production)

All 12 mandatory sample products across series `11xx`, `22xx`, and `23xx` were verified directly against live TrueNAS (`http://100.88.85.6:3001`) and through the packaged UI:

| Code | DB ID | Series / Name | Category (`category_id`) | Description (Variant) | Size (`size_id` & Millimeter Label) | Cost Price (BDT) | Sale Price (BDT) | Spec Link | UI & Governance Status |
| :--- | :---: | :--- | :--- | :--- | :--- | :---: | :---: | :--- | :--- |
| **`1100`** | `114` | `Table Frame 50-4773` | `2 Person Workstation` (`10`) | `2 side Leg` | `23` (`1150 × 1150 × 725 mm`) | `6,250.00` | `8,780.00` | `SPEC-MS-BOX-TUBE` (`32`) | **PASS** |
| **`1101`** | `115` | `Table Frame 50-4773` | `Executive Desk` (`29`) | `2 side Leg` | `24` (`1150 × 750 × 725 mm`) | `5,700.00` | `8,000.00` | `SPEC-MS-BOX-TUBE` (`32`) | **PASS** |
| **`1115`** | `129` | `Table Frame 50-4773` | `8 Person Workstation` (`19`) | `2 side Leg + 3 Middle Leg` | `74` (`4750 × 1150 × 725 mm`) | `18,600.00` | `26,120.00` | `SPEC-MS-BOX-TUBE` (`32`) | **PASS** |
| **`2200`** | `60` | `Table Frame 50-4772` | `2 Person Workstation` (`10`) | `2 side Leg` | `23` (`1150 × 1150 × 725 mm`) | `NULL` (`Not set`) | `NULL` (`Not set`) | `SPEC-MS-BOX-TUBE` (`32`) | **PASS** (`Unpriced · Designer Costing Required`) |
| **`2209`** | `69` | `Table Frame 50-4772` | `4 Person Workstation` (`13`) | `2 side Leg + 1 Middle Leg` | `68` (`2350 × 1150 × 725 mm`) | `NULL` (`Not set`) | `NULL` (`Not set`) | `SPEC-MS-BOX-TUBE` (`32`) | **PASS** (`Unpriced · Designer Costing Required`) |
| **`2300`** | `78` | `Table Frame 50-4773` | `2 Person Workstation` (`10`) | `2 side Leg with Power Drain` | `23` (`1150 × 1150 × 725 mm`) | `6,250.00` | `8,780.00` | `SPEC-MS-BOX-TUBE` (`32`) | **PASS** (Distinct from `1100` by Power Drain) |
| **`2301`** | `79` | `Table Frame 50-4773` | `Executive Desk` (`29`) | `2 side Leg with Power Drain` | `24` (`1150 × 750 × 725 mm`) | `5,700.00` | `8,000.00` | `SPEC-MS-BOX-TUBE` (`32`) | **PASS** (Distinct from `1101`/`2319`) |
| **`2313`** | `91` | `Table Frame 50-4773` | `3 Person Workstation` (`14`) | `2 side Leg + 2 Middle Leg with Power Drain` | `72` (`3550 × 750 × 725 mm`) | `13,400.00` | `18,780.00` | `SPEC-MS-BOX-TUBE` (`32`) | **PASS** |
| **`2319`** | `97` | `Table Frame 50-4773` | `Executive Desk` (`29`) | `2 side Leg` | `24` (`1150 × 750 × 725 mm`) | `4,800.00` | `6,780.00` | `SPEC-MS-BOX-TUBE` (`32`) | **PASS** |
| **`2330`** | `108` | `Table Frame 50-4773` | `6 Person Workstation` (`16`) | `2 side Leg + 2 Middle Leg` | `71` (`3550 × 1150 × 725 mm`) | `11,500.00` | `16,120.00` | `SPEC-MS-BOX-TUBE` (`32`) | **PASS** |
| **`2331`** | `109` | `Table Frame 50-4773` | `3 Person Workstation` (`14`) | `2 side Leg + 2 Middle Leg` | `72` (`3550 × 750 × 725 mm`) | `NULL` (`Quarantined`) | `14,670.00` | `SPEC-MS-BOX-TUBE` (`32`) | **PASS** (`Cost Pending Admin Review` — approval blocked until verified cost > 0 is set) |
| **`2335`** | `113` | `Table Frame 50-4773` | `4 Person Workstation` (`13`) | `2 side Leg + 3 Middle Leg` | `76` (`4750 × 550 × 725 mm`) | `13,000.00` | `18,230.00` | `SPEC-MS-BOX-TUBE` (`32`) | **PASS** |

---

## 7. Application-Level IPC & UI Coverage vs. Reclassified Direct-SQL Runs

### 7.1 Honest Reclassification of Prior `0af9af8` Staging Runs + Real Packaged IPC/UI Results
The `13` mutating staging workflows previously reported as `"PASS"` in `0af9af8` (`WF-ERP-01`..`05` and `WF-MAKE-01`..`08`) were executed via **Direct PostgreSQL SQL** (bypassing `ipc-handlers.ts`, `MakeOrderService`, `MakeProductionService`, `DurableOutboxService`, and the React renderer). Notably, the earlier `WF-MAKE-07` even inserted non-canonical stage strings (`Pending -> Cutting -> Welding -> Completed`) that would be rejected by `MakeProductionService`.

To obtain authentic application-level coverage during the initial `0af9af8`/`0f57281` closure audit (prior to `BUG-006`..`BUG-010` remediation), QA1's extracted `core/app-main.cjs`, `core/preload.cjs`, and `resource/index.html` were executed inside version-identical Electron `40.10.2` (`MODULES 143`) with `NODE_PATH` (`BUG-006` shim) against an **ephemeral cloned TrueNAS staging database (`lesoft_qa_ephemeral_tx`)** served via PostgREST (`127.0.0.1:3012`) and an HTTP Auth/RPC loopback proxy (simulating cloud quota RPCs `reserve_buffer_capacity` / `release_buffer_capacity` absent from TrueNAS dumps, plus a documented synthetic `check-license` staging override in Phase B–D). `lesoft_qa_staging` had **`stagingDiffs: []`**.

#### 7.1.1 Pre-Remediation QA1 Discovery Baseline (`0af9af8` / `0f57281`)

| Workflow / Route | Prior `0af9af8` Path (Reclassified) | Pre-Remediation Closure Audit (`2026-11-15`) | Pre-Remediation QA1 Observed Behavior |
| :--- | :--- | :--- | :--- |
| **Phase A License Gate** | *(Not run isolated)* | Packaged IPC + UI (unmodified `check-license`) | **PASS** — `check-license` returned `{ valid: false, machineId: "LE-C167-26D1-090A" }`, rendered `"Software Activation"`, created SQLite WAL DBs. |
| **WF-ERP-01** (`createUserGroup` / `update`) | `Direct PostgreSQL SQL` | **Electron IPC (`createUserGroup`, `updateUserGroup`)** | **PASS** — Group `id=22` created & updated with `approve_make: true`. |
| **WF-ERP-02** (`createUser` / `createPermissionLevel`) | `Direct PostgreSQL SQL` | **Electron IPC (`createUser`, `createPermissionLevel`)** | **PARTIAL PASS** — User `id=9017` (`bcrypt` `$2...`, `groupIdMatched: true`) and permission rule `id=21` saved locally; cloud mirror `POST /rest/v1/users` hit `23502` null `username` (`BUG-008`). |
| **WF-ERP-03** (`stock_groups`, `units`, `stock_items`, `createProduct`) | `Direct PostgreSQL SQL` | **Electron IPC (`createStockGroup`, `createUnit`, `createStockItem`, `createProduct`)** | **FAIL (`BUG-008`)** — `stock_groups`/`units`/`stock_items` succeeded (`id=9`), **`create-product` FAILED** with `42703: column products.serial_number does not exist`. |
| **WF-ERP-04** (`createBillingCustomer`, `createBill`, Outbox) | `Direct PostgreSQL SQL` | **Electron IPC + `DurableOutboxService`** | **FAIL AT SCHEMA (`BUG-008`)** — Customer `id=47` created; `create-bill` durably queued `bill_*` & `bill_items_*` in SQLite WAL, **but flush to TrueNAS schema failed (`PGRST204` missing `bills.installation_charge`)**, holding `bill` in `pending` (`retry_count: 5`) and `bill_items` in `blocked_dependency`. |
| **WF-ERP-05** (`createGroup`, `createLedger`, `createVoucher`) | `Direct PostgreSQL SQL` | **Electron IPC (`createGroup`, `createLedger`, `createVoucher`)** | **PARTIAL FAIL (`BUG-008`)** — Group `id=18` and balanced voucher `id=7` (`Dr 25000 / Cr 25000`) passed; **`create-ledger` FAILED** (`PGRST204` missing `ledgers.payment_method`). |
| **WF-MAKE-01** (`makeSaveCatalogProduct` priced + unpriced) | `Direct PostgreSQL SQL` | **Electron IPC (`makeSaveCatalogProduct`)** | **PASS** — Created `id=142` (priced) & `id=143` (`cost_price: null, sale_price: null`). |
| **WF-MAKE-02** (Multi-category links + discount edit) | `Direct PostgreSQL SQL` | **Electron IPC (`makeSaveCatalogProduct`)** | **PASS** — Updated `id=142` (`15%` max discount), persisted junction links `[10, 29]`. |
| **WF-MAKE-03** (`2200` unpriced approval block) | `Direct PostgreSQL SQL` | **Electron IPC (`createMakeOrder`, `approveMakeOrder`)** | **PASS** — Order `id=56` (`MAKE-2026-917634`) created; approval rejected (`"Order cannot be approved without a defined sale price."`). |
| **WF-MAKE-04** (Designer pricing unlocks order `2200`) | `Direct PostgreSQL SQL` | **Electron IPC (`makeDesignerSaveSpecsAndPricing`, `approveMakeOrder`)** | **PASS** — Designer set `5500`/`9800`; approval unlocked order `id=56 -> Placed`. |
| **WF-MAKE-05** (Product `2331` quarantine + synthetic staging override) | `Direct PostgreSQL SQL` | **Electron IPC (`createMakeOrder`, `approveMakeOrder`, `override`)** | **PASS** *(pre-fix hit non-fatal `PATCH make_order_items.cost_price` `PGRST204`)* — Order `id=57` placed in `Awaiting Pricing Review`; blocked without override reason; unlocked with synthetic staging-only `costPrice: 10000` + explicit admin override reason. |
| **WF-MAKE-06** (Discount guard + valid discounted order) | `Direct PostgreSQL SQL` | **Electron IPC (`createMakeOrder`)** | **PASS** — Rejected `5%` on `1101` (`0%` limit); allowed `5%` on `id=142` (`15%` limit) -> order `id=58` (`discount_amount: 2050, final_price: 38950, Pending Approval`). |
| **WF-MAKE-07** (Production hold, bypass, skip block, 8 canonical stages) | `Direct PostgreSQL SQL` *(non-canonical stages)* | **Electron IPC (`approveMakeOrder`, `makeRequestProductionApproval`, `makeDecideProductionApproval`, `makeUpdateProductionStage`)** | **PASS** — Order `id=58` blocked by Production Hold (`৳38,950`), released via admin bypass, rejected skip straight to `'Delivered'`, and stepped cleanly through all 8 canonical stages (`Work in process` -> ... -> `Delivered`). |
| **WF-MAKE-08** (`makeCreateCostingRequest` + `makeCompleteCostingRequestItem`) | `Direct PostgreSQL SQL` | **Electron IPC (`makeCreateCostingRequest`, `makeCompleteCostingRequestItem`)** | **PASS** — Request `id=19` / item `id=17` created and completed into product `id=144` (`status='priced'`). |
| **Packaged UI Routes** (`#/login`, `#/make/products`, `#/make/requestion`, `#/make/place-order`, `#/users`) | Visual screenshots + navigation | **Playwright UI + IPC** | **PASS** — All 5 routes rendered with `0` `pageErrors`; `#/make/products` verified `All Categories`, `Executive Desk`, `2331` quarantine badge, `2200` unpriced badge, `1101` mm dims, and `RQ-14-13` category; `#/make/requestion` rendered `QA Costing Client`. |
| **Packaged UI Track Orders (`#/make/track`)** | Visual screenshots (`15`) | **Playwright UI + IPC (`get-make-orders`)** | **FAIL (`BUG-007`)** — Rendered error banner `"Could not load Track Orders. Error invoking remote method 'get-make-orders': [object Object]"` (`400 PGRST200` on missing `make_orders_salesman_id_fkey`). |

### 7.2 Pre-Remediation Module Coverage Baseline (`0af9af8` / `0f57281`)

| Application Module | QA1 Read-Only / Live Status | QA1 Ephemeral IPC & UI Status | Pre-Remediation Classification | Pre-Remediation Notes |
| :--- | :---: | :---: | :---: | :--- |
| **License Activation (`#/setup`)** | Audited cleanly | **PASS** (`Phase A`) | **TESTED (IPC + UI)** | Unmodified `check-license` gate verified. |
| **Users, Groups & Permissions (`#/users`)** | UI verified | **PARTIAL (`BUG-008`)** | **TESTED (IPC + UI)** | Local DB CRUD + `bcrypt` + UI list passed; cloud `users` mirror hit `23502` null `username`. |
| **Inventory Masters & Products (`#/masters/products`)** | Live `42703` confirmed | **FAIL (`BUG-008`)** | **BLOCKED (`WF-ERP-03`)** | `create-product` failed on TrueNAS missing `products.serial_number`. |
| **Billing / POS (`#/billing`)** | Live `42703` confirmed | **FAIL (`BUG-008`)** | **BLOCKED (`WF-ERP-04`)** | `DurableOutboxService` buffered safely, but TrueNAS `bills` lacked `installation_charge`. |
| **Accounting Ledgers & Vouchers (`#/vouchers`)** | Live `42703` confirmed | **PARTIAL (`BUG-008`)** | **BLOCKED (`WF-ERP-05`)** | `create-group` & balanced `create-voucher` passed; `create-ledger` failed on missing `ledgers.payment_method`. |
| **MAKE Catalog (`#/make/products`)** | **PASS** (`80` products) | **PASS** (`WF-MAKE-01`..`02`, UI) | **TESTED (IPC + UI)** | `BUG-001`, `BUG-002`, `BUG-003` badges, `2331`, `RQ-14-13` all verified. |
| **MAKE Place Order (`#/make/place-order`)** | Rendered | **PASS** (`WF-MAKE-03`..`06`) | **TESTED (IPC + UI)** | Unpriced block, `2331` quarantine/override, discount limit verified *(QA1 hit `BUG-010` duplication coercion)*. |
| **MAKE Track Orders (`#/make/track`)** | **Live `400 PGRST200`** | **FAIL (`BUG-007`)** | **BLOCKED (`BUG-007`)** | Backend 8-stage `MakeProductionService` IPC passed (`WF-MAKE-07`), but `#/make/track` UI crashed on `get-make-orders`. |
| **MAKE Requestion (`#/make/requestion`)** | Rendered | **PASS** (`WF-MAKE-08`, UI) | **TESTED (IPC + UI)** | `BUG-005` fixed and verified end-to-end. |
| **NSIS Install / Uninstall Lifecycle** | — | **`NOT TESTED`** | **`NOT TESTED`** | No Windows Sandbox / disposable VM available. |
| **HRM, Website CMS, Email, Shipping** | — | — | **`NOT TESTED`** | Outside 1.9.2 scope (`websiteSync` returned external portal `502` / permission denied in staging). |

### 7.3 Post-Remediation Electron E2E & Module Status (`2026-11-16`)

After applying the fixes for **`BUG-006` through `BUG-010`**, all blocked workflows were re-executed end-to-end in Electron `40.10.2` against `lesoft_qa_ephemeral_tx` (PostgREST `127.0.0.1:3012` + labeled Loopback Auth/RPC Proxy), rebuilt `win-unpacked\LESOFT.exe` cold boot without `NODE_PATH`, and read-only TrueNAS verification:

| Module / Workflow | Bug Addressed | Post-Remediation Verification Path | Post-Remediation Result |
| :--- | :---: | :--- | :--- |
| **Electron Cold Boot (`win-unpacked\LESOFT.exe`)** | `BUG-006` | `npx electron-builder --win dir --config.npmRebuild=false`, launched with `ENV_HAS_NODE_PATH: false` | **PASS** — Native HWND `854790`, WAL SQLite init, `0` missing prod deps (`npm list --prod --depth=0`), skipped missing `app-update.yml` cleanly. |
| **MAKE Track Orders (`get-make-orders`, `MakeSearchService`)** | `BUG-007` | Electron `40.10.2` E2E + live TrueNAS read-only `GET` | **PASS** — Non-FK enrichment (`orderRelations.ts`) returned `4` TrueNAS orders & resolved salesmen (`1` matched) with zero `PGRST200` errors. |
| **Inventory Products CRUD & Ledger Detail** | `BUG-008` (3A) | Electron `40.10.2` E2E against `lesoft_qa_ephemeral_tx` | **PASS** — `generateProductCode`, `create-product`, `update-product`, `get-product-ledger-detail` passed without `products.serial_number` or broken FK joins. |
| **Accounting Masters Ledgers (`[Store: ...]` / `[Payment Method: ...]`)** | `BUG-008` (3B) | Electron `40.10.2` E2E (`create-ledger`, `get-ledgers`) | **PASS** — Round-tripped store/payment metadata via `ledgers.notes` without `ledgers.payment_method`. |
| **POS Billing & `DurableOutboxService`** | `BUG-008` (3C) | Electron `40.10.2` E2E + `tests/make/smart-failover-uploads-buffer.test.ts` (`49/49`) | **PASS** — Standard bill (`installation_charge: 0`) flushed & synced; non-zero installation charge rejected fail-closed before enqueue when columns absent; permanent schema/RPC codes no longer stall in infinite retry. |
| **Notifications (`get-notifications`)** | `BUG-008` (3D) | Electron `40.10.2` E2E (`notifications` + `users` non-FK resolution) | **PASS** — Safe positive-int user filtering & non-FK `sender_name` resolution avoided `22P02` and `PGRST200`. |
| **Error Telemetry (`TelemetryEngine`)** | `BUG-008` (3E) | Electron `40.10.2` E2E + Vitest unit regression | **PASS** — `PGRST205`/`404` latched after initial probe, eliminating repeated `404` spam while preserving local queue & export. |
| **MAKE Product `2331` Approval (`item_cost_price`)** | `BUG-008` (3F) | Electron `40.10.2` E2E (`WF-MAKE-05` re-run) | **PASS** — Persisted `item_cost_price=10500` snapshot via `make_order_items.item_cost_price` with zero `cost_price` `PGRST204` errors. |
| **Users Cloud Mirror (`syncUserCloudProfile`)** | `BUG-008` (3G) | Electron `40.10.2` E2E (`create-user` -> `POST /rest/v1/users`) | **PASS** — Always writes non-null `username`, eliminating `23502` violations. |
| **NAS Connection Service (`scripts/nas-connection-service.js`)** | `BUG-009` | Standalone Node ESM execution + `lesoft_qa_ephemeral_tx` PG + `nas-connection-service.test.ts` (`7/7`) | **PASS** — Booted cleanly in ESM mode, persisted leases in `nas_client_registry`, re-hydrated on restart, flushed client exit, closed pool cleanly on `shutdownService`. |
| **Order Duplication Null vs `0` Cost & RBAC** | `BUG-010` | Vitest (`preserveNullablePrice`, `PlaceOrder.tsx`, `make.ts`) + Electron E2E (`2200` unpriced block) | **PASS** — Preserved `null` unpriced cost vs `0` (`"Pending Designer"` shown only when all items `null`); RBAC & unpriced approval gates enforced. |
| **Installer Rebuild & NSIS Lifecycle** | Release Gate | Deferred until after remediation audit approval | **`NOT YET RUN`** — New setup `.exe` build and clean-Windows NSIS GUI install/uninstall still required before shipping. |

---

## 8. Performance, Responsiveness & Memory Telemetry

All performance measurements below are taken directly from [qa_execution_telemetry.json](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2/qa_execution_telemetry.json#L577-L600) during execution of the packaged `LESOFT-Setup-1.9.2-QA1.exe` bundle:

| Metric | Measured Value | Measurement Methodology & Context |
| :--- | ---: | :--- |
| **Window Startup (`loadFile` to DOM interactive)** | **`260 ms`** | Time from `BrowserWindow` creation to `resource/index.html` load from `app.asar`. |
| **Main ERP Dashboard Load (`#/dashboard`)** | **`1,814 ms`** | Includes route transition and settling delay. |
| **Live TrueNAS 80-Product Catalog Backend Query** | **`1,309 ms`** | Parallel PostgREST `GET` across `make_products` (`80`), `make_product_categories` (`9`), `make_product_sizes` (`20`), `make_product_specifications` (`1`), and 3 junction tables (`224` links) over Tailscale (`100.88.85.6:3001`). |
| **MAKE Catalog Initial UI Render (`#/make/products`)** | **`2,409 ms`** | Full 80-product list + Global Attributes hydration in React renderer. |
| **Catalog Search Latency (`search: "2331"`)** | **`563 ms`** | Live PostgREST `ILIKE` search query returning Product `2331`. |
| **Category Filter + Detail Selection Compute Time** | **`10 ms`** | Actual synchronous DOM/state compute time (`categoryFilterComputeMs: 10 ms`) to filter `Executive Desk (32)` and select Product `1101`. |
| **Category Filter Scripted Visual Settle Delay** | **`1,500 ms`** | Explicit `sleep(700)` + `sleep(800)` wait in the QA harness before screenshot capture (`1,532 ms` total wall-clock elapsed time including compute). |
| **25-Route Rapid Navigation Stress Test (Total / Avg)** | **`3,199 ms` / `128 ms` avg** | 25 consecutive route transitions across `#/dashboard`, `#/make/products`, `#/make/place-order`, `#/make/track`, and `#/billing`. |
| **Process Memory (`RSS`) Before vs. After 25 Transitions** | **`147.54 MB` → `137.69 MB` (`-9.85 MB`)** | Measured via `process.memoryUsage().rss` immediately before and after the 25-route stress loop. |
| **V8 Heap (`heapUsed`) Before vs. After 25 Transitions** | **`8.76 MB` → `10.51 MB` (`+1.75 MB`)** | Measured via `process.memoryUsage().heapUsed` immediately before and after the 25-route stress loop (`+1.75 MB` retained across 25 lazy-loaded route transitions, well within normal V8 generation bounds). |
| **Console Errors / Uncaught Exceptions** | **`0` / `0`** | `consoleErrors: []`, `uncaughtExceptions: []`. |

---

## 9. Final Verification Suite Results (`2026-11-16`, Post-Remediation)

| Verification Step | Command / Execution Environment | Latest Result | Details |
| :--- | :--- | :---: | :--- |
| **Production Dependency Tree** | `npm list --prod --depth=0` (`node_modules` real directory) | **PASS** | `exit 0`; `LinkType` empty (no NTFS junction); all transitive dependencies intact. |
| **Native Module ABI & Load** | `ELECTRON_RUN_AS_NODE=1` on `node_modules\electron\dist\electron.exe` | **PASS** | `modules: "143"`, `node: "v24.15.0"`, `better-sqlite3` `:memory:` SQLite check returned `2`. |
| **TypeScript Typecheck** | `npx tsc --noEmit` | **PASS** | `0` errors (`exit 0`). |
| **ESLint Check** | `npm run lint` | **PASS** | `0` errors, `0` warnings (`--max-warnings 0`, `exit 0`). |
| **Vitest Remediation Suite** | `npx vitest run tests/qa/bug006_010_remediation.test.ts` | **PASS** | `17/17` tests passed (`BUG-006`..`BUG-010`, non-FK enrichment, schema probes, 404 latch, cloud username, item_cost_price, nullable zero vs null pricing). |
| **Vitest Catalog & Failover Suites** | `tests/make/catalog-ui-interface-verification.test.ts`, `nas-connection-service.test.ts`, `smart-failover-uploads-buffer.test.ts` | **PASS** | `11/11` UI source/regression tests, `7/7` NAS connection service tests, `49/49` Smart Failover / Outbox Scenarios (including Scenario 9 & 49). |
| **Full Repository Vitest Run** | `npm run test` (`node scripts/run-tests.cjs`) | **PARTIAL (`2` Pre-Existing Env Failures)** | **`80` passed, `2` failed, `5` skipped (`87` files); `1,191` passed, `2` failed, `56` skipped (`1,249` tests)**. Failures: `tests/telemetry/verify_all_telemetry.test.ts:163` (`error?.code` `undefined` vs `'42501'` against remote `client_error_reports`) and `tests/truenas/truenas-live-connectivity.test.ts:39` (expects `%APPDATA%\le-soft\supabase-config.json` inside `run-tests.cjs` isolated test APPDATA). |
| **Rebuilt Unpacked Binary Cold Boot** | Rebuilt `--win dir` `win-unpacked\LESOFT.exe` with `ENV_HAS_NODE_PATH: false` | **PASS** | Booted cold without `NODE_PATH`, created native HWND `854790`, registered IPC/services, initialized WAL SQLite DBs, logged clean `app-update.yml` unpacked skip, verified healthy NAS recovery. |
| **Electron 40.10.2 Ephemeral E2E** | Headless Main Process (`electron.exe`) + `lesoft_qa_ephemeral_tx` PostgREST `:3012` + labeled Loopback Auth/RPC Proxy | **PASS** | Passed all remediated workflows (`Track Orders`, `Products CRUD`, `Ledgers`, `Billing & Outbox`, `Notifications`, `Telemetry 404 Latch`, `2331 Approval & item_cost_price=10500`, `Users Cloud Sync`, `2200 Unpriced & RBAC`), then cleaned temporary DB/container (`DROP DATABASE lesoft_qa_ephemeral_tx`). |
| **NAS Service Live Lifecycle (`BUG-009`)** | Standalone `node scripts/nas-connection-service.js` + `lesoft_qa_ephemeral_tx` PostgreSQL | **PASS** | `/health`, `/api/heartbeat`, `nas_client_registry` persistence, restart hydration (`Hydrated 1 active leases`), graceful client exit flushed (`exited\|offline`), and `shutdownService` clean close. |
| **Post-Remediation TrueNAS Read-Only** | Authenticated read-only `GET` (`http://100.88.85.6:3001`) | **PASS** | Confirmed untouched production counts (`categories=9`, `make_products=80`, `make_orders=4`) and verified live non-FK `make_orders` + `users` query (`PROD_NONFK_ORDERS=4`, `RESOLVED_USERS=1`). |

---

## 10. Proposed Unapplied DBA SQL Migrations & Final Release Verdict

> [!WARNING]
> **PROPOSED ONLY — NOT APPLIED TO TRUENAS PRODUCTION (`http://100.88.85.6:3001`)**
> Although the application now safely handles TrueNAS's current schema cleanly via backward-compatible queries/metadata/guards, the optional additive SQL below prepares database-level parity when DBA maintenance is scheduled:
> ```sql
> -- 1. Support itemized installation charges & notes on bills (unblocks non-zero installation charges)
> BEGIN;
> ALTER TABLE public.bills
>   ADD COLUMN IF NOT EXISTS installation_charge numeric(14,2) DEFAULT 0.00,
>   ADD COLUMN IF NOT EXISTS installation_note text DEFAULT '';
> COMMIT;
>
> -- 2. Legacy RQ-14-13 missing junction row repair (safe idempotent backfill)
> BEGIN;
> INSERT INTO public.make_product_category_links (product_id, category_id)
> SELECT p.id, p.category_id
> FROM public.make_products p
> WHERE p.product_code = 'RQ-14-13'
>   AND p.category_id = 10
> ON CONFLICT (product_id, category_id) DO NOTHING;
> COMMIT;
> ```

**Final Verdict:** **`NOT READY`**

All code-level and dependency/packaging remediation items (`BUG-006`, `BUG-007`, `BUG-008`, `BUG-009`, `BUG-010`) have been implemented and verified in source, unit/integration suites, unpacked `win-unpacked\LESOFT.exe` cold boot without `NODE_PATH`, and Electron Main-Process E2E flows against cloned TrueNAS staging PostgreSQL. However, formal release remains gated until:
1. A fresh distribution installer `.exe` is built from this remediated `release/v1.9.2` commit (`LESOFT-Setup-1.9.2-QA1.exe` predates these fixes and was preserved untouched with SHA-256 `C6912D4005ED0B2DAA7F60CE5AB19896F0DF1D863DFB94628AA1E785C9202DBB`).
2. Real NSIS GUI installation, launch from the installed directory, and uninstallation lifecycle are executed and verified inside Windows Sandbox or a disposable Windows VM.
3. Any optional production DBA migrations above (including the authorized `RQ-14-13` junction repair and `bills.installation_charge`/`installation_note` addition if installation charges are used in POS Billing) are explicitly approved and applied during a maintenance window.
