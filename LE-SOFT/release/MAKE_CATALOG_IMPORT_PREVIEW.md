# LE-SOFT — MAKE CATALOG IMPORT PREVIEW & RECONCILIATION

**Execution Mode:** SAFE PREVIEW & STAGING RECONCILIATION  
**Target Release:** `v1.9.2`  
**Date:** November 8, 2026  
**Source Directory:** `F:\Code\Leading Edge\LE-SOFT\MAKE-module-data`  
**Tooling Script:** `LE-SOFT/scripts/import-make-catalog.cjs`  
**Status:** **MACHINE VERIFIED — STAGING TEST PASSED**  

---

## 1. Safety & Non-Mutation Guarantees

> [!IMPORTANT]
> **Strict Non-Destructive Invariants:**
> - **Production Target Defense:** The importer strictly checks connection strings and queries `current_database()` to reject any execution against production endpoints (`db.lenas.me`, `portal.leadingedge.com.bd`, `192.168.1.14`, etc.).
> - **Safe Conflict Handling (No Blind ON CONFLICT DO UPDATE):**
>   * **New product codes:** Inserted cleanly.
>   * **Existing product codes:** Evaluated against database rows without destructive overwriting.
>   * **Existing prices & specifications:** Strictly preserved. Existing populated values are never overwritten with Excel data.
>   * **Blank Excel cells:** Never overwrite populated database fields.
>   * **Conflicting product data:** Quarantined for review; database rows are not mutated.
> - **Zero Overwrite of Real Stock:** Physical store inventory (`public.products`, `stock_items`, `godowns`) is untouched. The MAKE catalog lives strictly in `public.make_products`.
> - **Zero Overwrite of Transactions:** No bills, sales orders (`make_orders`), customer ledgers, journal entries, or manufacturing orders are modified.
> - **Deterministic Idempotency:** Subsequent executions create zero duplicate products and zero overwrites.

---

## 2. Relational Entity Architecture

| Target Table | Action | Count | Primary Match Key | Purpose |
|---|---|---|---|---|
| `public.make_product_categories` | Insert / Reconcile | **6** | `name` | Normalized desk and workstation categories |
| `public.make_product_sizes` | Insert / Reconcile | **18** | `size_label`, `length`, `width`, `height`, `unit` | Standard metric frame dimensions (all in mm) |
| `public.make_product_specifications` | Insert / Reconcile | **1** | `spec_name`, `spec_details` | Common MS Box tube frame construction specification |
| `public.make_products` | Insert / Reconcile | **72** | `product_code` (Unique) | MAKE modular catalog table frames (50-4772 & 50-4773) |
| `public.make_product_category_links` | Insert / Link | **72** | `(product_id, category_id)` | Normalized junction linking products to categories |
| `public.make_product_size_links` | Insert / Link | **72** | `(product_id, size_id)` | Normalized junction linking products to standard sizes |
| `public.make_product_specification_links` | Insert / Link | **72** | `(product_id, spec_id)` | Normalized junction linking products to frame specifications |

---

## 3. Categories Planned for Creation / Linkage

| # | Category Name | Generated Code | Associated Product Count |
|---|---|---|---|
| 1 | `Executive Desk` | `ED` | 32 products |
| 2 | `2 Person Workstation` | `2PW` | 12 products |
| 3 | `4 Person Workstation` | `4PW` | 12 products |
| 4 | `3 Person Workstation` | `3PW` | 8 products |
| 5 | `6 Person Workstation` | `6PW` | 4 products |
| 6 | `8 Person Workstation` | `8PW` | 4 products |

---

## 4. Sample Planned Products (Representative Preview)

### Series 1: Model 50-4772 (Codes 2200–2217) — Unpriced Specifications
*Requires designer pricing review prior to order generation.*

