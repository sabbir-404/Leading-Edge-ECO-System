# LE-SOFT 1.9.2 — TrueNAS MAKE Catalog Import Execution & Audit Log

**Date:** November 13, 2026  
**Target Environment:** TrueNAS PostgreSQL (`100.88.85.6:5432` via SSH Loopback Bridge / `100.88.85.6:3001` via PostgREST)  
**Source Excel Workbooks:**
- `50-4773.xlsx` (SHA-256: `A0DD57982B4AF06D19F0E9C170B5325012DAD5D211BB70497F65433D6380BD95`)
- `50-4773 & 72.xlsx` (SHA-256: `B08C9D40E3FA6DD8C4D739816BF1D7861CABC1396C6F768AD13F661249EC08F3`)  
**Workspace:** `F:\Code\Leading-Edge-integration\LE-SOFT`  
**Structured JSON Artifact:** `release/TRUENAS_MAKE_CATALOG_IMPORT_LOG.json` (`BATCH-MAKE-1794578771424`)  
**Execution Status:** 🟢 **COMPLETED & VERIFIED — OPTION C ATOMIC IMPORT (302 INSERTS COMMITTED -> 334 FINAL ROWS)**

---

## 1. Safety Gate 5.3 Compliance & Pre-Import Backups Verification

Safety Gate 5.3 strictly mandates:
> *"Take a full database backup of the target database BEFORE writing any catalog rows to the TrueNAS database. Document the backup filename and SHA-256. Verify the backup with pg_restore -l (or appropriate restore verification for plain SQL dump) before proceeding. If a backup cannot be taken (e.g. lack of credentials or permissions on NAS), STOP and report this as a blocker. Do not proceed to import without a verified pre-import backup."*

### 1.1 Retained Initial & Fresh Pre-Import Production Backups Executed
1. **Retained Initial Pre-Audit Backup (Nov 12, 2026):**
   - **Host Backup File:** `/home/truenas_admin/backups/lesoft/lesoft_production_backup_20261112_232257.dump` (`397,668` bytes, `chmod 600`)
   - **SHA-256 (TrueNAS & Local Mirror):** `59977dbf282c83ce0c45bf8c9dd5f285165da70da69d98b29a4f338135286f9e` (verified unchanged before and after import)
2. **Fresh Immediate Pre-Import Backup (Nov 13, 2026 — Phase 2):**
   - **Host Backup File:** `/home/truenas_admin/backups/lesoft/lesoft_production_backup_20261113_055042.dump` (`397,667` bytes, `chmod 600`)
   - **Staging & Execution:** Written to `.tmp` with `umask 077` and directory `chmod 700` via `docker exec -i lesoft-postgres pg_dump -U admin -d lesoft -F c -b -v`, verified exit code `0` and nonzero size, then atomically renamed to `.dump`.
   - **SHA-256 (TrueNAS & Local Mirror):** `77a6feeabb3f67f4bf43945f22f6caccff7921174a025bc01a8dddc63167bf10` (100% byte-for-byte match)
   - **TOC Verification (`pg_restore --list`):** `/home/truenas_admin/backups/lesoft/lesoft_production_backup_20261113_055042.dump.toc` (`66,296` bytes, `1,017` lines / `1,013` numbered TOC entries, SHA-256: `ad099c1464efc8d473ca7e15d05039b271370ffaa62397397a1cc3318a22fa69`).
   - **Git Ignore Verification:** Both `.dump` and `.toc` files are excluded from Git tracking via `.gitignore:25:release/*`.

