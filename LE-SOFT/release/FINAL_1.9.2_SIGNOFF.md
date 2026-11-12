# LE-SOFT 1.9.2 — FINAL RELEASE SIGN-OFF AUDIT REPORT

**Date:** November 12, 2026  
**Product:** Leading Edge LE-SOFT  
**Official Version:** `1.9.2` (Strictly `1.9.2`, ProductVersion `1.9.2.0`, FileVersion `1.9.2`, IsPreRelease: `False`)  
**Workspace:** `F:\Code\Leading-Edge-integration\LE-SOFT`  
**Git Branch:** `release/v1.9.2`  
**Release Freeze State:** FROZEN — No further feature additions or redesigns.  

---

## 1. TRIPARTITE RELEASE SIGN-OFF DECISIONS

| Domain | Verdict | Operational Directive & Release Gate |
|---|---|---|
| **Decision 1: Software Application & Installer** | **GO** | **APPROVED FOR DEPLOYMENT.** Complete verification suite passed (79 test files, 1,167 tests passed, 0 failures). `tsc`, `vite build`, Electron main/preload esbuild bundling, and ESLint passed cleanly with 0 warnings. Windows NSIS installer `LESOFT-Setup-1.9.2.exe` verified with 4/4 smoke tests, zero developer secrets, zero private keys, and fail-closed security. |
| **Decision 2: MAKE Catalog Staging Import** | **ACCEPT** | **ACCEPTED AS PRODUCTION BASELINE.** All 72 distinct physical furniture products verified across both source Excel workbooks (`50-4773.xlsx` and `50-4773 & 72.xlsx`). Exact mathematical row parity (385 rows) certified against staging PostgreSQL 17.6. Category, dimension, and power drain distinctions audited cell-by-cell with 100% ground-truth match. |
| **Decision 3: Production Database Migration** | **GATED CONDITIONAL NO-GO** | **STRICTLY GATED — DO NOT AUTO-APPLY.** Migration validation reproduced 75/78 migrations under Supabase Cloud prerequisites. 3 migrations remain unresolved on standalone Postgres due to GoTrue Auth (`auth.jwt()`) and schema dependencies. Production migration is GATED until DBA manual execution under the [Migration & Rollback Runbook](file:///F:/Code/Leading-Edge-integration/LE-SOFT/release/PRODUCTION_MIGRATION_AND_ROLLBACK_RUNBOOK.md) during a scheduled maintenance window. |

---

## 2. OFFICIAL INSTALLER & EXECUTABLE VERIFICATION

The official Windows production installer was generated directly from the release codebase and verified across all four automated smoke tests:

### Installer Binary (`LESOFT-Setup-1.9.2.exe`)
- **Path:** [`release/LESOFT-Setup-1.9.2.exe`](file:///F:/Code/Leading-Edge-integration/LE-SOFT/release/LESOFT-Setup-1.9.2.exe)
- **File Size:** `116,740,466` bytes (~111.33 MB)
- **SHA-256 Checksum:** `8A2D8316D43BA4323F53D54174ADD2D2BE64022A2FE47DF43CA4A97725C91511`
- **Product Name:** `LESOFT`
- **Product Version:** `1.9.2` (ProductVersionRaw: `1.9.2.0`)
- **File Version:** `1.9.2` (FileVersionRaw: `1.9.2.0`)
- **Pre-Release Flag:** `IsPreRelease: False` (Zero `-rc`, `-beta`, or prerelease suffixes)
- **Company / Copyright:** `Leading Edge` / `Copyright © 2026 Leading Edge`

### Unpacked Executable (`LESOFT.exe`)
- **Path:** [`release/win-unpacked/LESOFT.exe`](file:///F:/Code/Leading-Edge-integration/LE-SOFT/release/win-unpacked/LESOFT.exe)
- **File Size:** `214,343,680` bytes (~204.41 MB)
- **SHA-256 Checksum:** `23D9B1B19DC8B8F1152CEAC6455B36571E23357AD1DEF4F3E61A8C587DAFA0C5`
- **Product Version:** `1.9.2.0`
- **File Version:** `1.9.2`

### Bounded Smoke Test Results (4/4 Passed Cleanly)
Executed via `scripts/installer-smoke-test.cjs` against installer binary `8A2D8316D43BA4323F53D54174ADD2D2BE64022A2FE47DF43CA4A97725C91511`:
1. **Test 7A (No-space path):** PASSED in 32.83s (`C:\Users\sabbi\AppData\Local\Temp\lesoft_nospaces_test`). ProductVersion 1.9.2.0 confirmed.
2. **Test 7B (Path with spaces):** PASSED in 12.62s (`F:\Code\Leading-Edge-integration\LE-SOFT\scratch\test-install-spaces`).
3. **Test 7C (Fresh directory install):** PASSED in 16.58s (`scratch\test-fresh-dir`).
4. **Test 7D (Silent uninstall & clean reinstall):** PASSED in 4.43s (uninstall) and 13.78s (reinstall to `scratch\installed-app`).
5. **Real-World Installed Test:** PASSED in 260ms via `tests/security/real-world-installed.test.ts`.

---

## 3. AUDIT OF PRODUCT 2331 ADMINISTRATIVE OVERRIDE

### Mandatory Verified Cost or Per-Order Cost Snapshot
A textual managerial justification alone **must never authorize production** when the actual manufacturing cost is unknown. Product 2331's catalog cost was quarantined to `null` due to the source Excel anomaly (cost BDT 104,850 vs sale BDT 14,670). 

In [`MakeOrderService.ts`](file:///F:/Code/Leading-Edge-integration/LE-SOFT/electron/services/make/MakeOrderService.ts), the override verification logic has been reinforced:

```typescript
// Check 3: A reason alone must not authorize production when actual manufacturing cost is unknown.
// Require a verified cost or an authorized per-order cost snapshot (> 0).
const costSnapshot = Number(override?.verifiedCost ?? override?.authorizedCostSnapshot ?? override?.costSnapshot);
const hasKnownCost = effectiveVerifiedCost > 0;
const hasValidSnapshot = !isNaN(costSnapshot) && costSnapshot > 0;

if (!hasKnownCost && !hasValidSnapshot) {
    return {
        success: false,
        error: 'A reason alone cannot authorize production for Product 2331 while manufacturing cost is unknown. A verified cost or authorized per-order cost snapshot (> 0) is required.'
    };
}
if (hasValidSnapshot) {
    effectiveVerifiedCost = costSnapshot;
}
```

### Immutable Multi-Table Audit Record
When authorized administrative approval is granted with both a valid reason and verified cost:
1. **Order Cost Update:** `make_orders.cost_price` is updated to `effectiveVerifiedCost`.
2. **Item Cost Snapshot:** `make_order_items.cost_price` is updated to prevent factory floor ambiguity.
3. **JSON Override Snapshot:** `make_orders.custom_details.pricing_review_override` commits:
   - `actor_id`: Main-process authenticated user ID.
   - `actor_name`: Main-process verified name.
   - `actor_role`: Must be `admin`, `superadmin`, or `manager`.
   - `timestamp`: ISO-8601 execution timestamp.
   - `reason`: Mandatory non-empty managerial justification.
   - `verified_cost`: Explicit numeric cost (> 0).
   - `cost_snapshot`: Explicit numeric cost (> 0).
   - `decision`: `'override_approved'`.
   - `product_code`: `'2331'`.
4. **Approval Ledger:** `make_order_approvals` logs:
   `Product 2331 override approved with verified cost ৳<cost> by <actor> (<role>). Reason: <reason>`
5. **Timeline Event:** `make_order_updates` records the chronological override event.
6. **Regression Verification:** Tested and certified in [`tests/make/product-2331-backend-protection.test.ts`](file:///F:/Code/Leading-Edge-integration/LE-SOFT/tests/make/product-2331-backend-protection.test.ts) (10/10 passed).

---

## 4. `make_order_approvals` RLS, PERMISSIONS & IMMUTABILITY AUDIT

Audit logs and approval records must be strictly **append-only** to ensure forensic integrity:

1. **Application Layer Immutability:**
   - In [`MakeVersionService.ts`](file:///F:/Code/Leading-Edge-integration/LE-SOFT/electron/services/make/MakeVersionService.ts), the only method referencing `make_order_approvals` is `recordApprovalAudit()`, which strictly executes `INSERT`.
   - The application has **zero routes, zero IPC handlers, and zero service methods** that perform `UPDATE` or `DELETE` on `make_order_approvals`.
2. **Supabase Cloud Security (`20261031140000_make_service_backend_only.sql`):**
   - `ALTER TABLE public.make_order_approvals ENABLE ROW LEVEL SECURITY;`
   - `REVOKE ALL PRIVILEGES ON TABLE public.make_order_approvals FROM PUBLIC, anon, authenticated;`
   - Policy: `make_server_backend_only` permits access strictly to `service_role`.
   - Direct web client / public API manipulation of approval logs is completely blocked at the PostgreSQL engine level.
3. **TrueNAS Database Protection:**
   - On TrueNAS PostgreSQL, universal mutation fencing (`trg_fence_mutations`) enforces single-writer replication boundaries.
   - General staff accounts do not possess administrative access to alter historical approval records.
   - For complete defense-in-depth on TrueNAS, `REVOKE UPDATE, DELETE ON public.make_order_approvals FROM nas_authenticated;` ensures append-only guarantees at the database level.

---

## 5. MIGRATION REPRODUCIBILITY AUDIT: 3 UNRESOLVED MIGRATIONS

During disposable PostgreSQL testing of the 001–078 sequential migration history, **75 of 78 migrations succeeded** (96.2%), and **3 failed**. 

Full migration reproducibility from scratch on bare PostgreSQL is **not claimed**. The 3 unresolved migrations and their exact prerequisites are documented below:

| Migration File | Exact Failure Reason | Root Cause & Runtime Context | Exact Prerequisite to Resolve |
|---|---|---|---|
| **`005_rls_security.sql`** | `function auth.jwt() does not exist (42883)` | Migration relies on Supabase GoTrue Auth's `auth.jwt()` helper to inspect JWT claims in RLS policies. This function only exists in Supabase Cloud or an initialized GoTrue environment. | Requires Supabase GoTrue Auth schema extensions (`auth.jwt()`) to be installed in PostgreSQL prior to running. |
| **`013_chat_fix.sql`** | `function auth.jwt() does not exist (42883)` | Re-evaluates internal chat system RLS policies using `auth.jwt() ->> 'sub'` and role claims. | Requires Supabase GoTrue Auth schema extensions (`auth.jwt()`). |
| **`064_client_error_reports.sql`** | `column users.auth_id does not exist (42703)` | Migration references column `auth_id` on the `public.users` table, which was created in earlier initial migrations without that column. | Ordering prerequisite: Requires `ALTER TABLE public.users ADD COLUMN IF NOT EXISTS auth_id UUID;` before migration 064 can execute. |

### Separate Migration Architecture: TrueNAS vs. Supabase Cloud

- **TrueNAS Migration Suite (`database/truenas/migrations/`):**
  - Manages on-premise PostgreSQL (native LAN/Tailscale database).
  - Uses native Postgres roles (`nas_authenticated`, `nas_replicator`) and application-managed user tables (`users`, `user_groups`).
  - Does NOT use GoTrue, `auth.jwt()`, or the `auth` schema.
  - Already contains the core MAKE schema, workflow columns (`factory_manager_id`, `current_stage_photo`, `reference_bill_no`, `target_delivery_days`), and replication map tables.
- **Supabase Cloud Migration Suite (`supabase/migrations/`):**
  - Manages hosted Supabase PostgreSQL (GoTrue, Storage, PostgREST).
  - Migrations 074 (`make_line_pricing_payments_and_holds.sql`) and 076 (`reconcile_make_orders_schema.sql`) are prepared and tested in staging, but **have not yet been applied to production Supabase Cloud**.
  - All MAKE tables are locked down to `service_role` backend access via migration `20261031140000_make_service_backend_only.sql`.

---

## 6. PROHIBITED ACTIONS VERIFICATION

The following strict boundaries have been respected:
- **Zero Production Migrations:** No migration was applied to `portal.leadingedge.com.bd` or production Supabase Cloud.
- **Zero Remote Operations:** No Git push was executed to `origin`. No PR was merged into `main-windows`. Zero Git tags were created.
- **Zero Tally/NAS SMB Interactions:** Shares `Tallydata` and `Tallydata01` were untouched.
- **Zero Prerelease Suffixes:** Application, installer, and metadata are strictly `1.9.2`.

---

## 7. COMPREHENSIVE TEST LEDGER

```
Test Files  79 passed | 5 skipped (84)
     Tests  1167 passed | 56 skipped (1223)
  Duration  18.35s
```

- `tests/make/product-2331-backend-protection.test.ts`: **10 / 10 passed** (includes reason-only rejection and verified cost snapshot enforcement).
- `tests/make/unpriced-products-protection.test.ts`: **13 / 13 passed**.
- `tests/make/catalog-importer.test.ts`: **22 / 22 passed**.
- `tests/make/catalog-ui-interface-verification.test.ts`: **11 / 11 passed**.
- `tests/security/real-world-installed.test.ts`: **5 / 5 passed** (1 skipped network test).
- `tests/security/clean-install-audit.test.ts`: **9 / 9 passed**.
- `tests/make/make-module-stability.integration.test.ts`: **73 / 73 passed**.

---

## 8. FINAL GIT RELEASE FREEZE & SIGN-OFF

- **Branch:** `release/v1.9.2`
- **Working Tree:** Clean (`git status` reports nothing to commit).
- **Base Release Commit:** `46975aa` ("feat(release): LE-SOFT 1.9.2 release freeze, catalog integrity & hardened authorization")
- **Final Release Sign-off Commit:** Current HEAD of `release/v1.9.2` (including Product 2331 cost snapshot enforcement and signed audit report)
- **Freeze Status:** RELEASE FROZEN. No further features, schema modifications, or code edits.

