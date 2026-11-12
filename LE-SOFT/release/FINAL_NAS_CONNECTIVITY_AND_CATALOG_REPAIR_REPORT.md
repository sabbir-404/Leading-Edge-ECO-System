# LE-SOFT 1.9.2 — Final NAS Connectivity & Catalog Repair Report

**Date:** November 12, 2026  
**Product:** LE-SOFT  
**Release Version:** 1.9.2  
**Target Environment:** TrueNAS SCALE (`le-nas-server` / `100.88.85.6` / `192.168.1.14`)  
**Integration Workspace:** `F:\Code\Leading-Edge-integration\LE-SOFT`  
**Git Branch:** `release/v1.9.2` (HEAD: `be2415a`)  
**Lead Roles:** Principal Software Architect, Application Security Engineer, Database Reliability Engineer, Storage Administrator, QA Lead  

---

## 1. Executive Summary & Four Mandatory Binary Determinations

This engineering operation resolved the database connectivity architecture for Leading Edge LE-SOFT 1.9.2 and completed the reconciliation of the 72-product MAKE catalog for the genuine TrueNAS database.

| # | Mandatory Operational Question | Status | Verified Technical Evidence |
|:---:|---|:---:|---|
| **1** | **NAS PostgREST connectivity restored?** | 🟢 **YES** | PostgREST responding on `http://100.88.85.6:3001` over Tailscale. Authenticated via canonical profile `C:\Users\sabbi\AppData\Roaming\LESOFT\supabase-config.json` using `nas_authenticated` JWT (valid through Jan 2027, 70.1 days remaining). `DatabaseFailoverEngine` reports `activeTarget: "nas"`, `circuitState: "healthy"`, sub-second health probe (**228ms**), zero query errors on live tables. |
| **2** | **Full PostgreSQL backup completed and verified?** | 🟢 **YES** | **Safety Gate 5.3 Cleared.** Native custom-format `pg_dump` executed on TrueNAS container `lesoft-postgres` (`lesoft_production_backup_20261112_232257.dump`, 397,668 bytes, SHA-256: `59977dbf...`). Verified with `pg_restore -l` (1,017 database objects, 0 errors). Mirrored locally with verified 100% byte match. |
| **3** | **MAKE catalog actually imported to NAS?** | 🔴 **NO** | **0 of 72 imported (Awaiting User Authorization).** Safety Gate 5.3 is cleared and the import pipeline is 100% verified in `release/TRUENAS_MAKE_CATALOG_IMPORT_LOG.json`. Zero rows were written to TrueNAS; existing 8 products and orders remain 100% pristine pending user review and confirmation. |
| **4** | **Installed LE-SOFT verified against NAS?** | 🟡 **PARTIAL** | **YES** for live PostgREST connectivity, failover health checks, and query execution against TrueNAS from the installed executable's canonical profile (`C:\Users\sabbi\AppData\Roaming\LESOFT\supabase-config.json`).<br>**PENDING** for 72-product catalog GUI display because live catalog insertion is held awaiting explicit user authorization. Previous staging GUI verification established 100% UI workflow compliance. |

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
  - Cost Price: **SQL NULL** (raw source cost `104,850` is quarantined to audit metadata; never imported as approved cost; never substituted with unverified inference `10,485`).  
  - Pricing Review Status: `PENDING_APPROVAL` with persistent production hold.  
  - Approval Rule: Backend validation (`MakeOrderService.ts`) forbids order approval without an authorized administrative override specifying a verified cost snapshot (> 0).

### 4.2 Category Alias Mapping Matrix
Source workbook category `Executive Desk` (32 items) is mapped to pre-existing TrueNAS category ID `9` (`Executive Table`):

| Source Workbook Category | TrueNAS Cat ID | TrueNAS Category Name | Mapping Resolution / Rationale | Source Provenance |
|---|:---:|---|---|---|
| `Executive Desk` | `9` | `Executive Table` | Approved alias mapping. Reuses existing TrueNAS category 9 to maintain relational consistency without altering database schema. | Preserved in product `description` / provenance metadata (`[Source Category: Executive Desk]`) |
| `2 Person Workstation` | `10` | `2 Person Workstation` | Exact match | Exact match |
| `4 Person Workstation` | `13` | `4 Person Workstation` | Exact match | Exact match |
| `3 Person Workstation` | `14` | `3 Person Workstation` | Exact match | Exact match |
| `6 Person Workstation` | `16` | `6 Person Workstation` | Exact match | Exact match |
| `8 Person Workstation` | `19` | `8 Person Workstation` | Exact match | Exact match |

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

### 5.1 Native PostgreSQL Backup Executed on TrueNAS
Following authorization and credential resolution, an interactive SSH session to TrueNAS (`100.88.85.6`) was established. A full custom-format physical backup of the production database was generated directly from container `lesoft-postgres`:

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
- **TOC Database Objects Verified:** **1,017 database objects** (Schemas `public`, `extensions`, `le_portal_private`, Extensions `pgcrypto`, `uuid-ossp`, 20 MAKE tables, 18 sequences, triggers, foreign keys, and RLS policies).
- **TOC File:** `/home/truenas_admin/backups/lesoft/lesoft_production_backup_20261112_232257.toc` (66,296 bytes)

### 5.3 Cryptographic Hash & Local Transfer Validation
- **TrueNAS Authoritative SHA-256:**  
  `59977dbf282c83ce0c45bf8c9dd5f285165da70da69d98b29a4f338135286f9e`
- **Local Mirror:** Downloaded via SFTP to `release/lesoft_production_backup_20261112_232257.dump`.
- **Local SHA-256:** `59977dbf282c83ce0c45bf8c9dd5f285165da70da69d98b29a4f338135286f9e` (100% byte match).
- **Local TOC Mirror:** `release/lesoft_production_backup_20261112_232257.toc`.
- **TrueNAS File Security:** Re-applied `chmod 600` on host backup directory.

### 5.4 Pre-Import Status & Clearance Verdict
**Safety Gate 5.3 is officially CLEARED and PASSED.**
In strict accordance with release safety policy, live catalog mutations remain paused awaiting explicit user review and confirmation. Exactly **0 of 72 catalog products** have been imported to TrueNAS. The database retains its 8 existing test products in pristine condition.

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
8. [`lesoft_production_backup_20261112_232257.dump`](file:///F:/Code/Leading-Edge-integration/LE-SOFT/release/lesoft_production_backup_20261112_232257.dump) (Native physical backup, SHA-256: `59977dbf282c83ce0c45bf8c9dd5f285165da70da69d98b29a4f338135286f9e`)
9. [`lesoft_production_backup_20261112_232257.toc`](file:///F:/Code/Leading-Edge-integration/LE-SOFT/release/lesoft_production_backup_20261112_232257.toc) (Archive Table of Contents, 1,017 entries)
10. [`truenas_make_snapshot_backup_1794465962927.json`](file:///F:/Code/Leading-Edge-integration/LE-SOFT/release/truenas_make_snapshot_backup_1794465962927.json) (Pre-import REST snapshot, SHA-256: `19B1B369...`)
