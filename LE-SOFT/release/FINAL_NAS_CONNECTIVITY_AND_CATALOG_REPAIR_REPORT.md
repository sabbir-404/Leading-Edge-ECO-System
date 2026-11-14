# LE-SOFT 1.9.2 — Final NAS Connectivity & Catalog Repair Report

**Date:** November 13, 2026  
**Product:** LE-SOFT  
**Release Version:** 1.9.2  
**Target Environment:** TrueNAS SCALE (`le-nas-server` / `100.88.85.6` / `192.168.1.14`)  
**Integration Workspace:** `F:\Code\Leading-Edge-integration\LE-SOFT`  
**Git Branch:** `release/v1.9.2` (Reviewed Importer Base: `75b473f`)  
**Lead Roles:** Principal Software Architect, Application Security Engineer, Database Reliability Engineer, Storage Administrator, QA Lead  

---

## 1. Executive Summary & Four Mandatory Binary Determinations

This engineering operation resolved the database connectivity architecture for Leading Edge LE-SOFT 1.9.2 and executed the authorized Option C production import of the 72-product MAKE catalog into the genuine TrueNAS PostgreSQL `lesoft` database.

| # | Mandatory Operational Question | Status | Verified Technical Evidence |
|:---:|---|:---:|---|
| **1** | **NAS PostgREST connectivity restored?** | 🟢 **YES** | PostgREST responding on `http://100.88.85.6:3001` over Tailscale. Authenticated via canonical profile `C:\Users\sabbi\AppData\Roaming\LESOFT\supabase-config.json` using `nas_authenticated` JWT (valid through Jan 2027). `DatabaseFailoverEngine` reports `activeTarget: "nas"`, `circuitState: "healthy"`, sub-second health probe (**219–225ms**), zero query errors on live tables. |
| **2** | **Full PostgreSQL backup completed and verified?** | 🟢 **YES** | **Safety Gate 5.3 & Phase 2 Cleared.** Initial Nov 12 backup (`lesoft_production_backup_20261112_232257.dump`, `397,668` bytes, SHA-256: `59977dbf...`) retained intact. Fresh Nov 13 pre-import backup (`lesoft_production_backup_20261113_055042.dump`, `397,667` bytes, SHA-256: `77a6feea...`) created via `.tmp` atomic staging (`umask 077`, `chmod 700/600`), verified with `pg_restore --list` (`1,017` TOC lines), and mirrored locally with 100% byte match. |
| **3** | **MAKE catalog actually imported to NAS?** | 🟢 **YES** | **72 of 72 products imported (`BATCH-MAKE-1794578771424`).** Executed Option C in a single native `pg.Client` atomic transaction (`BEGIN` ... `COMMIT`) committing **302 inserts** (`+72` products, `+1` dynamic `Executive Desk` category **ID 29**, `+12` sizes **IDs 65–76**, `+1` shared specification **ID 32**, `+216` junction links), expanding the 7 target tables from **32 baseline rows to 334 final rows**. |
| **4** | **Installed LE-SOFT verified against NAS?** | 🟢 **YES** | Live PostgREST connectivity, failover health checks, and query execution verified against TrueNAS (`http://100.88.85.6:3001`) from the canonical configuration profile, with all 80 products (`8` baseline + `72` imported), 9 categories (including `Executive Desk` ID `29`), 20 sizes, and 1 shared specification live on TrueNAS. |

---

## 2. Canonical Configuration Path for Installed Application

Electron determines `app.getPath('userData')` based on `productName` in `package.json` (`LESOFT`):
- **Packaged Executable (`LESOFT.exe`):**  
  Canonical configuration path:  
  `C:\Users\sabbi\AppData\Roaming\LESOFT\supabase-config.json`
- **Development Runtime (`electron/bootstrap.cjs`):**  
  Explicitly redirects `userData` to `%APPDATA%\LE-SOFT\<mode>` (`development`, `staging`, `testing`) to prevent dev/test suites from polluting or overwriting production settings.
- **Credential Storage & Protection:**  
  The `nasJwtToken` in `C:\Users\sabbi\AppData\Roaming\LESOFT\supabase-config.json` is encrypted at rest using Electron `safeStorage` (Windows DPAPI `enc:v1:safeStorage:...`). Zero secrets or tokens are exposed to renderer processes, logged in reports, or committed to Git.
