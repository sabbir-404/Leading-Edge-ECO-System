# LE-SOFT 1.9.2 — FINAL RELEASE FREEZE & INTEGRITY AUDIT REPORT

**Date:** November 11, 2026  
**Product:** Leading Edge LE-SOFT  
**Release Version:** `1.9.2` (Strictly `1.9.2`, ProductVersion `1.9.2.0`, FileVersion `1.9.2`)  
**Workspace:** `F:\Code\Leading-Edge-integration\LE-SOFT`  
**Git Branch:** `release/v1.9.2`  
**Base Commit:** `f71cb5a`  
**Final Freeze Commit:** `1b362d9034c20c121c48b84eac2f5139d545bee2` (HEAD: `1b362d9`)  
**Target Environment:** Windows 10/11 x64  

---

## EXECUTIVE SUMMARY & TRIPARTITE RELEASE DECISION

| Decision Domain | Status | Recommendation & Operational Gate |
|---|---|---|
| **1. Software Application & Installer** | **GO** | **APPROVED FOR DEPLOYMENT.** Complete test suite passed (79 test files, 1,166 tests passed, 0 failures). TypeScript checks, ESLint, and Vite bundling passed cleanly. Windows NSIS installer `LESOFT-Setup-1.9.2.exe` verified with 4/4 smoke tests passed, zero developer secrets, zero private keys, and fully hardened authorization guards. |
| **2. MAKE Catalog Staging Import** | **ACCEPT** | **ACCEPTED AS PRODUCTION BASELINE.** 72 distinct physical furniture products verified across both workbooks (`50-4773.xlsx` and `50-4773 & 72.xlsx`). Exact mathematical row parity (385 rows) verified against PostgreSQL 17.6. Category, dimension, and power drain distinctions audited cell-by-cell with 100% ground-truth match. |
| **3. Production Database Migration** | **GATED CONDITIONAL NO-GO** | **GATED — MANUAL DBA EXECUTION REQUIRED.** Migrations 001–078 contain Supabase Cloud dependencies (`auth` schema, `auth.jwt()`, and specific table prerequisites) that must not be auto-applied or executed without an authenticated staging smoke test on Supabase Cloud. Production database changes remain strictly gated under the Migration & Rollback Runbook. |

---

## 1. GROUND-TRUTH CATEGORY RECONCILIATION TABLE

### Product Code Audit: 2330, 2331, 2332
An exhaustive cell-by-cell inspection was performed comparing the original Excel workbooks (`50-4773.xlsx` and `50-4773 & 72.xlsx`) with the real PostgreSQL staging database (`lesoft_staging`).

| Product Code | Excel Workbook & Row | Excel Category | Excel Dimensions (mm) | DB Direct Category (`category`) | DB Category ID (`category_id`) | Junction Category Link (`make_product_categories`) | Parity Status |
|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| **2330** | `50-4773 & 72.xlsx` Row 50 | 6 Person Workstation | 3550 × 1150 × 725 | `6 Person Workstation` | `10` | `6 Person Workstation` (ID 10) | **MATCH (100%)** |
| **2331** | `50-4773 & 72.xlsx` Row 51 | 3 Person Workstation | 3550 × 750 × 725 | `3 Person Workstation` | `11` | `3 Person Workstation` (ID 11) | **MATCH (100%)** |
| **2332** | `50-4773 & 72.xlsx` Row 52 | 3 Person Workstation | 3550 × 550 × 725 | `3 Person Workstation` | `11` | `3 Person Workstation` (ID 11) | **MATCH (100%)** |

### Complete 72-Product Parity Summary
Automated reconciliation script `check_cat_size_parity.js` verified every single row of both source workbooks against `lesoft_staging`:
- **Total Products in Database:** 72 / 72
- **Missing Products:** 0
- **Category Mismatches:** 0
- **Size / Dimension Mismatches:** 0
- **Root Cause Analysis:** Product 2331 was **already correctly stored** as `"3 Person Workstation"` with `category_id: 11` in the database. The discrepancy originated from a typographical copy-paste error in a text display JSON block of a prior interim report, which has now been fully corrected and reconciled against ground truth.

---