| Product Code | Product Name | Description | Category | Cost Price | Sale Price | Size Label |
|---|---|---|---|---|---|---|
| `2200` | `Table Frame 50-4772` | 2 side Leg | 2 Person Workstation | *Pending Designer* | *Pending Designer* | `1150 x 1150 x 725 mm` |
| `2201` | `Table Frame 50-4772` | 2 side Leg | Executive Desk | *Pending Designer* | *Pending Designer* | `1150 x 750 x 725 mm` |
| `2202` | `Table Frame 50-4772` | 2 side Leg | Executive Desk | *Pending Designer* | *Pending Designer* | `1150 x 550 x 725 mm` |
| `2209` | `Table Frame 50-4772` | 2 side Leg + 1 Middle Leg | 4 Person Workstation | *Pending Designer* | *Pending Designer* | `2350 x 1150 x 725 mm` |
| `2212` | `Table Frame 50-4772` | 2 side Leg + 2 Middle Leg | 6 Person Workstation | *Pending Designer* | *Pending Designer* | `3550 x 1150 x 725 mm` |
| `2215` | `Table Frame 50-4772` | 2 side Leg + 3 Middle Leg | 8 Person Workstation | *Pending Designer* | *Pending Designer* | `4750 x 1150 x 725 mm` |

### Series 2: Model 50-4773 with Power Drain (Codes 1100–1117 / 2300–2317)
*Pre-costed and priced with integrated electrical power drain channel.*

| Product Code | Product Name | Description | Category | Cost Price (BDT) | Sale Price (BDT) | Size Label |
|---|---|---|---|---|---|---|
| `1100` / `2300` | `Table Frame 50-4773` | 2 side Leg with Power Drain | 2 Person Workstation | 6,250.00 | 8,780.00 | `1150 x 1150 x 725 mm` |
| `1101` / `2301` | `Table Frame 50-4773` | 2 side Leg with Power Drain | Executive Desk | 5,700.00 | 8,000.00 | `1150 x 750 x 725 mm` |
| `1102` / `2302` | `Table Frame 50-4773` | 2 side Leg with Power Drain | Executive Desk | 5,600.00 | 7,890.00 | `1150 x 550 x 725 mm` |
| `1109` / `2309` | `Table Frame 50-4773` | 2 side Leg + 1 Middle Leg w/ PD | 4 Person Workstation | 10,400.00 | 14,560.00 | `2350 x 1150 x 725 mm` |
| `1112` / `2312` | `Table Frame 50-4773` | 2 side Leg + 2 Middle Leg w/ PD | 6 Person Workstation | 14,500.00 | 20,340.00 | `3550 x 1150 x 725 mm` |
| `1115` / `2315` | `Table Frame 50-4773` | 2 side Leg + 3 Middle Leg w/ PD | 8 Person Workstation | 18,600.00 | 26,120.00 | `4750 x 1150 x 725 mm` |

### Series 3: Model 50-4773 Standard (Codes 2318–2335)
*Pre-costed and priced without power drain (standard cost profile).*

| Product Code | Product Name | Description | Category | Cost Price (BDT) | Sale Price (BDT) | Size Label |
|---|---|---|---|---|---|---|
| `2318` | `Table Frame 50-4773` | 2 side Leg | 2 Person Workstation | 5,300.00 | 7,450.00 | `1150 x 1150 x 725 mm` |
| `2319` | `Table Frame 50-4773` | 2 side Leg | Executive Desk | 4,800.00 | 6,780.00 | `1150 x 750 x 725 mm` |
| `2320` | `Table Frame 50-4773` | 2 side Leg | Executive Desk | 4,650.00 | 6,560.00 | `1150 x 550 x 725 mm` |
| `2327` | `Table Frame 50-4773` | 2 side Leg + 1 Middle Leg | 4 Person Workstation | 8,400.00 | 11,780.00 | `2350 x 1150 x 725 mm` |
| `2330` | `Table Frame 50-4773` | 2 side Leg + 2 Middle Leg | 6 Person Workstation | 11,500.00 | 16,120.00 | `3550 x 1150 x 725 mm` |
| `2331` | `Table Frame 50-4773` | 3 Person Workstation Frame | 3 Person Workstation | *Quarantined (Null)* | 14,670.00 | `3550 x 750 x 725 mm` |
| `2333` | `Table Frame 50-4773` | 2 side Leg + 3 Middle Leg | 8 Person Workstation | 14,650.00 | 20,560.00 | `4750 x 1150 x 725 mm` |

---

## 5. Execution Commands

### 5.1 Dry-Run Preview (Default, Zero Writes)
```bash
node scripts/import-make-catalog.cjs
```

### 5.2 Staging Verification Execution
```bash
node scripts/run-staging-import.cjs
```

See [MAKE_CATALOG_IMPORT_LOG.md](file:///F:/Code/Leading-Edge-integration/LE-SOFT/release/MAKE_CATALOG_IMPORT_LOG.md) for full execution results, batch IDs, and idempotency proof.
