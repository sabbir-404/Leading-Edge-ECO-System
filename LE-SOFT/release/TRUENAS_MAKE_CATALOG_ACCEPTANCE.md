# LE-SOFT 1.9.2 — TrueNAS MAKE Catalog Acceptance & Verification Report

**Date:** November 13, 2026  
**Product:** LE-SOFT 1.9.2  
**Target Environment:** TrueNAS PostgreSQL (`100.88.85.6:3001` via PostgREST / `100.88.85.6:5432` via SSH Loopback Bridge)  
**Workspace:** `F:\Code\Leading-Edge-integration\LE-SOFT`  
**Overall Acceptance:** 
- **TrueNAS Database Connectivity:** 🟢 **ACCEPTED (GO)**
- **Safety Gate 5.3 & Phase 2 Pre-Import Backups:** 🟢 **PASSED & SATISFIED (GO)**
- **TrueNAS MAKE Catalog Import (Option C):** 🟢 **COMPLETED & VERIFIED (302 INSERTS COMMITTED -> 334 FINAL ROWS)**

---

## 1. Acceptance Criteria Evaluation Matrix

| ID | Verification Requirement | TrueNAS Database Status | Acceptance Verdict | Evidence Reference |
|:---:|---|---|:---:|---|
| **AC-01** | **Physical & Network Reachability** | `100.88.85.6` reachable over Tailscale; port 5432 confirmed unreachable from public internet (`150.228.135.32`) and excluded from Cloudflare Tunnel ingress | 🟢 **PASS** | `TRUENAS_DATABASE_CONNECTIVITY_DIAGNOSIS.md` |
| **AC-02** | **Desktop Application Connectivity** | `DatabaseFailoverEngine.checkNasConnectivity()` succeeds; `verifyAndRecoverNas()` probes in 219–225ms | 🟢 **PASS** | `tests/truenas/truenas-live-connectivity.test.ts` |
| **AC-03** | **Failover Engine State Machine** | Circuit breaker is `healthy`, `activeTarget: "nas"`, `connectionTier: "nas_public"`, `isNasReachable: true` | 🟢 **PASS** | `tests/truenas/truenas-live-connectivity.test.ts` |
| **AC-04** | **Schema Readiness on TrueNAS** | All 7 required tables exist with primary keys, foreign keys, and matching columns | 🟢 **PASS** | `TRUENAS_SCHEMA_READINESS_AND_MIGRATION_DIFF.md` |
| **AC-05** | **Zero Migration Policy** | No Supabase Cloud migrations (001–078) applied to TrueNAS; existing schema preserved | 🟢 **PASS** | `TRUENAS_SCHEMA_READINESS_AND_MIGRATION_DIFF.md` |
| **AC-06** | **Product Code Non-Collision & Import** | All 72 catalog codes (`1100–1117`, `2200–2217`, `2300–2335`) inserted once (`8` baseline -> `80` final); 8 existing test products preserved | 🟢 **PASS** | `TRUENAS_MAKE_CATALOG_IMPORT_LOG.json` |
| **AC-07** | **Category Integrity & Dynamic ID Allocation** | Option C executed: `Executive Desk` dynamically created via `INSERT ... ON CONFLICT (name) DO NOTHING RETURNING id` as **ID `29`** (`8` baseline -> `9` final). All 32 `Executive Desk` products linked to ID `29` (0 on ID `9`). 40 Workstation products linked to IDs `10, 13, 14, 16, 19`. | 🟢 **PASS** | `TRUENAS_MAKE_CATALOG_IMPORT_LOG.md` |
| **AC-08** | **Product 2331 Classification** | Inserted as `id = 109`, Category: `3 Person Workstation` (ID `14`), Size ID `72` (`3550×750×725 mm`), Sale: `14,670.00` BDT, Cost: `NULL`; raw source cost (`104,850`) quarantined in audit provenance only; 0 orders created | 🟢 **PASS** | `TRUENAS_MAKE_CATALOG_IMPORT_LOG.json` |
| **AC-09** | **Unpriced Products (2200–2217)** | All 18 products from 50-4772 inserted with `cost_price IS NULL AND sale_price IS NULL`, active for designer workflow | 🟢 **PASS** | `TRUENAS_MAKE_CATALOG_IMPORT_LOG.json` |
| **AC-10** | **Technical Specification & Power Drain** | Shared steel frame specification (`ID 32`, `SPEC-MS-BOX-TUBE`) linked to all 72 items via `make_product_specification_links`; Power Drain classified via Description on `2300–2317` | 🟢 **PASS** | `TRUENAS_MAKE_CATALOG_IMPORT_LOG.json` |
| **AC-11** | **Safety Gate 5.3 & Fresh Pre-Import Backups** | Nov 12 backup (`lesoft_production_backup_20261112_232257.dump`, SHA-256: `59977dbf...`) retained intact; fresh Nov 13 backup (`lesoft_production_backup_20261113_055042.dump`, `397,667` bytes, SHA-256: `77a6feea...`) verified with `pg_restore --list` and mirrored locally | 🟢 **PASS** | `TRUENAS_POSTGRES_BACKUP_EVIDENCE.md` |
| **AC-12** | **Atomic Transaction & Post-Import Verification** | All 302 inserts committed in a single `pg.Client` transaction (`BEGIN`/`COMMIT`); Phase 5 verified all 334 final rows across 7 tables with 0 orphans and 0 duplicate links | 🟢 **PASS** | `TRUENAS_MAKE_CATALOG_IMPORT_LOG.md` |

