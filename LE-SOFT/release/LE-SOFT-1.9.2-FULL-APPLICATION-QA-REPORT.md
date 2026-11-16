# LE-SOFT 1.9.2 — Full Desktop Application QA, Installer Verification & Release Gate Report

**Application Version:** `1.9.2` (`fileVersion: 1.9.2`, `productVersion: 1.9.2.0`)  
**Integration Workspace:** `F:\Code\Leading-Edge-integration\LE-SOFT`  
**Branch:** `release/v1.9.2`  
**QA2 Build Source Commit:** `7a91ba4b78206f689e809029e004f9508c5f509a` (`7a91ba4`; remediation commit `976defe`; baseline audit `0f57281`; prior audit `0af9af8`; bug-fix baseline `bb73543`; production import baseline `36da91a`)  
**QA2 Release Candidate Verification Timestamp:** `2026-11-16T22:20:00+06:00` *(Isolated NSIS Gate Audit: `2026-11-16T22:40:00+06:00`; VM Package Prepared: `2026-11-16T23:05:00+06:00`)*  
**Release Verdict:** **`CONDITIONAL`** *(QA2 Installer `LESOFT-Setup-1.9.2-QA2.exe` Built From Clean `npm ci` + `7a91ba4` & Verified Across Full Vitest (`82` Passed / `0` Failed / `5` Intentionally Excluded External/Real-DB Files), Unpacked Cold Boot Without `NODE_PATH`, Playwright CDP UI + Ephemeral E2E, and NSIS Extraction Byte-Equality; Conditioned on Isolated NSIS Install/Uninstall Validation in Windows Sandbox/VM and Optional DBA SQL Approvals)*

> [!NOTE]
> **QA2 Release Candidate Build & Remediation Closure Summary (`2026-11-16`)**
> All software blockers (`BUG-006` through `BUG-010`) and full-suite test determinism issues have been fixed and verified on `release/v1.9.2` (`7a91ba4`), and the QA2 release candidate installer (`LESOFT-Setup-1.9.2-QA2.exe`) has been packaged from a clean dependency install:
> - **Phase 2 Test Suite Reliability (`FIXED & VERIFIED`):** Isolated `verify_all_telemetry.test.ts` and `truenas-live-connectivity.test.ts` using temporary `%APPDATA%` fixtures and loopback PostgREST HTTP servers (testing `42501` RLS denial, missing `client_error_reports` `PGRST205` latch/local fallback, and `DatabaseFailoverEngine` recovery cleanly without host secrets). Moved genuine external live checks into [telemetry-cloud.live.test.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/tests/telemetry/telemetry-cloud.live.test.ts) and [truenas-connectivity.live.test.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/tests/truenas/truenas-connectivity.live.test.ts), excluded from default [vitest.config.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/vitest.config.ts) (`**/*.live.test.ts`) and runnable via [vitest.live.config.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/vitest.live.config.ts) (`npm run test:live:telemetry`, `npm run test:live:truenas`). Default `npm run test` now achieves **`82` passed, `5` skipped (`87` files); `1,197` passed, `51` skipped (`1,248` tests); `0` failures**.
> - **Phase 3 Packaged Binary Cold Boot & Actual UI/CDP Regression (`PASS`):** Extracted QA2 `app.asar` (`20,119` entries) ran in Electron `40.10.2` without `NODE_PATH` against cloned `lesoft_qa2_ephemeral_tx` + `qa2-ephemeral-postgrest` + standalone `scripts/nas-connection-service.js` via Playwright CDP (`0` uncaught `pageErrors`), passing `#/setup` license gate, Login + Dashboard, NAS Connection Manager, **`#/make/track` UI (`0` `PGRST200` errors)**, `#/make/products` (`80` products, `2200`/`2331`), Inventory CRUD (`#/masters/products` UI), Ledgers, non-zero installation fail-closed check + standard POS bill outbox sync, `2200` unpriced restriction, **`#/make/track` `Duplicate` -> `#/make/place-order` `Pending Designer` NULL-cost preservation (`BUG-010`)**, `2331` quarantine + override (`item_cost_price=10500`), `#/make/requestion` UI + completion, and native SQLite WAL check. Standalone `release\win-unpacked\LESOFT.exe` cold-booted cleanly without `NODE_PATH` or dev env vars (`MAIN_WINDOW_HANDLE: 5573858`, `lesoft_offline.db` / `lesoft_durable_outbox.db` / `lesoft_durable_uploads.db` initialized).
> - **Phase 4 QA2 Installer Packaging & Extraction Match (`PASS`):** Built [LESOFT-Setup-1.9.2-QA2.exe](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/LESOFT-Setup-1.9.2-QA2.exe) (`182,733,707` bytes, UTC `2026-11-16T16:16:11.437Z`, SHA-256 `DC04037456C27A92854346356CB6518D8562EB1C57D354DFE525877666438134`) from clean `npm ci`. Extracting the NSIS installer confirmed **`ASAR_EXACT_MATCH=true`** (`232,897,728` B, `20,119` entries, SHA-256 `518F9ADE120CA77B0A21360463118B550D9531FE4389C7307F1D3DA849C12738`), **`EXE_EXACT_MATCH=true`**, `0` diffs across `180/180` `resource/`, `3/3` `core/`, and `599/599` unpacked resources, and verified native `better_sqlite3.node` (`Electron 40.10.2`, `modules: 143`, `sqlite: 2`).
> - **Release Conditions Still Open (`CONDITIONAL`):** **Real NSIS GUI install/uninstall remains `NOT TESTED`** (no Windows Sandbox or disposable VM available on this workstation) and **optional production DBA/repair SQL scripts remain unapplied** (do not deploy QA2 until NSIS lifecycle verification completes in an isolated Windows environment).

