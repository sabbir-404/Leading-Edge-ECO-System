# LE-SOFT 1.9.2 — TrueNAS MAKE Catalog Import Dry-Run Preview & Manifest

**Date:** November 12, 2026
**Target Environment:** TrueNAS SCALE PostgreSQL Database (`100.88.85.6:3001` via PostgREST)
**Source Excel Workbooks:**
- `50-4773.xlsx` (SHA-256: `A0DD57982B4AF06D19F0E9C170B5325012DAD5D211BB70497F65433D6380BD95`)
- `50-4773 & 72.xlsx` (SHA-256: `B08C9D40E3FA6DD8C4D739816BF1D7861CABC1396C6F768AD13F661249EC08F3`)
**Workspace:** `F:\Code\Leading-Edge-integration\LE-SOFT`
**Execution Mode:** Dry-Run Staging & Manifest Audit (Safety Gate 5.3 Cleared — Ready for Live Import)

---

## 1. Source Workbook Discovery & Reconciliation

A comprehensive read-only scan of both original Excel workbooks produced the following verified product counts:

| Source File | Sheet Name | Total Products | Product Code Ranges | Pricing Status | Technical Steel Specification | Feature Classification |
|---|---|:---:|---|---|---|---|
| `50-4773.xlsx` | `Code` | 18 | `1100–1117` | 18 Priced | `Frame legs are made with 2" x 1/2" MS Box and Beams made with 2" x 1" MS Box` | Standard Frame (Codes 1100–1117) |
| `50-4773 & 72.xlsx` | `Code` | 54 | `2200–2217`<br>`2300–2317`<br>`2318–2335` | 35 Priced<br>1 Quarantined (`2331`)<br>18 Unpriced (`2200–2217`) | `Frame legs are made with 2" x 1/2" MS Box and Beams made with 2" x 1" MS Box` | `2200–2217`: Standard Frame (Unpriced Designer Series)<br>`2300–2317`: With Power Drain<br>`2318–2335`: Standard Frame |

**Total Canonical Unique Products to Import:** **72 products**.

---

## 2. Existing Records on TrueNAS Database Baseline

Inspection of the genuine TrueNAS PostgreSQL database revealed:

### 2.1 Existing Products (8 rows — 100% Preserved)
- IDs: `18`, `19`, `24`, `25`, `26`, `27`, `45`, `48`
- Product Codes: `RQ1-1`, `TEST01`, `TEST02`, `RQ-13-12`, `RQ-14-13`, `RQ-14-14`, `LE-005`, `50-1000`
- **Catalog Code Overlap:** **0 collisions**. Exactly 0 of the 72 catalog codes exist on TrueNAS. Zero rows will be overwritten.

### 2.2 Existing Categories (8 rows — Reused & Preserved)
The TrueNAS database contains 8 existing categories:
- ID `9`: `Executive Table` (code: `DESK`)
- ID `10`: `2 Person Workstation`
- ID `13`: `4 Person Workstation`
- ID `14`: `3 Person Workstation`
- ID `15`: `5 Person Workstation`
- ID `16`: `6 Person Workstation`
- ID `18`: `7 Person Workstation`
- ID `19`: `8 Person Workstation`

### 2.3 Existing Sizes Inventory & Discrepancy Root Cause (8 rows — 100% Preserved)
An authoritative read-only audit of `make_product_sizes` confirmed that the table contains **8 rows**, not 5:
1. ID `23`: `1150 × 1150 × 725 mm` (label: `null`) — **Catalog Match**
2. ID `24`: `1150 × 750 × 725 mm` (label: `'Executive Table'`) — **Catalog Match**
3. ID `25`: `1150 × 550 × 725 mm` (label: `'Executive Table'`) — **Catalog Match**
4. ID `26`: `1450 × 750 × 750 mm` (label: `null`) — **Non-Catalog** (Height: 750 mm; preserved untouched)
5. ID `27`: `1450 × 550 × 725 mm` (label: `'Executive Table'`) — **Catalog Match**
6. ID `28`: `1550 × 750 × 725 mm` (label: `'Executive Table'`) — **Catalog Match**
7. ID `29`: `1550 × 550 × 725 mm` (label: `'Executive Table'`) — **Catalog Match**
8. ID `44`: `1450 × 550 × 750 mm` (label: `null`) — **Non-Catalog** (Height: 750 mm; preserved untouched)

**Root Cause of Earlier "5 Rows" Reporting:** In `tests/truenas/truenas-live-connectivity.test.ts` line 67, the diagnostic query executed `.select('id, size_label, length, width, height').limit(5)`. The test logged `count = 5` (reflecting the `.limit(5)` constraint), which was inadvertently reported in preliminary documentation as the total physical table count. Direct SQL introspection confirmed the authoritative row count is **8 rows**.

### 2.4 Dimension Reconciliation (18 Catalog Dimensions vs. TrueNAS)
The 72 catalog products span **18 unique (L × W × H) dimension tuples**, all with standard height `725 mm`:
- **6 Matched Dimensions (Reused):**
  - `1150 × 1150 × 725 mm` -> Reuses existing Size ID `23`
  - `1150 × 750 × 725 mm` -> Reuses existing Size ID `24`
  - `1150 × 550 × 725 mm` -> Reuses existing Size ID `25`
  - `1450 × 550 × 725 mm` -> Reuses existing Size ID `27`
  - `1550 × 750 × 725 mm` -> Reuses existing Size ID `28`
  - `1550 × 550 × 725 mm` -> Reuses existing Size ID `29`