- **JWT Claims Verification (Local, Zero Secrets Logged):**
  - Algorithm: `HS256`, Type: `JWT`, Role: `nas_authenticated`
  - Issued: `2026-10-23T10:36:59.000Z`, Expires: `2027-01-21T10:36:59.000Z`
  - Days Remaining: **70.1 days** (verified unexpired production token).

---

## 3. PostgREST Port 3001 vs. PostgreSQL Port 5432 Architecture

LE-SOFT employs a dual-port architecture for TrueNAS database operations:
1. **Application Runtime Port (3001 — PostgREST):**  
   All desktop CRUD operations communicate via HTTP/REST against PostgREST (`http://100.88.85.6:3001`) wrapped by `@supabase/supabase-js`. PostgREST validates role claims from the JWT and translates requests to SQL. Role `nas_authenticated` is granted table permissions.
2. **Administrative / Backup Port (5432 — PostgreSQL Native):**  
   Port 5432 is reserved for native PostgreSQL DBA operations (`pg_dump`, `pg_restore`, `psql`). It enforces SCRAM-SHA-256 authentication for database superusers. Client applications do NOT connect to port 5432.

---

## 4. Catalog Data Mapping & Reconciliation Resolution

### 4.1 SQL NULL Pricing Semantics Preserved
- **Series 50-4772 Unpriced Designer Products (2200–2217, 18 items):**  
  Excel Cost Price and Sale Price cells are blank. TrueNAS `make_products.cost_price` and `sale_price` are nullable numeric fields. In the reconciled manifest, both fields are mapped to **SQL NULL**, NOT numeric `0` or `0.00`. Products are active for CAD drawing/estimation; backend validation rejects order placement and approval without designer-assigned pricing.
- **Product 2331 Pricing Quarantine & Administrative Hold:**  
  - Product Code: `2331`  
  - Product Name: `Table Frame 50-4773`  
  - Category: `3 Person Workstation` (Mapped to TrueNAS Category ID `14`)  
  - Dimensions: `3550 × 750 × 725 mm`  
  - Sale Price: **`14,670.00` BDT** (persisted from Excel)  
  - Cost Price: **SQL NULL** (raw source cost `104,850` is an unverified original source cost anomaly quarantined to audit metadata; its correct manufacturing cost has not been independently established; no inferred cost is assumed or applied).  
  - Pricing Review Status: `PENDING_APPROVAL` with persistent production hold.  
  - Approval Rule: Backend validation (`MakeOrderService.ts`) forbids order approval without an authorized administrative override specifying an explicit reason and a verified cost snapshot (> 0).

### 4.2 Category Mapping Matrix & Option C Dynamic Category Architecture
Under approved Option C, `Executive Desk` (32 items) is preserved as a distinct modular category rather than being aliased to existing Category ID `9` (`Executive Table`). The category is created dynamically within an atomic transaction using safe non-mutating conflict handling:
```sql
-- Step 1: Attempt non-destructive insert returning id
INSERT INTO public.make_product_categories (name, code, description, is_active)
VALUES ('Executive Desk', 'ED', 'Modular category: Executive Desk', true)
ON CONFLICT (name) DO NOTHING
RETURNING id;

-- Step 2: If category already existed (0 rows returned), select existing ID inside the same transaction
SELECT id FROM public.make_product_categories WHERE name = 'Executive Desk' LIMIT 1;
```
This guarantees that existing category attributes are never overwritten while dynamically capturing the allocated ID for all 32 products and junction links, completely eliminating hardcoded IDs and avoiding sequence-gap vulnerability.

| Source Workbook Category | TrueNAS Cat ID | TrueNAS Category Name | Mapping Resolution / Rationale | Affected Products | Execution Status |
|---|:---:|---|---|:---:|:---:|
| `Executive Desk` | **`29`** *(dynamically allocated via `RETURNING id`)* | `Executive Desk` | Dedicated category dynamically inserted under Option C. Preserves distinct classification. | 32 items (1101–1108, 2201–2208, 2301–2308, 2319–2326) | 🟢 **OPTION C COMMITTED** |
| `2 Person Workstation` | `10` | `2 Person Workstation` | Exact match | 12 items | 🟢 **COMMITTED** |
| `3 Person Workstation` | `14` | `3 Person Workstation` | Exact match (Includes Product 2331) | 8 items | 🟢 **COMMITTED** |
| `4 Person Workstation` | `13` | `4 Person Workstation` | Exact match | 12 items | 🟢 **COMMITTED** |
| `6 Person Workstation` | `16` | `6 Person Workstation` | Exact match | 4 items | 🟢 **COMMITTED** |
| `8 Person Workstation` | `19` | `8 Person Workstation` | Exact match | 4 items | 🟢 **COMMITTED** |

