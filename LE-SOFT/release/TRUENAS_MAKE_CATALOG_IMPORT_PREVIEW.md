# LE-SOFT 1.9.2 — TrueNAS MAKE Catalog Import Dry-Run Preview

**Date:** November 12, 2026  
**Target Environment:** TrueNAS PostgreSQL Database (`100.88.85.6:3001` via PostgREST)  
**Source Excel Workbooks:**
- `50-4773.xlsx` (SHA-256: `A0DD57982B4AF06D19F0E9C170B5325012DAD5D211BB70497F65433D6380BD95`)
- `50-4773 & 72.xlsx` (SHA-256: `B08C9D40E3FA6DD8C4D739816BF1D7861CABC1396C6F768AD13F661249EC08F3`)  
**Workspace:** `F:\Code\Leading-Edge-integration\LE-SOFT`  
**Execution Mode:** Dry-Run Simulation (Zero Live Database Mutations)

---

## 1. Source Workbook Discovery & Reconciliation

A comprehensive read-only scan of both original Excel workbooks produced the following verified product counts:

| Source File | Sheet Name | Total Products | Product Code Ranges | Pricing Status | Technical Steel Specification | Feature Classification |
|---|---|:---:|---|---|---|---|
| `50-4773.xlsx` | `50-4773` | 54 | `1100–1117`<br>`2300–2317`<br>`2318–2335` | 53 Priced<br>1 Quarantined (`2331`) | `Frame legs are made with 2" x 1/2" MS Box and Beams made with 2" x 1" MS Box` | `1100–1117`: Standard Frame<br>`2300–2317`: With Power Drain<br>`2318–2335`: Standard Frame |
| `50-4773 & 72.xlsx` | `50-4773 & 72` | 72 | `1100–1117`<br>`2200–2217`<br>`2300–2317`<br>`2318–2335` | 53 Priced<br>1 Quarantined (`2331`)<br>18 Unpriced (`2200–2217`) | `Frame legs are made with 2" x 1/2" MS Box and Beams made with 2" x 1" MS Box` | Same as above + `2200–2217`: Standard Frame (Unpriced Designer Series) |

**Total Canonical Unique Products to Import:** **72 products**.

---

## 2. Existing Records on TrueNAS Database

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
| `make_product_sizes` | 8 | **18** | 26 | `INSERT` (18 unique dimension tuples) |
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
- **Exact Cell Text in Excel Specifications Column:**  
  `Frame legs are made with 2" x 1/2" MS Box and Beams made with 2" x 1" MS Box`
- **Reconciliation Rule:**  
  The technical steel specification text is **identical across all 72 catalog products** and is never overwritten or replaced with "Power Drain".
- **Power Drain Classification:**  
  Power Drain is a functional feature specified in the `Description` column (`With Power Drain`), NOT a different steel material.
  - Products `2300–2317` (18 items): Description explicitly contains `"With Power Drain"`. Assigned Power Drain feature attribute in description/metadata.
  - Products `1100–1117`, `2200–2217`, and `2318–2335` (54 items): Standard frame (no Power Drain).

---

## 5. Preview Conclusion

The dry-run simulation against TrueNAS PostgreSQL demonstrates 100% schema alignment, zero product code collisions with existing records, perfect mapping to pre-existing category IDs, preservation of SQL NULL pricing semantics, and strict compliance with the quarantine and unpriced catalog rules.