- **12 Missing Dimensions (To Insert for Full Catalog Options A & C):**
  1. `1450 × 750 × 725 mm` (Executive Desk)
  2. `1750 × 750 × 725 mm` (Executive Desk)
  3. `1750 × 550 × 725 mm` (Executive Desk)
  4. `2350 × 1150 × 725 mm` (4 Person Workstation)
  5. `2350 × 750 × 725 mm` (2 Person Workstation)
  6. `2350 × 550 × 725 mm` (2 Person Workstation)
  7. `3550 × 1150 × 725 mm` (6 Person Workstation)
  8. `3550 × 750 × 725 mm` (3 Person Workstation — includes Product 2331)
  9. `3550 × 550 × 725 mm` (3 Person Workstation)
  10. `4750 × 1150 × 725 mm` (8 Person Workstation)
  11. `4750 × 750 × 725 mm` (4 Person Workstation)
  12. `4750 × 550 × 725 mm` (4 Person Workstation)
- **Workstations-Only Subset (Option B — 40 Products):** Uses 10 unique dimensions. 1 dimension already exists (ID `23`), leaving **9 missing dimensions** to insert.
- **2 Existing Non-Catalog Dimensions (IDs 26 & 44):** Preserved untouched.

### 2.5 Baseline TrueNAS Table Inventory Summary (32 Total Rows)
Authoritative read-only queries established the pre-import baseline across all 7 target tables:
1. `make_products`: **8 rows**
2. `make_product_categories`: **8 rows**
3. `make_product_sizes`: **8 rows**
4. `make_product_specifications`: **0 rows**
5. `make_product_category_links`: **4 rows**
6. `make_product_size_links`: **4 rows**
7. `make_product_specification_links`: **0 rows**
- **Total Existing Rows across 7 Tables:** **32 rows**.

### 2.6 Existing Orders & Operational Data (100% Preserved)
- `make_orders`: 4 existing production test orders (Preserved untouched)
- `make_order_items`: 4 items (Preserved untouched)
- `make_costing_requests`: 2 requests (Preserved untouched)

---

## 3. Projected Target Database Row Insertion Counts

The projected insert counts are reconciled below for all three release options. The counts strictly obey relational deduplication (reusing the 6 matched dimensions and linking products via junction tables).

### 3.1 Insertion Projection Matrix by Release Option

| Target Table | TrueNAS Baseline | Option A: Full Catalog<br>*(72 Prods, Exec Desk -> ID 9)* | Option B: Workstation Only<br>*(40 Prods, Exec Desk Held)* | Option C: Full Catalog<br>*(72 Prods, Dynamic Exec Desk)* | Idempotency & Relational Integrity Rules |
|---|:---:|:---:|:---:|:---:|---|
| **`make_products`** | 8 | **+72** *(Final: 80)* | **+40** *(Final: 48)* | **+72** *(Final: 80)* | UNIQUE (`product_code`). `ON CONFLICT DO NOTHING`. Zero code collisions. |
| **`make_product_categories`** | 8 | **+0** *(Final: 8)* | **+0** *(Final: 8)* | **+1** *(Final: 9, Dynamic ID)* | UNIQUE (`name`). Option C dynamically allocates category ID via `RETURNING id` (never hardcoded). |
| **`make_product_sizes`** | 8 | **+12** *(Final: 20)* | **+9** *(Final: 17)* | **+12** *(Final: 20)* | Reuses 6 existing dimensions; inserts 12 missing (9 for Option B). `product_id`/`spec_id` nullable. |
| **`make_product_specifications`** | 0 | **+1** *(Final: 1)* | **+1** *(Final: 1)* | **+1** *(Final: 1)* | Normalized Design: 1 shared row (`Standard Frame`, `product_id = null`). *(+73 / +41 / +73 if Dual Design)* |
| **`make_product_category_links`** | 4 | **+72** *(Final: 76)* | **+40** *(Final: 44)* | **+72** *(Final: 76)* | UNIQUE `(product_id, category_id)`. Idempotent via `ON CONFLICT DO NOTHING`. |
| **`make_product_size_links`** | 4 | **+72** *(Final: 76)* | **+40** *(Final: 44)* | **+72** *(Final: 76)* | UNIQUE `(product_id, size_id)`. Idempotent via `ON CONFLICT DO NOTHING`. |
| **`make_product_specification_links`**| 0 | **+72** *(Final: 72)* | **+40** *(Final: 40)* | **+72** *(Final: 72)* | UNIQUE `(product_id, spec_id)`. Idempotent via `ON CONFLICT DO NOTHING`. |
| **TOTAL INSERTIONS (Normalized)** | **32** | **+301** *(Final: 333)* | **+170** *(Final: 202)* | **+302** *(Final: 334)* | **Exact sum of all 7 individual table insertions equals total.** |
| *(Dual Compatibility Design Total)* | 32 | *+373 (Final: 405)* | *+210 (Final: 242)* | *+374 (Final: 406)* | *(If 72/40 product-owned spec rows are also inserted)* |

