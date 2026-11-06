# LE-SOFT — PHASE 2.3: STAGING MULTI-STATION SIMULATION REPORT

**Date:** November 4, 2026  
**Test Suite:** `tests/integration/multi-station-failover.test.ts`  
**Test Runner:** Vitest v5.1.0 (Node.js v24.19.0)  
**Status:** 100% Passed (3/3 Tests)  
**Release Gate Verdict:** **STRICT NO-GO FOR PRODUCTION RELEASE** (Simulated in Disposable Staging)  

---

## 1. Test Architecture & Environment

The multi-station simulation models a multi-workstation factory and showroom deployment interacting with the dual-database architecture:

```
                      ┌──────────────────────────────────────┐
                      │    TrueNAS PostgreSQL Master         │
                      │       (100.88.85.6:5432)             │
                      │   [Authoritative Primary Writer]     │
                      └──────────────────┬───────────────────┘
                                         ▲
            ┌────────────────────────────┼────────────────────────────┐
            │ Connected                  │ Connected                  │ Partitioned
            ▼                            ▼                            ▼
  ┌──────────────────┐         ┌──────────────────┐         ┌──────────────────┐
  │  Workstation B   │         │ WordPress Portal │         │  Workstation A   │
  │  (Design Studio) │         │ (Sales Portal)   │         │  (Showroom PC)   │
  └─────────┬────────┘         └─────────┬────────┘         └─────────┬────────┘
            │                            │                            │
            │ Commit Order 101           │ Commit Order 102           │ Network Timeout
            ▼                            ▼                            ▼
  ┌──────────────────┐         ┌──────────────────┐         ┌──────────────────┐
  │ TrueNAS Commits  │         │ TrueNAS Commits  │         │ Enqueue to Local │
  │ MAKE-STATION-B   │         │ MAKE-PORTAL-202  │         │ SQLite WAL Outbox│
  └──────────────────┘         └──────────────────┘         └─────────┬────────┘
                                                                      │
                                                      Re-connection   │ Replay Outbox
                                                      Restoration     ▼
                                                            ┌──────────────────┐
                                                            │ TrueNAS Commits  │
                                                            │ MAKE-STATION-A   │
                                                            └──────────────────┘
```

---

## 2. Test Execution Scenarios & Results

### Scenario 1: Isolated Workstation A Partition
- **Action:** Station A experiences a simulated TCP drop / network timeout to TrueNAS. Concurrently, Station B and WordPress Portal commit orders directly to TrueNAS.
- **Verification:**
  - Station A inspects `cluster_failover_leases`: confirms `active_primary = 'truenas'`.
  - Station A enters `OFFLINE_BUFFERED` mode; mutation `MAKE-STATION-A-303` is enqueued into local SQLite outbox (`lesoft_durable_outbox.db`).
  - Zero uncoordinated writes are sent to Supabase Cloud (`mockSupabaseDb.make_orders.length === 0`).
  - Station B and Portal successfully commit `MAKE-STATION-B-101` and `MAKE-PORTAL-202` to TrueNAS.
  - When Station A network connectivity restores, the outbox worker drains `MAKE-STATION-A-303` directly to TrueNAS.
  - All 3 orders exist in TrueNAS in expected state without split-brain divergence.
- **Result:** **PASSED**

### Scenario 2: Server-Side Single-Writer Fence Verification
- **Action:** A partitioned client attempts a direct PostgREST mutation to Supabase Cloud while `active_primary = 'truenas'`.
- **Verification:**
  - The PostgreSQL trigger `trg_fence_make_orders` executes `check_single_writer_fence()`.
  - The mutation is hard-rejected with:
    `ERROR 55000: FENCED_WRITE_ERROR: TrueNAS is authoritative primary. Direct client writes to Supabase are fenced to prevent split-brain.`
  - When an authorized failover lease is granted (`active_primary = 'supabase'`, `lease_expires_at > NOW()`), writes are accepted.
- **Result:** **PASSED**

### Scenario 3: Stale Version Conflict Quarantine
- **Action:** A partitioned client with an out-of-date order update (version 1) attempts to commit against TrueNAS, which has already progressed to version 2 (`Cutting Completed`).
- **Verification:**
  - Conflict detection compares `targetRow.current_version (2)` against `incoming.record_version (1)`.
  - The stale update is **quarantined**:
    `recovery_status = 'quarantined'`, `quarantine_reason = 'TrueNAS has newer version: 2 > incoming 1'`.
  - TrueNAS data is strictly preserved; zero regression occurs.
- **Result:** **PASSED**

---

## 3. Full Test Runner Output

```
 RUN  v5.1.0 F:/Code/Leading Edge

stdout | LE-SOFT/tests/integration/multi-station-failover.test.ts > LE-SOFT Staging Multi-Station Failover & Single-Writer Fencing Suite > Scenario 1: Station A partition does NOT establish global Supabase authority and buffers writes locally
[DurableOutbox] Initialized SQLite outbox at: F:\Code\Leading Edge\tests\fixtures\temp_userdata_multi_station\lesoft_durable_outbox.db

 ✓ LE-SOFT/tests/integration/multi-station-failover.test.ts (3 tests) 6ms

 Test Files  1 passed (1)
      Tests  3 passed (3)
   Start at  22:15:21
   Duration  205ms
```

---

## 4. Release Decision

The multi-station simulation passes 100% of scenarios in staging.  
No production environment has been altered.

**FINAL VERDICT: STRICT NO-GO FOR PRODUCTION RELEASE**

