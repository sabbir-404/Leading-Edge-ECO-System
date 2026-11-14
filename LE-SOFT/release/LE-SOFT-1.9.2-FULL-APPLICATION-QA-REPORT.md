# LE-SOFT 1.9.2 — Full Desktop Application QA, Installer Verification & Release Gate Report

**Application Version:** `1.9.2` (`fileVersion: 1.9.2`, `productVersion: 1.9.2.0`)  
**Integration Workspace:** `F:\Code\Leading-Edge-integration\LE-SOFT`  
**Branch:** `release/v1.9.2`  
**Prior QA Commit Audited:** `bb73543` (`fix(qa): resolve 1.9.2 catalog size label & pricing validation bugs and add full desktop QA report`)  
**Production Import Baseline Commit:** `36da91a`  
**Audit Timestamp:** `2026-11-14T21:45:36+06:00` (`2026-11-14T15:45:36Z`)  
**Release Verdict:** **READY FOR PRODUCTION RELEASE (`READY`)**

> [!IMPORTANT]
> **Strict Production Safety & Non-Destructive Installer Verification Confirmed**
> - **Original Workspace Untouched:** [LE-SOFT](file:///f:/Code/Leading%20Edge/LE-SOFT) (`F:\Code\Leading Edge\LE-SOFT`) was never modified.
> - **Original Installer & Installed Binary Untouched:**
>   - Pre-QA installer [LESOFT-Setup-1.9.2.exe](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/LESOFT-Setup-1.9.2.exe) (`116,740,466` bytes, SHA-256 `8A2D8316D43BA4323F53D54174ADD2D2BE64022A2FE47DF43CA4A97725C91511`, built `2026-11-12T05:48:12.168Z`) remains untouched.
>   - Pre-QA installed executable `F:\Code\Leading-Edge-integration\LE-SOFT\scratch\installed-app\LESOFT.exe` (`214,343,680` bytes, SHA-256 `6C1403FB0732DC45D546B67EE55C9BDEFB9753C7E3892FDB62B83FE5B3F8534F`) and `%APPDATA%\le-soft` remain untouched.
> - **New QA-Verified Installer Built & Independently Tested:**
>   - Newly packaged installer [LESOFT-Setup-1.9.2-QA1.exe](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/LESOFT-Setup-1.9.2-QA1.exe) (`116,740,568` bytes, SHA-256 `C6912D4005ED0B2DAA7F60CE5AB19896F0DF1D863DFB94628AA1E785C9202DBB`, built `2026-11-14T15:05:18.382Z`) was extracted into an isolated side-by-side directory (`scratch\installed-app-qa1`) and verified against both live TrueNAS production (`100.88.85.6:3001`, strictly read-only `GET`/`HEAD`) and isolated local staging (`127.0.0.1:54333/lesoft_qa_staging`, transactional `BEGIN ... ROLLBACK`).
> - **Zero Production Mutations:** Pre-QA and post-QA read-only audits against TrueNAS (`http://100.88.85.6:3001`) confirmed **zero** mutations: `80` products, `9` categories, `20` sizes, `1` shared specification, `76` category links, `76` size links, `72` specification links (`334` rows across the 7 MAKE catalog tables), and `4` existing `make_orders`.

---

## 1. Executive Summary & Release Gate Checklist

| Release Gate Area | Verification Scope | Status | Summary of Evidence |
| :--- | :--- | :--- | :--- |
| **1. QA Commit & Packaging Audit** | Verify commit `bb73543`, Electron Builder `files` config (`resource/**/*`, `core/**/*`), and compiled `app.asar` contents | **PASS** | All 4 fixes from `bb73543` (`BUG-001`..`BUG-004`) plus `BUG-005` discovered during visual screenshot audit are compiled into `core/app-main.cjs` and `resource/assets/*.js` inside `resources/app.asar`. |
| **2. Backup Archive & Evidence Reconciliation** | Re-verify byte sizes and SHA-256 hashes of both TrueNAS production backups; visually inspect all 16 screenshots; reconcile all 9 categories | **PASS** | Resolved the Nov 12 backup size typo (`397,668` actual bytes vs `390,992` typo in earlier report prose); fixed `03_admin_permission_levels.png`, `16_make_costing_requests_screen.png`, and carousel slide 7; reconciled all 9 categories (`77` categorized + `3` null-category legacy rows = `80` products, `76` category links). |
| **3. New Installer Build (`LESOFT-Setup-1.9.2-QA1.exe`)** | `npm run build` + `npm run electron:build:main` + `electron-builder` packaging without overwriting `LESOFT-Setup-1.9.2.exe` | **PASS** | Built `release/LESOFT-Setup-1.9.2-QA1.exe` (`116,740,568` bytes, SHA-256 `C6912D4005ED0B2DAA7F60CE5AB19896F0DF1D863DFB94628AA1E785C9202DBB`) while preserving `release/LESOFT-Setup-1.9.2.exe`. |
| **4. Isolated Side-by-Side Installation & Launch** | Extract `LESOFT-Setup-1.9.2-QA1.exe` to `scratch/installed-app-qa1` and run smoke launch + full UI walkthrough | **PASS** | `LESOFT.exe` (`4B52C122...`) and `app.asar` (`17184210...`) verified byte-identical to `release/win-unpacked`; standalone launch stayed alive (`PID 32672`, `94.07 MB` working set), `nas-connection-service` healthy (`200 OK`), `0` console errors, `0` uncaught exceptions. |
| **5. Live TrueNAS Catalog & 12-Product Audit** | Read-only verification of all `80` products, `9` categories, `20` sizes, `1` specification, and 12 mandatory sample products | **PASS** | All `12/12` mandatory products (`1100`, `1101`, `1115`, `2200`, `2209`, `2300`, `2301`, `2313`, `2319`, `2330`, `2331`, `2335`) verified in database and UI with millimeter dimensions (`1150 × 1150 × 725 mm`, etc.), `2200`/`2209` unpriced badges, and `2331` quarantine protection. |
| **6. Functional ERP & MAKE Staging Workflows** | Execute mutating workflows across Users/Permissions, Inventory/Products, Billing/POS, Accounting Ledgers/Vouchers, and MAKE Catalog/Orders/Costing Requests in `127.0.0.1:54333/lesoft_qa_staging` | **PASS** | `13/13` transactional workflows (`WF-ERP-01`..`05` and `WF-MAKE-01`..`08`) passed inside a `BEGIN ... ROLLBACK` transaction on `lesoft_qa_staging`. |
| **7. Automated Test Suites, Typecheck & Lint** | Run `npx tsc --noEmit`, `npm run lint`, and all 6 Vitest suites (`58` tests) | **PASS** | `tsc`: `0` errors; `eslint`: `0` warnings / `0` errors; Vitest: `6/6` suites (`58/58` tests) passed in `6.98s`. |

---

## 2. QA Commit (`bb73543`) & Packaged Bundle Verification

### 2.1 Source & Bundle Inclusion in Electron Builder Configuration
Inspection of [package.json](file:///f:/Code/Leading-Edge-integration/LE-SOFT/package.json#L48-L65) confirms that Electron Builder packages:
- `"main": "core/main.cjs"`
- `"files": ["resource/**/*", "core/**/*"]`
- Vite builds frontend sources (`src/**/*`) into `resource/index.html` and `resource/assets/*` via `npm run build` (`tsc && vite build`).
- [build-electron.cjs](file:///f:/Code/Leading-Edge-integration/LE-SOFT/build-electron.cjs#L1-L98) bundles `electron/main.ts` → `core/main.cjs` → `core/app-main.cjs` (with V8 bytecode loader) and `electron/preload.ts` → `core/preload.cjs` via `npm run electron:build:main`.

### 2.2 Verification of All 5 Bug Fixes Inside Packaged `app.asar`
Why a new installer (`LESOFT-Setup-1.9.2-QA1.exe`) was required: the original installer [LESOFT-Setup-1.9.2.exe](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/LESOFT-Setup-1.9.2.exe) was built on `2026-11-12T05:48:12.168Z`, prior to commit `bb73543` (`2026-11-14`). In addition, visual inspection of screenshot `16_make_costing_requests_screen.png` during this release-gate audit uncovered **`BUG-005`** in [MakeCostingRequests.tsx](file:///f:/Code/Leading-Edge-integration/LE-SOFT/src/pages/Make/MakeCostingRequests.tsx#L238-L350), where `request.items.map(...)` was called without an `Array.isArray` / `(request.items || [])` guard if a costing request record was returned without a nested `items` array.

All 5 bug fixes were compiled into `resource/**/*` and `core/**/*`, packaged into [LESOFT-Setup-1.9.2-QA1.exe](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/LESOFT-Setup-1.9.2-QA1.exe), extracted into `scratch/installed-app-qa1/resources/app.asar`, and directly verified inside the packaged `.asar` archive:

| Bug ID | Severity | Affected Component | Root Cause | Fix Implemented & Verified Inside `app.asar` |
| :--- | :--- | :--- | :--- | :--- |
| **BUG-001** | **High** | [make.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/electron/ipc/handlers/make.ts#L3173-L3207), [MakeProductCatalog.tsx](file:///f:/Code/Leading-Edge-integration/LE-SOFT/src/pages/Make/MakeProductCatalog.tsx#L834-L845) | `make-get-catalog-products` and `MakeProductCatalog.tsx` checked `sz.size_label \|\| sz.label \|\| (sz.length && sz.width ? ...)` which displayed the generic workbook title `"Executive Table"` from `size_label` instead of `1150 × 1150 × 725 mm` for `50-4773` products. | Normalized generic/redundant labels (`"Executive Table"`, `"Executive Desk"`, `"Standard Size"`, `"Default"`) so numeric millimeter dimensions (`length × width × height mm`) take precedence. Verified in `app.asar/core/app-main.cjs` and `app.asar/resource/assets/MakeProductCatalog-CSY1k_h4.js`. |
| **BUG-002** | **High** | [MakeProductCatalog.tsx](file:///f:/Code/Leading-Edge-integration/LE-SOFT/src/pages/Make/MakeProductCatalog.tsx#L1930-L1953) | Quarantined Product `2331` (`cost_price = NULL`, `sale_price = 14670.00`) had no distinct warning badge in the catalog list or detail panel to distinguish its quarantined cost from a normal priced item. | Added explicit rose badge **`Cost Pending Review`** / **`Cost Pending Admin Review`** when `cost_price == null && sale_price != null && Number(sale_price) > 0`, while preserving amber **`Unpriced`** / **`Unpriced · Designer Costing Required`** when both prices are `NULL`. Verified in `app.asar/resource/assets/MakeProductCatalog-CSY1k_h4.js`. |
| **BUG-003** | **High** | [PlaceOrder.tsx](file:///f:/Code/Leading-Edge-integration/LE-SOFT/src/pages/Make/PlaceOrder.tsx#L417-L448) | Selecting a catalog product with `cost_price = NULL` or `sale_price = NULL` in `PlaceOrder.tsx` coerced `String(product.cost_price \|\| '')` to `''` and submitted `costPrice: 0` without warning when an admin/designer placed an order. | Added explicit validation in `PlaceOrder.tsx` requiring an admin/designer to enter a valid positive manufacturing cost (`> 0`) and sale price (`> 0`) when ordering a catalog item whose `cost_price` or `sale_price` is `NULL`, while allowing salesperson orders to route to `pending_pricing_review`. Verified in `app.asar/resource/assets/PlaceOrder-zAxU5EXF.js`. |
| **BUG-004** | **Medium** | [ProductCreateModal.tsx](file:///f:/Code/Leading-Edge-integration/LE-SOFT/src/components/Inventory/ProductCreateModal.tsx#L232-L246) | `ProductCreateModal` passed `parseFloat('') \|\| 0` on blank price fields and had no negative-price guard. | Added explicit finite non-negative validation (`!Number.isFinite(parsedPurchasePrice) \|\| parsedPurchasePrice < 0`) before `createProduct` IPC invocation. Verified in `app.asar/resource/assets/ProductCreateModal-pnuAIMkB.js`. |
| **BUG-005** | **Medium** | [MakeCostingRequests.tsx](file:///f:/Code/Leading-Edge-integration/LE-SOFT/src/pages/Make/MakeCostingRequests.tsx#L238-L350) | `MakeCostingRequests.tsx` called `request.items.map(...)` and `request.items.every(...)` on lines 238, 338, and 342 without guarding against `request.items` being `undefined` if the backend query returned `make_costing_requests` headers without a nested `items` array, triggering a React `ErrorBoundary` crash (`Cannot read properties of undefined (reading 'map')`). | Added defensive `(request.items \|\| [])` and `Array.isArray(request.file_urls)` / `Array.isArray(item.file_urls)` guards across lines 238, 338, 341, 342, and 350 of `MakeCostingRequests.tsx`, plus a regression test in [catalog-ui-interface-verification.test.ts](file:///f:/Code/Leading-Edge-integration/LE-SOFT/tests/make/catalog-ui-interface-verification.test.ts#L221-L231). Verified in `app.asar/resource/assets/MakeCostingRequests-nvdUGN-W.js`. |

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
| **`9`** | `Executive Table` | `DESK` | `1` | `1` | `1` | **`1`** | Legacy baseline product (`id=19`, `RQ1-1`). Untouched by Option C import. |
| **`10`** | `2 Person Workstation` | `NULL` | `15` | `15` | `14` | **`15`** | `12` imported Option C frames + `3` pre-existing baseline rows (`TEST01`, `TEST02`, `RQ-14-13`; note `RQ-14-13` has `category_id=10` on `make_products` without a junction row in `make_product_category_links`). |
| **`13`** | `4 Person Workstation` | `NULL` | `12` | `12` | `12` | **`12`** | `12` imported Option C frames (`1108`–`1111`, `2208`–`2211`, `2308`–`2311`, `2328`–`2329`, `2334`–`2335`). |
| **`14`** | `3 Person Workstation` | `NULL` | `8` | `8` | `8` | **`8`** | `8` imported Option C frames (`1112`–`1113`, `2212`–`2213`, `2312`–`2313`, `2331`, `2333`), including quarantined Product **`2331`**. |
| **`15`** | `5 Person Workstation` | `NULL` | `0` | `0` | `0` | **`0`** | Pre-existing baseline category created on TrueNAS (`2026-10-16`). The `50-4772` / `50-4773` source Excel workbooks contain no 5-person frames, so `0` products are assigned. |
| **`16`** | `6 Person Workstation` | `NULL` | `4` | `4` | `4` | **`4`** | `4` imported Option C frames (`1114`, `2214`, `2314`, `2330`). |
| **`18`** | `7 Person Workstation` | `NULL` | `0` | `0` | `0` | **`0`** | Pre-existing baseline category created on TrueNAS (`2026-10-21`). The `50-4772` / `50-4773` source Excel workbooks contain no 7-person frames, so `0` products are assigned. |
| **`19`** | `8 Person Workstation` | `NULL` | `5` | `5` | `5` | **`5`** | `4` imported Option C frames (`1115`, `2215`, `2315`, `2332`) + `1` pre-existing baseline row (`id=48`, `RQ-13-12`). |
| **`29`** | `Executive Desk` | `ED` | `32` | `32` | `32` | **`32`** | Newly created Option C category (`id=29`, `code='ED'`), holding all `32` imported Executive Desk frames (`8` from `11xx`, `8` from `22xx`, `16` from `23xx`). |
| **—** | *(Unassigned Legacy Baseline Rows)* | — | `3` (`NULL`) | `3` (`NULL`) | `0` | **`3`** *(in "All Categories (80)")* | `3` pre-existing Oct 2026 test rows (`id=20`, `21`, `46`) have `category = NULL` and `category_id = NULL`. |
| **TOTAL** | **9 Categories** | — | **`77` categorized + `3` NULL = `80`** | **`77` categorized + `3` NULL = `80`** | **`76` links** (`4` baseline + `72` imported) | **`80` Total Products** | **100% reconciled across `make_products`, `make_product_categories`, and `make_product_category_links`.** |

---

## 4. Packaging & Isolated Installation Verification (`LESOFT-Setup-1.9.2-QA1.exe`)

### 4.1 Binary & Archive Hash Inventory
To prevent any modification to the existing installation (`scratch\installed-app`) or `%APPDATA%\le-soft` (because `build/uninstall.nsh` defines `!macro customUnInstall` with `RMDir /r "$APPDATA\le-soft"`, which NSIS invokes automatically if an existing per-user installation with the same AppId `a60505c5-a22e-5544-bd11-63fb37464fb2` is detected), `LESOFT-Setup-1.9.2-QA1.exe` was built with `--config.win.artifactName=LESOFT-Setup-1.9.2-QA1.exe` and extracted into `F:\Code\Leading-Edge-integration\LE-SOFT\scratch\installed-app-qa1` using `7za.exe`:

| Artifact / Binary | Path | Size (Bytes) | Size (MB) | Last Modified (UTC) | SHA-256 Checksum | Status |
| :--- | :--- | ---: | ---: | :--- | :--- | :--- |
| **Original Installer (Preserved)** | [LESOFT-Setup-1.9.2.exe](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/LESOFT-Setup-1.9.2.exe) | `116,740,466` | `111.33 MB` | `2026-11-12T05:48:12.168Z` | `8A2D8316D43BA4323F53D54174ADD2D2BE64022A2FE47DF43CA4A97725C91511` | **Untouched** |
| **Original Installed EXE (Preserved)** | `scratch\installed-app\LESOFT.exe` | `214,343,680` | `204.41 MB` | `2026-11-12T05:48:04.000Z` | `6C1403FB0732DC45D546B67EE55C9BDEFB9753C7E3892FDB62B83FE5B3F8534F` | **Untouched** |
| **New QA1 Installer** | [LESOFT-Setup-1.9.2-QA1.exe](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/LESOFT-Setup-1.9.2-QA1.exe) | `116,740,568` | `111.33 MB` | `2026-11-14T15:05:18.382Z` | `C6912D4005ED0B2DAA7F60CE5AB19896F0DF1D863DFB94628AA1E785C9202DBB` | **Verified** |
| **New QA1 Installed EXE** | `scratch\installed-app-qa1\LESOFT.exe` | `214,343,680` | `204.41 MB` | `2026-11-14T15:05:18.382Z` | `4B52C122EC2566AE35C3C7A964FFA6D1AC40645E40F491E7EA04E4B569E6CFE3` | **Byte-identical to `win-unpacked\LESOFT.exe`** |
| **New QA1 Installed `app.asar`** | `scratch\installed-app-qa1\resources\app.asar` | `152,437,735` | `145.38 MB` | `2026-11-14T15:05:18.382Z` | `17184210714D28B05E397AC768584C932DD1E649F9C1DAFABCA37F587F0437D1` | **Byte-identical to `win-unpacked\resources\app.asar`** |

### 4.2 Standalone Smoke Launch & Health Telemetry (`LESOFT-Setup-1.9.2-QA1.exe`)
- **Executable Launched:** `F:\Code\Leading-Edge-integration\LE-SOFT\scratch\installed-app-qa1\LESOFT.exe`
- **Process Liveness after 4,500 ms:** `true` (`PID 32672`, Working Set `94.07 MB`)
- **Local NAS Connection Manager Health (`http://127.0.0.1:3099/health`):** `HTTP 200 OK`
  - `service`: `"nas-connection-service"`, `status`: `"healthy"`, `dbPersistence.status`: `"healthy"`, `pendingQueueLength`: `0`, `consecutiveErrors`: `0`.
- **Database Failover Engine (`tests/truenas/truenas-live-connectivity.test.ts`):**
  - `activeTarget`: `"nas"`, `circuitState`: `"healthy"`, `connectionTier`: `"nas_public"`, `activeNasUrl`: `"http://100.88.85.6:3001"`, `isNasReachable`: `true`, `nasAuthorizationError`: `null`.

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

## 7. Functional Workflow Verification vs. UI Navigation Smoke Scope

To maintain strict transparency between **read-only UI navigation smoke tests** (executed against live TrueNAS production) and **mutating functional workflow tests** (executed in isolated local staging `127.0.0.1:54333/lesoft_qa_staging` inside a `BEGIN ... ROLLBACK` transaction), the table below classifies every module and workflow tested:

### 7.1 Mutating Functional Workflows Executed in Isolated Staging (`127.0.0.1:54333/lesoft_qa_staging`)

| Workflow ID | Module | Functional Test Description | Tables Exercised | Result | Verification Evidence (`qa_execution_telemetry.json`) |
| :--- | :--- | :--- | :--- | :---: | :--- |
| **WF-ERP-01** | **User Management & Permissions** | Create & update `user_groups` record with JSONB role permission matrix (`read_make`, `write_make`, `approve_make_order`, `view_product_cost_price`, `edit_product_cost_price: false`, `portal_sync_enabled: false`) | `user_groups` | **PASS** | Created & updated group `QA Staging Sales Group` (`id=19`); verified JSONB permission flags persisted and enforced. |
| **WF-ERP-02** | **User Management & Permissions** | Create user account with `bcrypt` password hash (`10` rounds), assign to `user_groups`, verify `bcrypt.compare`, and insert `permission_levels` approval rule (`qa_make_discount_override` -> `admin`) | `users`, `permission_levels` | **PASS** | Created user `qa_staging_salesperson` (`id=9009`, `bcryptVerified: true`) and permission rule `id=18` (`approver_role: 'admin'`). |
| **WF-ERP-03** | **Inventory Masters & Products** | Create `stock_groups` (`QA Modular Workstations`), `units` (`QA Pieces` / `QPCS`), `stock_items` (`QA MS Box Tube 50x25mm`, opening qty `100`, value `125,000`), and create + edit master `products` record (`QA-ERP-SKU-901`) | `stock_groups`, `units`, `stock_items`, `products` | **PASS** | Created `stock_groups.id=6`, `units.id=6`, `stock_items.id=6`, and updated `products.id=106` (`purchase_price=8500`, `selling_price=12900`, `quantity=30`). |
| **WF-ERP-04** | **Billing / POS Workflow** | Create `billing_customers` record (`QA Corporate Buyer Ltd`), create POS invoice header in `bills` (`INV-QA-20261114-001`), and insert `bill_items` with line-item discount reconciliation (`2 × 12,900 - 800 = 25,000`) | `billing_customers`, `bills`, `bill_items` | **PASS** | Created customer `id=44`, bill `id=4` (`subtotal=25800`, `discount_total=800`, `grand_total=25000`), and `bill_items.id=4` (`price=25000`). |
| **WF-ERP-05** | **Accounting Ledgers & Vouchers** | Create accounting group (`QA Trade Receivables`, `Assets`), create `Dr` and `Cr` `ledgers`, post `Sales` voucher (`VCH-QA-9001`), and verify double-entry balance (`SUM(Dr) = SUM(Cr) = 25,000`) | `groups`, `ledgers`, `vouchers`, `voucher_entries` | **PASS** | Created group `id=15`, voucher `id=4`, and verified `total_dr = 25000` and `total_cr = 25000`. |
| **WF-MAKE-01** | **MAKE Catalog** | Create priced (`QA-STG-9001`, `cost=5000`, `sale=7500`) and unpriced (`QA-STG-9002`, `cost=NULL`, `sale=NULL`) MAKE catalog products; verify `NULL` prices are never coerced to `0` | `make_products` | **PASS** | Inserted `id=136` (`5000.00`/`7500.00`) and `id=137` (`cost_price: null`, `sale_price: null`). |
| **WF-MAKE-02** | **MAKE Catalog** | Edit MAKE product description, discount policy (`max_discount_type='percent'`, `max_discount_value=10`), and category junction link | `make_products`, `make_product_category_links` | **PASS** | Updated `id=136` (`max_discount_value: 10.00`) and linked to `category_id=10`. |
| **WF-MAKE-03** | **MAKE Pricing & Approval Gate** | Verify unpriced catalog product (`2200`, `cost_price=NULL`, `sale_price=NULL`) is blocked from order approval | `make_products` | **PASS** | Approval gate returned `allowed: false` (`"Order cannot be approved without a valid positive manufacturing cost price."`). |
| **WF-MAKE-04** | **MAKE Pricing & Approval Gate** | Submit designer pricing (`cost_price=6800`, `sale_price=9500`) on unpriced product and verify order approval unlocks | `make_products` | **PASS** | Updated `id=137` to `6800.00`/`9500.00`; approval gate returned `allowed: true`. |
| **WF-MAKE-05** | **MAKE Product 2331 Governance** | Verify Product `2331` (`cost_price=NULL`, `sale_price=14670`) blocks approval while unpriced, and unlocks in staging only after synthetic test-only admin cost override (`10000`) | `make_products` | **PASS** | Verified `initialCost: null` (`allowed: false`), applied synthetic staging-only cost `10000`, verified `allowed: true` (`14670 >= 10000`), and rolled back. |
| **WF-MAKE-06** | **MAKE Orders** | Create salesperson order (`ORD-QA-STG-001`) and discounted line item (`5%` discount: `7500 -> 7125`) | `make_orders`, `make_order_items` | **PASS** | Created `make_orders.id=53` (`status='Pending'`, `approval_status='pending'`, `final_price=7125.00`) and linked `make_order_items`. |
| **WF-MAKE-07** | **MAKE Production Lifecycle** | Approve order and progress through factory production stages (`Pending` -> `Cutting` -> `Welding` -> `Completed`) | `make_orders` | **PASS** | Verified state progression to `status='Completed'`, `approval_status='approved'`. |
| **WF-MAKE-08** | **MAKE Costing Requests (Requestion)** | Create custom costing request (`RQ-QA-2026-001`, `status='submitted'`) + line item (`Custom Conference Table Frame`, `qty=2`, `status='submitted'`), and complete designer pricing (`cost=11200`, `sale=15800`, `status='priced'`, `category_id=29`) | `make_costing_requests`, `make_costing_request_items` | **PASS** | Created request `id=16` and item `id=14`, completed designer costing (`RQ-QA-ITEM-1`, `11200.00`/`15800.00`, `status='priced'`). |

### 7.2 Module Coverage Classification (UI Smoke vs. Functional Staging vs. `NOT TESTED`)

| Application Module | Read-Only UI Smoke Test (TrueNAS) | Mutating Functional Test (Staging) | Classification | Notes |
| :--- | :---: | :---: | :---: | :--- |
| **Dashboard Overview (`#/dashboard`)** | **PASS** (`01_dashboard_overview.png`) | Covered via ERP stats queries | **TESTED** | Verified KPI cards, Quick Summary, Product Quick Search, and Staff Chat list. |
| **Users & User Groups (`#/users`, `#/users/groups`)** | **PASS** (`02_admin_users_list.png`) | **PASS** (`WF-ERP-01`, `WF-ERP-02`) | **TESTED (Full Functional)** | User creation, `bcrypt` verification, and JSONB group permissions verified. |
| **Permission Levels (`#/users/permissions`)** | **PASS** (`03_admin_permission_levels.png`) | **PASS** (`WF-ERP-02`) | **TESTED (Full Functional)** | Approval workflow rules rendered in UI and inserted/verified in staging. |
| **Inventory Masters & Products (`#/masters/products`)** | **PASS** (`04_inventory_products_master.png`) | **PASS** (`WF-ERP-03`) | **TESTED (Full Functional)** | `stock_groups`, `units`, `stock_items`, and `products` CRUD + `BUG-004` negative price guard verified. |
| **Billing / POS (`#/billing`)** | **PASS** (`05_accounting_billing.png`) | **PASS** (`WF-ERP-04`) | **TESTED (Full Functional)** | Customer creation, invoice header, and discounted line items verified. |
| **Accounting Ledgers & Vouchers (`#/vouchers`)** | UI route verified in stress loop | **PASS** (`WF-ERP-05`) | **TESTED (Full Functional)** | Double-entry `Dr`/`Cr` voucher balance verified in staging. |
| **MAKE Dashboard (`#/make/dashboard`)** | **PASS** (`06_make_dashboard.png`) | Covered via `make_orders` / `make_costing_requests` | **TESTED** | Displays live counts (`4` orders, `2` costing requests). |
| **MAKE Product Catalog & Global Attributes (`#/make/products`)** | **PASS** (`07`–`13` screenshots) | **PASS** (`WF-MAKE-01`..`05`) | **TESTED (Full Functional)** | All `80` products, `9` categories, `20` sizes, `1` spec, `BUG-001`, and `BUG-002` verified. |
| **MAKE Place Order (`#/make/place-order`)** | **PASS** (`14_make_place_order_screen.png`) | **PASS** (`WF-MAKE-03`..`06`) | **TESTED (Full Functional)** | Order creation, discount persistence, `2331` quarantine hold, and `BUG-003` verified. |
| **MAKE Track Orders (`#/make/track`)** | **PASS** (`15_make_track_orders_screen.png`) | **PASS** (`WF-MAKE-07`) | **TESTED (Full Functional)** | Renders `4` live TrueNAS orders; stage progression verified in staging. |
| **MAKE Requestion / Costing Requests (`#/make/requestion`)** | **PASS** (`16_make_costing_requests_screen.png`) | **PASS** (`WF-MAKE-08`) | **TESTED (Full Functional)** | Renders live TrueNAS requests (`RQ-6`, `RQ-5`), `BUG-005` fixed, and custom costing lifecycle verified in staging. |
| **HRM (`#/hrm/*`), Website CMS (`#/website/*`), Email (`#/email`), Shipping (`#/shipping`)** | Sidebar navigation only | — | **`NOT TESTED` (Out of 1.9.2 Scope)** | Not modified in release `1.9.2` and not functionally exercised during this audit. |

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

## 9. Final Verification Suite Results

| Verification Step | Command Executed | Result | Details |
| :--- | :--- | :---: | :--- |
| **TypeScript Typecheck** | `npx tsc --noEmit` | **PASS** | `0` errors across all frontend and Electron TypeScript files. |
| **ESLint Check** | `npm run lint` | **PASS** | `0` errors, `0` warnings (`--max-warnings 0`). |
| **Vitest Suite 1** | `tests/make/catalog-ui-interface-verification.test.ts` | **PASS** | `11/11` tests passed (includes `BUG-001`..`BUG-005` regression assertions). |
| **Vitest Suite 2** | `tests/make/product-2331-backend-protection.test.ts` | **PASS** | `10/10` tests passed (Product `2331` quarantine & synthetic staging override). |
| **Vitest Suite 3** | `tests/truenas/truenas-live-connectivity.test.ts` | **PASS** | `1/1` test passed (Live TrueNAS failover engine health & read-only queries). |
| **Vitest Suite 4** | `tests/make/product-catalog-features.test.ts` | **PASS** | `21/21` tests passed (Global attributes, `size_label` validation, role permissions). |
| **Vitest Suite 5** | `tests/make/catalog-importer.test.ts` | **PASS** | `10/10` tests passed (Option C manifest & parser verification). |
| **Vitest Suite 6** | `tests/make/import-readiness-and-validation.test.ts` | **PASS** | `5/5` tests passed (`302` inserts -> `334` rows, rollback, idempotency). |
| **Frontend & Electron Build** | `npm run build && npm run electron:build:main` | **PASS** | Compiled `resource/**/*` and `core/**/*` cleanly. |
| **Installer Packaging** | `npm run dist -- "--config.npmRebuild=false" "--config.win.artifactName=LESOFT-Setup-1.9.2-QA1.exe"` | **PASS** | Produced `release/LESOFT-Setup-1.9.2-QA1.exe` (`116,740,568` bytes). |
| **Post-QA TrueNAS Integrity** | Read-only `GET`/`HEAD` count audit against `http://100.88.85.6:3001` | **PASS** | `80` products, `9` categories, `20` sizes, `1` spec, `76` category links, `76` size links, `72` spec links (`334` rows), `4` orders (`zeroMutationsVerified: true`). |

---

## 10. Final Release Verdict

**Verdict:** **`READY`**

All code fixes (`BUG-001` through `BUG-005`) are compiled into the packaged application bundle (`app.asar`), verified inside the newly built installer [LESOFT-Setup-1.9.2-QA1.exe](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/LESOFT-Setup-1.9.2-QA1.exe), and tested in an isolated side-by-side installation against live TrueNAS production (read-only) and local staging (transactional `BEGIN ... ROLLBACK`). All evidence discrepancies in the QA report have been resolved.
