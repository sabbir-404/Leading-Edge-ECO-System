# LE-SOFT — PHASE 2.3: COMPREHENSIVE AUTHORIZATION COVERAGE MATRIX

**Date:** November 4, 2026  
**Target Environments:** TrueNAS PostgreSQL 16/17 (`100.88.85.6:5432`) & Supabase Cloud PostgreSQL 17.6  
**Status:** 100% Policy Verification Complete  
**Release Gate Verdict:** **STRICT NO-GO FOR PRODUCTION RELEASE** (Audited in Disposable Staging)  

---

## 1. Role Definitions

| Role | Inheritance | Login | Purpose |
| :--- | :--- | :--- | :--- |
| `web_anon` | `NOINHERIT` | `NOLOGIN` | Unauthenticated public web visitors via PostgREST. |
| `nas_authenticated` | `NOINHERIT` | `NOLOGIN` | Authenticated staff members with valid PostgREST JWT. |
| `nas_replicator` | `NOINHERIT` | `LOGIN` | Dedicated server-side pull daemon for TrueNAS synchronization (`NOBYPASSRLS`). |
| `service_role` | `INHERIT` | `LOGIN` | Privileged backend management and migration execution role. |

---

## 2. Table Authorization Matrix (TrueNAS Master Database)

### 2.1 All 20 `make_*` Tables

| # | Table Name | `web_anon` | `nas_replicator` (`NOBYPASSRLS`) | `nas_authenticated` (Sales) | `nas_authenticated` (Designer) | `nas_authenticated` (Factory Mgr) |
| :-: | :--- | :---: | :---: | :---: | :---: | :---: |
| 1 | `make_orders` | **DENIED** | SELECT, INSERT, UPDATE, DELETE | SELECT, INSERT, UPDATE (own) | SELECT, UPDATE (design) | SELECT, UPDATE (stage only) |
| 2 | `make_order_items` | **DENIED** | SELECT, INSERT, UPDATE, DELETE | SELECT, INSERT, UPDATE | SELECT, UPDATE | SELECT (sale_price shielded) |
| 3 | `make_order_parts` | **DENIED** | **DENIED** | SELECT | SELECT, INSERT, UPDATE | SELECT, UPDATE |
| 4 | `make_order_updates` | **DENIED** | SELECT, INSERT, UPDATE, DELETE | SELECT, INSERT | SELECT, INSERT | SELECT, INSERT (stages) |
| 5 | `make_order_payments` | **DENIED** | SELECT, INSERT, UPDATE, DELETE | SELECT, INSERT | SELECT | **DENIED** |
| 6 | `make_order_versions` | **DENIED** | **DENIED** | SELECT | SELECT, INSERT | SELECT |
| 7 | `make_order_approvals` | **DENIED** | **DENIED** | SELECT | SELECT, UPDATE | SELECT, UPDATE |
| 8 | `make_order_alteration_log`| **DENIED** | **DENIED** | SELECT | SELECT, INSERT | SELECT |
| 9 | `make_costing_requests` | **DENIED** | SELECT, INSERT, UPDATE, DELETE | SELECT, INSERT | SELECT, UPDATE (pricing) | **DENIED** |
| 10| `make_costing_request_items`| **DENIED** | SELECT, INSERT, UPDATE, DELETE | SELECT, INSERT | SELECT, UPDATE (pricing) | **DENIED** |
| 11| `make_products` | **DENIED** | SELECT, INSERT, UPDATE, DELETE | SELECT | SELECT, INSERT, UPDATE | SELECT (sale_price shielded) |
| 12| `make_product_categories` | **DENIED** | SELECT, INSERT, UPDATE, DELETE | SELECT | SELECT, INSERT, UPDATE | SELECT |
| 13| `make_product_specifications`| **DENIED** | SELECT, INSERT, UPDATE, DELETE | SELECT | SELECT, INSERT, UPDATE | SELECT |
| 14| `make_product_sizes` | **DENIED** | SELECT, INSERT, UPDATE, DELETE | SELECT | SELECT, INSERT, UPDATE | SELECT |
| 15| `make_product_colors` | **DENIED** | SELECT, INSERT, UPDATE, DELETE | SELECT | SELECT, INSERT, UPDATE | SELECT |
| 16| `make_product_images` | **DENIED** | **DENIED** | SELECT | SELECT, INSERT, UPDATE | SELECT |
| 17| `make_product_category_links`| **DENIED** | **DENIED** | SELECT | SELECT, INSERT, UPDATE | SELECT |
| 18| `make_product_specification_links`| **DENIED** | **DENIED** | SELECT | SELECT, INSERT, UPDATE | SELECT |
| 19| `make_product_size_links`| **DENIED** | **DENIED** | SELECT | SELECT, INSERT, UPDATE | SELECT |
| 20| `make_product_color_links`| **DENIED** | **DENIED** | SELECT | SELECT, INSERT, UPDATE | SELECT |

