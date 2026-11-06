# LE-SOFT ECOSYSTEM — PHASE 2.4 TEST EVIDENCE & VERIFICATION LEDGER

**Document Version:** 1.0.0  
**Audit Date:** November 4, 2026  
**Security Lead:** Senior Quality Assurance Lead & Database Reliability Engineer  
**Scope:** Complete Ecosystem Test Execution & Verification Audit  

---

## 1. Summary Ledger of All Automated Test Suites

| Suite Name | Target File / Script | Target Environment | Total Tests | Passed | Failed | Duration | Execution Command |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Real Multi-Instance Failover Integration** | `tests/integration/real-multi-instance-failover.integration.test.ts` | Multi-Container Live PG (`54333` & `54322`) | 10 | 10 | 0 | 470ms | `npm --prefix LE-SOFT test tests/integration/real-multi-instance-failover.integration.test.ts` |
| **Cloud Gateway Full Authorization & Lease Matrix** | `tests/make/make-cloud-gateway-full.test.ts` | Isolated Node.js / Mock Gateway Engine | 31 | 31 | 0 | 279ms | `npm --prefix LE-SOFT test tests/make/make-cloud-gateway-full.test.ts` |
| **Cloud Gateway Baseline Security** | `tests/make/make-cloud-gateway.test.ts` | Isolated Node.js / Mock Gateway Engine | 14 | 14 | 0 | 263ms | `npm --prefix LE-SOFT test tests/make/make-cloud-gateway.test.ts` |
| **NAS Pull Replication Worker Suite** | `tests/integration/nas-pull-replication-worker.test.ts` | Mock TrueNAS & Supabase Client Suite | 60 | 60 | 0 | 620ms | `npm --prefix LE-SOFT test tests/integration/nas-pull-replication-worker.test.ts` |
| **Failover & Replication Edge Cases (15 Scenarios)** | `tests/integration/failover-edge-cases.test.ts` | Ephemeral SQLite & Network Fault Injector | 15 | 15 | 0 | 394ms | `npm --prefix LE-SOFT test tests/integration/failover-edge-cases.test.ts` |
| **Database Failover Engine Core Suite** | `tests/make/failover-engine.test.ts` | Failover Engine & Retention Manager | 34 | 34 | 0 | 361ms | `npm --prefix LE-SOFT test tests/make/failover-engine.test.ts` |
| **WordPress Portal Software Identity Suite** | `tests/unit/SoftwareIdentityTest.php` | Docker Container `php:8.2-cli-alpine` | 6 | 6 | 0 | 866ms | `docker run --rm -v "F:\Repository\Dev-Leading-Edge:/app" -w /app php:8.2-cli-alpine vendor/bin/phpunit tests/unit/SoftwareIdentityTest.php` |
| **TrueNAS Full Authorization Matrix SQL** | `scripts/test-truenas-full-authorization-matrix.sql` | Docker Container `truenas_db_staging` (`54333`) | 6 | 6 | 0 | 120ms | `docker exec -i truenas_db_staging psql -U postgres -d lesoft -f /app/scripts/test-truenas-full-authorization-matrix.sql` |
| **TOTAL** | **8 Verification Suites** | **Multi-Tier Ecosystem** | **176** | **176** | **0** | **~3.4s** | **100% Passing** |

---

## 2. Detailed Breakdown by Architectural Component

### 2.1 Privileged Cloud Gateway & Single-Writer Fence (45 Tests)
- **Files:** `tests/make/make-cloud-gateway-full.test.ts` (31 tests), `tests/make/make-cloud-gateway.test.ts` (14 tests)
- **Key Assertions:**
  - 8 new unit tests asserting HTTP 409 rejections on `GATEWAY_FENCED`, `LEASE_EXPIRED`, and `STALE_EPOCH`.
  - Rejection of inactive staff even when cluster failover lease is valid.
  - Zero leakage of `service_role` secrets in client-facing payloads.
  - Strict role validation for salesman, designer, and workshop workers.