### 1.2 Phase 4 Atomic Execution Summary (Option C — Full 72-Product Import)
Following Phase 3 preflight verification (confirming all 32 baseline rows and 0 code collisions), Option C was executed programmatically via `MakeCatalogImporter` over an authenticated SSH loopback bridge using a single native `pg.Client` connection (`BEGIN` ... `COMMIT`):
- **Batch ID:** `BATCH-MAKE-1794578771424` (`2026-11-13T14:06:11.424Z` -> `2026-11-13T14:06:58.290Z`, duration `46.87s`)
- **Products Inserted:** **+72** (`make_products`: `8` baseline -> `80` final)
- **Categories Inserted:** **+1** (`make_product_categories`: `8` baseline -> `9` final; `Executive Desk` dynamically allocated as **ID `29`** via `INSERT ... ON CONFLICT (name) DO NOTHING RETURNING id`)
- **Sizes Inserted:** **+12** (`make_product_sizes`: `8` baseline -> `20` final; 6 existing dimensions `IDs 23, 24, 25, 27, 28, 29` reused, 12 new dimensions allocated as **IDs `65–76`**)
- **Specifications Inserted:** **+1** (`make_product_specifications`: `0` baseline -> `1` final; shared specification allocated as **ID `32`**, `SPEC-MS-BOX-TUBE`)
- **Junction Links Inserted:** **+216** (`+72` `make_product_category_links` -> `76` final; `+72` `make_product_size_links` -> `76` final; `+72` `make_product_specification_links` -> `72` final)
- **Total Database Inserts Committed:** **302** (`32` baseline rows + `302` inserts = **334 final rows**)

---

## 2. Row-by-Row Reconciled MAKE Catalog Manifest (All 72 Products)