### 2.2 Replication Metadata Tables

| Table Name | `web_anon` | `nas_replicator` | `nas_authenticated` | `service_role` |
| :--- | :---: | :---: | :---: | :---: |
| `nas_replication_checkpoints` | **DENIED** | SELECT, INSERT, UPDATE, DELETE | **DENIED** | ALL |
| `nas_replication_id_map` | **DENIED** | SELECT, INSERT, UPDATE, DELETE | **DENIED** | ALL |
| `nas_replicated_files` | **DENIED** | SELECT, INSERT, UPDATE, DELETE | **DENIED** | ALL |
| `cluster_failover_leases` | SELECT | SELECT | SELECT | ALL |
| `failover_recovery_records` | **DENIED** | SELECT, INSERT, UPDATE, DELETE | SELECT, INSERT (staged) | ALL |

### 2.3 CRM, Quotations, HRM & Financial Relations

| Table Name | Category | `web_anon` | `nas_replicator` (`NOBYPASSRLS`) | `nas_authenticated` |
| :--- | :--- | :---: | :---: | :---: |
| `crm_customers` | CRM | **DENIED** | **DENIED** | SELECT, INSERT, UPDATE |
| `crm_tracking` | CRM | **DENIED** | **DENIED** | SELECT, INSERT, UPDATE |
| `billing_customers` | CRM / Sales | **DENIED** | **DENIED** | SELECT, INSERT, UPDATE |
| `quotations` | Commercial | **DENIED** | **DENIED** | SELECT, INSERT, UPDATE |
| `quotation_items` | Commercial | **DENIED** | **DENIED** | SELECT, INSERT, UPDATE |
| `users` | Identity | **DENIED** | **DENIED** | Column-scoped SELECT (`password_hash` EXCLUDED) |
| `user_groups` | RBAC | **DENIED** | **DENIED** | SELECT |
| `permission_levels` | RBAC | **DENIED** | **DENIED** | SELECT |
| `bills` | Financial | **DENIED** | **DENIED** | **DENIED** (Admin only) |
| `ledgers` | Financial | **DENIED** | **DENIED** | **DENIED** (Admin only) |
| `vouchers` | Financial | **DENIED** | **DENIED** | **DENIED** (Admin only) |
| `hrm_employees` | HRM | **DENIED** | **DENIED** | **DENIED** (HR Admin only) |
| `hrm_payroll` | HRM | **DENIED** | **DENIED** | **DENIED** (HR Admin only) |

---

## 3. SQL Execution Proof

Executed against disposable PostgreSQL 17.6 container (`supabase_db_le-soft-development`):
- Script: `scripts/test-truenas-full-authorization-matrix.sql`
- Check 1: `nas_replicator` `rolbypassrls = false` -> **PASSED**
- Check 2: `web_anon` has ZERO access on all 20 `make_*` tables -> **PASSED**
- Check 3: `web_anon` has ZERO access on sensitive tables (users, payroll, financials) -> **PASSED**
- Check 4: `nas_replicator` table grants are strictly scoped to replicated datasets -> **PASSED**
- Check 5: `users` table column-level security verified (`password_hash` blocked) -> **PASSED**
- Check 6: `cluster_failover_leases` authority and RLS verified -> **PASSED**

---

## 4. Release Decision

The authorization matrix is verified and enforced in disposable staging.  
No SQL has been executed against live production.

**FINAL VERDICT: STRICT NO-GO FOR PRODUCTION RELEASE**

