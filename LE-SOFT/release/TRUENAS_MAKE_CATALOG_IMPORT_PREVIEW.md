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

A comprehensive read-only scan of both original Excel workbooks produced the following product counts:

| Source File | Sheet Name | Total Products | Product Code Ranges | Pricing Status | Specifications |
|---|---|:---:|---|---|---|
| `50-4773.xlsx` | `50-4773` | 54 | `1100–1117`<br>`2300–2317`<br>`2318–2335` | 53 Priced<br>1 Quarantined (`2331`) | `1100–1117`: Standard Frame<br>`2300–2317`: Power Drain<br>`2318–2335`: Standard Frame |
| `50-4773 & 72.xlsx` | `50-4773 & 72` | 72 | `1100–1117`<br>`2200–2217`<br>`2300–2317`<br>`2318–2335` | 53 Priced<br>1 Quarantined (`2331`)<br>18 Unpriced (`2200–2217`) | Same as above + `2200–2217`: Standard Frame (Unpriced Designer Series) |

**Total Canonical Unique Products to Import:** **72 products**.

---

## 2. Existing Records on TrueNAS Database

Inspection of the genuine TrueNAS PostgreSQL database revealed:

### 2.1 Existing Products (8 rows — 100% Preserved)
- IDs: `18`, `19`, `24`, `25`, `26`, `27`, `45`, `48`
- Product Codes: `TEST01`, `RQ1-1`, `RQ-14-13`, `123`, `LE-005`, `TEST02`, `RQ-13-12`, `TEST03`
- **Catalog Code Overlap:** **0 collisions**. Exactly 0 of the 72 catalog codes exist on TrueNAS. Zero rows will be overwritten.

### 2.2 Existing Categories (8 rows — Reused & Preserved)
All 6 categories required by the 72 catalog products already exist on TrueNAS and will be reused:
- `Executive Table` -> Existing TrueNAS ID `9`
- `2 Person Workstation` -> Existing TrueNAS ID `10`
- `3 Person Workstation` -> Existing TrueNAS ID `14`
- `4 Person Workstation` -> Existing TrueNAS ID `13`
- `6 Person Workstation` -> Existing TrueNAS ID `16`
- `8 Person Workstation` -> Existing TrueNAS ID `19`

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
| `make_product_specifications` | 0 | **2** | 2 | `INSERT` (`Standard Frame` & `Power Drain`) |
| `make_product_category_links` | 4 | **72** | 76 | `INSERT` (1 per product) |
| `make_product_size_links` | 4 | **72** | 76 | `INSERT` (1 per product) |
| `make_product_specification_links`| 0 | **72** | 72 | `INSERT` (1 per product) |
| **TOTAL RELATIONAL ROWS** | **32** | **308** | **340** | **Fully Audited & Relational** |

---

## 4. Special Classification Rules & Integrity Enforcements

### 4.1 Product 2331 — Quarantine & Approval Enforcement
- **Product Code:** `2331`
- **Product Name:** `3 Person Workstation`
- **Category:** `3 Person Workstation` (Mapped to Category ID `14`)
- **Dimensions:** Length `3550 mm`, Width `750 mm`, Height `725 mm`
- **Cost Price:** `0.00` BDT
- **Sale Price:** `0.00` BDT
- **Approval Rule:**
  - `is_active` set to `false` (or flagged for pricing review).
  - Explicit warning in audit log: *"Cannot be ordered or manufactured without verified costing approval or authorized per-order snapshot."*

### 4.2 Products 2200–2217 — Unpriced Designer Series
- **Source:** Series `50-4772` in `50-4773 & 72.xlsx`
- **Count:** 18 products
- **Cost Price:** `0.00` BDT
- **Sale Price:** `0.00` BDT
- **Active Status:** `is_active: true` (Permitted for visual CAD drawing, quote drafting, and custom sales estimation workflow).

### 4.3 Products 2300–2317 — Power Drain Classification
- **Inspection Basis:** Source Excel cell text in `Description` explicitly contains `"With Power Drain"`.
- **Classification:** Assigned specification `Power Drain` (with spec details reflecting integrated cable management and power routing).
- **Products 1100–1117 & 2318–2335:** Assigned specification `Standard Frame`.

---

## 5. Preview Conclusion

The dry-run simulation against TrueNAS PostgreSQL demonstrates 100% schema alignment, zero product code collisions with existing records, perfect mapping to pre-existing category IDs, and strict compliance with the quarantine and unpriced catalog rules.
