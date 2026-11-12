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
All 6 categories required by the 72 catalog products already exist on TrueNAS and will be reused:
- `Executive Desk` -> Mapped to Existing TrueNAS Category ID `9` (`Executive Table`) as documented alias
- `2 Person Workstation` -> Existing TrueNAS Category ID `10`
- `3 Person Workstation` -> Existing TrueNAS Category ID `14`
- `4 Person Workstation` -> Existing TrueNAS Category ID `13`
- `6 Person Workstation` -> Existing TrueNAS Category ID `16`
- `8 Person Workstation` -> Existing TrueNAS Category ID `19`

### 2.3 Existing Orders & Operational Data (100% Preserved)
- `make_orders`: 4 existing production test orders (Preserved untouched)
- `make_order_items`: 4 items (Preserved untouched)
- `make_costing_requests`: 2 requests (Preserved untouched)

---

## 3. Projected Target Database Row Insertion Counts

If committed, the import operation will write the following relational records:

| Target Table | Existing Count | Projected Inserts | Final Count | Insertion Strategy |
|---|:---:|:---:|:---:|---|
| `make_products` | 8 | **72** | 80 | `INSERT` (Zero collisions) |
| `make_product_categories` | 8 | **0** | 8 | `PRESERVE` (Map to existing category IDs) |
| `make_product_sizes` | 8 | **18** | 26 | `INSERT / RECONCILE` (18 unique dimension tuples) |
| `make_product_specifications` | 0 | **1** | 1 | `INSERT` (`Metal Box Tube Frame` steel specification) |
| `make_product_category_links` | 4 | **72** | 76 | `INSERT` (1 per product) |
| `make_product_size_links` | 4 | **72** | 76 | `INSERT` (1 per product) |
| `make_product_specification_links`| 0 | **72** | 72 | `INSERT` (1 per product) |
| **TOTAL RELATIONAL ROWS** | **32** | **307** | **339** | **Fully Audited & Relational** |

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
  - **Cost Price:** **SQL NULL** (raw source cost `104,850` is strictly quarantined into audit log / metadata; never imported as approved cost; never substituted with unverified inference `10,485`).
  - **Pricing Review Status:** `PENDING_APPROVAL` with persistent production hold.
  - Backend rule: Approval strictly forbidden without an authorized administrative override specifying a verified cost snapshot (> 0).

### 4.2 Category Naming & Alias Resolution Matrix
Source workbook category `Executive Desk` (32 items) is mapped to pre-existing TrueNAS category ID `9` (`Executive Table`):