| Code | Product Title | Source Category | TrueNAS Cat ID & Name | Dimensions (mm) | Cost (BDT) | Sale (BDT) | Power Drain | Status & Rules |
|:---:|---|---|---|:---:|:---:|:---:|:---:|---|
| **1100** | Table Frame 50-4773 | 2 Person Workstation | ID 10 (2 Person Workstation) | 1150 × 1150 × 725 | 6,250 | 8,780 | NO | Standard Priced |
| **1101** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1150 × 750 × 725 | 5,700 | 8,000 | NO | Standard Priced |
| **1102** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1150 × 550 × 725 | 5,600 | 7,890 | NO | Standard Priced |
| **1103** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1450 × 750 × 725 | 6,150 | 8,670 | NO | Standard Priced |
| **1104** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1450 × 550 × 725 | 6,000 | 8,450 | NO | Standard Priced |
| **1105** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1550 × 750 × 725 | 6,250 | 8,780 | NO | Standard Priced |
| **1106** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1550 × 550 × 725 | 6,100 | 8,560 | NO | Standard Priced |
| **1107** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1750 × 750 × 725 | 6,550 | 9,230 | NO | Standard Priced |
| **1108** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1750 × 550 × 725 | 6,400 | 9,000 | NO | Standard Priced |
| **1109** | Table Frame 50-4773 | 4 Person Workstation | ID 13 (4 Person Workstation) | 2350 × 1150 × 725 | 10,400 | 14,560 | NO | Standard Priced |
| **1110** | Table Frame 50-4773 | 2 Person Workstation | ID 10 (2 Person Workstation) | 2350 × 750 × 725 | 9,600 | 13,450 | NO | Standard Priced |
| **1111** | Table Frame 50-4773 | 2 Person Workstation | ID 10 (2 Person Workstation) | 2350 × 550 × 725 | 9,350 | 13,120 | NO | Standard Priced |
| **1112** | Table Frame 50-4773 | 6 Person Workstation | ID 16 (6 Person Workstation) | 3550 × 1150 × 725 | 14,500 | 20,340 | NO | Standard Priced |
| **1113** | Table Frame 50-4773 | 3 Person Workstation | ID 14 (3 Person Workstation) | 3550 × 750 × 725 | 13,400 | 18,780 | NO | Standard Priced |
| **1114** | Table Frame 50-4773 | 3 Person Workstation | ID 14 (3 Person Workstation) | 3550 × 550 × 725 | 13,150 | 18,450 | NO | Standard Priced |
| **1115** | Table Frame 50-4773 | 8 Person Workstation | ID 19 (8 Person Workstation) | 4750 × 1150 × 725 | 18,600 | 26,120 | NO | Standard Priced |
| **1116** | Table Frame 50-4773 | 4 Person Workstation | ID 13 (4 Person Workstation) | 4750 × 750 × 725 | 17,300 | 24,230 | NO | Standard Priced |
| **1117** | Table Frame 50-4773 | 4 Person Workstation | ID 13 (4 Person Workstation) | 4750 × 550 × 725 | 16,900 | 23,780 | NO | Standard Priced |
| **2200** | Table Frame 50-4772 | 2 Person Workstation | ID 10 (2 Person Workstation) | 1150 × 1150 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2201** | Table Frame 50-4772 | Executive Desk | ID 29 (Executive Desk) | 1150 × 750 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2202** | Table Frame 50-4772 | Executive Desk | ID 29 (Executive Desk) | 1150 × 550 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2203** | Table Frame 50-4772 | Executive Desk | ID 29 (Executive Desk) | 1450 × 750 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2204** | Table Frame 50-4772 | Executive Desk | ID 29 (Executive Desk) | 1450 × 550 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2205** | Table Frame 50-4772 | Executive Desk | ID 29 (Executive Desk) | 1550 × 750 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2206** | Table Frame 50-4772 | Executive Desk | ID 29 (Executive Desk) | 1550 × 550 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2207** | Table Frame 50-4772 | Executive Desk | ID 29 (Executive Desk) | 1750 × 750 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2208** | Table Frame 50-4772 | Executive Desk | ID 29 (Executive Desk) | 1750 × 550 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2209** | Table Frame 50-4772 | 4 Person Workstation | ID 13 (4 Person Workstation) | 2350 × 1150 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2210** | Table Frame 50-4772 | 2 Person Workstation | ID 10 (2 Person Workstation) | 2350 × 750 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2211** | Table Frame 50-4772 | 2 Person Workstation | ID 10 (2 Person Workstation) | 2350 × 550 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2212** | Table Frame 50-4772 | 6 Person Workstation | ID 16 (6 Person Workstation) | 3550 × 1150 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2213** | Table Frame 50-4772 | 3 Person Workstation | ID 14 (3 Person Workstation) | 3550 × 750 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2214** | Table Frame 50-4772 | 3 Person Workstation | ID 14 (3 Person Workstation) | 3550 × 550 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2215** | Table Frame 50-4772 | 8 Person Workstation | ID 19 (8 Person Workstation) | 4750 × 1150 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2216** | Table Frame 50-4772 | 4 Person Workstation | ID 13 (4 Person Workstation) | 4750 × 750 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2217** | Table Frame 50-4772 | 4 Person Workstation | ID 13 (4 Person Workstation) | 4750 × 550 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2300** | Table Frame 50-4773 | 2 Person Workstation | ID 10 (2 Person Workstation) | 1150 × 1150 × 725 | 6,250 | 8,780 | 🟢 **YES** | Standard Priced |
| **2301** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1150 × 750 × 725 | 5,700 | 8,000 | 🟢 **YES** | Standard Priced |
| **2302** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1150 × 550 × 725 | 5,600 | 7,890 | 🟢 **YES** | Standard Priced |
| **2303** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1450 × 750 × 725 | 6,150 | 8,670 | 🟢 **YES** | Standard Priced |
| **2304** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1450 × 550 × 725 | 6,000 | 8,450 | 🟢 **YES** | Standard Priced |
| **2305** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1550 × 750 × 725 | 6,250 | 8,780 | 🟢 **YES** | Standard Priced |
| **2306** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1550 × 550 × 725 | 6,100 | 8,560 | 🟢 **YES** | Standard Priced |
| **2307** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1750 × 750 × 725 | 6,550 | 9,230 | 🟢 **YES** | Standard Priced |
| **2308** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1750 × 550 × 725 | 6,400 | 9,000 | 🟢 **YES** | Standard Priced |
| **2309** | Table Frame 50-4773 | 4 Person Workstation | ID 13 (4 Person Workstation) | 2350 × 1150 × 725 | 10,400 | 14,560 | 🟢 **YES** | Standard Priced |
| **2310** | Table Frame 50-4773 | 2 Person Workstation | ID 10 (2 Person Workstation) | 2350 × 750 × 725 | 9,600 | 13,450 | 🟢 **YES** | Standard Priced |
| **2311** | Table Frame 50-4773 | 2 Person Workstation | ID 10 (2 Person Workstation) | 2350 × 550 × 725 | 9,350 | 13,120 | 🟢 **YES** | Standard Priced |
| **2312** | Table Frame 50-4773 | 6 Person Workstation | ID 16 (6 Person Workstation) | 3550 × 1150 × 725 | 14,500 | 20,340 | 🟢 **YES** | Standard Priced |
| **2313** | Table Frame 50-4773 | 3 Person Workstation | ID 14 (3 Person Workstation) | 3550 × 750 × 725 | 13,400 | 18,780 | 🟢 **YES** | Standard Priced |
| **2314** | Table Frame 50-4773 | 3 Person Workstation | ID 14 (3 Person Workstation) | 3550 × 550 × 725 | 13,150 | 18,450 | 🟢 **YES** | Standard Priced |
| **2315** | Table Frame 50-4773 | 8 Person Workstation | ID 19 (8 Person Workstation) | 4750 × 1150 × 725 | 18,600 | 26,120 | 🟢 **YES** | Standard Priced |
| **2316** | Table Frame 50-4773 | 4 Person Workstation | ID 13 (4 Person Workstation) | 4750 × 750 × 725 | 17,300 | 24,230 | 🟢 **YES** | Standard Priced |
| **2317** | Table Frame 50-4773 | 4 Person Workstation | ID 13 (4 Person Workstation) | 4750 × 550 × 725 | 16,900 | 23,780 | 🟢 **YES** | Standard Priced |
| **2318** | Table Frame 50-4773 | 2 Person Workstation | ID 10 (2 Person Workstation) | 1150 × 1150 × 725 | 5,300 | 7,450 | NO | Standard Priced |
| **2319** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1150 × 750 × 725 | 4,800 | 6,780 | NO | Standard Priced |
| **2320** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1150 × 550 × 725 | 4,650 | 6,560 | NO | Standard Priced |
| **2321** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1450 × 750 × 725 | 4,900 | 6,890 | NO | Standard Priced |
| **2322** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1450 × 550 × 725 | 4,800 | 6,780 | NO | Standard Priced |
| **2323** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1550 × 750 × 725 | 5,000 | 7,000 | NO | Standard Priced |
| **2324** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1550 × 550 × 725 | 4,900 | 6,890 | NO | Standard Priced |
| **2325** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1750 × 750 × 725 | 5,100 | 7,230 | NO | Standard Priced |
| **2326** | Table Frame 50-4773 | Executive Desk | ID 29 (Executive Desk) | 1750 × 550 × 725 | 5,000 | 7,000 | NO | Standard Priced |
| **2327** | Table Frame 50-4773 | 4 Person Workstation | ID 13 (4 Person Workstation) | 2350 × 1150 × 725 | 8,400 | 11,780 | NO | Standard Priced |
| **2328** | Table Frame 50-4773 | 2 Person Workstation | ID 10 (2 Person Workstation) | 2350 × 750 × 725 | 7,700 | 10,780 | NO | Standard Priced |
| **2329** | Table Frame 50-4773 | 2 Person Workstation | ID 10 (2 Person Workstation) | 2350 × 550 × 725 | 7,400 | 10,450 | NO | Standard Priced |
| **2330** | Table Frame 50-4773 | 6 Person Workstation | ID 16 (6 Person Workstation) | 3550 × 1150 × 725 | 11,500 | 16,120 | NO | Standard Priced |
| **2331** | Table Frame 50-4773 | 3 Person Workstation | ID 14 (3 Person Workstation) | 3550 × 750 × 725 | **NULL** | 14,670 | NO | 🔴 **QUARANTINED** (Production Hold / Cost NULL / Raw 104,850 in audit) |
| **2332** | Table Frame 50-4773 | 3 Person Workstation | ID 14 (3 Person Workstation) | 3550 × 550 × 725 | 10,100 | 14,230 | NO | Standard Priced |
| **2333** | Table Frame 50-4773 | 8 Person Workstation | ID 19 (8 Person Workstation) | 4750 × 1150 × 725 | 14,650 | 20,560 | NO | Standard Priced |
| **2334** | Table Frame 50-4773 | 4 Person Workstation | ID 13 (4 Person Workstation) | 4750 × 750 × 725 | 13,300 | 18,670 | NO | Standard Priced |
| **2335** | Table Frame 50-4773 | 4 Person Workstation | ID 13 (4 Person Workstation) | 4750 × 550 × 725 | 13,000 | 18,230 | NO | Standard Priced |