---

## 2. Desktop Application Live NAS Connectivity Acceptance

The application's connection to TrueNAS was independently verified through the compiled TypeScript engine pipeline:

1. **Canonical Configuration:** `C:\Users\sabbi\AppData\Roaming\LESOFT\supabase-config.json` populated with `http://100.88.85.6:3001` and authenticated `nasJwtToken`.
2. **Circuit Breaker Status:**
   ```json
   {
     "activeTarget": "nas",
     "circuitState": "healthy",
     "connectionTier": "nas_public",
     "activeNasUrl": "http://100.88.85.6:3001",
     "isNasReachable": true,
     "nasAuthorizationError": null,
     "latencyStats": {
       "lastLatencyMs": 225,
       "avgLatencyMs": 270
     }
   }
   ```
3. **Live Query Execution:** Non-mutating queries on `make_products`, `make_product_categories`, and `make_product_sizes` execute directly against TrueNAS with zero errors and sub-second latency.

---

## 3. Catalog Import Execution & Post-Import Verification Summary

### 3.1 Dual Pre-Import Backups Verified
1. **Retained Initial Backup (Nov 12):** `/home/truenas_admin/backups/lesoft/lesoft_production_backup_20261112_232257.dump` (`397,668` bytes, SHA-256: `59977dbf282c83ce0c45bf8c9dd5f285165da70da69d98b29a4f338135286f9e`).
2. **Fresh Immediate Pre-Import Backup (Nov 13):** `/home/truenas_admin/backups/lesoft/lesoft_production_backup_20261113_055042.dump` (`397,667` bytes, SHA-256: `77a6feeabb3f67f4bf43945f22f6caccff7921174a025bc01a8dddc63167bf10`), validated via `pg_restore --list` (`lesoft_production_backup_20261113_055042.dump.toc`, `66,296` bytes, SHA-256: `ad099c1464efc8d473ca7e15d05039b271370ffaa62397397a1cc3318a22fa69`).

### 3.2 Atomic Option C Execution & Final Database State (334 Total Rows)
- **Batch ID:** `BATCH-MAKE-1794578771424` (`COMPLETED` in `46.87s`)
- **Final Verified Table Counts:**
  - `make_products`: **80** (`8` baseline + `72` inserted)
  - `make_product_categories`: **9** (`8` baseline + `1` inserted: `Executive Desk` dynamically allocated as **ID `29`**)
  - `make_product_sizes`: **20** (`8` baseline + `12` inserted: **IDs `65–76`**; 6 existing dimensions `IDs 23, 24, 25, 27, 28, 29` reused)
  - `make_product_specifications`: **1** (`0` baseline + `1` inserted: **ID `32`**, `SPEC-MS-BOX-TUBE`)
  - `make_product_category_links`: **76** (`4` baseline + `72` inserted)
  - `make_product_size_links`: **76** (`4` baseline + `72` inserted)
  - `make_product_specification_links`: **72** (`0` baseline + `72` inserted)
  - **Total Final Rows:** **334** (`32` baseline + `302` committed inserts)
- **All 10 Post-Import Invariants Verified:** Confirmed via live read-only PostgreSQL queries against `lesoft-postgres` with zero discrepancies, zero orphan links, and 100% preservation of pre-existing products and orders.