> [!IMPORTANT]
> **Strict Production Safety & Non-Destructive Installer Verification Confirmed**
> - **Original Workspace Untouched:** [LE-SOFT](file:///f:/Code/Leading%20Edge/LE-SOFT) (`F:\Code\Leading Edge\LE-SOFT`) remained unmodified (`better_sqlite3.node` intact).
> - **Original & QA1 Installers Preserved:**
>   - [LESOFT-Setup-1.9.2.exe](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/LESOFT-Setup-1.9.2.exe) (`116,740,466` bytes, SHA-256 `8A2D8316D43BA4323F53D54174ADD2D2BE64022A2FE47DF43CA4A97725C91511`).
>   - [LESOFT-Setup-1.9.2-QA1.exe](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/LESOFT-Setup-1.9.2-QA1.exe) (`116,740,568` bytes, SHA-256 `C6912D4005ED0B2DAA7F60CE5AB19896F0DF1D863DFB94628AA1E785C9202DBB`).
>   - [LESOFT-Setup-1.9.2-QA2.exe](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/LESOFT-Setup-1.9.2-QA2.exe) (`182,733,707` bytes, SHA-256 `DC04037456C27A92854346356CB6518D8562EB1C57D354DFE525877666438134`) built alongside QA1/Original without overwriting or installing on the host.
>   - Installed reference `scratch\installed-app\LESOFT.exe` (`214,343,680` bytes, SHA-256 `6C1403FB0732DC45D546B67EE55C9BDEFB9753C7E3892FDB62B83FE5B3F8534F`) never overwritten or uninstalled (note: one early manual cold-boot check prior to `--user-data-dir` touched `.field-master-seed.key`/`app.log` mtime in host `%APPDATA%\le-soft` without modifying `license.json`, `supabase-config.json`, or SQLite DBs; all subsequent cold boots and Phase 3 E2E runs used strict `--user-data-dir` isolation verified via `REAL_APPDATA_UNTOUCHED=True`).
> - **Zero TrueNAS & Staging Mutations:** Post-QA2 read-only TrueNAS verification (`http://100.88.85.6:3001`, `GET`-only) confirmed `categories=9`, `make_products=80`, `make_orders=4`, and `resolvedUsers=1`. All mutating tests ran solely against `lesoft_qa2_ephemeral_tx` (subsequently dropped) and `qa2-ephemeral-postgrest` (subsequently removed), leaving `lesoft_qa_staging` untouched.

---

## 1. Executive Summary & Release Gate Checklist

| Release Gate Area | Verification Scope | Status | Summary of Evidence |
| :--- | :--- | :---: | :--- |
| **1. QA2 Installer Packaging & Extraction Match (`7a91ba4`)** | Clean `npm ci` (`923` pkgs) + `node build-electron.cjs` + NSIS QA2 build & full extraction vs `win-unpacked` | **PASS** | [LESOFT-Setup-1.9.2-QA2.exe](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/LESOFT-Setup-1.9.2-QA2.exe) (`182,733,707` B, SHA-256 `DC040374...`) extracted cleanly: `app.asar` (`232,897,728` B, `20,119` entries, SHA-256 `518F9ADE...`), `LESOFT.exe`, `180/180` `resource/`, `3/3` `core/`, and `599/599` unpacked resources had **`0` byte diffs** vs build output. |
| **2. Real NSIS Install / Uninstall Lifecycle** | Run setup & uninstaller GUI in an isolated Windows environment | **`NOT TESTED`** | Re-checked `2026-11-16T22:40+06:00` (§4.2): `WindowsSandbox.exe` (`CurrentState=64` staged/disabled), `Hyper-V`, `VBoxManage`, `vmrun`, `qemu-system-x86_64`, `multipass`, `vagrant`, and Windows containers all absent (`IsAdmin=False`); host `HKCU` `LESOFT 1.9.2` & `%APPDATA%\le-soft` preserved untouched. Must pass in Sandbox/VM before rollout. |
| **3. Packaged Binary Cold Boot (`BUG-006`)** | Standalone `release\win-unpacked\LESOFT.exe` cold boot WITHOUT `NODE_PATH` or dev env vars | **PASS** | `node_modules` is a clean directory (`NM_LINKTYPE=`, `npm list --prod --depth=0` exit `0`); isolated `--user-data-dir` cold boot opened HWND `5573858`, initialized WAL SQLite DBs & services, and ran clean startup checks. |
| **4. `better-sqlite3` ABI, OfflineDB & Outbox & NAS Service (`BUG-009`)** | Verify `MODULES 143` inside unpacked addon, SQLite WAL, and standalone ESM `scripts/nas-connection-service.js` | **PASS** | Electron `40.10.2` (`Node v24.15.0`, `modules: 143`) loaded QA2 unpacked `better_sqlite3.node` (`sqlite: 2`); standalone `nas-connection-service.js` maintained `nas_client_registry` leases (`99` rows, `health: healthy`) live alongside `LESOFT`. |
| **5. Bug Tracking & Fix Presence (`BUG-001`..`BUG-010`)** | Preserved `BUG-001`..`BUG-005` + remediated `BUG-006`..`BUG-010` | **ALL `BUG-001`..`BUG-010` FIXED** | All 10 defects verified fixed in committed source (`7a91ba4`), full test suite, unpacked binary, and extracted QA2 `app.asar` Playwright CDP E2E. |
| **6. Legacy Discrepancy (`RQ-14-13`) & Evidence Recon** | Verify backup sizes/checksums, 9 categories, and read-only `RQ-14-13` trace + repair plan | **PASS (Audit) / Repair Pending Auth** | Backups `397,668` B (`59977DBF...`) & `397,667` B (`77A6FEEA...`); `RQ-14-13` (`id=24`, `category_id=10`, `0` junction rows) unexecuted SQL repair documented in §3.3 & §10. |
| **7. Packaged Electron + Playwright CDP UI Regression (`2026-11-16` QA2)** | Drive extracted QA2 `app.asar` UI + IPC in Electron `40.10.2` (zero `NODE_PATH`) against `lesoft_qa2_ephemeral_tx` | **PASS (`0` `pageErrors`)** | Passed `#/setup` license gate, Login + Dashboard, NAS Connection Manager, **`#/make/track` UI (`0` `PGRST200`, all `4` orders visible)**, `#/make/products`, Inventory CRUD + UI, Ledgers metadata, non-zero installation guard + standard bill outbox sync, `2200` unpriced restriction + **Track Orders `Duplicate` -> `#/make/place-order` `Pending Designer` NULL pricing**, `2331` quarantine + override (`item_cost_price=10500`), `#/make/requestion` UI + completion. |
| **8. Typecheck, ESLint, Full `npm run test` & TrueNAS Read-Only** | Run full isolated test suite & post-QA2 read-only TrueNAS check | **PASS** | `npx tsc --noEmit`: `0` errors; `npm run lint`: `0` warnings; `npm run test`: **`82` passed, `5` skipped (`87` files); `1,197` passed, `51` skipped (`1,248` tests); `0` failures** (external live checks separated into `vitest.live.config.ts`); TrueNAS `GET`: `categories=9`, `make_products=80`, `make_orders=4`, `resolvedUsers=1`. |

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
| **Reproducibility Build (`0af9af8` Worktree)** | `LESOFT-Setup-1.9.2-REPRO-0af9af8.exe` | `116,739,030` | `111.33 MB` | `2026-11-14T16:49:20.200Z` | `175CD1B01ECCA846C2631597535EE254A86989F3F7BB964CF52FA52006F570BC` | **`0` `node_modules/` / `resource/` / normalized `app-main.cjs` diffs vs QA1 (cleaned)** |
| **QA2 Release Candidate Installer (`7a91ba4`)** | [LESOFT-Setup-1.9.2-QA2.exe](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/LESOFT-Setup-1.9.2-QA2.exe) | **`182,733,707`** | `174.27 MB` | `2026-11-16T16:16:11.437Z` | `DC04037456C27A92854346356CB6518D8562EB1C57D354DFE525877666438134` | **Clean `npm ci` build (`7a91ba4`); contains `BUG-006`..`BUG-010` fixes** |
| **QA2 Unpacked `LESOFT.exe`** | `release\win-unpacked\LESOFT.exe` | — | — | `2026-11-16T16:16:11Z` | `69F038E3F328B8F39B6C207F686A08FCBFE9CB3325D13AA3F37237B7DC6D9755` | **`EXE_EXACT_MATCH=true` vs extracted QA2 NSIS** |
| **QA2 Packaged `app.asar`** | `release\win-unpacked\resources\app.asar` | **`232,897,728`** | `222.11 MB` | `2026-11-16T16:16:11Z` | `518F9ADE120CA77B0A21360463118B550D9531FE4389C7307F1D3DA849C12738` | **`ASAR_EXACT_MATCH=true` (`20,119` entries, `0` resource/core diffs)** |

### 4.2 Real NSIS Installation / Uninstallation Validation (`NOT TESTED` — Isolated Environment Blocker)

An explicit **5-phase isolated Windows NSIS validation audit** was executed on `2026-11-16T22:40:00+06:00` (`Windows 11 Pro 10.0.26200`, non-elevated `IsAdmin: False`, current user `SABBIR\sabbi`):

1. **Phase 1 — Isolated Windows Environment Availability (Blocker Confirmed):**
   - **Windows Sandbox:** `C:\Windows\System32\WindowsSandbox.exe` is `False`; CBS `Containers-DisposableClientVM-Package` (`10.0.26100.*`) reports `CurrentState = 64` (staged/disabled), `Get-WindowsOptionalFeature` requires elevation, and enabling Windows features or rebooting OS without authorization is prohibited.
   - **Hyper-V / Third-Party Hypervisors:** `Hyper-V` PowerShell module (`False`), `vmms` service (`absent`), `vmconnect.exe` (`False`), `VBoxManage.exe` (`False`), `vmrun.exe` (`False`), `qemu-system-x86_64.exe` (`False`), `multipass.exe` (`False`), and `vagrant.exe` (`False`) are all unavailable.
   - **Containers & VM Disk Images:** Docker reports `OSType = linux` (no interactive Windows Desktop shell); recursive scan across `C:\`, `D:\`, `E:\`, `F:\` (depth 2) found only WSL2 system VHDs (`C:\Program Files\WSL\tools\artifacts.vhd`, `system.vhd`) and zero `.wsb` or disposable Windows VM disk images.
   - **Host Profile Safety Conflict:** Current user `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\*` holds active `LESOFT 1.9.2` (`"F:\Code\Leading-Edge-integration\LE-SOFT\scratch\installed-app\Uninstall LESOFT.exe" /currentuser`), `%APPDATA%\le-soft` holds active host session/license files, and [build/uninstall.nsh](file:///f:/Code/Leading-Edge-integration/LE-SOFT/build/uninstall.nsh#L8-L19) executes `RMDir /r "$APPDATA\le-soft"` and deletes `HKCU\Software\le-soft` / `HKCU\Software\LESOFT`. Per safety constraints, execution stopped cleanly at Phase 1 without installing on `SABBIR\sabbi`.
2. **Phase 2 — Pre-Install QA2 Installer Integrity Verified (`PASS`):**
   - [LESOFT-Setup-1.9.2-QA2.exe](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/LESOFT-Setup-1.9.2-QA2.exe): `182,733,707` bytes, UTC `2026-11-16T16:16:11.4371806Z`, SHA-256 `DC04037456C27A92854346356CB6518D8562EB1C57D354DFE525877666438134` (**exact match**), `FileVersion: 1.9.2`, `ProductVersion: 1.9.2`, `ProductName: LESOFT`, `FileDescription: Leading Edge ECO-System Software`; source commit `7a91ba4` confirmed on clean `release/v1.9.2`; preserved Original (`8A2D8316...`), QA1 (`C6912D40...`), and installed reference `scratch\installed-app\LESOFT.exe` (`6C1403FB...`) untouched.
3. **Phases 3–5 — Explicit NSIS Install, Launch & Uninstall Gate Status:** *(7-Zip extraction in §4.1 does **not** substitute for any item below.)*

| Phase 6 Required Criterion | Status | Recorded Result & Details |
| :--- | :---: | :--- |
| **Actual NSIS GUI installation result (Phase 3)** | **`NOT TESTED`** | Blocked by absence of Windows Sandbox / disposable VM; not executed on host profile `SABBIR\sabbi`. |
| **Installed executable SHA-256 checksum (Phase 3)** | **`NOT TESTED`** | No live NSIS-installed `LESOFT.exe` produced *(unpacked build binary `69F038E3...` is build-tree/7-Zip output only)*. |
| **Registry & uninstaller registration checks (Phase 3)** | **`NOT TESTED`** | Installer GUI registry registration was not run; existing `HKCU` entry remains `LESOFT 1.9.2` (`scratch\installed-app\Uninstall LESOFT.exe`). |
| **Shortcut checks — Start Menu & Desktop (Phase 3)** | **`NOT TESTED`** | [package.json](file:///f:/Code/Leading-Edge-integration/LE-SOFT/package.json#L144-L157) configures `createDesktopShortcut: "always"`, `createStartMenuShortcut: true`, `shortcutName: "LESOFT"`, unverified in live GUI install. |
| **Launch result via installed shortcut (Phase 4)** | **`NOT TESTED`** | Not launched from an NSIS-created shortcut *(win-unpacked `LESOFT.exe` & extracted `app.asar` CDP runs are separate in §4.3/§7.3)*. |
| **Normal uninstallation result (Phase 5)** | **`NOT TESTED`** | Existing uninstaller not invoked; clean VM uninstall cycle pending. |
| **User-data cleanup result (Phase 5)** | **`NOT TESTED`** | Static inspection of [build/uninstall.nsh](file:///f:/Code/Leading-Edge-integration/LE-SOFT/build/uninstall.nsh#L14-L18) confirms `RMDir /r "$APPDATA\le-soft"` & `HKCU\Software\{le-soft,LESOFT}` cleanup; runtime execution unverified. |
| **Installer / uninstaller screenshots & sanitized logs** | **`NOT TESTED`** | None generated because GUI setup/uninstall was blocked at Phase 1 safety gate. |

#### 4.2.1 Prepared Disposable Windows 10/11 VM Validation Package & Procedure (`NOT TESTED` Until Executed)
A complete, reproducible 12-step VM lifecycle validation runbook and transfer package has been prepared without altering any application source files, uninstaller scripts, or release installers:
- **Reproducible Procedure (Committed):** [QA2_ISOLATED_NSIS_VALIDATION_PROCEDURE.md](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/QA2_ISOLATED_NSIS_VALIDATION_PROCEDURE.md)
- **Self-Contained Transfer Package (Gitignored Staging Bundle):** `release\qa2_nsis_validation_package\` containing:
  - `LESOFT-Setup-1.9.2-QA2.exe` (`182,733,707` B, SHA-256 `DC04037456C27A92854346356CB6518D8562EB1C57D354DFE525877666438134`, byte-identical copy)
  - `SHA256SUMS.txt` (verified checksums for installer, expected `LESOFT.exe`, and expected `resources\app.asar`)
  - `Invoke-QA2NsisVmChecks.ps1` (AST-validated PowerShell evidence collector across `PreFlight`, `PostInstall`, `LaunchShortcut`, and `PostUninstall` with host-execution safety guard and token/endpoint log sanitization)
  - `disposable-staging-supabase-config.template.json` (loopback-only staging template with zero real secrets)
  - `QA2_ISOLATED_NSIS_VALIDATION_PROCEDURE.md` (bundle copy covering Steps 1–12: clean VM snapshot -> copy/SHA-256 verify -> GUI NSIS install -> EXE checksum -> uninstall registry check -> Desktop/Start Menu `.lnk` check -> shortcut launch without `NODE_PATH` -> activation/login gate check -> optional `LE_SOFT_ENVIRONMENT=staging` loopback checks -> Windows UI uninstall -> exact `build/uninstall.nsh` & registry/shortcut cleanup + collateral check -> evidence & log capture)

### 4.3 `better-sqlite3` Native ABI (`MODULES 143`), OfflineDB, DurableOutbox, & Cold Boot Findings
1. **Electron ABI & Native Binding Compatibility:** Extracting `LESOFT-Setup-1.9.2-QA2.exe` via `7za.exe` confirmed `599/599` unpacked resources match `release\win-unpacked\resources\` byte-for-byte, including `resources/app.asar.unpacked/node_modules/better-sqlite3/build/Release/better_sqlite3.node`. Running Electron `40.10.2` (`Node v24.15.0`, `modules: "143"`) under `ELECTRON_RUN_AS_NODE=1` directly against the unpacked QA2 `better_sqlite3.node` succeeded (`{"electron":"40.10.2","modules":"143","node":"v24.15.0","sqlite":2}`).
2. **Standalone QA2 `win-unpacked\LESOFT.exe` Cold Boot Without `NODE_PATH`:** Launching `release\win-unpacked\LESOFT.exe --user-data-dir=<isolated>` with `NODE_PATH`, `LE_SOFT_ENVIRONMENT`, `NODE_ENV`, and `ELECTRON_RUN_AS_NODE` removed succeeded cleanly (`EXITED=False`, native `MAIN_WINDOW_HANDLE=5573858`), initializing `lesoft_offline.db`, `lesoft_durable_outbox.db`, `lesoft_durable_uploads.db`, and `app.log` (`IPC handlers registered`, `Window created call done`, `Offline DB ready`, `Background services registered`).
3. **Extracted QA2 `app.asar` Verification (`20,119` Entries):** Unlike `QA1`'s broken `8,435`-entry `app.asar` (which omitted `291` transitive packages due to the NTFS junction), QA2's `app.asar` contains **`20,119` entries** with **`0` diffs** across all `180/180` `resource/` files and `3/3` `core/` bundles, and boots without `NODE_PATH`.
4. **NAS Connection Service (`scripts/nas-connection-service.js`):** Converted to standard ESM (`BUG-009`); passes `tests/make/nas-connection-service.test.ts` (`7/7`) and ran live against `lesoft_qa2_ephemeral_tx` during Phase 3 Playwright CDP testing (`/health` -> `"healthy"`, `99` `nas_client_registry` rows).

---

## 5. Visual UI Walkthrough & Verified Screenshot Evidence (`01`–`18`)

Every screenshot in [qa_evidence_1.9.2](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2) (and mirrored in the artifact directory) was captured from the packaged `app.asar` bundle (screenshots `01`–`16` from `LESOFT-Setup-1.9.2-QA1.exe` and QA2 remediation screenshots `17`–`18` from the QA2 `7a91ba4` Electron build / `LESOFT-Setup-1.9.2-QA2.exe` `app.asar` against cloned disposable staging) and visually inspected to confirm its contents match its filename and caption:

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
<!-- slide -->
![17 — QA2 Track Orders UI Resolved (#/make/track): All 4 cloned production orders rendered with zero PGRST200 / schema errors after BUG-009 / BUG-010 remediation](C:\Users\sabbi\.gemini\antigravity\brain\8e3c2d51-150f-4dac-b27b-9780ad083cc0\qa_evidence_1.9.2\17_qa2_make_track_orders_resolved.png)
<!-- slide -->
![18 — QA2 Place Order Duplicate with NULL Pricing (#/make/place-order): Duplicated order prefilled from #/make/track preserving Pending Designer instead of ৳ 0.00 for NULL sale/cost pricing](C:\Users\sabbi\.gemini\antigravity\brain\8e3c2d51-150f-4dac-b27b-9780ad083cc0\qa_evidence_1.9.2\18_qa2_place_order_duplicate_null_pricing.png)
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
| `17` | [17_qa2_make_track_orders_resolved.png](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2/17_qa2_make_track_orders_resolved.png) | `#/make/track` | `139,993` | **QA2 Packaged Regression:** `Track Orders & Production` screen loading all 4 cloned production orders (`MAKE-2026-319385`, `MAKE-2026-466781`, `MAKE-2026-985575`, `MAKE-2026-171894`) cleanly with `0` `PGRST200` errors. |
| `18` | [18_qa2_place_order_duplicate_null_pricing.png](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2/18_qa2_place_order_duplicate_null_pricing.png) | `#/make/place-order` | `129,287` | **QA2 Packaged Regression:** `Duplicate` action clicked from `#/make/track` into `#/make/place-order`, preserving `Pending Designer` status (no `৳ 0.00` coercion) for `NULL` pricing items. |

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

### 7.3 QA2 Packaged Electron + Playwright CDP Regression (`2026-11-16`, Commit `7a91ba4`)

After fixing `BUG-006` through `BUG-010` (`976defe`) and making telemetry/TrueNAS unit suites deterministic (`7a91ba4`), the full packaged application extracted from QA2's `app.asar` (`20,119` entries, **zero `NODE_PATH`**) was driven in Electron `40.10.2` (`BrowserWindow` + Playwright CDP) against cloned `lesoft_qa2_ephemeral_tx` PostgREST (`:3013`), standalone `scripts/nas-connection-service.js` (`:3015`), and the loopback Auth/Quota proxy (`:3014`), plus standalone `release\win-unpacked\LESOFT.exe` cold boot and live read-only TrueNAS `GET` checks:

| Module / Workflow | Bug / Gate | QA2 Verification Path | QA2 Observed Result |
| :--- | :---: | :--- | :--- |
| **Unpacked `LESOFT.exe` Cold Boot** | `BUG-006` | `release\win-unpacked\LESOFT.exe --user-data-dir=<isolated>` with `NODE_PATH`/dev env vars removed | **PASS** — Native HWND `5573858`, initialized WAL SQLite DBs & services cleanly. |
| **Phase A License Gate (`#/setup`)** | Release Gate | Extracted QA2 `app.asar` (`Electron 40.10.2` + Playwright CDP, zero `NODE_PATH`, no `license.json`) | **PASS** — `checkLicense()` returned `{ valid: false }`; `"Software Activation"` rendered; `lesoft_offline.db` created. |
| **Login & Main Dashboard (`#/login` -> `#/dashboard`)** | App Regression | Real UI form sign-in (`qa_staff_2`) + navigation to `#/dashboard` | **PASS** — Authenticated cleanly via loopback proxy; Financial Overview / Stock summary rendered with `0` `pageErrors`. |
| **NAS Connection Manager** | `BUG-009` | Live `LESOFT` heartbeat -> standalone ESM `scripts/nas-connection-service.js` -> `lesoft_qa2_ephemeral_tx` | **PASS** — `getNasConnectionStatus()` returned `Connected` (`isNasOnline: true`); `/health` returned `"healthy"`; `99` lease rows in `nas_client_registry`. |
| **MAKE Track Orders Actual UI (`#/make/track`)** | `BUG-007` | Real BrowserWindow UI navigation + screenshot ([17_qa2_make_track_orders_resolved.png](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2/17_qa2_make_track_orders_resolved.png)) | **PASS** — Rendered cleanly with `0` `PGRST200` / error banners; all `4` staging orders (`MAKE-2026-319385`, `MAKE-2026-466781`, `MAKE-2026-985575`, `MAKE-2026-171894`) and created orders displayed with resolved salesmen. |
| **MAKE Product Catalog UI (`#/make/products`)** | `BUG-001`..`003` | Real UI route + `makeGetCatalogProducts` | **PASS** — `80` products, `Global Attributes`, `2200` unpriced (`cost: null, sale: null`), `2331` quarantined (`cost: null, sale: 14670`) verified. |
| **Inventory Product CRUD & UI (`#/masters/products`)** | `BUG-008` (3A) | `createProduct` -> `updateProduct` (`id=117`, `sku=LOC.OFF.01.0009`) -> `#/masters/products` UI | **PASS** — Created, edited to `'QA2 Edited Desk'`, and rendered cleanly in Inventory UI. |
| **Ledger Creation & Notes Metadata** | `BUG-008` (3B) | `createLedger` -> `getLedgers` (`id=21`, `'QA2 Operating Bank'`) | **PASS** — Preserved `storeName: 'Flagship Branch'` & `paymentMethod: 'Bank'` via `ledgers.notes`. |
| **Non-Zero Installation Guard & Standard POS Billing** | `BUG-008` (3C) | `createBill` (`installation_charge: 500` vs `0`) + `DurableOutboxService` + `#/billing` UI | **PASS** — `500` rejected fail-closed (`0` rows written); `0` bill (`20261116-0006-83017542`) queued and synced via SQLite outbox into PostgreSQL `bills`/`bill_items`. |
| **`2200` Unpriced + Track Orders UI `Duplicate` NULL Cost** | `BUG-010` | `createMakeOrder` (`2200`) -> `approveMakeOrder` block -> click **`Duplicate`** in `#/make/track` -> `#/make/place-order` ([18_qa2_place_order_duplicate_null_pricing.png](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/qa_evidence_1.9.2/18_qa2_place_order_duplicate_null_pricing.png)) | **PASS** — Approval blocked (`"Order cannot be approved without a defined sale price."`); clicking `Duplicate` navigated to `#/make/place-order` draft (`MAKE-2026-758014`) preserving **`Pending Designer`** for NULL cost (never `৳0`). |
| **`2331` Quarantine & Approval Override (`item_cost_price`)** | `BUG-008` (3F) | `createMakeOrder` (`2331`) -> un-overridden block -> designer cost -> override approval (`MAKE-2026-850874`) | **PASS** — Blocked without override; approved with explicit override reason and saved `make_order_items.item_cost_price = 10500` in PostgreSQL. |
| **MAKE Requestion & Costing Requests (`#/make/requestion`)** | `BUG-005` | `#/make/requestion` UI -> `makeCreateCostingRequest` -> `makeCompleteCostingRequestItem` -> reload UI | **PASS** — Created `RQ-000021`, completed costing item cleanly, and rendered in `#/make/requestion` UI after reload. |
| **Native SQLite WAL & Error Telemetry (`404` Latch)** | `BUG-006`/`008` (3E) | Post-exit `better-sqlite3` (`ABI 143`) inspection + `TelemetryEngine` against missing `client_error_reports` | **PASS** — `lesoft_offline.db` & `lesoft_durable_outbox.db` (`completed: 2` bill/items) intact; `TelemetryEngine` latched cleanly on `PGRST205` with `0` `pageErrors`. |
| **QA2 Installer Build & NSIS Extraction Match** | Phase 4 | `npm ci` + `node build-electron.cjs` + `electron-builder` + `7za.exe` extraction | **PASS** — `LESOFT-Setup-1.9.2-QA2.exe` (`182,733,707` B, SHA-256 `DC040374...`); `app.asar` (`518F9ADE...`) & `599/599` unpacked files match `win-unpacked` identically. |
| **Real NSIS GUI Install / Uninstall Lifecycle** | Phase 5 | Checked Windows Sandbox / VBox / QEMU / Hyper-V | **`NOT TESTED`** — No isolated Windows VM/Sandbox available; existing install untouched. |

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
| **Console Errors / Uncaught Exceptions** | **`0` / `0`** | `consoleErrors: []`, `uncaughtExceptions: []` (verified again on QA2 Phase 3 Playwright CDP UI run: `uiErrors: []`). |

---

## 9. Final QA2 Verification Suite Results (`2026-11-16`, Commit `7a91ba4`)

| Verification Step | Command / Execution Environment | Latest Result | Details |
| :--- | :--- | :---: | :--- |
| **Clean Dependency Installation** | `npm ci --no-audit --no-fund` + `npm list --prod --depth=0` | **PASS** | Added `923` packages; `NM_LINKTYPE` empty (no NTFS junction); `npm list --prod --depth=0` exit `0`. |
| **Native Module ABI & QA2 Addon** | `ELECTRON_RUN_AS_NODE=1` on `node_modules\electron\dist\electron.exe` with QA2 unpacked `better_sqlite3.node` | **PASS** | `electron: "40.10.2"`, `modules: "143"`, `node: "v24.15.0"`, `sqlite: 2`. |
| **TypeScript Typecheck** | `npx tsc --noEmit` | **PASS** | `0` errors (`exit 0`). |
| **ESLint Check** | `npm run lint` | **PASS** | `0` errors, `0` warnings (`--max-warnings 0`, `exit 0`). |
| **Repaired Telemetry & TrueNAS Suites** | `verify_all_telemetry.test.ts` (`14/14`) & `truenas-live-connectivity.test.ts` (`1/1` fixture) | **PASS** | Loopback `42501` RLS denial, `PGRST205` missing-table latch, `setImmediate` aggregation, and temp `%APPDATA%` failover recovery all pass deterministically (`0` skips). |
| **Full Default Vitest Suite** | `npm run test` (`node scripts/run-tests.cjs`) | **PASS (`0` Failures)** | **`82` passed, `5` skipped (`87` files); `1,197` passed, `51` skipped (`1,248` tests)**. The `5` intentionally opt-in skipped files are `durable-upload-real-sqlite`, `real-sqlite-outbox` (`TEST_REAL_SQLITE`), `inventory-decrement-idempotency.pg-integration`, `tombstone-authorization.pg-integration` (`npm run test:pg`), and `database-reconciliation` (`RUN_LOCAL_DB_RECONCILIATION`); external live cloud/TrueNAS verification jobs (`npm run test:live:telemetry`, `npm run test:live:truenas`) are isolated in [vitest.live.config.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/vitest.live.config.ts). |
| **QA2 Windows Build & Cold Boot** | `node build-electron.cjs` + `electron-builder` QA2 + `win-unpacked\LESOFT.exe --user-data-dir=<isolated>` | **PASS** | Built `LESOFT-Setup-1.9.2-QA2.exe` (`182,733,707` B, SHA-256 `DC040374...`); cold-booted without `NODE_PATH` (`HWND 5573858`); `0` extraction diffs against `win-unpacked`. |
| **QA2 Playwright CDP UI & Ephemeral E2E** | Extracted `20,119`-entry QA2 `app.asar` (Electron `40.10.2`, zero `NODE_PATH`) + `lesoft_qa2_ephemeral_tx` | **PASS** | Passed all Phase 3 UI/IPC flows including `#/make/track` UI & `Duplicate` -> `#/make/place-order` `Pending Designer` (`uiErrors: []`); temp DB & container removed. |
| **Post-QA2 TrueNAS Read-Only Check** | Authenticated read-only `GET` (`http://100.88.85.6:3001`) | **PASS** | Confirmed untouched production data (`categories=9`, `make_products=80`, `make_orders=4`, `resolvedUsers=1`). |

---

## 10. Known Limitations, DBA Recommendations & Final Release Verdict

### 10.1 Known Limitations & Environment Constraints
1. **NSIS Installation/Uninstallation Not Executed (`NOT TESTED` — Stopped at Phase 1 Gate):** Neither Windows Sandbox (`CurrentState=64` staged/disabled, `IsAdmin=False`) nor any disposable Windows VM (Hyper-V, VirtualBox, VMware, QEMU, Multipass, Vagrant, or `.wsb`/VM disk image) was available on this host, so GUI installer screens, installed binary checksum, desktop/Start Menu shortcut creation, installed-shortcut launch, and uninstaller cleanup (`build/uninstall.nsh`) remain unverified in a clean OS image (§4.2). Enabling `Containers-DisposableClientVM` as Administrator (with restart) or supplying a clean Windows 10/11 VM is required to close this gate.
2. **External Live Suites Isolated (`npm run test:live:*`):** Genuine remote Supabase Cloud telemetry (`tests/telemetry/telemetry-cloud.live.test.ts`) and host-config TrueNAS connectivity (`tests/truenas/truenas-connectivity.live.test.ts`) are separated via `vitest.live.config.ts` so default CI/unit runs stay isolated from live credentials and `%APPDATA%\le-soft`.
3. **Current TrueNAS Schema Constraints Handled Safely in App:** Non-zero `bills.installation_charge` / `installation_note` entries remain fail-closed until columns are added on TrueNAS, `TelemetryEngine` buffers locally when `client_error_reports` is absent on the active backend, and legacy product `RQ-14-13` falls back cleanly via primary `category_id=10` despite its missing `make_product_category_links` row.
4. **Host `%APPDATA%\le-soft` Early Cold-Boot Note:** One initial manual cold-boot check before adding `--user-data-dir` updated `.field-master-seed.key` / `app.log` mtime in host `%APPDATA%\le-soft` while leaving `license.json`, `supabase-config.json`, and SQLite databases preserved; all subsequent cold boots and Phase 3 runs enforced `--user-data-dir` isolation (`REAL_APPDATA_UNTOUCHED=True`).

### 10.2 Proposed Unapplied DBA SQL Migrations (Requires Maintenance Authorization)

> [!WARNING]
> **PROPOSED ONLY — NOT APPLIED TO TRUENAS PRODUCTION (`http://100.88.85.6:3001`)**
> Although QA2 handles TrueNAS's current schema cleanly via backward-compatible queries, notes metadata, and fail-closed validation, schedule these idempotent SQL statements during a DBA maintenance window if database-level parity is desired:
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

**Final Verdict:** **`CONDITIONAL`** *(Software & QA2 Installer Verified; Gated on Isolated NSIS Lifecycle Test Before Deployment)*

**Conditions required before distributing `LESOFT-Setup-1.9.2-QA2.exe`:**
1. Execute real NSIS GUI installation, shortcut verification, launch from the installed shortcut, and clean uninstallation of `LESOFT-Setup-1.9.2-QA2.exe` (`SHA-256 DC04037456C27A92854346356CB6518D8562EB1C57D354DFE525877666438134`) inside Windows Sandbox or a clean disposable Windows 10/11 VM following [QA2_ISOLATED_NSIS_VALIDATION_PROCEDURE.md](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/QA2_ISOLATED_NSIS_VALIDATION_PROCEDURE.md).
2. Explicitly authorize and apply the optional DBA migrations above (or explicitly defer them with documented operational policy keeping `installation_charge = 0` in POS Billing and local telemetry export).
