# LE-SOFT — MAKE CATALOG WORKBOOK AUDIT & FIELD DICTIONARY

**Audit Date:** November 8, 2026  
**Source Directory:** `F:\Code\Leading Edge\LE-SOFT\MAKE-module-data`  
**Auditor:** Senior Software Architect, QA Lead & Database Reliability Engineer  
**Status:** **INSPECTED, AUDITED & RECONCILED — MACHINE VERIFIED**  

---

## 1. Executive Summary

This forensic catalog audit examines the raw Excel workbooks located in `F:\Code\Leading Edge\LE-SOFT\MAKE-module-data`. The source spreadsheets define modular table frames, workstations, and executive desks for the LE-SOFT MAKE manufacturing module.

### Core Metrics at a Glance
- **Workbooks Inspected:** 2 Excel files (`50-4773.xlsx` and `50-4773 & 72.xlsx`).
- **Total Worksheets:** 2 (1 per workbook, titled `Code`).
- **Total Data Rows:** 72 product records.
- **Unique Product Codes:** 72 distinct product codes (1100–1117, 2200–2217, 2300–2317, 2318–2335).
- **Duplicate Product Codes:** **0** (Zero collisions across workbooks).
- **Categories Identified:** 6 distinct modular categories.
- **Dimension Profiles:** 18 unique standard metric dimensions (all length, width, height in millimeters `mm`).
- **Structural Specifications:** 1 unified steel frame specification (`2" x 1/2"` MS Box legs, `2" x 1"` MS Box beams).

---

## 2. Workbook Inventory

| # | Workbook File Name | File Size | Last Modified | Primary Sheet | Total Rows | Data Rows | Products Covered |
|---|---|---|---|---|---|---|---|
| **1** | `50-4773.xlsx` | 15,327 bytes | Nov 7, 2026 22:36 | `Code` | 19 | 18 | `Table Frame 50-4773` (Codes 1100–1117) |
| **2** | `50-4773 & 72.xlsx` | 16,001 bytes | Nov 7, 2026 22:36 | `Code` | 55 | 54 | `Table Frame 50-4772` (Codes 2200–2217)<br>`Table Frame 50-4773` (Codes 2300–2335) |

---

## 3. Worksheet Inventory & Structure

Both workbooks share an identical sheet structure:

| Sheet Name | Workbook | Visible Range | Row Count | Col Count | Headers Present |
|---|---|---|---|---|---|
| `Code` | `50-4773.xlsx` | `A1:H19` | 19 | 8 | Yes (Row 1) |
| `Code` | `50-4773 & 72.xlsx` | `A1:H55` | 55 | 8 | Yes (Row 1) |

---

## 4. Column & Field Dictionary

| Column Index | Excel Header Name | Normalized Field | Data Type | Sample Value | Mandatory | Nullable | Target Database Column |
|---|---|---|---|---|---|---|---|
| **Col 1** | `Product Code` | `product_code` | Integer / String | `1100`, `2200` | Yes | No | `make_products.product_code` (VARCHAR 50, UNIQUE) |
| **Col 2** | `Product Name (Name, Model)` | `product_name` | String | `Table Frame 50-4773` | Yes | No | `make_products.product_name` (VARCHAR 255) |
| **Col 3** | `Description` | `description` | String | `2 side Leg with Power Drain` | No | Yes | `make_products.description` (TEXT) |
| **Col 4** | `Categories` | `category` | String | `2 Person Workstation` | Yes | No | `make_products.category` & `make_product_categories.name` |
| **Col 5** | `Cost Price` | `cost_price` | Numeric (BDT) | `6250.00` | No | Yes | `make_products.cost_price` (NUMERIC 14,2) |
| **Col 6** | `Sale Price` | `sale_price` | Numeric (BDT) | `8780.00` | No | Yes | `make_products.sale_price` (NUMERIC 14,2) |
| **Col 7** | `Specifications` | `spec_details` | String / Multiline | `Frame legs are made with...` | No | Yes | `make_product_specifications.spec_details` (TEXT) |
| **Col 8** | `Product Size` | `size_label` | String | `1150 x 1150 x 725 mm` | Yes | No | `make_product_sizes.size_label` (VARCHAR 255) |