### 3.2 Specification Architecture Reconciliation (1 Shared vs. 73 Dual)
- **Application Requirement:** Inspection of `electron/ipc/handlers/make.ts` and `CatalogAttributeResolver.ts` demonstrates that LE-SOFT 1.9.2 queries both `make_product_specifications` (legacy FK `product_id`) and `make_product_specification_links` (normalized junction table), merging them and deduplicating by `spec_name`.
- **Product-Owned Records:** Are **NOT** required by the desktop application. Staging inserted 72 product-owned rows solely for backward-compatibility tests with legacy costing scripts.
- **Normalized Design (Recommended):** Inserts **1 shared specification row** (`Standard Frame`, `product_id = null`) and creates 72 junction links in `make_product_specification_links`. This preserves database normalization and prevents 72 redundant duplicate rows.
- **Dual Compatibility Design (Alternative):** Inserts 1 shared row + 72 product-owned rows (+73 total specs) + 72 junction links. Both designs are 100% idempotent and fully supported by the application.

---

## 4. Special Classification Rules & Integrity Enforcements

### 4.1 Pricing Semantics & NULL Preservation
- **Unpriced Designer Series (Codes 2200–2217):**
  - In source Excel, Cost Price and Sale Price cells are blank.
  - In TrueNAS PostgreSQL schema, `cost_price` and `sale_price` are nullable numeric fields.
  - Importer preserves blank prices as **SQL NULL**, NOT numeric `0` or `0.00`.
  - Products remain `is_active: true` for CAD design, 3D modeling, and custom quoting.
  - Backend validation strictly blocks order placement/approval for items with NULL cost until designer pricing is approved.
- **Product 2331 Pricing Quarantine & Administrative Hold:**
  - Product Code: `2331`
  - Product Name: `Table Frame 50-4773`
  - Category: `3 Person Workstation` (Mapped to TrueNAS Category ID `14`)
  - Dimensions: `3550 × 750 × 725 mm`
  - **Sale Price:** `14,670.00` BDT (persisted from Excel)
  - **Cost Price:** **SQL NULL** (raw source cost `104,850` is quarantined in audit metadata as an unverified original source cost anomaly; its correct manufacturing cost has not been independently established; no inferred or assumed cost is applied).
  - **Pricing Review Status:** `PENDING_APPROVAL` with persistent production hold.
  - Backend rule: Approval strictly forbidden without an authorized administrative override specifying an independently verified positive cost snapshot (> 0).

### 4.2 Category Naming & Architecture Options (Option A vs. Option C)
Source workbook category `Executive Desk` encompasses 32 items (1101–1108, 2201–2208, 2301–2308, 2319–2326). Two distinct architectural options are prepared for business sign-off:

#### Option A: Map to Existing Category ID 9 (`Executive Table`)
- Uses pre-existing TrueNAS category ID `9` as an approved alias.
- Inserts `+0` categories.
- Provenance preserved in product `description` / metadata (`[Source Category: Executive Desk]`).

| Source Workbook Category | TrueNAS Category ID | TrueNAS Category Name | Mapping Resolution / Rationale |
|---|:---:|---|---|
| `Executive Desk` | `Dynamic ID` | `Executive Desk` | Option C: Dedicated category created dynamically via sequence `RETURNING id`. Preserves discrete taxonomy. |
| `2 Person Workstation` | `10` | `2 Person Workstation` | Exact match |
| `4 Person Workstation` | `13` | `4 Person Workstation` | Exact match |
| `3 Person Workstation` | `14` | `3 Person Workstation` | Exact match |
| `6 Person Workstation` | `16` | `6 Person Workstation` | Exact match |
| `8 Person Workstation` | `19` | `8 Person Workstation` | Exact match |

#### Option C: Create Distinct Category `Executive Desk` (Dynamic Sequence Allocation)
- Creates a dedicated category `Executive Desk` to strictly preserve original Excel taxonomy.
- **Dynamic Sequence Allocation & Atomic Transaction:** At execution time, the importer executes `INSERT INTO public.make_product_categories (name, code, description, is_active) VALUES ($1, $2, $3, $4) ON CONFLICT (name) DO NOTHING RETURNING id`. If no ID is returned (category already exists), it executes `SELECT id FROM public.make_product_categories WHERE name = $1 LIMIT 1` inside the exact same PostgreSQL connection and transaction. Existing category attributes are never overwritten. All category creation, dimension creation, specification creation, product insertion, and junction link creation run within the exact same atomic transaction (`BEGIN`/`COMMIT`/`ROLLBACK`). If any required step fails, all relational table rows roll back 100%.
- **Sequence Rollback Distinction:** Note that in PostgreSQL, sequence increments (`nextval`) are explicitly non-transactional and are not rolled back when a transaction aborts, potentially leaving a sequence gap. Dynamic category ID allocation remains fully correct and unaffected even when sequence gaps occur. The production sequence is never manually reset or advanced.
- **Constraints & Triggers:** Unique constraint `make_product_categories_name_key` allows `'Executive Desk'`. Database trigger `trg_sync_make_product_category` (`BEFORE INSERT OR UPDATE OF category_id`) automatically executes `fn_sync_make_product_category()` to set `NEW.category = 'Executive Desk'` on all 32 products.
- **Desktop UI Compatibility:** Verified that `MakeProductCatalog.tsx` and `MakeCostingRequests.tsx` query categories dynamically via IPC `'make-get-global-attributes'` (`SELECT * FROM make_product_categories WHERE is_active = true ORDER BY name`). Category `Executive Desk` will appear instantly in filter pills, catalog dropdowns, and costing forms without any frontend code changes.

