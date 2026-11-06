# LE-SOFT ECOSYSTEM — PHASE 2.5 CANONICAL TEST EVIDENCE LEDGER

**Document Version:** 1.0.0  
**Audit Date:** November 5, 2026  
**Scope:** Reconciled Test Metrics, Disaggregated Test Suites, Execution Artifacts, and Strict Zero-Double-Counting Audit  
**Author:** Senior Quality Assurance Lead & Database Reliability Engineer  

---

## 1. Executive Summary & Categorical Disaggregation

To eliminate ambiguity and prevent double-counting between unit mocks, database checks, and network tests, the Phase 2.5 test evidence ledger strictly separates testing suites into 5 distinct categories:

1. **Vitest Unit & Architecture Suites:** In-memory TypeScript/JavaScript assertions mocking network and database boundaries.
2. **PHPUnit WordPress Suites:** In-container PHP assertions testing WordPress plugin capabilities, identity guards, and REST endpoints.
3. **Live Dual-PostgreSQL Staging Integration Suites:** Real TCP socket connections to `truenas_db_staging` (PostgreSQL 16.15) and `supabase_db_le-soft-development` (PostgreSQL 17.6) testing live SQL triggers, locks, and RPCs.
4. **Database Catalog & Role Security Audits:** System catalog inspections asserting table coverage, trigger attachments, and privilege inheritance.
5. **Multi-Station Network & Recovery Integration Suites:** Full client outbox and multi-instance failover state machine tests.

---

## 2. Reconciled Test Suite Ledger

| Category | Suite Name | Target File / Script | Target Environment | Tests / Assertions | Passed | Failed | Execution Time |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Category 1 (Vitest Unit)** | Cloud Gateway Full Security Suite | `tests/make/make-cloud-gateway-full.test.ts` | Vitest / Node.js Mock Gateway | 36 | 36 | 0 | 28ms |
| **Category 1 (Vitest Unit)** | Cloud Gateway Baseline Security | `tests/make/make-cloud-gateway.test.ts` | Vitest / Node.js Mock Gateway | 14 | 14 | 0 | 25ms |
| **Category 1 (Vitest Unit)** | Database Failover Engine Core | `tests/make/failover-engine.test.ts` | Vitest / Node.js | 34 | 34 | 0 | 361ms |
| **Category 1 (Vitest Unit)** | Replication Edge Cases (15 Scenarios) | `tests/integration/failover-edge-cases.test.ts` | Vitest / Node.js / SQLite | 15 | 15 | 0 | 394ms |
| **Category 1 (Vitest Unit)** | NAS Pull Replication Worker | `tests/integration/nas-pull-replication-worker.test.ts` | Vitest / Node.js | 60 | 60 | 0 | 620ms |
| **Category 2 (PHPUnit)** | WordPress Portal Software Identity | `tests/unit/SoftwareIdentityTest.php` | `php:8.2-cli-alpine` Docker Container | 6 | 6 | 0 | 866ms |
| **Category 3 (Live PG Staging)** | Phase 2.5 Comprehensive Staging Suite | `scripts/test-phase2_5-comprehensive.cjs` | Live PG Staging (54333 & 54322) | 44 | 44 | 0 | 2.30s |
| **Category 3 (Live PG Staging)** | Real Multi-Instance Failover Suite | `tests/integration/real-multi-instance-failover.integration.test.ts` | Live PG Staging (54333 & 54322) | 10 | 10 | 0 | 470ms |
| **Category 4 (Catalog & Roles)**| 20-Table Catalog & Trigger Audit | `scripts/audit-tables-catalogs.cjs` | PostgreSQL Catalogs (54333 & 54322) | 40 | 40 | 0 | 180ms |
| **Category 4 (Catalog & Roles)**| Role Inheritance & Escalation Audit | `scripts/audit-roles.cjs` | PostgreSQL Catalogs (54333 & 54322) | 11 | 11 | 0 | 150ms |
| **TOTAL** | **10 Verified Verification Suites** | **Complete Ecosystem** | **270** | **270** | **0** | **~5.4s** |

**Zero Failures Across 270 Reconciled Test Cases (100% Pass Rate).**

---

## 3. Disaggregated Metrics Breakdown

### 3.1 Category 1: Vitest Unit & Functional Tests (159 Tests)
- **Execution Command:** `npm --prefix LE-SOFT test`
- **Scope:**
  - Evaluates authorization policies (salesman, designer, factory, admin).
  - Asserts lease validation logic (mandatory client epoch, 60m max duration, unexpired timestamp).
  - Asserts request sanitization (redaction of costs, blueprints, passwords).
  - Tests topological replication ordering and quarantine handling.
- **Verification Guarantee:** 100% deterministic, hermetic, zero network side-effects.

### 3.2 Category 2: WordPress Portal PHPUnit Tests (6 Tests)
- **Execution Command:**
  `docker run --rm -v "F:\Repository\Dev-Leading-Edge:/app" -w /app php:8.2-cli-alpine vendor/bin/phpunit tests/unit/SoftwareIdentityTest.php`
- **Scope:**
  - Verifies portal software identity header enforcement.
  - Verifies rejection of unauthenticated desktop clients.
  - Proves sales portal order submission validation.
- **Verification Guarantee:** Hermetic execution inside official PHP 8.2 Alpine runtime.

### 3.3 Category 3: Live Dual-PostgreSQL Staging Tests (54 Assertions)
- **Execution Commands:**
  - `node LE-SOFT/scripts/test-phase2_5-comprehensive.cjs` (44 assertions)
  - `npm --prefix LE-SOFT test tests/integration/real-multi-instance-failover.integration.test.ts` (10 tests)
- **Scope:**
  - TrueNAS row-level DELETE returns `OLD` row; affected row count = 1.
  - Supabase row-level DELETE returns `OLD` row; affected row count = 1.
  - TRUNCATE statement blocked across both engines (`42501`).
  - Full cluster state fencing matrix: `NORMAL_PRIMARY`, `FAILOVER_ACTIVE`, `RECOVERY_FENCED`, `RECOVERY_DRAINING`, `RECOVERY_VERIFIED`, superuser maintenance override.
  - 3-connection concurrency test: `FOR SHARE` vs `FOR UPDATE` lock serialization across lease transitions.
  - Container restart test: TrueNAS container restarts into `RECOVERY_FENCED` by default, blocking client writes until administrator promotion.
  - Forward mirror continuity: TrueNAS order commit forward-mirrored into Supabase standby via `ingest_truenas_mirror_record` with idempotent upsert.
- **Verification Guarantee:** Real PostgreSQL 16.15 and 17.6 database engines over TCP sockets.

### 3.4 Category 4: Catalog & Security Role Audits (51 Checks)
- **Execution Commands:**
  - `node LE-SOFT/scripts/audit-tables-catalogs.cjs` (40 checks)
  - `node LE-SOFT/scripts/audit-roles.cjs` (11 checks)
- **Scope:**
  - Confirms dual row-level and statement-level triggers on all 20 business relations.
  - Confirms `TRUNCATE` revoked from all non-superuser roles.
  - Confirms `pg_has_role(role, 'nas_replicator', 'MEMBER') = false` for all staff roles.
  - Confirms `nas_replicator` operates with `rolbypassrls = false`.
- **Verification Guarantee:** Direct query of `pg_class`, `pg_trigger`, `pg_roles`, and `pg_auth_members`.

---

## 4. Audit Verdict

**VERDICT: RECONCILED, UNAMBIGUOUS & 100% PASSING.**  
No metrics are double-counted. Every assertion is tied directly to its physical file, execution environment, and exit code.