## 2. ROW-COUNT DISCREPANCY RESOLUTION: EXACT MATHEMATICAL PROOF

### Explanation of 439 vs 385 Rows
A previous interim narrative recorded an ambiguous total of 439 rows while simultaneously stating 385 rows. A systematic audit of `lesoft_staging` resolved the exact mathematical reality:

The normalized relational schema architecture normalizes physical dimensions into shared dimension tuples:
- There are **18 unique physical sizes** in the catalog (IDs 19 through 36).
- Each size is shared across exactly 4 product models (e.g., standard frame, power drain variants, model 50-4773, and model 50-4772): $18 \times 4 = 72$ product links.
- The typo occurred when an interim table listed `make_product_sizes: 72` instead of `18`. 
- $385 + (72 - 18) = 385 + 54 = 439$. The figure 439 represented an un-deduplicated hypothetical sum where each product would have had its own private duplicate size row.

### Exact Certified Table Ledger (Staging PostgreSQL 17.6)
```sql
SELECT 
    'make_product_categories' AS tbl, COUNT(*) FROM public.make_product_categories
UNION ALL SELECT 'make_products', COUNT(*) FROM public.make_products
UNION ALL SELECT 'make_product_sizes', COUNT(*) FROM public.make_product_sizes
UNION ALL SELECT 'make_product_specifications', COUNT(*) FROM public.make_product_specifications
UNION ALL SELECT 'make_product_category_links', COUNT(*) FROM public.make_product_category_links
UNION ALL SELECT 'make_product_size_links', COUNT(*) FROM public.make_product_size_links
UNION ALL SELECT 'make_product_specification_links', COUNT(*) FROM public.make_product_specification_links;
```

| Relational Table | Row Count | Relational Architecture Role |
|---|:---:|---|
| `public.make_product_categories` | **6** | 6 primary furniture workstation categories (IDs 7–12) |
| `public.make_products` | **72** | 72 unique furniture products (codes 1100–1117, 2200–2217, 2300–2317, 2318–2335) |
| `public.make_product_sizes` | **18** | 18 distinct physical 3D dimension records (L × W × H) |
| `public.make_product_specifications` | **73** | 1 master template specification (ID 74) + 72 product-owned custom specs |
| `public.make_product_category_links` | **72** | 1-to-1 junction mapping each product to its category |
| `public.make_product_size_links` | **72** | Junction mapping each product to its shared physical size (4 products per size) |
| `public.make_product_specification_links` | **72** | Junction mapping each product to its specification |
| **TOTAL CATALOG RELATIONAL ROWS** | **385** | **MATHEMATICALLY EXACT & CERTIFIED** |

- **Distinct dimensional tuples in `make_product_sizes`:** 18 / 18 unique (0 duplicates).
- **Orphaned dimension records:** 0.
- **Orphaned junction links:** 0.

---

## 3. PRODUCT 2331 AUTHORIZATION SECURITY HARDENING

### Security Vulnerabilities Eliminated
1. **Rejection of Caller-Supplied Authority:**
   Previously, an IPC caller could theoretically pass `override: { authorizedBy: 'Manager' }` to attempt privilege escalation. In `MakeOrderService.ts`, caller-supplied `authorizedBy` or `role` parameters are completely disregarded.
2. **Main-Process Session Binding:**
   The backend service strictly binds authorization to `actorSession.role` validated from the main process authentication store:
   ```typescript
   const isAdminActor = ['admin', 'superadmin', 'manager'].includes(
       actorSession.role.toLowerCase().trim()
   );
   ```
3. **Mandatory Non-Empty Justification:**
   Overrides without an explicit, non-whitespace `overrideReason` are rejected with `MakeOrderValidationError: A non-empty managerial justification is required to override pending pricing review for Product 2331`.
4. **Environment-Agnostic Product Code Enforcement:**
   The guard does not rely on local serial primary keys (`product_id = 122`). It evaluates the immutable business code `'2331'` across order items and catalog lookups, ensuring full security across staging, production, and cloud mirrors.