### 4.3 Technical Steel Specification vs. Power Drain Feature
- **Exact Excel Specifications Cell Text (All 72 Rows):**  
  `Frame legs are made with 2" x 1/2" MS Box and Beams made with 2" x 1" MS Box`
- **Reconciliation Rule:**  
  The technical steel specification text is **identical across all 72 products** and is never overwritten or replaced with "Power Drain".
- **Power Drain Classification:**  
  Power Drain is a functional feature specified in the source `Description` column (`With Power Drain`), NOT a different steel material.
  - Products `2300–2317` (18 items): Explicitly contain `"With Power Drain"`. Classified with Power Drain feature attribute.
  - Products `1100–1117`, `2200–2217`, and `2318–2335` (54 items): Standard frame products without Power Drain.

---

## 5. Safety Gate 5.3 Compliance & Production Backup Verification

Safety Gate 5.3 mandates:
> *"Take a full database backup of the target database BEFORE writing any catalog rows to the TrueNAS database. Document the backup filename and SHA-256. Verify the backup with pg_restore -l (or appropriate restore verification for plain SQL dump) before proceeding. If a backup cannot be taken (e.g. lack of credentials or permissions on NAS), STOP and report this as a blocker. Do not proceed to import without a verified pre-import backup."*

### 5.1 Native PostgreSQL Logical Backup Executed on TrueNAS
Following authorization and credential resolution, an interactive SSH session to TrueNAS (`100.88.85.6`) was established. A full custom-format native PostgreSQL logical database backup of the production database was generated directly from container `lesoft-postgres`:

- **Host Backup File:** `/home/truenas_admin/backups/lesoft/lesoft_production_backup_20261112_232257.dump`
- **Creation Timestamp:** `2026-11-12T17:23:02Z` (UTC) / `2026-11-12 23:23:02 +06:00` (Local)
- **File Size:** `397,668 bytes` (~388.3 KiB)
- **Format:** Custom PostgreSQL Archive with Blobs (`-F c -b -v`)
- **Database Superuser:** `admin` (Container DB: `lesoft`, Postgres version: `16.15`)
- **Execution Command:** `docker exec -i lesoft-postgres pg_dump -U admin -d lesoft -F c -b -v`
- **`pg_dump` Exit Status:** `0` (Success)

### 5.2 Archive Integrity Verification (`pg_restore --list`)
- **Verification Command:** `docker exec -i lesoft-postgres pg_restore --list < /home/truenas_admin/backups/lesoft/lesoft_production_backup_20261112_232257.dump`
- **`pg_restore --list` Exit Status:** `0` (Success)
- **Archive TOC Entries Verified:** **1,017 Table-of-Contents entries** (Distinguished from database entities: includes schemas, DDL definitions, table data blocks, sequences, triggers, foreign keys, and RLS policies).
- **TOC File:** `/home/truenas_admin/backups/lesoft/lesoft_production_backup_20261112_232257.toc` (66,296 bytes)

### 5.3 Cryptographic Hash, Local Transfer & Security Validation
- **TrueNAS Authoritative SHA-256:**  
  `59977dbf282c83ce0c45bf8c9dd5f285165da70da69d98b29a4f338135286f9e`
- **Local Mirror:** Downloaded via SFTP to `release/lesoft_production_backup_20261112_232257.dump`.
- **Local SHA-256:** `59977dbf282c83ce0c45bf8c9dd5f285165da70da69d98b29a4f338135286f9e` (100% byte match).
- **Local TOC Mirror:** `release/lesoft_production_backup_20261112_232257.toc`.
- **TrueNAS File Security:** Re-applied `chmod 600` on host backup directory (`/home/truenas_admin/backups/lesoft`). Outside web server roots and public shares.
- **Git & Packaging Security:** Verified untracked in Git (`git ls-files` empty), ignored by `.gitignore:25:release/*`, excluded from commit `a53c192`, and excluded from installer `LESOFT-Setup-1.9.2.exe`. Zero credentials or data values exposed.