---

## 3. Relational Linkages & Technical Specification Integrity

### 3.1 Technical Steel Frame Specification
All 72 catalog products share the exact technical specification defined in the source Excel `Specifications` column:
> `Frame legs are made with 2" x 1/2" MS Box and Beams made with 2" x 1" MS Box`

This specification is preserved identically for all 72 items. It is **never overwritten or replaced with "Power Drain"**.

### 3.2 Power Drain Feature Classification
Power Drain is a functional design feature specified in the source Excel `Description` column (`With Power Drain`).
- **Codes 2300–2317 (18 items):** Explicitly contain `With Power Drain`. Classified with the Power Drain feature flag.
- **Codes 1100–1117, 2200–2217, 2318–2335 (54 items):** Standard frame products without Power Drain.

### 3.3 Pricing Semantics & Protection Rules
1. **Unpriced Products (2200–2217):** Persisted with `cost_price: null` and `sale_price: null` (SQL NULL). Order creation and approval are strictly blocked by backend validation until an authorized designer supplies verified costing.
2. **Product 2331:** Persisted with `cost_price: null` and `sale_price: 14670.00`. Category is correctly set to `3 Person Workstation` (TrueNAS ID 14) and dimensions `3550 × 750 × 725 mm`. Raw cost 104,850 is quarantined to audit metadata. Approval strictly requires an administrative override with a verified cost snapshot (> 0).