---

## 5. Product & Category Distribution Counts

### 5.1 Category Breakdown Across Workbooks

| Category Name | `50-4773.xlsx` | `50-4773 & 72.xlsx` | Total Catalog Count | Typical Desk Configuration |
|---|---|---|---|---|
| **Executive Desk** | 8 | 24 | **32** | Single workstation (1150–1750 mm length) |
| **2 Person Workstation** | 3 | 9 | **12** | Back-to-back or face-to-face dual desk |
| **4 Person Workstation** | 3 | 9 | **12** | 4-pod cluster (2350–4750 mm length) |
| **3 Person Workstation** | 2 | 6 | **8** | In-line 3-user benching (3550 mm) |
| **6 Person Workstation** | 1 | 3 | **4** | 6-pod benching (3550 mm length) |
| **8 Person Workstation** | 1 | 3 | **4** | Large conference / 8-pod benching (4750 mm) |
| **Total Products** | **18** | **54** | **72** | **100.0%** |

### 5.2 Model Series Breakdown
1. **Model `Table Frame 50-4772`:** 18 products (Codes 2200 to 2217). All are unpriced in the source spreadsheet (`cost_price: null`, `sale_price: null`).
2. **Model `Table Frame 50-4773`:** 54 products:
   - Codes 1100 to 1117 (from `50-4773.xlsx`): Standard frames with power drain pricing.
   - Codes 2300 to 2317 (from `50-4773 & 72.xlsx`): Frames explicitly designated `with Power Drain`.
   - Codes 2318 to 2335 (from `50-4773 & 72.xlsx`): Frames without power drain (lower cost/sale prices).

---

## 6. Duplicate & Collision Analysis

- **Product Code Uniqueness:** All 72 product codes are distinct. No duplicate codes exist within either file or across both files. Schema migration `052` enforces `product_code VARCHAR(50) UNIQUE NOT NULL`.
- **Natural Dimension Overlaps:** Across the 3 series (2200, 2300, 2318), the 18 physical sizes repeat exactly. This reflects the standard furniture modularity: each physical size is offered in different leg configurations (2-leg, 2-leg + 1-middle, 2-leg + 2-middle, 2-leg + 3-middle) and electrical options (standard vs. power drain).

---

## 7. Missing Value & Anomaly Policy Report

| Finding Type | Product Code | Source File & Row | Field | Raw Value | Policy, Assessment & Resolution |
|---|---|---|---|---|---|
| **Missing Prices** | `2200` to `2217` (18 items) | `50-4773 & 72.xlsx` Rows 2–19 | `Cost Price`, `Sale Price` | `null` | **Zero Invention Policy:** Model 50-4772 is imported with `cost_price: null` and `sale_price: null`. Zero arbitrary prices are invented. Application gates in `MakePricingService` and `MakeOrderService` prevent order finalization without designer-approved pricing. |
| **Data Typo / Negative Margin** | `2331` | `50-4773 & 72.xlsx` Row 51 | `Cost Price` | `104,850` | **Anomaly Quarantine Policy:** Sale price is `14,670`, while raw cost price is entered as `104,850`. The suggested cost of `10,485` is an unverified inference, not an authorized source correction. The importer strictly preserves `104,850` in the audit provenance, imports `cost_price: null`, flags `requires_pricing_review: true`, and requires explicit administrative approval before setting the corrected price. |

---

## 8. Dimension & Unit Analysis

All 18 distinct sizes were successfully parsed into metric components:

