# LE-SOFT 1.9.2 — TrueNAS Schema Readiness & Migration Diff Report

**Date:** November 12, 2026  
**Target Database:** TrueNAS PostgreSQL (`lesoft` on `100.88.85.6:5432` / PostgREST `3001`)  
**Comparison Source:** Staging Database (`127.0.0.1:54322`, `lesoft_staging`) & Supabase Migrations (`supabase/migrations/`)  
**Workspace:** `F:\Code\Leading-Edge-integration\LE-SOFT`  
**Verdict:** 🟢 **SCHEMA IS 100% READY FOR MAKE CATALOG (NO MIGRATIONS REQUIRED)**

---

## 1. Executive Summary

A comprehensive schema readiness inspection was conducted on the TrueNAS PostgreSQL database via authenticated OpenAPI introspection and direct endpoint queries. 

All **seven (7) required MAKE catalog tables** are already present, properly structured with primary keys, foreign keys, and matching column definitions. No tables or columns required by the MAKE catalog importer are missing.

### Strict Safety Policy Enforcement:
> [!IMPORTANT]
> **MIGRATION RESTRICTION ENFORCED:**  
> The full sequence of Supabase Cloud migrations (`001` through `078`) was **NOT applied** to TrueNAS. TrueNAS operates with its own distinct schema lineage. Applying Supabase Cloud migrations would introduce foreign Cloud-specific dependencies, schema conflicts, or data destruction. Only the existing schema was audited. Because the existing schema fully accommodates the audited 72 MAKE catalog products, **zero schema migrations were required or executed**.

---

## 2. Table-by-Table Schema Inventory & Column Audit

### 2.1 Table: `make_products`
- **Status:** 🟢 Present & Fully Compatible
- **Primary Key:** `id` (`bigint`)
- **Unique Constraint:** `product_code` (`character varying`)
- **Foreign Keys:**
  - `category_id` -> `make_product_categories(id)`
  - `size_id` -> `make_product_sizes(id)`
  - `requestion_item_id` -> `make_costing_request_items(id)`
- **Column Definitions:**
  | Column Name | Data Type | Nullable | Default | Description / Notes |
  |---|---|:---:|---|---|
  | `id` | `bigint` | NO | `nextval(...)` | Primary Key |
  | `product_code` | `varchar` | NO | None | Unique product identifier (e.g. `1100`, `2331`) |
  | `product_name` | `varchar` | NO | None | Display title |
  | `description` | `text` | YES | None | Detailed product specification prose |
  | `category` | `varchar` | YES | None | Denormalized category name |
  | `category_id` | `integer` | YES | None | Normalized FK to `make_product_categories` |
  | `size_id` | `bigint` | YES | None | Normalized FK to `make_product_sizes` |
  | `cost_price` | `numeric` | YES | None | Manufacturing cost price |
  | `sale_price` | `numeric` | YES | None | Customer retail price |
  | `max_discount_type` | `varchar` | YES | `'percent'` | Discount constraint type |
  | `max_discount_value`| `numeric` | YES | `0` | Maximum authorized discount |
  | `main_image` | `text` | YES | None | Storage URL for primary image |
  | `blueprint_url` | `text` | YES | None | Production blueprint URL |
  | `product_drawing_url`| `text` | YES | None | Customer-facing drawing URL |
  | `is_active` | `boolean` | YES | `true` | Active status flag |
  | `created_by` | `varchar` | YES | None | Author user ID |
  | `created_at` | `timestamptz` | YES | `now()` | Record creation timestamp |
  | `updated_at` | `timestamptz` | YES | `now()` | Record modification timestamp |

### 2.2 Table: `make_product_categories`
- **Status:** 🟢 Present & Fully Compatible
- **Primary Key:** `id` (`integer`)
- **Existing Records:** 8 categories already provisioned on TrueNAS (IDs: 9, 10, 13, 14, 15, 16, 18, 19).
- **Column Definitions:**
  | Column Name | Data Type | Nullable | Notes |
  |---|---|:---:|---|
  | `id` | `integer` | NO | Primary Key |
  | `name` | `varchar` | NO | Category Name (`Executive Table`, `2 Person Workstation`, etc.) |
  | `code` | `varchar` | YES | Category Code prefix |
  | `description` | `text` | YES | Category description |
  | `is_active` | `boolean` | YES | Active flag |
  | `created_at` | `timestamptz` | YES | Creation timestamp |

### 2.3 Table: `make_product_sizes`
- **Status:** 🟢 Present & Fully Compatible
- **Primary Key:** `id` (`bigint`)
- **Foreign Keys:**
  - `product_id` -> `make_products(id)`
  - `spec_id` -> `make_product_specifications(id)`