### 4.3 Technical Steel Specification vs. Power Drain Feature
- **Exact Cell Text in Excel Specifications Column (All 72 Items):**
  `Frame legs are made with 2" x 1/2" MS Box and Beams made with 2" x 1" MS Box`
- **Reconciliation Rule:**
  The technical steel specification text is **identical across all 72 catalog products** and is never overwritten or replaced with "Power Drain".
- **Power Drain Classification:**
  Power Drain is a functional feature specified in the `Description` column (`With Power Drain`), NOT a different steel material.
  - Products `2300–2317` (18 items): Description explicitly contains `"With Power Drain"`. Assigned Power Drain feature attribute in description/metadata.
  - Products `1100–1117`, `2200–2217`, and `2318–2335` (54 items): Standard frame (no Power Drain).

---

## 5. Row-by-Row Reconciled MAKE Catalog Manifest (All 72 Products)

| Code | Source Workbook & Row | Product Name | Description | Source Category | TrueNAS Category | Cost (BDT) | Sale (BDT) | Dimensions (mm) | Size Match | Power Drain | Status & Rules |
|:---:|---|---|---|---|---|:---:|:---:|:---:|---|:---:|---|
| **1100** | `50-4773.xlsx` (R2) | Table Frame 50-4773 | 2 side Leg | 2 Person Workstation | ID 10 (2 Person Workstation) | 6,250 | 8,780 | 1150 × 1150 × 725 | Match (ID 23) | NO | Standard Priced |
| **1101** | `50-4773.xlsx` (R3) | Table Frame 50-4773 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | 5,700 | 8,000 | 1150 × 750 × 725 | Match (ID 24) | NO | Standard Priced |
| **1102** | `50-4773.xlsx` (R4) | Table Frame 50-4773 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | 5,600 | 7,890 | 1150 × 550 × 725 | Match (ID 25) | NO | Standard Priced |
| **1103** | `50-4773.xlsx` (R5) | Table Frame 50-4773 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | 6,150 | 8,670 | 1450 × 750 × 725 | New Tuple | NO | Standard Priced |
| **1104** | `50-4773.xlsx` (R6) | Table Frame 50-4773 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | 6,000 | 8,450 | 1450 × 550 × 725 | Match (ID 27) | NO | Standard Priced |
| **1105** | `50-4773.xlsx` (R7) | Table Frame 50-4773 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | 6,250 | 8,780 | 1550 × 750 × 725 | Match (ID 28) | NO | Standard Priced |
| **1106** | `50-4773.xlsx` (R8) | Table Frame 50-4773 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | 6,100 | 8,560 | 1550 × 550 × 725 | Match (ID 29) | NO | Standard Priced |
| **1107** | `50-4773.xlsx` (R9) | Table Frame 50-4773 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | 6,550 | 9,230 | 1750 × 750 × 725 | New Tuple | NO | Standard Priced |
| **1108** | `50-4773.xlsx` (R10) | Table Frame 50-4773 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | 6,400 | 9,000 | 1750 × 550 × 725 | New Tuple | NO | Standard Priced |
| **1109** | `50-4773.xlsx` (R11) | Table Frame 50-4773 | 2 side Leg + 1 Middle Leg | 4 Person Workstation | ID 13 (4 Person Workstation) | 10,400 | 14,560 | 2350 × 1150 × 725 | New Tuple | NO | Standard Priced |
| **1110** | `50-4773.xlsx` (R12) | Table Frame 50-4773 | 2 side Leg + 1 Middle Leg | 2 Person Workstation | ID 10 (2 Person Workstation) | 9,600 | 13,450 | 2350 × 750 × 725 | New Tuple | NO | Standard Priced |
| **1111** | `50-4773.xlsx` (R13) | Table Frame 50-4773 | 2 side Leg + 1 Middle Leg | 2 Person Workstation | ID 10 (2 Person Workstation) | 9,350 | 13,120 | 2350 × 550 × 725 | New Tuple | NO | Standard Priced |
| **1112** | `50-4773.xlsx` (R14) | Table Frame 50-4773 | 2 side Leg + 2 Middle Leg | 6 Person Workstation | ID 16 (6 Person Workstation) | 14,500 | 20,340 | 3550 × 1150 × 725 | New Tuple | NO | Standard Priced |
| **1113** | `50-4773.xlsx` (R15) | Table Frame 50-4773 | 2 side Leg + 2 Middle Leg | 3 Person Workstation | ID 14 (3 Person Workstation) | 13,400 | 18,780 | 3550 × 750 × 725 | New Tuple | NO | Standard Priced |
| **1114** | `50-4773.xlsx` (R16) | Table Frame 50-4773 | 2 side Leg + 2 Middle Leg | 3 Person Workstation | ID 14 (3 Person Workstation) | 13,150 | 18,450 | 3550 × 550 × 725 | New Tuple | NO | Standard Priced |
| **1115** | `50-4773.xlsx` (R17) | Table Frame 50-4773 | 2 side Leg + 3 Middle Leg | 8 Person Workstation | ID 19 (8 Person Workstation) | 18,600 | 26,120 | 4750 × 1150 × 725 | New Tuple | NO | Standard Priced |
| **1116** | `50-4773.xlsx` (R18) | Table Frame 50-4773 | 2 side Leg + 3 Middle Leg | 4 Person Workstation | ID 13 (4 Person Workstation) | 17,300 | 24,230 | 4750 × 750 × 725 | New Tuple | NO | Standard Priced |
| **1117** | `50-4773.xlsx` (R19) | Table Frame 50-4773 | 2 side Leg + 3 Middle Leg | 4 Person Workstation | ID 13 (4 Person Workstation) | 16,900 | 23,780 | 4750 × 550 × 725 | New Tuple | NO | Standard Priced |
| **2200** | `50-4773 & 72.xlsx` (R2) | Table Frame 50-4772 | 2 side Leg | 2 Person Workstation | ID 10 (2 Person Workstation) | **NULL** | **NULL** | 1150 × 1150 × 725 | Match (ID 23) | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2201** | `50-4773 & 72.xlsx` (R3) | Table Frame 50-4772 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | **NULL** | **NULL** | 1150 × 750 × 725 | Match (ID 24) | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2202** | `50-4773 & 72.xlsx` (R4) | Table Frame 50-4772 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | **NULL** | **NULL** | 1150 × 550 × 725 | Match (ID 25) | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2203** | `50-4773 & 72.xlsx` (R5) | Table Frame 50-4772 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | **NULL** | **NULL** | 1450 × 750 × 725 | New Tuple | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2204** | `50-4773 & 72.xlsx` (R6) | Table Frame 50-4772 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | **NULL** | **NULL** | 1450 × 550 × 725 | Match (ID 27) | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2205** | `50-4773 & 72.xlsx` (R7) | Table Frame 50-4772 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | **NULL** | **NULL** | 1550 × 750 × 725 | Match (ID 28) | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2206** | `50-4773 & 72.xlsx` (R8) | Table Frame 50-4772 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | **NULL** | **NULL** | 1550 × 550 × 725 | Match (ID 29) | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2207** | `50-4773 & 72.xlsx` (R9) | Table Frame 50-4772 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | **NULL** | **NULL** | 1750 × 750 × 725 | New Tuple | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2208** | `50-4773 & 72.xlsx` (R10) | Table Frame 50-4772 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | **NULL** | **NULL** | 1750 × 550 × 725 | New Tuple | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2209** | `50-4773 & 72.xlsx` (R11) | Table Frame 50-4772 | 2 side Leg + 1 Middle Leg | 4 Person Workstation | ID 13 (4 Person Workstation) | **NULL** | **NULL** | 2350 × 1150 × 725 | New Tuple | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2210** | `50-4773 & 72.xlsx` (R12) | Table Frame 50-4772 | 2 side Leg + 1 Middle Leg | 2 Person Workstation | ID 10 (2 Person Workstation) | **NULL** | **NULL** | 2350 × 750 × 725 | New Tuple | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2211** | `50-4773 & 72.xlsx` (R13) | Table Frame 50-4772 | 2 side Leg + 1 Middle Leg | 2 Person Workstation | ID 10 (2 Person Workstation) | **NULL** | **NULL** | 2350 × 550 × 725 | New Tuple | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2212** | `50-4773 & 72.xlsx` (R14) | Table Frame 50-4772 | 2 side Leg + 2 Middle Leg | 6 Person Workstation | ID 16 (6 Person Workstation) | **NULL** | **NULL** | 3550 × 1150 × 725 | New Tuple | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2213** | `50-4773 & 72.xlsx` (R15) | Table Frame 50-4772 | 2 side Leg + 2 Middle Leg | 3 Person Workstation | ID 14 (3 Person Workstation) | **NULL** | **NULL** | 3550 × 750 × 725 | New Tuple | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2214** | `50-4773 & 72.xlsx` (R16) | Table Frame 50-4772 | 2 side Leg + 2 Middle Leg | 3 Person Workstation | ID 14 (3 Person Workstation) | **NULL** | **NULL** | 3550 × 550 × 725 | New Tuple | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2215** | `50-4773 & 72.xlsx` (R17) | Table Frame 50-4772 | 2 side Leg + 3 Middle Leg | 8 Person Workstation | ID 19 (8 Person Workstation) | **NULL** | **NULL** | 4750 × 1150 × 725 | New Tuple | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2216** | `50-4773 & 72.xlsx` (R18) | Table Frame 50-4772 | 2 side Leg + 3 Middle Leg | 4 Person Workstation | ID 13 (4 Person Workstation) | **NULL** | **NULL** | 4750 × 750 × 725 | New Tuple | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2217** | `50-4773 & 72.xlsx` (R19) | Table Frame 50-4772 | 2 side Leg + 3 Middle Leg | 4 Person Workstation | ID 13 (4 Person Workstation) | **NULL** | **NULL** | 4750 × 550 × 725 | New Tuple | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2300** | `50-4773 & 72.xlsx` (R20) | Table Frame 50-4773 | 2 side Leg with Power Drain | 2 Person Workstation | ID 10 (2 Person Workstation) | 6,250 | 8,780 | 1150 × 1150 × 725 | Match (ID 23) | 🟢 YES | Standard Priced |
| **2301** | `50-4773 & 72.xlsx` (R21) | Table Frame 50-4773 | 2 side Leg with Power Drain | Executive Desk | Dynamic ID (Executive Desk) | 5,700 | 8,000 | 1150 × 750 × 725 | Match (ID 24) | 🟢 YES | Standard Priced |
| **2302** | `50-4773 & 72.xlsx` (R22) | Table Frame 50-4773 | 2 side Leg with Power Drain | Executive Desk | Dynamic ID (Executive Desk) | 5,600 | 7,890 | 1150 × 550 × 725 | Match (ID 25) | 🟢 YES | Standard Priced |
| **2303** | `50-4773 & 72.xlsx` (R23) | Table Frame 50-4773 | 2 side Leg with Power Drain | Executive Desk | Dynamic ID (Executive Desk) | 6,150 | 8,670 | 1450 × 750 × 725 | New Tuple | 🟢 YES | Standard Priced |
| **2304** | `50-4773 & 72.xlsx` (R24) | Table Frame 50-4773 | 2 side Leg with Power Drain | Executive Desk | Dynamic ID (Executive Desk) | 6,000 | 8,450 | 1450 × 550 × 725 | Match (ID 27) | 🟢 YES | Standard Priced |
| **2305** | `50-4773 & 72.xlsx` (R25) | Table Frame 50-4773 | 2 side Leg with Power Drain | Executive Desk | Dynamic ID (Executive Desk) | 6,250 | 8,780 | 1550 × 750 × 725 | Match (ID 28) | 🟢 YES | Standard Priced |
| **2306** | `50-4773 & 72.xlsx` (R26) | Table Frame 50-4773 | 2 side Leg with Power Drain | Executive Desk | Dynamic ID (Executive Desk) | 6,100 | 8,560 | 1550 × 550 × 725 | Match (ID 29) | 🟢 YES | Standard Priced |
| **2307** | `50-4773 & 72.xlsx` (R27) | Table Frame 50-4773 | 2 side Leg with Power Drain | Executive Desk | Dynamic ID (Executive Desk) | 6,550 | 9,230 | 1750 × 750 × 725 | New Tuple | 🟢 YES | Standard Priced |
| **2308** | `50-4773 & 72.xlsx` (R28) | Table Frame 50-4773 | 2 side Leg with Power Drain | Executive Desk | Dynamic ID (Executive Desk) | 6,400 | 9,000 | 1750 × 550 × 725 | New Tuple | 🟢 YES | Standard Priced |
| **2309** | `50-4773 & 72.xlsx` (R29) | Table Frame 50-4773 | 2 side Leg + 1 Middle Leg with Power Drain | 4 Person Workstation | ID 13 (4 Person Workstation) | 10,400 | 14,560 | 2350 × 1150 × 725 | New Tuple | 🟢 YES | Standard Priced |
| **2310** | `50-4773 & 72.xlsx` (R30) | Table Frame 50-4773 | 2 side Leg + 1 Middle Leg with Power Drain | 2 Person Workstation | ID 10 (2 Person Workstation) | 9,600 | 13,450 | 2350 × 750 × 725 | New Tuple | 🟢 YES | Standard Priced |
| **2311** | `50-4773 & 72.xlsx` (R31) | Table Frame 50-4773 | 2 side Leg + 1 Middle Leg with Power Drain | 2 Person Workstation | ID 10 (2 Person Workstation) | 9,350 | 13,120 | 2350 × 550 × 725 | New Tuple | 🟢 YES | Standard Priced |
| **2312** | `50-4773 & 72.xlsx` (R32) | Table Frame 50-4773 | 2 side Leg + 2 Middle Leg with Power Drain | 6 Person Workstation | ID 16 (6 Person Workstation) | 14,500 | 20,340 | 3550 × 1150 × 725 | New Tuple | 🟢 YES | Standard Priced |
| **2313** | `50-4773 & 72.xlsx` (R33) | Table Frame 50-4773 | 2 side Leg + 2 Middle Leg with Power Drain | 3 Person Workstation | ID 14 (3 Person Workstation) | 13,400 | 18,780 | 3550 × 750 × 725 | New Tuple | 🟢 YES | Standard Priced |
| **2314** | `50-4773 & 72.xlsx` (R34) | Table Frame 50-4773 | 2 side Leg + 2 Middle Leg with Power Drain | 3 Person Workstation | ID 14 (3 Person Workstation) | 13,150 | 18,450 | 3550 × 550 × 725 | New Tuple | 🟢 YES | Standard Priced |
| **2315** | `50-4773 & 72.xlsx` (R35) | Table Frame 50-4773 | 2 side Leg + 3 Middle Leg with Power Drain | 8 Person Workstation | ID 19 (8 Person Workstation) | 18,600 | 26,120 | 4750 × 1150 × 725 | New Tuple | 🟢 YES | Standard Priced |
| **2316** | `50-4773 & 72.xlsx` (R36) | Table Frame 50-4773 | 2 side Leg + 3 Middle Leg with Power Drain | 4 Person Workstation | ID 13 (4 Person Workstation) | 17,300 | 24,230 | 4750 × 750 × 725 | New Tuple | 🟢 YES | Standard Priced |
| **2317** | `50-4773 & 72.xlsx` (R37) | Table Frame 50-4773 | 2 side Leg + 3 Middle Leg with Power Drain | 4 Person Workstation | ID 13 (4 Person Workstation) | 16,900 | 23,780 | 4750 × 550 × 725 | New Tuple | 🟢 YES | Standard Priced |
| **2318** | `50-4773 & 72.xlsx` (R38) | Table Frame 50-4773 | 2 side Leg | 2 Person Workstation | ID 10 (2 Person Workstation) | 5,300 | 7,450 | 1150 × 1150 × 725 | Match (ID 23) | NO | Standard Priced |
| **2319** | `50-4773 & 72.xlsx` (R39) | Table Frame 50-4773 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | 4,800 | 6,780 | 1150 × 750 × 725 | Match (ID 24) | NO | Standard Priced |
| **2320** | `50-4773 & 72.xlsx` (R40) | Table Frame 50-4773 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | 4,650 | 6,560 | 1150 × 550 × 725 | Match (ID 25) | NO | Standard Priced |
| **2321** | `50-4773 & 72.xlsx` (R41) | Table Frame 50-4773 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | 4,900 | 6,890 | 1450 × 750 × 725 | New Tuple | NO | Standard Priced |
| **2322** | `50-4773 & 72.xlsx` (R42) | Table Frame 50-4773 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | 4,800 | 6,780 | 1450 × 550 × 725 | Match (ID 27) | NO | Standard Priced |
| **2323** | `50-4773 & 72.xlsx` (R43) | Table Frame 50-4773 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | 5,000 | 7,000 | 1550 × 750 × 725 | Match (ID 28) | NO | Standard Priced |
| **2324** | `50-4773 & 72.xlsx` (R44) | Table Frame 50-4773 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | 4,900 | 6,890 | 1550 × 550 × 725 | Match (ID 29) | NO | Standard Priced |
| **2325** | `50-4773 & 72.xlsx` (R45) | Table Frame 50-4773 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | 5,100 | 7,230 | 1750 × 750 × 725 | New Tuple | NO | Standard Priced |
| **2326** | `50-4773 & 72.xlsx` (R46) | Table Frame 50-4773 | 2 side Leg | Executive Desk | Dynamic ID (Executive Desk) | 5,000 | 7,000 | 1750 × 550 × 725 | New Tuple | NO | Standard Priced |
| **2327** | `50-4773 & 72.xlsx` (R47) | Table Frame 50-4773 | 2 side Leg + 1 Middle Leg | 4 Person Workstation | ID 13 (4 Person Workstation) | 8,400 | 11,780 | 2350 × 1150 × 725 | New Tuple | NO | Standard Priced |
| **2328** | `50-4773 & 72.xlsx` (R48) | Table Frame 50-4773 | 2 side Leg + 1 Middle Leg | 2 Person Workstation | ID 10 (2 Person Workstation) | 7,700 | 10,780 | 2350 × 750 × 725 | New Tuple | NO | Standard Priced |
| **2329** | `50-4773 & 72.xlsx` (R49) | Table Frame 50-4773 | 2 side Leg + 1 Middle Leg | 2 Person Workstation | ID 10 (2 Person Workstation) | 7,400 | 10,450 | 2350 × 550 × 725 | New Tuple | NO | Standard Priced |
| **2330** | `50-4773 & 72.xlsx` (R50) | Table Frame 50-4773 | 2 side Leg + 2 Middle Leg | 6 Person Workstation | ID 16 (6 Person Workstation) | 11,500 | 16,120 | 3550 × 1150 × 725 | New Tuple | NO | Standard Priced |
| **2331** | `50-4773 & 72.xlsx` (R51) | Table Frame 50-4773 | 2 side Leg + 2 Middle Leg | 3 Person Workstation | ID 14 (3 Person Workstation) | **NULL** | 14,670 | 3550 × 750 × 725 | New Tuple | NO | 🔴 **QUARANTINED** (Production Hold / Raw Cost 104,850 in Audit) |
| **2332** | `50-4773 & 72.xlsx` (R52) | Table Frame 50-4773 | 2 side Leg + 2 Middle Leg | 3 Person Workstation | ID 14 (3 Person Workstation) | 10,100 | 14,230 | 3550 × 550 × 725 | New Tuple | NO | Standard Priced |
| **2333** | `50-4773 & 72.xlsx` (R53) | Table Frame 50-4773 | 2 side Leg + 3 Middle Leg | 8 Person Workstation | ID 19 (8 Person Workstation) | 14,650 | 20,560 | 4750 × 1150 × 725 | New Tuple | NO | Standard Priced |
| **2334** | `50-4773 & 72.xlsx` (R54) | Table Frame 50-4773 | 2 side Leg + 3 Middle Leg | 4 Person Workstation | ID 13 (4 Person Workstation) | 13,300 | 18,670 | 4750 × 750 × 725 | New Tuple | NO | Standard Priced |
| **2335** | `50-4773 & 72.xlsx` (R55) | Table Frame 50-4773 | 2 side Leg + 3 Middle Leg | 4 Person Workstation | ID 13 (4 Person Workstation) | 13,000 | 18,230 | 4750 × 550 × 725 | New Tuple | NO | Standard Priced |