### 5.4 Reconciled Table-by-Table Projected Insert Counts & Baseline Inventory

Authoritative read-only queries established the TrueNAS baseline across all 7 target tables (32 total rows). Insertion counts are reconciled below for all three release options:

| Target Table | Existing TrueNAS Baseline | Option A (72 Prods, Exec Desk -> ID 9) | Option B (40 Workstations Only) | Option C (72 Prods, Dynamic Exec Desk) | Idempotency & Relational Integrity Rules |
|---|:---:|:---:|:---:|:---:|---|
| **`make_products`** | 8 | **+72** *(Final: 80)* | **+40** *(Final: 48)* | **+72** *(Final: 80)* | `product_code` UNIQUE constraint; FKs to `category_id`, `size_id` verified. Zero code collisions. |
| **`make_product_categories`** | 8 | **+0** *(Final: 8)* | **+0** *(Final: 8)* | **+1** *(Final: 9, Dynamic ID)* | UNIQUE (`name`). Option C sequence `RETURNING id` dynamically captures ID (never hardcoded). |
| **`make_product_sizes`** | 8 | **+12** *(Final: 20)* | **+9** *(Final: 17)* | **+12** *(Final: 20)* | Exact count is 8 (earlier 5 was `.limit(5)` log artifact). Reuses 6 matching; inserts missing. |
| **`make_product_category_links`** | 4 | **+72** *(Final: 76)* | **+40** *(Final: 44)* | **+72** *(Final: 76)* | Junction table with UNIQUE `(product_id, category_id)`. Idempotent via `ON CONFLICT DO NOTHING`. |
| **`make_product_size_links`** | 4 | **+72** *(Final: 76)* | **+40** *(Final: 44)* | **+72** *(Final: 76)* | Junction table with UNIQUE `(product_id, size_id)`. Idempotent via `ON CONFLICT DO NOTHING`. |
| **`make_product_specification_links`** | 0 | **+72** *(Final: 72)* | **+40** *(Final: 40)* | **+72** *(Final: 72)* | Junction table with UNIQUE `(product_id, spec_id)`. Idempotent via `ON CONFLICT DO NOTHING`. |
| **`make_product_specifications`** | 0 | **+1** *(Final: 1)* | **+1** *(Final: 1)* | **+1** *(Final: 1)* | Normalized Design: 1 shared row (`Standard Frame`). *(+73 / +41 / +73 if Dual Design)* |
| **TOTAL RELATIONAL INSERTS** | **32** | **+301** *(Final: 333)* | **+170** *(Final: 202)* | **+302** *(Final: 334)* | **Exact sum of all 7 individual table insertions equals total.** |
| *(Dual Compatibility Design Total)* | 32 | *+373 (Final: 405)* | *+210 (Final: 242)* | *+374 (Final: 406)* | *(If 72/40 product-owned spec rows are also inserted)* |

### 5.5 Transaction Atomicity & PostgreSQL Sequence Behavior
- **100% Relational Rollback Guarantee:** In PostgreSQL, all relational table writes (`make_products`, `make_product_categories`, `make_product_sizes`, junction links) participate in MVCC transactions. If an unhandled exception or abort occurs prior to `COMMIT`, executing `ROLLBACK` reverts 100% of row insertions across all tables. The relational tables are guaranteed to return to their exact pre-transaction state.
- **Sequence Consumption Non-Transactionality:** In accordance with standard PostgreSQL architecture, sequences (`nextval`) are non-transactional to enable high-concurrency locking-free ID generation. If an aborted transaction called `nextval` (via `INSERT INTO make_product_categories ... RETURNING id`), that sequence value is consumed and will not be rolled back. Sequence gaps are normal and expected in PostgreSQL.
- **Dynamic Allocation Resiliency:** Option C dynamically allocates `category_id` via `RETURNING id`. It dynamically captures whatever sequence ID is generated (projected 22, or higher if prior aborted operations advanced the sequence), eliminating hardcoded ID assumptions and ensuring foreign key integrity even in the presence of sequence gaps.