| Raw Dimension String | Parsed Length | Parsed Width | Parsed Height | Unit | Desk Category |
|---|---|---|---|---|---|
| `1150 x 1150 x 725 mm` | 1,150 mm | 1,150 mm | 725 mm | mm | 2 Person Workstation |
| `1150 x 750 x 725 mm` | 1,150 mm | 750 mm | 725 mm | mm | Executive Desk |
| `1150 x 550 x 725 mm` | 1,150 mm | 550 mm | 725 mm | mm | Executive Desk |
| `1450 x 750 x 725 mm` | 1,450 mm | 750 mm | 725 mm | mm | Executive Desk |
| `1450 x 550 x 725 mm` | 1,450 mm | 550 mm | 725 mm | mm | Executive Desk |
| `1550 x 750 x 725 mm` | 1,550 mm | 750 mm | 725 mm | mm | Executive Desk |
| `1550 x 550 x 725 mm` | 1,550 mm | 550 mm | 725 mm | mm | Executive Desk |
| `1750 x 750 x 725 mm` | 1,750 mm | 750 mm | 725 mm | mm | Executive Desk |
| `1750 x 550 x 725 mm` | 1,750 mm | 550 mm | 725 mm | mm | Executive Desk |
| `2350 x 1150 x 725 mm` | 2,350 mm | 1,150 mm | 725 mm | mm | 4 Person Workstation |
| `2350 x 750 x 725 mm` | 2,350 mm | 750 mm | 725 mm | mm | 2 Person Workstation |
| `2350 x 550 x 725 mm` | 2,350 mm | 550 mm | 725 mm | mm | 2 Person Workstation |
| `3550 x 1150 x 725 mm` | 3,550 mm | 1,150 mm | 725 mm | mm | 6 Person Workstation |
| `3550 x 750 x 725 mm` | 3,550 mm | 750 mm | 725 mm | mm | 3 Person Workstation |
| `3550 x 550 x 725 mm` | 3,550 mm | 550 mm | 725 mm | mm | 3 Person Workstation |
| `4750 x 1150 x 725 mm` | 4,750 mm | 1,150 mm | 725 mm | mm | 8 Person Workstation |
| `4750 x 750 x 725 mm` | 4,750 mm | 750 mm | 725 mm | mm | 4 Person Workstation |
| `4750 x 550 x 725 mm` | 4,750 mm | 550 mm | 725 mm | mm | 4 Person Workstation |

---

## 9. Reconciled Relational Database Architecture

```
Excel Workbook Rows (72 Products)
       │
       ├── Col 4: Categories ────────► public.make_product_categories (6 categories)
       │                                     ▲
       │                                     │ (Foreign Key & make_product_category_links)
       ├── Col 1-6: Product Info ────► public.make_products (72 products, UNIQUE product_code)
       │                                     │
       │                                     ▼ (Foreign Key & make_product_size_links)
       ├── Col 8: Product Size ──────► public.make_product_sizes (18 unique sizes)
       │
       └── Col 7: Specifications ────► public.make_product_specifications (1 shared frame spec)
                                             │ (Direct join & make_product_specification_links)
```

1. **`make_product_categories`:** Seeded with the 6 normalized categories; `make_products.category_id` references the primary key. Junction table `make_product_category_links` (`product_id, category_id`) provides normalized filtering.
2. **`make_products`:** Seeded with the 72 product rows. Existing physical inventory in `products` is never touched. Enforces `product_code UNIQUE NOT NULL`.
3. **`make_product_sizes`:** Seeded with the 18 parsed metric sizes (L, W, H, unit = 'mm'). Linked via `make_products.size_id` and junction table `make_product_size_links`.
4. **`make_product_specifications`:** Seeded with the unified metal box tube specification. Linked via `make_product_specification_links` AND direct per-product rows for 100% query compatibility across PostgREST and failover engines.
5. **Conflict Resolution Engine:** Importer enforces strict non-destructive logic: new codes are inserted; existing codes are compared; populated prices and specifications are strictly preserved; blank Excel cells never overwrite populated fields; conflicts are quarantined for review.