---

## 4. Execution Readiness & Reconciled Projections Summary

### 4.1 Authoritative Projection Matrix by Release Option

| Target Table | TrueNAS Baseline | Option A: Full Catalog<br>*(72 Prods, Exec Desk -> ID 9)* | Option B: Workstation Only<br>*(40 Prods, Exec Desk Held)* | Option C: Full Catalog<br>*(72 Prods, Dynamic Exec Desk)* | Idempotency Rules |
|---|:---:|:---:|:---:|:---:|---|
| **`make_products`** | 8 | **+72** *(Final: 80)* | **+40** *(Final: 48)* | **+72** *(Final: 80)* | UNIQUE (`product_code`). Zero collisions. |
| **`make_product_categories`** | 8 | **+0** *(Final: 8)* | **+0** *(Final: 8)* | **+1** *(Final: 9, Dynamic ID)* | UNIQUE (`name`). Option C dynamically allocates category ID via `RETURNING id` (never hardcoded). |
| **`make_product_sizes`** | 8 | **+12** *(Final: 20)* | **+9** *(Final: 17)* | **+12** *(Final: 20)* | Reuses 6 existing; inserts missing tuples. |
| **`make_product_specifications`** | 0 | **+1** *(Final: 1)* | **+1** *(Final: 1)* | **+1** *(Final: 1)* | Normalized Design: 1 shared row (`Standard Frame`). *(+73/+41/+73 Dual)* |
| **`make_product_category_links`** | 4 | **+72** *(Final: 76)* | **+40** *(Final: 44)* | **+72** *(Final: 76)* | UNIQUE `(product_id, category_id)`. |
| **`make_product_size_links`** | 4 | **+72** *(Final: 76)* | **+40** *(Final: 44)* | **+72** *(Final: 76)* | UNIQUE `(product_id, size_id)`. |
| **`make_product_specification_links`**| 0 | **+72** *(Final: 72)* | **+40** *(Final: 40)* | **+72** *(Final: 72)* | UNIQUE `(product_id, spec_id)`. |
| **TOTAL INSERTS (Normalized)** | **32** | **+301** *(Final: 333)* | **+170** *(Final: 202)* | **+302** *(Final: 334)* | **Sum of all 7 individual tables equals total.** |
| *(Dual Compatibility Design Total)* | 32 | *+373 (Final: 405)* | *+210 (Final: 242)* | *+374 (Final: 406)* | *(If 72/40 product-owned spec rows are also inserted)* |