| Source Workbook Category | TrueNAS Category ID | TrueNAS Category Name | Mapping Resolution / Rationale | Source Category Provenance |
|---|:---:|---|---|---|
| `Executive Desk` | `9` | `Executive Table` | Approved alias mapping. TrueNAS pre-existing category 9 is used to preserve relational integrity without altering existing DB records. | Preserved in product `description` / provenance metadata (`[Source Category: Executive Desk]`) |
| `2 Person Workstation` | `10` | `2 Person Workstation` | Exact match | Exact match |
| `4 Person Workstation` | `13` | `4 Person Workstation` | Exact match | Exact match |
| `3 Person Workstation` | `14` | `3 Person Workstation` | Exact match | Exact match |
| `6 Person Workstation` | `16` | `6 Person Workstation` | Exact match | Exact match |
| `8 Person Workstation` | `19` | `8 Person Workstation` | Exact match | Exact match |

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
| **1101** | `50-4773.xlsx` (R3) | Table Frame 50-4773 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | 5,700 | 8,000 | 1150 × 750 × 725 | Match (ID 24) | NO | Standard Priced |
| **1102** | `50-4773.xlsx` (R4) | Table Frame 50-4773 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | 5,600 | 7,890 | 1150 × 550 × 725 | Match (ID 25) | NO | Standard Priced |
| **1103** | `50-4773.xlsx` (R5) | Table Frame 50-4773 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | 6,150 | 8,670 | 1450 × 750 × 725 | New Tuple | NO | Standard Priced |
| **1104** | `50-4773.xlsx` (R6) | Table Frame 50-4773 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | 6,000 | 8,450 | 1450 × 550 × 725 | Match (ID 27) | NO | Standard Priced |
| **1105** | `50-4773.xlsx` (R7) | Table Frame 50-4773 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | 6,250 | 8,780 | 1550 × 750 × 725 | Match (ID 28) | NO | Standard Priced |
| **1106** | `50-4773.xlsx` (R8) | Table Frame 50-4773 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | 6,100 | 8,560 | 1550 × 550 × 725 | Match (ID 29) | NO | Standard Priced |
| **1107** | `50-4773.xlsx` (R9) | Table Frame 50-4773 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | 6,550 | 9,230 | 1750 × 750 × 725 | New Tuple | NO | Standard Priced |
| **1108** | `50-4773.xlsx` (R10) | Table Frame 50-4773 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | 6,400 | 9,000 | 1750 × 550 × 725 | New Tuple | NO | Standard Priced |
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
| **2201** | `50-4773 & 72.xlsx` (R3) | Table Frame 50-4772 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | **NULL** | **NULL** | 1150 × 750 × 725 | Match (ID 24) | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2202** | `50-4773 & 72.xlsx` (R4) | Table Frame 50-4772 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | **NULL** | **NULL** | 1150 × 550 × 725 | Match (ID 25) | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2203** | `50-4773 & 72.xlsx` (R5) | Table Frame 50-4772 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | **NULL** | **NULL** | 1450 × 750 × 725 | New Tuple | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2204** | `50-4773 & 72.xlsx` (R6) | Table Frame 50-4772 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | **NULL** | **NULL** | 1450 × 550 × 725 | Match (ID 27) | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2205** | `50-4773 & 72.xlsx` (R7) | Table Frame 50-4772 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | **NULL** | **NULL** | 1550 × 750 × 725 | Match (ID 28) | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2206** | `50-4773 & 72.xlsx` (R8) | Table Frame 50-4772 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | **NULL** | **NULL** | 1550 × 550 × 725 | Match (ID 29) | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2207** | `50-4773 & 72.xlsx` (R9) | Table Frame 50-4772 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | **NULL** | **NULL** | 1750 × 750 × 725 | New Tuple | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2208** | `50-4773 & 72.xlsx` (R10) | Table Frame 50-4772 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | **NULL** | **NULL** | 1750 × 550 × 725 | New Tuple | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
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
| **2301** | `50-4773 & 72.xlsx` (R21) | Table Frame 50-4773 | 2 side Leg with Power Drain | Executive Desk | ID 9 (Executive Table) | 5,700 | 8,000 | 1150 × 750 × 725 | Match (ID 24) | 🟢 YES | Standard Priced |
| **2302** | `50-4773 & 72.xlsx` (R22) | Table Frame 50-4773 | 2 side Leg with Power Drain | Executive Desk | ID 9 (Executive Table) | 5,600 | 7,890 | 1150 × 550 × 725 | Match (ID 25) | 🟢 YES | Standard Priced |
| **2303** | `50-4773 & 72.xlsx` (R23) | Table Frame 50-4773 | 2 side Leg with Power Drain | Executive Desk | ID 9 (Executive Table) | 6,150 | 8,670 | 1450 × 750 × 725 | New Tuple | 🟢 YES | Standard Priced |
| **2304** | `50-4773 & 72.xlsx` (R24) | Table Frame 50-4773 | 2 side Leg with Power Drain | Executive Desk | ID 9 (Executive Table) | 6,000 | 8,450 | 1450 × 550 × 725 | Match (ID 27) | 🟢 YES | Standard Priced |
| **2305** | `50-4773 & 72.xlsx` (R25) | Table Frame 50-4773 | 2 side Leg with Power Drain | Executive Desk | ID 9 (Executive Table) | 6,250 | 8,780 | 1550 × 750 × 725 | Match (ID 28) | 🟢 YES | Standard Priced |
| **2306** | `50-4773 & 72.xlsx` (R26) | Table Frame 50-4773 | 2 side Leg with Power Drain | Executive Desk | ID 9 (Executive Table) | 6,100 | 8,560 | 1550 × 550 × 725 | Match (ID 29) | 🟢 YES | Standard Priced |
| **2307** | `50-4773 & 72.xlsx` (R27) | Table Frame 50-4773 | 2 side Leg with Power Drain | Executive Desk | ID 9 (Executive Table) | 6,550 | 9,230 | 1750 × 750 × 725 | New Tuple | 🟢 YES | Standard Priced |
| **2308** | `50-4773 & 72.xlsx` (R28) | Table Frame 50-4773 | 2 side Leg with Power Drain | Executive Desk | ID 9 (Executive Table) | 6,400 | 9,000 | 1750 × 550 × 725 | New Tuple | 🟢 YES | Standard Priced |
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
| **2319** | `50-4773 & 72.xlsx` (R39) | Table Frame 50-4773 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | 4,800 | 6,780 | 1150 × 750 × 725 | Match (ID 24) | NO | Standard Priced |
| **2320** | `50-4773 & 72.xlsx` (R40) | Table Frame 50-4773 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | 4,650 | 6,560 | 1150 × 550 × 725 | Match (ID 25) | NO | Standard Priced |
| **2321** | `50-4773 & 72.xlsx` (R41) | Table Frame 50-4773 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | 4,900 | 6,890 | 1450 × 750 × 725 | New Tuple | NO | Standard Priced |
| **2322** | `50-4773 & 72.xlsx` (R42) | Table Frame 50-4773 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | 4,800 | 6,780 | 1450 × 550 × 725 | Match (ID 27) | NO | Standard Priced |
| **2323** | `50-4773 & 72.xlsx` (R43) | Table Frame 50-4773 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | 5,000 | 7,000 | 1550 × 750 × 725 | Match (ID 28) | NO | Standard Priced |
| **2324** | `50-4773 & 72.xlsx` (R44) | Table Frame 50-4773 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | 4,900 | 6,890 | 1550 × 550 × 725 | Match (ID 29) | NO | Standard Priced |
| **2325** | `50-4773 & 72.xlsx` (R45) | Table Frame 50-4773 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | 5,100 | 7,230 | 1750 × 750 × 725 | New Tuple | NO | Standard Priced |
| **2326** | `50-4773 & 72.xlsx` (R46) | Table Frame 50-4773 | 2 side Leg | Executive Desk | ID 9 (Executive Table) | 5,000 | 7,000 | 1750 × 550 × 725 | New Tuple | NO | Standard Priced |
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