- **Column Definitions:**
  | Column Name | Data Type | Nullable | Notes |
  |---|---|:---:|---|
  | `id` | `bigint` | NO | Primary Key |
  | `size_label` | `varchar` | YES | Descriptive label (e.g. `Executive Table`) |
  | `length` | `numeric` | YES | Millimeters |
  | `width` | `numeric` | YES | Millimeters |
  | `height` | `numeric` | YES | Millimeters |
  | `diameter` | `numeric` | YES | Millimeters (for round tables) |
  | `unit` | `varchar` | YES | Default `'mm'` |
  | `is_active` | `boolean` | YES | Active flag |
  | `created_at` | `timestamptz` | YES | Creation timestamp |

### 2.4 Table: `make_product_specifications`
- **Status:** 🟢 Present & Fully Compatible
- **Primary Key:** `id` (`bigint`)
- **Column Definitions:**
  | Column Name | Data Type | Nullable | Notes |
  |---|---|:---:|---|
  | `id` | `bigint` | NO | Primary Key |
  | `product_id` | `bigint` | YES | Foreign Key to `make_products(id)` |
  | `spec_code` | `varchar` | YES | Specification reference code |
  | `spec_name` | `varchar` | NO | Name (`Standard Frame`, `Power Drain`) |
  | `spec_details` | `text` | YES | Full specification text |
  | `image_url` | `text` | YES | Optional specification image |
  | `is_active` | `boolean` | YES | Active flag |
  | `created_at` | `timestamptz` | YES | Creation timestamp |
  | `updated_at` | `timestamptz` | NO | Modification timestamp |

### 2.5 Relational Link / Junction Tables
- **`make_product_category_links`**: `id` (PK), `product_id` (FK), `category_id` (FK), `created_at`.
- **`make_product_size_links`**: `id` (PK), `product_id` (FK), `size_id` (FK), `created_at`.
- **`make_product_specification_links`**: `id` (PK), `product_id` (FK), `spec_id` (FK), `created_at`.

All junction tables exist, have valid foreign key constraints to their respective parent tables, and are ready for relational linking.

---

## 3. Schema Diff: TrueNAS vs. Staging vs. Migrations

| Feature / Column | Local Staging (`127.0.0.1:54322`) | TrueNAS Production (`100.88.85.6`) | Impact on MAKE Catalog Import | Resolution |
|---|---|---|---|---|
| `make_products` columns | 18 columns | 18 columns | Exact match | None required |
| `make_product_categories.display_order` | Present in later migration | Absent on TrueNAS | Importer queries `name`, `code`, `is_active`; does not depend on `display_order` | Safe. Preserves TrueNAS schema without alteration. |
| `make_product_categories.updated_at` | Present in later migration | Absent on TrueNAS | Importer only writes `created_at` | Safe. |
| `make_product_sizes` columns | 10 columns | 10 columns | Exact match | None required |
| `make_product_specifications.frame_spec` | Not used in staging | Not present on TrueNAS | TrueNAS uses `spec_name`, `spec_details`, `spec_code` | Importer maps specification prose to `spec_name` and `spec_details`. |
| Category IDs on TrueNAS | IDs 1–6 (created in staging) | IDs 9, 10, 13, 14, 15, 16, 18, 19 | TrueNAS has existing pre-allocated IDs | **Importer MUST map to existing TrueNAS IDs** (e.g. `Executive Table` -> 9, `3 Person Workstation` -> 14). |

---

## 4. Existing Category ID Mapping Matrix

To ensure absolute database integrity and prevent duplicate category creation, the import process maps Excel categories directly to the existing TrueNAS category IDs:

| Excel Category Name | TrueNAS Category ID | TrueNAS Existing Category Name | Action |
|---|:---:|---|---|
| **Executive Desk / Executive Table** | `9` | `Executive Table` | Match & Link to ID 9 |
| **2 Person Workstation** | `10` | `2 Person Workstation` | Match & Link to ID 10 |
| **3 Person Workstation** | `14` | `3 Person Workstation` | Match & Link to ID 14 |
| **4 Person Workstation** | `13` | `4 Person Workstation` | Match & Link to ID 13 |
| **6 Person Workstation** | `16` | `6 Person Workstation` | Match & Link to ID 16 |
| **8 Person Workstation** | `19` | `8 Person Workstation` | Match & Link to ID 19 |

---

## 5. Migration Readiness Conclusion

1. **Table Coverage:** 7 out of 7 required tables exist (100%).
2. **Column Compatibility:** All target columns used by `import-make-catalog.cjs` exist on TrueNAS.
3. **Foreign Key Integrity:** All relational parent tables exist.
4. **Data Isolation:** Zero schema migrations are necessary or permitted against TrueNAS.

**Schema Readiness Verdict:** 🟢 **READY FOR IMPORT**

