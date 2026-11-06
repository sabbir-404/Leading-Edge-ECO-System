# LE-SOFT — PHASE 2.3: REPLICATION SAFETY & DISTINGUISHABLE RECOVERY REPORT

**Date:** November 4, 2026  
**Status:** Verification Complete & Guardrails Enforced  
**Release Gate Verdict:** **STRICT NO-GO FOR PRODUCTION RELEASE** (Staging Verified; Zero Production Mutations)  

---

## 1. Objective & Problem Scope

When cluster failover is legitimately triggered (i.e., TrueNAS server hardware or power failure declared by an administrator), Supabase Cloud temporarily accepts business mutations. Upon restoration of TrueNAS, the authoritative replication daemon (`scripts/nas-pull-replication-worker.cjs`) pulls failover mutations back to TrueNAS.

In earlier versions:
1. Cloud failover writes were indistinguishable from regular mirrored cloud data.
2. The pull worker lacked strict version comparison, creating a hazard where an older cloud mutation could overwrite newer TrueNAS master data.
3. Foreign key constraints could fail if child items were ingested before parent headers were resolved.
4. Checkpoints could advance prematurely on partial failures.

---

## 2. Distinguishable Failover Mutation Protocol

### 2.1 Schema: `failover_recovery_records`
Every write performed during a legitimate failover epoch is recorded in `public.failover_recovery_records`:
- `operation_id` (UUID): Unique idempotent identifier for the operation.
- `failover_epoch` (BIGINT): The active cluster failover epoch.
- `recovery_batch_id` (VARCHAR): Grouping identifier for batch compensation and auditing.
- `entity_type` (VARCHAR): Target relation (`'make_orders'`, `'make_order_items'`, `'make_products'`, etc.).
- `natural_key` (VARCHAR): Business natural identifier (`order_number`, `product_code`).
- `origin_app` (VARCHAR): Source client (`'le_soft_desktop'` or `'wordpress_portal'`).
- `origin_client_id` (VARCHAR): Unique device / session identifier.
- `record_version` (BIGINT): Monotonically increasing record version.
- `operation` (VARCHAR): `'insert'`, `'update'`, `'upsert'`, `'delete'`.
- `payload` (JSONB): Complete mutation data payload.
- `recovery_status` (VARCHAR): `'staged'`, `'applied'`, `'quarantined'`, `'rejected'`.
- `quarantine_reason` (TEXT): Audit explanation if quarantined.

### 2.2 Conflict Detection & Quarantine Safety Rules
In `scripts/nas-pull-replication-worker.cjs`:
1. **Parent-Child Ordering:** The worker processes parent entities before child dependencies (`make_orders` before `make_order_items`, `make_products` before `make_product_specifications`). On-demand parent resolution automatically fetches missing parents.
2. **Version Comparison & Anti-Regression:**
   Before updating TrueNAS:
   ```sql
   SELECT current_version, updated_at FROM make_orders WHERE id = target_id;
   ```
   If `TrueNAS.current_version > incoming.record_version`:
   - TrueNAS is strictly preserved.
   - The mutation is marked `recovery_status = 'quarantined'`.
   - `quarantine_reason = 'TrueNAS has newer version: ' || target_version || ' > incoming ' || record_version`.
   - Zero data loss or regression occurs.
3. **Monotonic Checkpoint Progression:**
   Checkpoints are updated in `nas_replication_checkpoints` **only within committed database transactions**. If any row in a stream fails, the checkpoint remains at the last committed boundary.

---

## 3. Test Verification Evidence

| Verification Target | Test Suite / Execution | Status | Result |
| :--- | :--- | :--- | :--- |
| Dependency Ordering | `nas-pull-replication-worker.test.ts` (Test 2 & 3) | **PASSED** | Parents pulled and committed before children; on-demand parent resolution verified. |
| Replay Idempotency | `nas-pull-replication-worker.test.ts` (Test 4) | **PASSED** | 100% idempotent replay without record duplication. |
| Binary Attachment Integrity | `nas-pull-replication-worker.test.ts` (Test 5 & 51) | **PASSED** | SHA-256 validated; files persisted via atomic rename; zero corruption. |
| Checkpoint Transaction Safety | `nas-pull-replication-worker.test.ts` (Test 8 & 48) | **PASSED** | Checkpoint does not advance on disk error; last_error recorded. |
| Stale Version Conflict Quarantine | `multi-station-failover.test.ts` (Scenario 3) | **PASSED** | TrueNAS newer version 2 preserved; stale version 1 quarantined. |
| Cloud Data Preservation | `nas-pull-replication-worker.test.ts` (Test 6) | **PASSED** | Zero cloud records deleted during pull replication. |

**Total Suite Passes:** 55/55 integration tests in `nas-pull-replication-worker.test.ts` and 3/3 in `multi-station-failover.test.ts`.

---

## 4. Release Decision

The durable recovery protocol and conflict quarantine mechanisms are verified.  
Because no production data recovery batch has been executed or authorized:

**FINAL VERDICT: STRICT NO-GO FOR PRODUCTION RELEASE**