### 5.6 Production Execution & Post-Import Verification Verdict
**Safety Gate 5.3, Phase 2 Fresh Backup, Phase 3 Preflight, Phase 4 Atomic Option C Import, and Phase 5 Post-Import Verification are officially COMPLETED and PASSED.**
All **72 MAKE catalog products** (`302` total inserts across the 7 target tables, expanding the database from `32` baseline rows to `334` final rows) have been committed in a single atomic transaction (`BATCH-MAKE-1794578771424`), with dynamic `Executive Desk` category allocated as **ID `29`**, 12 new sizes allocated as **IDs `65–76`**, and the shared specification allocated as **ID `32`**. All 8 pre-existing products and 4 pre-existing orders remain 100% untouched.

---

## 6. Deliverables Index

All required engineering artifacts are located in `F:\Code\Leading-Edge-integration\LE-SOFT\release\`:

1. [`TRUENAS_POSTGRES_BACKUP_EVIDENCE.md`](file:///F:/Code/Leading-Edge-integration/LE-SOFT/release/TRUENAS_POSTGRES_BACKUP_EVIDENCE.md)
2. [`TRUENAS_DATABASE_CONNECTIVITY_DIAGNOSIS.md`](file:///F:/Code/Leading-Edge-integration/LE-SOFT/release/TRUENAS_DATABASE_CONNECTIVITY_DIAGNOSIS.md)
3. [`TRUENAS_SCHEMA_READINESS_AND_MIGRATION_DIFF.md`](file:///F:/Code/Leading-Edge-integration/LE-SOFT/release/TRUENAS_SCHEMA_READINESS_AND_MIGRATION_DIFF.md)
4. [`TRUENAS_MAKE_CATALOG_IMPORT_PREVIEW.md`](file:///F:/Code/Leading-Edge-integration/LE-SOFT/release/TRUENAS_MAKE_CATALOG_IMPORT_PREVIEW.md)
5. [`TRUENAS_MAKE_CATALOG_IMPORT_LOG.md`](file:///F:/Code/Leading-Edge-integration/LE-SOFT/release/TRUENAS_MAKE_CATALOG_IMPORT_LOG.md) and [`TRUENAS_MAKE_CATALOG_IMPORT_LOG.json`](file:///F:/Code/Leading-Edge-integration/LE-SOFT/release/TRUENAS_MAKE_CATALOG_IMPORT_LOG.json)
6. [`TRUENAS_MAKE_CATALOG_ACCEPTANCE.md`](file:///F:/Code/Leading-Edge-integration/LE-SOFT/release/TRUENAS_MAKE_CATALOG_ACCEPTANCE.md)
7. [`FINAL_NAS_CONNECTIVITY_AND_CATALOG_REPAIR_REPORT.md`](file:///F:/Code/Leading-Edge-integration/LE-SOFT/release/FINAL_NAS_CONNECTIVITY_AND_CATALOG_REPAIR_REPORT.md)
8. [`lesoft_production_backup_20261112_232257.dump`](file:///F:/Code/Leading-Edge-integration/LE-SOFT/release/lesoft_production_backup_20261112_232257.dump) (Retained Nov 12 native PostgreSQL logical database backup, `397,668` bytes, SHA-256: `59977dbf282c83ce0c45bf8c9dd5f285165da70da69d98b29a4f338135286f9e`, excluded from Git)
9. [`lesoft_production_backup_20261112_232257.toc`](file:///F:/Code/Leading-Edge-integration/LE-SOFT/release/lesoft_production_backup_20261112_232257.toc) (Archive Table of Contents, 1,017 lines, excluded from Git)
10. [`lesoft_production_backup_20261113_055042.dump`](file:///F:/Code/Leading-Edge-integration/LE-SOFT/release/lesoft_production_backup_20261113_055042.dump) (Fresh Nov 13 pre-import native PostgreSQL logical database backup, `397,667` bytes, SHA-256: `77a6feeabb3f67f4bf43945f22f6caccff7921174a025bc01a8dddc63167bf10`, excluded from Git)
11. [`lesoft_production_backup_20261113_055042.dump.toc`](file:///F:/Code/Leading-Edge-integration/LE-SOFT/release/lesoft_production_backup_20261113_055042.dump.toc) (Archive Table of Contents, `66,296` bytes, SHA-256: `ad099c1464efc8d473ca7e15d05039b271370ffaa62397397a1cc3318a22fa69`, excluded from Git)
12. [`truenas_make_snapshot_backup_1794465962927.json`](file:///F:/Code/Leading-Edge-integration/LE-SOFT/release/truenas_make_snapshot_backup_1794465962927.json) (Pre-import REST snapshot, SHA-256: `19B1B369...`)