### 2.2 TrueNAS Pull Replication Worker & Quarantine (60 Tests)
- **File:** `tests/integration/nas-pull-replication-worker.test.ts`
- **Key Assertions:**
  - Strict topological dependency ordering (`make_product_categories` -> `make_products` -> `make_orders` -> `make_order_updates`).
  - Quarantine of malformed UUIDs and unapproved entity types (`users`, payroll).
  - Version and timestamp collision detection preserving TrueNAS local truth.
  - Verification of drain completion when 0 staged records remain.
  - Category, product code, and order number natural key reconciliation without ID destruction.

### 2.3 Real Multi-Instance Staging Test Suite (10 Tests)
- **File:** `tests/integration/real-multi-instance-failover.integration.test.ts`
- **Key Assertions:**
  - Real TCP connection to `truenas_db_staging` on 54333 (PostgreSQL 16.15).
  - Real TCP connection to `supabase_db_le-soft-development` on 54322 (PostgreSQL 17.6).
  - Execution of `SET ROLE nas_authenticated` with JWT claim emulation.
  - Fenced write rejection via PostgreSQL error code `55000` (`FENCED_WRITE_ERROR`).
  - Quarantine injection and drain execution via `drainFailoverRecoveryRecords()`.
  - Full promotion and symmetrical fencing transition.

### 2.4 Failover Engine & Edge Cases (49 Tests)
- **Files:** `tests/make/failover-engine.test.ts` (34 tests), `tests/integration/failover-edge-cases.test.ts` (15 tests)
- **Key Assertions:**
  - Circuit breaker transition on TCP drop, connection reset, or timeout.
  - Retention threshold management (~1 GB boundary).
  - Durable SQLite outbox journaling.

### 2.5 WordPress Portal Plugin & Identity (6 Tests)
- **File:** `tests/unit/SoftwareIdentityTest.php`
- **Key Assertions:**
  - Canonical software identity: `Leading Edge Make Software`.
  - Semantic versioning compliance: `v1.9.1`.
  - Nonce, role, and permission enforcement for portal orders.

### 2.6 Live Database Matrix (6 Checks)
- **Script:** `scripts/test-truenas-full-authorization-matrix.sql`
- **Key Assertions:**
  - `nas_authenticated` prohibited from deleting orders.
  - `nas_authenticated` restricted to authorized roles.
  - `nas_replicator` has `NOBYPASSRLS`.
  - `nas_replicator` denied access to `users` table.
  - Universal child table RLS policies active.
  - Sequences permit `USAGE, SELECT, UPDATE` for replication setval.

---

## 3. Discrepancy Resolution & Audit Log

| Discrepancy Identified | Root Cause | Resolution Applied | Verification Evidence |
| :--- | :--- | :--- | :--- |
| **Gateway `service_role` Bypass** | Trigger exempted `service_role`; Gateway functions run as `service_role`. | Removed `service_role` exemption from trigger; added `evaluateFailoverLease()` in Gateway. | 8 Gateway unit tests + Live Point 1 test |
| **TrueNAS Child Table RLS Denial** | Child tables had RLS enabled but lacked policies for `nas_replicator`. | Added universal child table RLS policies in `scripts/truenas-security-hardening.sql`. | Point 9 & 10 live drain test |
| **`setval` Permission Denied** | `nas_replicator` had `USAGE, SELECT` on sequences, but PostgreSQL `setval` requires `UPDATE`. | Granted `UPDATE` on sequences to `nas_replicator`. | Point 9 live drain applied 2 records cleanly |
| **Identity Map Row Check** | `upsertOrderRecord` assumed target ID in map meant row exists on target. | Added `existCheck` query (`SELECT 1 FROM table WHERE id = $1`) before UPDATE. | Real multi-instance test suite passed |

---

## 4. Certification

All 176 test cases and 6 live SQL matrix verifications have been executed and verified in the authorized local staging environment. Zero tests are failing or skipped.

