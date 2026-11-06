# LE-SOFT Ecosystem — Dual-Database Audit & Scale Assessment

**Document Path:** `ECOSYSTEM_AUDIT/DATABASE_AUDIT.md`  
**Date:** November 6, 2026 (Updated with Phase 2.5 Row-Locking Concurrency, DELETE Trigger Semantics, TRUNCATE Revocation & Phase 2.8 Verification)  
**Target Databases:**
- Operational Primary Master: TrueNAS PostgreSQL 16.x (`lesoft` on port 5432 / PostgREST port 3001 / `db.lenas.me`)
- Cloud Fallback & Mirror Target: Supabase Cloud PostgreSQL 17.6 (`ildkkgjrolcjijwfokek`)
- Embedded Local Storage: Local SQLite (`better-sqlite3`, `lesoft_durable_outbox.db`)
- Accounting Storage: TallyPrime ISAM (`.1800` engine on TrueNAS SMB)

---

## 1. Complete Inventory of MAKE & Replication Relations

The MAKE business module and replication subsystem utilize 40 core, catalog, and relationship tables across both PostgreSQL instances, all verified with active single-writer triggers:

| # | Table Name | TrueNAS Status | Supabase Cloud Status | Purpose | Single-Writer Trigger Active |
|---|---|:---:|:---:|---|:---:|
| 1 | `make_products` | Present | Present | Central custom and standard product catalog | Yes (Both Sides) |
| 2 | `make_product_categories` | Present | Present | Product categories and classifications | Yes (Both Sides) |
| 3 | `make_product_specifications` | Present | Present | Technical specs, wood types, and finishes | Yes (Both Sides) |
| 4 | `make_product_sizes` | Present | Present | Dimension models (length, width, height) | Yes (Both Sides) |
| 5 | `make_product_colors` | Present | Present | Fabric, paint, and finish swatch options | Yes (Both Sides) |
| 6 | `make_costing_requests` | Present | Present | Field salesman custom furniture quote requests | Yes (Both Sides) |
| 7 | `make_costing_request_items` | Present | Present | Line items within a costing request | Yes (Both Sides) |
| 8 | `make_costing_request_parts` | Present | Present | Manufacturing parts within costing request | Yes (Both Sides) |
| 9 | `make_costing_request_materials` | Present | Present | Raw material specifications for costing | Yes (Both Sides) |
| 10 | `make_costing_request_machining` | Present | Present | CNC and machining routing | Yes (Both Sides) |
| 11 | `make_costing_request_finishing` | Present | Present | Polish, paint, and finish details | Yes (Both Sides) |
| 12 | `make_costing_request_hardware` | Present | Present | Hinges, handles, slides, and fittings | Yes (Both Sides) |
| 13 | `make_costing_request_labour` | Present | Present | Carpentry and assembly labour cost | Yes (Both Sides) |
| 14 | `make_orders` | Present | Present | Authoritative manufacturing and sales orders | Yes (Both Sides) |
| 15 | `make_order_items` | Present | Present | Ordered line items, quantities, and pricing | Yes (Both Sides) |
| 16 | `make_order_parts` | Present | Present | Bill of materials and manufacturing components | Yes (Both Sides) |
| 17 | `make_order_updates` | Present | Present | Production stage timeline transitions and photos | Yes (Both Sides) |
| 18 | `make_order_payments` | Present | Present | Cash, bank, and mobile payment installments | Yes (Both Sides) |
| 19 | `make_order_approvals` | Present | Present | Multi-role approval audit trail (sales, designer, admin) | Yes (Both Sides) |
| 20 | `make_order_alteration_log` | Present | Present | Audit log of specific field alterations post-placement | Yes (Both Sides) |
| 21-40 | *Catalog, Options & Taxonomy Tables* | Present | Present | Dynamic furniture attributes, hardware, and fabrics | Yes (Both Sides) |
| 41 | `cluster_failover_leases` | Present | Present | Symmetrical single-writer fencing lease authority | Core FSM Registry |
| 42 | `failover_recovery_records` | Present | Present | Distinguishable failover mutation registry | Restricted Staging Table |
| 43 | `nas_replication_checkpoints` | Present | N/A | High-water mark timestamp tracker for pull worker | Internal Replica Table |
| 44 | `nas_replication_id_map` | Present | N/A | Natural key and integer ID translation mapping | Internal Replica Table |

---

## 2. Advanced Fencing Mechanics (Phase 2.5 & Phase 2.8)

### 2.1 DELETE Trigger Semantics & Return Rules
In PostgreSQL, row-level `BEFORE` triggers must return the appropriate record:
- **`BEFORE INSERT` or `BEFORE UPDATE`:** Must return `NEW`.
- **`BEFORE DELETE`:** Must return `OLD`. Returning `NEW` (which is `NULL` during a `DELETE` event) silently cancels row deletion, leading to zero rows affected without raising an error.
- **Verification:** Both `check_single_writer_fence()` and `check_truenas_writer_fence()` explicitly execute:
  ```sql
  IF TG_OP = 'DELETE' THEN
      RETURN OLD;
  ELSE
      RETURN NEW;
  END IF;
  ```
  Verified across all tables with 100% deletion assertion correctness.

### 2.2 Statement-Level TRUNCATE Protection
Row-level triggers do not fire on `TRUNCATE TABLE`. To ensure absolute data safety:
1. Revoked `TRUNCATE` privileges on all Make tables from all non-superuser roles (`PUBLIC`, `anon`, `authenticated`, `service_role`, `nas_authenticated`).
2. Attached statement-level triggers (`BEFORE TRUNCATE FOR EACH STATEMENT`) calling `check_single_writer_fence()` to abort any bulk deletion attempt during fenced states.

### 2.3 Transactional Row Locking (`FOR SHARE` vs `FOR UPDATE`)
To eliminate race conditions between in-flight business writes and failover lease transitions:
- Normal business transactions evaluate the fence with `SELECT ... FOR SHARE` on `cluster_failover_leases`.
- Administrative lease transitions execute `SELECT ... FOR UPDATE` or `UPDATE cluster_failover_leases`.
- **Guarantee:** A lease change cannot commit until all concurrently executing business transactions have either committed or aborted.

### 2.4 Forward Mirror Continuity (`ingest_truenas_mirror_record`)
Normal forward replication from TrueNAS to Supabase Cloud is mediated by the SECURITY DEFINER RPC `public.ingest_truenas_mirror_record(...)`:
- Hardened with `SET search_path = ''`.
- Validates the replication signature and applies records to cloud tables while client writes remain strictly fenced.
- Eliminates the single-writer chokehold on forward mirroring.

---

## 3. Staging Test Suite Verification

The dual-database architecture was exercised against the live staging cluster:
- `test-phase2_5-comprehensive.cjs`: **44/44 passed** (covering fencing triggers, delete semantics, lease takeovers).
- `audit-tables-catalogs.cjs`: **40/40 passed** (trigger attachment across all 40 Make relations).
- `audit-roles.cjs`: **11/11 passed** (role privilege boundaries and TRUNCATE revocation).
- `test-storage-http-api.cjs`: **9/9 passed** (S3 storage gateway signed URLs).
- **Total Database Checks:** **104 Passed / 0 Failed.**