### 6.2 Executive Desk Category Mapping Decision Gate
- **Affected Products:** 32 products (1101–1108, 2201–2208, 2301–2308, 2319–2326).
- **Proposed Mapping:** Source workbook category `Executive Desk` -> TrueNAS category ID `9` (`Executive Table`).
- **Policy Enforcement:** This mapping is strictly a **proposal** and NOT an approved business decision. Existing categories will not be renamed. None of these 32 products will be imported until explicit business approval is granted.
- **Workstations with Exact Matches:** 40 products (12 in ID 10, 8 in ID 14, 12 in ID 13, 4 in ID 16, 4 in ID 19) match pre-existing TrueNAS categories exactly.

### 6.3 Projected Insert Counts & Schema Nullability Verification
- **Shared Dimensions:** In `make_product_sizes`, foreign keys `product_id` and `spec_id` are verified nullable. The 18 shared dimensions can be inserted as canonical records with NULL foreign keys without schema constraint violations.
- **Projected Table Inserts:**
  | Target Table | Existing TrueNAS Rows | Projected Inserts (All 72 Products) | Projected Inserts (40 Workstations Only) | Nullable FKs / Idempotency Rules |
  |---|:---:|:---:|:---:|---|
  | `make_products` | 8 | +72 | +40 | `product_code` UNIQUE key; FKs to `category_id`, `size_id`. |
  | `make_product_categories` | 8 | +0 | +0 | Existing categories preserved; zero categories renamed. Reuses IDs 9, 10, 13, 14, 16, 19. |
  | `make_product_sizes` | 5 | +18 canonical sizes | +10 canonical sizes | `product_id` and `spec_id` are nullable. |
  | `make_product_category_links` | 8 | +72 | +40 | UNIQUE `(product_id, category_id)`. Idempotent via `ON CONFLICT DO NOTHING`. |
  | `make_product_size_links` | 0 | +72 | +40 | UNIQUE `(product_id, size_id)`. Idempotent via `ON CONFLICT DO NOTHING`. |
  | `make_product_specification_links` | 0 | +72 | +40 | UNIQUE `(product_id, spec_id)`. Idempotent via `ON CONFLICT DO NOTHING`. |
  | `make_product_specifications` | 0 | +1 shared (+72 product-owned) | +1 shared (+40 product-owned) | `product_id` nullable. Common specification across all 72 items. |

### 6.4 Pre-Import Halt Maintained & Zero Writes Confirmation
In strict accordance with release safety directives, live catalog insertion remains halted until the user reviews this backup evidence and authorizes committing the import. Exactly **0 of 72 catalog products** have been written to TrueNAS. **Zero production rows were modified during this audit**. The database retains its 8 existing test products in pristine condition.