---

## 6. Safety Gate 5.3 Compliance & Clearance Report

Safety Gate 5.3 mandates:
> *"Take a full database backup of the target database BEFORE writing any catalog rows to the TrueNAS database. Document the backup filename and SHA-256. Verify the backup with pg_restore -l (or appropriate restore verification for plain SQL dump) before proceeding. If a backup cannot be taken (e.g. lack of credentials or permissions on NAS), STOP and report this as a blocker. Do not proceed to import without a verified pre-import backup."*

### 6.1 Status: Safety Gate 5.3 Cleared & Verified
- **Native Dump Executed:** Created `/home/truenas_admin/backups/lesoft/lesoft_production_backup_20261112_232257.dump` (397,668 bytes) on TrueNAS from container `lesoft-postgres`.
- **Archive Verified:** `pg_restore -l` executed inside `lesoft-postgres` verified 1,017 archive TOC entries without errors (`lesoft_production_backup_20261112_232257.toc`).
- **Cryptographic Checksum:** SHA-256 `59977dbf282c83ce0c45bf8c9dd5f285165da70da69d98b29a4f338135286f9e`.
- **Local Mirror:** Downloaded to `release/lesoft_production_backup_20261112_232257.dump` with verified byte-for-byte SHA-256 match.
- **Evidence Reference:** Full documentation provided in [`TRUENAS_POSTGRES_BACKUP_EVIDENCE.md`](file:///F:/Code/Leading-Edge-integration/LE-SOFT/release/TRUENAS_POSTGRES_BACKUP_EVIDENCE.md).

### 6.2 Executive Desk Architecture Decision Options
- **Affected Products:** 32 products (1101–1108, 2201–2208, 2301–2308, 2319–2326).
- **Option A (Alias to Existing ID 9):** Map `Executive Desk` to TrueNAS category ID `9` (`Executive Table`). Inserts 0 new categories.
- **Option B (Workstation Isolation):** Import only the 40 workstation products (matching existing IDs 10, 13, 14, 16, 19). Hold the 32 executive products pending business taxonomy determination. Total inserts: **170 rows** (Final: 202; dual alternative: 210 inserts, 242 final rows).
- **Option C (Dedicated Category via Dynamic ID Allocation):** Create native category `Executive Desk` (assigned dynamically via `RETURNING id`, capturing sequence allocation without hardcoded IDs). Wrapped in an atomic transaction with complete relational row rollback protection (noting that PostgreSQL sequence increments are non-transactional). Dynamic ID allocation remains fully resilient even if sequence gaps occur. Preserves discrete taxonomy without altering existing records. Fully compatible with database triggers and UI attribute queries.
- **Policy Enforcement:** Live import remains halted awaiting user selection between Option A, Option B, and Option C.

### 6.3 Authoritative Projected Insert Counts Matrix (Reconciled Baseline)
- **Shared Dimensions:** In `make_product_sizes`, foreign keys `product_id` and `spec_id` are verified nullable. The 12 missing dimensions (or 9 for Option B) will be inserted as canonical records with NULL foreign keys without schema constraint violations. The 6 matched dimensions will be reused.
- **Projected Table Inserts Comparison Table:**
  | Target Table | Existing TrueNAS Baseline | Option A (72 Prods, Exec Desk -> ID 9) | Option B (40 Workstations Only) | Option C (72 Prods, Dynamic Exec Desk) | Nullable FKs / Relational Idempotency Rules |
  |---|:---:|:---:|:---:|:---:|---|
  | `make_products` | 8 | **+72** *(Final: 80)* | **+40** *(Final: 48)* | **+72** *(Final: 80)* | `product_code` UNIQUE key; FKs to `category_id`, `size_id`. |
  | `make_product_categories` | 8 | **+0** *(Final: 8)* | **+0** *(Final: 8)* | **+1** *(Final: 9, Dynamic ID)* | UNIQUE (`name`). Option C dynamically allocates via sequence `RETURNING id`. |
  | `make_product_sizes` | 8 | **+12** *(Final: 20)* | **+9** *(Final: 17)* | **+12** *(Final: 20)* | Reuses 6 existing dimensions; inserts missing. `product_id`/`spec_id` nullable. |
  | `make_product_category_links` | 4 | **+72** *(Final: 76)* | **+40** *(Final: 44)* | **+72** *(Final: 76)* | UNIQUE `(product_id, category_id)`. Idempotent via `ON CONFLICT DO NOTHING`. |
  | `make_product_size_links` | 4 | **+72** *(Final: 76)* | **+40** *(Final: 44)* | **+72** *(Final: 76)* | UNIQUE `(product_id, size_id)`. Idempotent via `ON CONFLICT DO NOTHING`. |
  | `make_product_specification_links` | 0 | **+72** *(Final: 72)* | **+40** *(Final: 40)* | **+72** *(Final: 72)* | UNIQUE `(product_id, spec_id)`. Idempotent via `ON CONFLICT DO NOTHING`. |
  | `make_product_specifications` | 0 | **+1** *(Final: 1)* | **+1** *(Final: 1)* | **+1** *(Final: 1)* | Normalized Design: 1 shared row (`Standard Frame`). *(+73/+41/+73 Dual)* |
  | **TOTAL RELATIONAL INSERTS** | **32** | **+301** *(Final: 333)* | **+170** *(Final: 202)* | **+302** *(Final: 334)* | **Sum of all 7 individual table insertions equals total.** |

### 6.4 Pre-Import Halt Maintained & Zero Writes Confirmation
In strict accordance with release safety directives, live catalog insertion remains halted until the user reviews this backup evidence and authorizes committing the import. Exactly **0 of 72 catalog products** have been written to TrueNAS. **Zero production rows were modified during this audit**. The database retains its 8 existing test products in pristine condition.