### 4.2 Product 2331 Safeguards & TrueNAS Target Schema Readiness
- **Database Schema Verified:** Introspection of TrueNAS PostgreSQL confirmed that target table `make_orders` contains native quarantine columns: `production_hold` (boolean), `hold_reason` (text), `admin_approval_status` (varchar), and `custom_details` (jsonb). In addition, `make_order_approvals` exists with full audit trail capabilities.
- **Enforcement Logic:** `MakeOrderService.ts` strictly prevents order approval when Product 2331 is present unless an authorized cost snapshot (> 0) is supplied. Cost remains **SQL NULL** in `make_products`. Raw cost `104,850` is stored solely in audit metadata as an unverified original source cost anomaly; no inferred cost (such as 10,485) is applied.
- **Transaction Atomicity & Sequence Non-Transactionality:** In PostgreSQL, relational table inserts (`make_products`, `make_product_categories`, `make_product_sizes`, junction links) are fully transactional; executing `ROLLBACK` undoes 100% of row mutations across all tables. PostgreSQL sequences (`nextval`) are non-transactional and consume sequence numbers permanently even if a transaction aborts. Option C's dynamic `RETURNING id` mechanism captures whatever ID is allocated, eliminating hardcoded ID assumptions and ensuring foreign key integrity even across sequence gaps.

### 4.3 Phase 5 Post-Import Verification Results (All 10 Invariants Passed)
Following atomic `COMMIT` of Option C (`BATCH-MAKE-1794578771424`), fresh read-only PostgreSQL verification queries against `lesoft-postgres` confirmed:
1. **Final Table Counts (`334` total rows):** `make_products` = `80`, `make_product_categories` = `9`, `make_product_sizes` = `20`, `make_product_specifications` = `1`, `make_product_category_links` = `76`, `make_product_size_links` = `76`, `make_product_specification_links` = `72`.
2. **All 72 Product Codes Present Once:** `count = 72`, `count(DISTINCT product_code) = 72`, `0` duplicates across the entire table.
3. **Dynamic `Executive Desk` Category (`ID 29`):** Created with `id = 29, name = 'Executive Desk', code = 'ED', is_active = true`; all `32` `Executive Desk` products reference `category_id = 29` in both `make_products` and `make_product_category_links`, and `0` `Executive Desk` products reference `category_id = 9`.
4. **40 Workstation Products Mapped:** `ID 10` (`12` products), `ID 13` (`12` products), `ID 14` (`8` products), `ID 16` (`4` products), `ID 19` (`4` products).
5. **Dimensions & Specifications Linked:** All `72` products have valid `size_id` and `72` matching rows in `make_product_size_links`, and all `72` products link to shared specification `ID 32` (`SPEC-MS-BOX-TUBE`) in `make_product_specification_links`.
6. **Pricing Governance & Baseline Preservation:** Products `2200–2217` (`18` items) have `cost_price IS NULL AND sale_price IS NULL`; Product `2331` (`id = 109`) has `cost_price IS NULL`, `sale_price = 14670.00`, `category_id = 14`, `size_id = 72`, and `0` orders created for it; all `8` pre-existing products and `4` pre-existing `make_orders` remain untouched; `0` orphan or duplicate junction links exist.