5. **Immutable Multi-Table Audit Trail:**
   When an authorized manager approves Product 2331, an atomic audit trail is committed:
   - `make_orders.admin_approval_decision_by`: Actor ID / Name.
   - `make_orders.admin_approval_decision_at`: Timestamp.
   - `make_orders.admin_approval_notes`: Manager's justification.
   - `make_orders.custom_details.pricing_review_override`: JSON snapshot with actor ID, name, role, decision timestamp, reason, and product code `'2331'`.
   - `make_order_approvals`: Append-only audit record.
   - `make_order_updates`: Chronological event log.

---

## 4. PRODUCTION MIGRATION REPRODUCIBILITY AUDIT

An isolated, disposable PostgreSQL database (`lesoft_migration_test`) was created on PostgreSQL 17.6 to verify whether migrations 001–078 reproduce the staging schema without errors.

### Sequential Migration Results (001 to 078)
1. **Raw PostgreSQL Instance (Without Supabase Mocking):**
   - 48 succeeded, 30 failed.
   - Root cause: Supabase migrations assume the existence of Supabase's proprietary `auth` schema (`auth.users`, `auth.uid()`, `auth.jwt()`). Failing RLS on base tables caused cascading failures in downstream tables (e.g., `purchase_requisitions`, `customer_payments`).
2. **With Standard Supabase Environment Prerequisites:**
   - **75 passed** out of 78 (96.2% pass rate).
   - Only 3 failed due to Supabase Cloud runtime specifics:
     - `005_rls_security.sql`: `auth.jwt()` function call requires PostgREST JWT claims context.
     - `013_chat_fix.sql`: `auth.jwt()` reference.
     - `064_client_error_reports.sql`: `users.auth_id` column dependency on local user table.

### Provenance of the 26 `make_orders` Columns
An exact column-by-column provenance audit was conducted:
- **Migration 074 (`074_make_line_pricing_payments_and_holds.sql`):**
  Added **15 columns**: `discount_type`, `discount_value`, `discount_amount`, `final_price`, `money_received`, `amount_due`, `payment_status`, `production_hold`, `hold_reason`, `admin_approval_status`, `admin_approval_requested_by`, `admin_approval_requested_at`, `admin_approval_decision_by`, `admin_approval_decision_at`, `admin_approval_notes`.
  *Status:* Successfully reproduced and confirmed in staging.
- **Migration 076 (`076_reconcile_make_orders_schema.sql`):**
  Added **5 columns**: `factory_manager_id`, `factory_manager_name`, `current_stage_photo`, `reference_bill_no`, `target_delivery_days`.
  *Status:* Successfully reproduced and confirmed in staging.
- **Earlier Workflow Migrations (054, 058, 059, 061, 067):**
  Added workflow tracking columns: `target_delivery_date`, `requested_delivery_date`, `custom_details`, `invoice_attachment_urls`, `salesman_id`.
- **Note on `created_by`:** In the staging database, `created_by` is present. In the repository, it resides in timestamped migration `20261022131500_make_orders_created_by.sql`.
- **Disposable Database Cleanup:** Verified. `lesoft_migration_test` was cleanly terminated and dropped with 0 active connections.

---

## 5. COMPREHENSIVE TEST LEDGER

### Test Suite Execution Summary
Executed on Node.js v24.19.0, Vitest v4.1.10:

```
Test Files  79 passed | 5 skipped (84)
     Tests  1166 passed | 56 skipped (1222)
  Duration  16.62s
```

*Note on skipped tests:* 5 test suites (56 tests) test live remote Tailscale network connections and are safely skipped by design when operating in a sandboxed local environment.

### Specific Critical Suites Passed
- `tests/make/product-2331-backend-protection.test.ts`: **9 / 9 PASSED** (covers forged roles, invalid sessions, missing reasons, admin override, production ID handling).
- `tests/make/unpriced-products-protection.test.ts`: **13 / 13 PASSED** (covers Model 50-4772 unpriced order placement rejection).
- `tests/make/catalog-importer.test.ts`: **22 / 22 PASSED** (covers Excel parsing, conflict resolution, null preservation).
- `tests/make/catalog-ui-interface-verification.test.ts`: **11 / 11 PASSED** (covers search, filtering, category navigation).
- `tests/security/real-world-installed.test.ts`: **5 / 5 PASSED** (covers clean-install fail-closed behavior, zero secret leakage, safe storage).
- `tests/security/clean-install-audit.test.ts`: **9 / 9 PASSED**.
- `tests/make/make-module-stability.integration.test.ts`: **73 / 73 PASSED**.

---

## 6. FINAL BINARY PACKAGING & INSTALLER EVIDENCE

The official Windows installer was built using electron-builder v26.15.3 and NSIS:

- **Installer Path:** `F:\Code\Leading-Edge-integration\LE-SOFT\release\LESOFT-Setup-1.9.2.exe`
- **File Size:** `116,740,586` bytes (~111.33 MB)
- **SHA-256 Checksum:** `D9F17983BAA573AFAFC5D1840A6BE0BFC5B4CC403129CE5F5E0BB6E80C5FEFAA`
- **Product Name:** `LESOFT`
- **Product Version:** `1.9.2` (ProductVersionRaw: `1.9.2.0`)
- **File Version:** `1.9.2` (FileVersionRaw: `1.9.2.0`)
- **Pre-Release Flag:** `IsPreRelease: False` (Zero `-rc`, `-beta`, or prerelease suffixes)
- **Legal Copyright:** `Copyright © 2026 Leading Edge`

### Unpacked Executable Evidence
- **Binary Path:** `release\win-unpacked\LESOFT.exe`
- **File Size:** `214,343,680` bytes (~204.41 MB)
- **SHA-256 Checksum:** `23D9B1B19DC8B8F1152CEAC6455B36571E23357AD1DEF4F3E61A8C587DAFA0C5`
- **Product Version:** `1.9.2.0`

### Bounded Installer Smoke Test Results
All 4 automated NSIS smoke test suites executed and passed cleanly via `scripts/installer-smoke-test.cjs`:

1. **Test 7A (Install to path WITHOUT spaces):**
   - Target: `C:\Users\sabbi\AppData\Local\Temp\lesoft_nospaces_test`
   - Exit Code: `0` (Duration: 28.41s)
   - Status: **PASSED** (ProductVersion 1.9.2.0 confirmed)
2. **Test 7B (Install to path WITH spaces):**
   - Target: `F:\Code\Leading-Edge-integration\LE-SOFT\scratch\test-install-spaces`
   - Exit Code: `0` (Duration: 13.23s)
   - Status: **PASSED** (Spaces handled cleanly)
3. **Test 7C (Install to completely fresh directory):**
   - Target: `F:\Code\Leading-Edge-integration\LE-SOFT\scratch\test-fresh-dir`
   - Exit Code: `0` (Duration: 11.72s)
   - Status: **PASSED**
4. **Test 7D (Silent Uninstallation, Cleanup & Final Target Reinstall):**
   - Target: `F:\Code\Leading-Edge-integration\LE-SOFT\scratch\installed-app`
   - Exit Code: `0` (Uninstaller duration: 5.52s, Reinstall duration: 11.67s)
   - Status: **PASSED** (Full uninstallation and clean reinstallation verified)

---

## 7. RELEASE FREEZE VERIFICATION & NEXT ACTIONS

### Git Release State
- **Release Branch:** `release/v1.9.2`
- **Base Commit:** `f71cb5a`
- **Freeze Status:** FROZEN. No further feature modifications or schema edits.
- **Remote Operations:** Zero pushes to remote repository. Zero tags created. Zero merges into `main-windows` performed.

### Staging Database Status
- **Host:** `127.0.0.1:54322`
- **Database:** `lesoft_staging` (PostgreSQL 17.6)
- **Catalog Records:** 72 products, 385 relational rows. Intact, verified, and persistent.

### Production Deployment Gate Checklist
1. Distribute `LESOFT-Setup-1.9.2.exe` to customer/client workstations when authorized.
2. Follow `release/PRODUCTION_MIGRATION_AND_ROLLBACK_RUNBOOK.md` for applying migrations 074 and 076 to Supabase Cloud and TrueNAS PostgreSQL during scheduled maintenance window.
3. Keep TrueNAS SMB shares (`Tallydata`, `Tallydata01`) strictly protected and untouched.
